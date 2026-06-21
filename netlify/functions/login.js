/**
 * POST /api/login
 * 使用者登入驗證 — 帳號白名單 + bcrypt 密碼驗證 + JWT 簽發
 *
 * Request body: { code: string, password: string }
 * Response 200: { token: string, user: { name, code, role } }
 * Response 400: { error: string }  — 欄位缺失或格式錯誤
 * Response 401: { error: string }  — 帳號/密碼錯誤
 * Response 403: { error: string }  — 帳號已停用
 * Response 429: { error: string }  — 暫時封鎖（未來擴充）
 */
'use strict';

const bcrypt = require('bcryptjs');
const USERS  = require('./_lib/users.json');
const { signToken, COMMON_HEADERS, handleOptions } = require('./_lib/auth');
const { ACTION, log: auditLog, extractMeta } = require('./_lib/audit');

/* ─── 簡易防爆破（in-memory，Lambda 重啟即清除）─── */
// ponytail: 換成 Redis/Upstash 可跨 invocation 持久化計數
const _attempts = {};
const MAX_FAIL   = 5;
const LOCK_MS    = 10 * 60 * 1000;

function _checkRate(code) {
  const now = Date.now();
  const a   = _attempts[code] || { count: 0, lockedUntil: 0 };
  if (a.lockedUntil > now) return { locked: true, remainMs: a.lockedUntil - now };
  return { locked: false };
}

function _recordFail(code) {
  const now = Date.now();
  const a   = _attempts[code] || { count: 0, lockedUntil: 0 };
  a.count   += 1;
  if (a.count >= MAX_FAIL) a.lockedUntil = now + LOCK_MS;
  _attempts[code] = a;
}

function _resetRate(code) {
  delete _attempts[code];
}

/* ─── 輸入消毒（對應前端 _sanitize）─── */
function sanitize(str, maxLen = 50) {
  if (typeof str !== 'string') return '';
  return str.replace(/[<>"'`\\;]/g, '').replace(/[\x00-\x1F\x7F]/g, '').slice(0, maxLen).trim();
}

/* ─── Handler ─── */
exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return handleOptions();
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: COMMON_HEADERS, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  /* 1. 解析 body */
  let body;
  try {
    const parsed = JSON.parse(event.body || '{}');
    body = (parsed !== null && typeof parsed === 'object') ? parsed : {};
  } catch {
    return { statusCode: 400, headers: COMMON_HEADERS, body: JSON.stringify({ error: '請求格式錯誤' }) };
  }

  const code     = sanitize(body.code     || '', 30);
  const password = sanitize(body.password || '', 100);

  if (!code || !password) {
    return { statusCode: 400, headers: COMMON_HEADERS, body: JSON.stringify({ error: '請填寫使用者編碼與密碼' }) };
  }

  /* 2. 防爆破檢查 */
  const { ip, ua } = extractMeta(event);
  const rate = _checkRate(code);
  if (rate.locked) {
    const mins = Math.ceil(rate.remainMs / 60000);
    await auditLog(ACTION.LOGIN_LOCKED, null, ip, ua, { code, remainMins: mins });
    return {
      statusCode: 429,
      headers:    COMMON_HEADERS,
      body:       JSON.stringify({ error: `登入嘗試次數過多，請 ${mins} 分鐘後再試` }),
    };
  }

  /* 3. 查找帳號 */
  const user = USERS.find(u => u.code === code);

  /* 4. 密碼驗證（固定時間比對，防 timing attack）*/
  // 即使帳號不存在也跑 compare，避免 timing 洩漏帳號是否存在
  const hashToCompare = user ? user.passwordHash : '$2b$10$invalidhashpadding000000000000000000000000000000000000';
  const passwordMatch = await bcrypt.compare(password, hashToCompare);

  if (!user || !passwordMatch) {
    if (user) _recordFail(code);
    await auditLog(ACTION.LOGIN_FAIL, null, ip, ua, { code });
    return {
      statusCode: 401,
      headers:    COMMON_HEADERS,
      body:       JSON.stringify({ error: '使用者編碼或密碼錯誤' }),
    };
  }

  /* 5. 帳號狀態檢查 */
  if (!user.active) {
    await auditLog(ACTION.LOGIN_FAIL, { code: user.code, role: user.role, name: user.name }, ip, ua, { reason: 'account_disabled' });
    return { statusCode: 403, headers: COMMON_HEADERS, body: JSON.stringify({ error: '此帳號已停用，請聯絡系統管理員' }) };
  }

  /* 6. 簽發 JWT（含廠區清單，t_tc01）*/
  _resetRate(code);
  const factories     = user.factories     ?? [];
  const defaultFactory = user.defaultFactory ?? (factories[0] ?? null);
  let token;
  try {
    token = signToken({
      name:    user.name,
      code:    user.code,
      role:    user.role,
      license: user.license ?? 'basic',   // tf01/tf02
      factories,
      defaultFactory,
    });
  } catch (e) {
    console.error('[login] JWT signing failed:', e.message);
    return { statusCode: 500, headers: COMMON_HEADERS, body: JSON.stringify({ error: '伺服器設定錯誤，請聯絡管理員' }) };
  }

  await auditLog(ACTION.LOGIN_SUCCESS, { code: user.code, role: user.role, name: user.name }, ip, ua, {});

  return {
    statusCode: 200,
    headers:    COMMON_HEADERS,
    body:       JSON.stringify({
      token,
      user: { name: user.name, code: user.code, role: user.role,
               license: user.license ?? 'basic', factories, defaultFactory },
    }),
  };
};
