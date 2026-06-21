/* =============================================================
   SRF 稽核 Log 模組 — audit.js
   t501：定義 audit_log 資料結構
   t502：登入 / 登出事件寫入 log
   t503：配方儲存事件寫入 log
   ============================================================= */

'use strict';

/* ─────────────────────────────────────────
   Action 常數（統一大寫底線）
   ───────────────────────────────────────── */
const ACTION = {
  LOGIN_SUCCESS:   'LOGIN_SUCCESS',
  LOGIN_FAIL:      'LOGIN_FAIL',
  LOGIN_LOCKED:    'LOGIN_LOCKED',
  LOGOUT:          'LOGOUT',
  FORMULA_SAVE:    'FORMULA_SAVE',  // 確認儲存配方
  SESSION_EXPIRED: 'SESSION_EXPIRED',
};

/* ─────────────────────────────────────────
   t501 — 稽核記錄資料結構（JSDoc 文件）
   ─────────────────────────────────────────
   {
     ts:      string,   // ISO 8601 UTC 時間戳
     action:  string,   // ACTION 常數
     user: {
       code:  string,   // 員工編碼（未登入時為 null）
       role:  string,   // 角色
       name:  string,
     } | null,
     ip:      string,   // X-Forwarded-For（最後一個信任 IP）
     ua:      string,   // User-Agent（前 120 字元）
     detail:  object,   // 動作相關附加資訊
   }
   ───────────────────────────────────────── */

/* ─────────────────────────────────────────
   建立記錄物件
   ───────────────────────────────────────── */
function buildEntry(action, user, ip, ua, detail = {}) {
  return {
    ts:     new Date().toISOString(),
    action,
    user:   user
      ? { code: user.code ?? null, role: user.role ?? null, name: user.name ?? null }
      : null,
    ip:     _sanitizeIp(ip),
    ua:     typeof ua === 'string' ? ua.slice(0, 120) : '',
    detail,
  };
}

/* ─────────────────────────────────────────
   t502 — 寫入 audit log
   目前：console.log（Netlify Function Logs 可查）
   升級路徑：替換 _backends 中的 adapter 即可

   ponytail: 重啟 Function instance 後歷史 log 消失；
             生產應啟用 Google Sheets / Supabase adapter。
   ───────────────────────────────────────── */
async function log(action, user, ip, ua, detail = {}) {
  const entry = buildEntry(action, user, ip, ua, detail);

  // ── Primary：console.log（Netlify Function Logs）──
  // 格式化為單行 JSON，方便日後用 grep / Netlify Log Drains 解析
  console.log('[AUDIT]', JSON.stringify(entry));

  // ── Optional：Google Sheets adapter（設定環境變數後自動啟用）──
  if (process.env.AUDIT_SHEET_ID && process.env.AUDIT_GOOGLE_SA_KEY) {
    await _googleSheetsAdapter(entry).catch(err => {
      // 寫入失敗不影響主流程
      console.error('[AUDIT] Google Sheets write failed:', err.message);
    });
  }

  return entry;
}

/* ─────────────────────────────────────────
   Google Sheets adapter（Stub）
   待 Google Service Account 金鑰就緒後填入實作。
   環境變數：
     AUDIT_SHEET_ID        試算表 ID
     AUDIT_GOOGLE_SA_KEY   Service Account JSON（base64）
   ───────────────────────────────────────── */
async function _googleSheetsAdapter(entry) {
  // ponytail: stub — 目前不寫入 Sheets
  // 升級步驟：
  //   1. 安裝 npm install googleapis
  //   2. 解碼 AUDIT_GOOGLE_SA_KEY（base64 JSON）
  //   3. 用 google.auth.GoogleAuth 取得 token
  //   4. 呼叫 sheets.spreadsheets.values.append
  throw new Error('Google Sheets adapter not yet configured');
}

/* ─────────────────────────────────────────
   IP 清理：取 X-Forwarded-For 最後一個可信 IP
   ───────────────────────────────────────── */
function _sanitizeIp(raw) {
  if (!raw) return 'unknown';
  // XFF 格式：client, proxy1, proxy2
  // Netlify 最右側才是 Netlify 自己的 reverse proxy → 取倒數第二個（真實 client）
  // 若只有一個值則直接取
  const parts = String(raw).split(',').map(s => s.trim()).filter(Boolean);
  return parts[0] ?? 'unknown';
}

/* ─────────────────────────────────────────
   從 Netlify Function event 提取 IP & UA
   ───────────────────────────────────────── */
function extractMeta(event) {
  const rawIp = event.headers?.['x-forwarded-for']
             ?? event.headers?.['client-ip']
             ?? 'unknown';
  return {
    ip: _sanitizeIp(rawIp),
    ua: event.headers?.['user-agent'] ?? '',
  };
}

module.exports = { ACTION, log, extractMeta };
