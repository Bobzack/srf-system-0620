/**
 * GET /api/me
 * 驗證目前 JWT token，回傳當前使用者資訊
 *
 * Request headers: Authorization: Bearer <token>
 * Response 200: { user: { name, code, role, iat, exp } }
 * Response 401: { error: string }  — token 缺失、無效或過期
 */
'use strict';

const { verifyToken, extractBearerToken, COMMON_HEADERS, handleOptions } = require('./_lib/auth');

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return handleOptions();
  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, headers: COMMON_HEADERS, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  /* 1. 取出 Bearer token */
  const token = extractBearerToken(event);
  if (!token) {
    return {
      statusCode: 401,
      headers: COMMON_HEADERS,
      body: JSON.stringify({ error: '未提供驗證 token，請重新登入' }),
    };
  }

  /* 2. 驗證並解碼 */
  const payload = verifyToken(token);
  if (!payload) {
    return {
      statusCode: 401,
      headers: COMMON_HEADERS,
      body: JSON.stringify({ error: 'Token 無效或已過期，請重新登入' }),
    };
  }

  /* 3. 回傳使用者資訊（不含密碼 hash）*/
  return {
    statusCode: 200,
    headers: COMMON_HEADERS,
    body: JSON.stringify({
      user: {
        name: payload.name,
        code: payload.code,
        role: payload.role,
        exp:  payload.exp,   // Unix timestamp，前端可計算剩餘時間
      },
    }),
  };
};
