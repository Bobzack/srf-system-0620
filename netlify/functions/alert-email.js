/**
 * POST /api/alert-email
 * 寄送品質超標告警 Email（透過 Resend API，t_td04）
 *
 * 前置條件：
 *   1. 設定 Netlify 環境變數 RESEND_API_KEY（從 resend.com 取得）
 *   2. 設定 RESEND_FROM_EMAIL（已在 Resend 驗證的寄件人地址）
 *
 * Request body: { to: string, factory_name: string, alerts: [{ title, body }] }
 * Response 200: { sent: boolean, reason?: string }
 */
'use strict';

const { verifyToken, extractBearerToken, COMMON_HEADERS, handleOptions } = require('./_lib/auth');

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return handleOptions();
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: COMMON_HEADERS, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  /* 1. JWT 驗證 */
  const token = extractBearerToken(event);
  if (!token) {
    return { statusCode: 401, headers: COMMON_HEADERS, body: JSON.stringify({ error: 'Unauthorized' }) };
  }
  let user;
  try {
    user = verifyToken(token);
  } catch {
    return { statusCode: 401, headers: COMMON_HEADERS, body: JSON.stringify({ error: 'Token invalid or expired' }) };
  }

  /* 2. 解析 body */
  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return { statusCode: 400, headers: COMMON_HEADERS, body: JSON.stringify({ error: '請求格式錯誤' }) };
  }

  const { to, factory_name, alerts } = body;
  if (!to || !Array.isArray(alerts) || alerts.length === 0) {
    return {
      statusCode: 400,
      headers: COMMON_HEADERS,
      body: JSON.stringify({ error: '缺少 to / alerts 欄位' }),
    };
  }

  /* 3. 若未設定 API Key，安全降級（不報錯，只略過）*/
  const apiKey  = process.env.RESEND_API_KEY;
  const fromEmail = process.env.RESEND_FROM_EMAIL || 'SRF 告警系統 <noreply@example.com>';

  if (!apiKey) {
    console.warn('[alert-email] RESEND_API_KEY 未設定，略過 email 發送');
    return {
      statusCode: 200,
      headers: COMMON_HEADERS,
      body: JSON.stringify({ sent: false, reason: 'RESEND_API_KEY not configured' }),
    };
  }

  /* 4. 組 HTML 內容 */
  const date      = new Date().toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' });
  const alertRows = alerts.map(a =>
    `<tr>
       <td style="padding:6px 10px;border:1px solid #eee;font-weight:700;color:#8b0000">${a.title}</td>
       <td style="padding:6px 10px;border:1px solid #eee">${a.body}</td>
     </tr>`
  ).join('');

  const html = `
<!DOCTYPE html>
<html lang="zh-TW">
<head><meta charset="UTF-8"></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Noto Sans TC',sans-serif;color:#1a1a1a;max-width:560px;margin:0 auto;padding:24px">
  <h2 style="color:#8b0000;margin-bottom:6px">SRF 品質告警通知</h2>
  <p style="color:#666;margin-bottom:16px;font-size:13px">廠區：<strong>${factory_name}</strong>　日期：${date}</p>
  <table style="width:100%;border-collapse:collapse;font-size:13px">
    <thead>
      <tr>
        <th style="padding:7px 10px;background:#f5f5f5;border:1px solid #ddd;text-align:left">告警指標</th>
        <th style="padding:7px 10px;background:#f5f5f5;border:1px solid #ddd;text-align:left">說明</th>
      </tr>
    </thead>
    <tbody>${alertRows}</tbody>
  </table>
  <p style="margin-top:18px;font-size:12px;color:#666">
    此通知由 SRF 智慧配比管理系統自動產生，請登入系統確認並調整配方。<br/>
    操作員：${user.name}（${user.code}）
  </p>
</body>
</html>`;

  /* 5. 呼叫 Resend API */
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method:  'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type':  'application/json',
      },
      body: JSON.stringify({
        from:    fromEmail,
        to:      [to],
        subject: `[SRF 告警] ${factory_name} 品質指標異常 — ${date}`,
        html,
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      console.error('[alert-email] Resend error:', data);
      return {
        statusCode: 502,
        headers:    COMMON_HEADERS,
        body:       JSON.stringify({ sent: false, error: data?.message ?? 'Email 發送失敗' }),
      };
    }

    console.log(`[alert-email] 已發送至 ${to}，id: ${data.id}`);
    return { statusCode: 200, headers: COMMON_HEADERS, body: JSON.stringify({ sent: true, id: data.id }) };

  } catch (err) {
    console.error('[alert-email] fetch error:', err.message);
    return { statusCode: 500, headers: COMMON_HEADERS, body: JSON.stringify({ sent: false, error: 'Internal Error' }) };
  }
};
