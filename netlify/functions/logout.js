/**
 * POST /api/logout
 * 使用者登出
 *
 * 策略：短效 token（8 小時）+ client 端丟棄
 * → 不需要伺服器黑名單，登出即回傳成功，client 清除 token。
 *
 * 為什麼不做 server-side 黑名單：
 *   - Netlify Functions 是無狀態 Lambda，無法在記憶體共享黑名單
 *   - 實作黑名單需要外部 DB（Redis/Upstash）——升級路徑見 ponytail 註解
 *
 * ponytail: 若需強制失效（例如管理員踢人），接 Upstash Redis，
 *           在 verifyToken 時額外查詢黑名單。目前 8 小時 token 過期
 *           是可接受的天花板。
 *
 * Request headers: Authorization: Bearer <token>（選填，用於記錄操作者）
 * Response 200: { message: string }
 */
'use strict';

const { verifyToken, extractBearerToken, COMMON_HEADERS, handleOptions } = require('./_lib/auth');
const { ACTION, log: auditLog, extractMeta } = require('./_lib/audit');

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return handleOptions();
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: COMMON_HEADERS, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  /* 嘗試解析 token（記錄是誰登出）*/
  const { ip, ua } = extractMeta(event);
  const token      = extractBearerToken(event);
  const payload    = token ? verifyToken(token) : null;

  await auditLog(
    ACTION.LOGOUT,
    payload ? { code: payload.code, role: payload.role, name: payload.name } : null,
    ip, ua, {}
  );

  /* token 無效或過期也允許登出（避免前端卡住）*/
  return {
    statusCode: 200,
    headers: COMMON_HEADERS,
    body: JSON.stringify({ message: '已登出，請關閉視窗或返回登入頁。' }),
  };
};
