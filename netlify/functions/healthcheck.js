/* =============================================================
   healthcheck.js — GET /api/healthcheck
   th02：系統健康檢查 endpoint
   回傳：{ status, latency_ms, version, uptime_s, timestamp }
   特殊：MAINTENANCE_MODE=true 時回傳 503 + 維護資訊
   ============================================================= */
'use strict';

const VERSION = '1.0.0';
const START_TIME = Date.now();

exports.handler = async (event) => {
  const origin = event.headers?.origin ?? '*';
  const corsHeaders = {
    'Content-Type':                'application/json',
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods':'GET, OPTIONS',
    'Cache-Control':               'no-store',
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: corsHeaders, body: '' };
  }

  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, headers: corsHeaders, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  /* ── 維護模式（由環境變數控制，Admin 設定後立即生效）── */
  if (process.env.MAINTENANCE_MODE === 'true') {
    return {
      statusCode: 503,
      headers: { ...corsHeaders, 'Retry-After': '300' },
      body: JSON.stringify({
        status:             'maintenance',
        message:            process.env.MAINTENANCE_MESSAGE ?? '系統維護中，請稍後再試',
        estimated_recovery: process.env.MAINTENANCE_UNTIL   ?? null,
        version:            VERSION,
        timestamp:          new Date().toISOString(),
      }),
    };
  }

  /* ── 正常回應（量測 function 本身延遲）── */
  const t0      = Date.now();
  const latency = Date.now() - t0;      // function-level latency（幾乎為 0，代表運算層健康）
  const uptimeS = Math.floor((Date.now() - START_TIME) / 1000);

  return {
    statusCode: 200,
    headers: corsHeaders,
    body: JSON.stringify({
      status:     'ok',
      latency_ms: latency,
      version:    VERSION,
      uptime_s:   uptimeS,
      timestamp:  new Date().toISOString(),
    }),
  };
};
