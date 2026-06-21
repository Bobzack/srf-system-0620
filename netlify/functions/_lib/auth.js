/**
 * _lib/auth.js — JWT 工具函式（供所有 Functions 共用）
 *
 * 使用方式：
 *   const { signToken, verifyToken } = require('./_lib/auth');
 */
'use strict';

const jwt = require('jsonwebtoken');

const JWT_SECRET  = process.env.JWT_SECRET;
const JWT_EXPIRES = '8h';   // 與原 sessionStorage 邏輯一致

if (!JWT_SECRET) {
  // Functions 啟動時立即警告，讓開發者知道要設定 .env.local
  console.warn('[auth] WARNING: JWT_SECRET not set. Set it in .env.local or Netlify Dashboard.');
}

/**
 * 簽發 JWT
 * @param {{ name: string, code: string, role: string }} payload
 * @returns {string} JWT token
 */
function signToken(payload) {
  if (!JWT_SECRET) throw new Error('JWT_SECRET is not configured');
  return jwt.sign(
    { name: payload.name, code: payload.code, role: payload.role },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES }
  );
}

/**
 * 驗證並解碼 JWT
 * @param {string} token
 * @returns {{ name: string, code: string, role: string, iat: number, exp: number } | null}
 */
function verifyToken(token) {
  if (!JWT_SECRET) return null;
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch (e) {
    return null;
  }
}

/**
 * 從 Authorization header 取出 Bearer token
 * @param {object} event Netlify Function event
 * @returns {string | null}
 */
function extractBearerToken(event) {
  const header = (event.headers || {})['authorization'] || '';
  const match  = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1] : null;
}

/**
 * 標準 CORS + JSON headers
 */
const COMMON_HEADERS = {
  'Content-Type':                'application/json',
  'Access-Control-Allow-Origin': '*',            // 正式環境請改為實際 domain
  'Access-Control-Allow-Headers':'Authorization, Content-Type',
};

/**
 * OPTIONS preflight handler（CORS）
 */
function handleOptions() {
  return {
    statusCode: 204,
    headers: { ...COMMON_HEADERS, 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' },
    body: '',
  };
}

module.exports = { signToken, verifyToken, extractBearerToken, COMMON_HEADERS, handleOptions };
