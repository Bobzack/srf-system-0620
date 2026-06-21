/**
 * POST /api/save-config
 * 接收前端「確認儲存本日方案」的配方資料，
 * 驗證 JWT 並寫入 audit log（t503）。
 *
 * 目前：純 audit log；未來可接 Supabase / Google Sheets 持久化。
 *
 * Request headers: Authorization: Bearer <token>（必填）
 * Request body:    配方 JSON record
 * Response 200: { ok: true }
 * Response 401: 未授權
 */
'use strict';

const { verifyToken, extractBearerToken, COMMON_HEADERS, handleOptions } = require('./_lib/auth');
const { ACTION, log: auditLog, extractMeta } = require('./_lib/audit');

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return handleOptions();
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: COMMON_HEADERS, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  /* 1. 驗證 JWT */
  const { ip, ua } = extractMeta(event);
  const token      = extractBearerToken(event);
  if (!token) {
    return { statusCode: 401, headers: COMMON_HEADERS, body: JSON.stringify({ error: '未授權' }) };
  }

  const payload = verifyToken(token);
  if (!payload) {
    return { statusCode: 401, headers: COMMON_HEADERS, body: JSON.stringify({ error: 'token 無效或已過期' }) };
  }

  /* 2. 解析 body */
  let record;
  try {
    record = JSON.parse(event.body || '{}');
  } catch {
    return { statusCode: 400, headers: COMMON_HEADERS, body: JSON.stringify({ error: '請求格式錯誤' }) };
  }

  /* 3. 寫入 audit log（t503）*/
  await auditLog(
    ACTION.FORMULA_SAVE,
    { code: payload.code, role: payload.role, name: payload.name },
    ip, ua,
    {
      date:            record.date            ?? null,
      ncvImprovement:  record.ncvImprovement  ?? null,
      moistureImprove: record.moistureImprovement ?? null,
    }
  );

  /*
   * ponytail: 目前只寫 log，資料不持久化。
   * 升級路徑：在此呼叫 Supabase INSERT 或 Google Sheets append，
   *           將完整 record 存入外部資料庫。
   */

  return {
    statusCode: 200,
    headers:    COMMON_HEADERS,
    body:       JSON.stringify({ ok: true }),
  };
};
