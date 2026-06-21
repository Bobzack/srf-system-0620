/**
 * GET /api/factory-data — 進料重量 + 出貨統計 API（te01 規格 / te02 mock 資料）
 *
 * Query params:
 *   factory_id  string  必填
 *   date        string  YYYY-MM-DD（預設今日台北時間）
 *
 * Response 200: FactoryDataResponse
 * {
 *   factory_id: string,
 *   date:       string,       // YYYY-MM-DD
 *   timestamp:  string,       // ISO 8601 with TZ
 *   materials:  MaterialWeight[],
 *   shipment_daily:   { total: number, hourly: number[] },
 *   shipment_monthly: { total: number, daily: [{date,volume}] },
 *   yield_history:    [{ date, input, output, rate }]  // 最近 7 日
 * }
 *
 * ponytail: 正式上線時將此 Function 改為查詢真實 DB（PostgreSQL / Supabase）
 *           Phase 2 AI 推論 API 也應在同一 factory_id 下共享資料來源
 */
'use strict';

const { COMMON_HEADERS, handleOptions, verifyToken, extractBearerToken } = require('./_lib/auth');

/* ── 所有 16 種原料的基礎投入量（公噸）── */
const MATERIAL_BASE = {
  w1: 20, w2: 18, w3: 12, w4: 15,   // 廢棄物
  p1: 25, p2: 18, p3: 22, p4: 12,   // 塑膠
  d1: 30, d2: 28, d3: 10, d4: 15,   // 拆木
  t1: 15, t2: 20, t3: 12, t4: 18,   // 輪胎
};
const MATERIAL_NAMES = {
  w1:'生活垃圾', w2:'商業廢棄物', w3:'工業廢棄物', w4:'混合廢棄物',
  p1:'塑膠薄膜', p2:'硬質塑膠',   p3:'發泡塑膠',   p4:'複合塑膠',
  d1:'廢木料',   d2:'廢紙板',     d3:'廢家具',     d4:'廢竹材',
  t1:'轎車輪胎', t2:'貨車輪胎',   t3:'工程輪胎',   t4:'機車輪胎',
};

/* ── 日期種子亂數（同日同廠同資料，模擬真實感）── */
function seededRand(seed) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}
function dateSeed(dateStr, factoryId) {
  let h = 0;
  for (const c of `${dateStr}${factoryId}`) h = (h * 31 + c.charCodeAt(0)) & 0xffffffff;
  return Math.abs(h) + 1;
}

/* ── 產生 Mock 資料 ── */
function buildMockData(factory_id, dateStr) {
  const rand   = seededRand(dateSeed(dateStr, factory_id));
  const jitter = (base, pct) => Math.round((base * (1 + (rand() - 0.5) * pct)) * 10) / 10;

  /* 原料重量 */
  const materials = Object.entries(MATERIAL_BASE).map(([id, base]) => ({
    id,
    name:   MATERIAL_NAMES[id],
    weight: jitter(base, 0.2),
    unit:   't',
  }));

  /* 當日逐時出貨（假設 6:00–22:00 作業）*/
  const hourly = Array.from({ length: 24 }, (_, h) => {
    if (h < 6 || h > 21) return 0;
    return jitter(8, 0.4);
  });
  const dailyTotal = Math.round(hourly.reduce((s, v) => s + v, 0) * 10) / 10;

  /* 當月逐日出貨 */
  const [year, month] = dateStr.split('-').map(Number);
  const daysInMonth   = new Date(year, month, 0).getDate();
  const todayDay      = parseInt(dateStr.split('-')[2]);
  const monthlyDaily  = Array.from({ length: todayDay }, (_, i) => {
    const d    = String(i + 1).padStart(2, '0');
    return { date: `${year}-${String(month).padStart(2,'0')}-${d}`, volume: jitter(128, 0.18) };
  });
  const monthlyTotal  = Math.round(monthlyDaily.reduce((s, r) => s + r.volume, 0));

  /* 近 7 日良率 */
  const yieldHistory = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(dateStr);
    d.setDate(d.getDate() - (6 - i));
    const ds    = d.toISOString().slice(0, 10);
    const input = jitter(290, 0.1);
    const rate  = Math.round(jitter(87, 0.08) * 10) / 10;
    return { date: ds, input: Math.round(input), output: Math.round(input * rate / 100), rate };
  });

  return { factory_id, date: dateStr, materials, shipment_daily: { total: dailyTotal, hourly },
           shipment_monthly: { total: monthlyTotal, daily: monthlyDaily }, yield_history: yieldHistory };
}

/* ── Handler ── */
exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return handleOptions();
  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, headers: COMMON_HEADERS, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  /* Auth（允許未登入開發環境跳過，ponytail: 正式環境移除此判斷）*/
  const token = extractBearerToken(event);
  if (token) {
    try { verifyToken(token); } catch {
      return { statusCode: 401, headers: COMMON_HEADERS, body: JSON.stringify({ error: 'Token invalid' }) };
    }
  }

  /* Query params */
  const { factory_id, date } = event.queryStringParameters ?? {};
  if (!factory_id) {
    return { statusCode: 400, headers: COMMON_HEADERS, body: JSON.stringify({ error: '缺少 factory_id 參數' }) };
  }

  /* 日期（預設台北今日）*/
  const dateStr = date ?? new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });

  const data      = buildMockData(factory_id, dateStr);
  data.timestamp  = new Date().toISOString();
  data.source     = 'mock';   // 正式串接後改為 'live'

  return {
    statusCode: 200,
    headers:    { ...COMMON_HEADERS, 'Cache-Control': 'no-cache' },
    body:       JSON.stringify(data),
  };
};
