/**
 * GET /api/health
 * 系統健康檢查 endpoint
 * 用途：確認 Functions 環境正常，部署驗證用
 */
exports.handler = async (event) => {
  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      status:  'ok',
      service: 'SRF 智慧配比管理系統',
      env:     process.env.NODE_ENV || 'unknown',
      ts:      new Date().toISOString(),
    }),
  };
};
