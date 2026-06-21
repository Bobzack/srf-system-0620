/* =============================================================
   SRF 智慧配比管理系統 — login.js
   登入流程（呼叫後端 /api/login，取得 JWT token）
   ============================================================= */

'use strict';

const TOKEN_KEY    = 'srf_token';
const SUBMIT_DELAY = 1500;   // 防快速重送（ms）
let _lastSubmit    = 0;

/* ─────────────────────────────────────────
   初始化
   ─────────────────────────────────────────  */
document.addEventListener('DOMContentLoaded', () => {
  // 已登入 → 直接進主系統
  if (_getStoredSession()) {
    window.location.replace('index.html');
    return;
  }

  document.getElementById('loginForm')
    ?.addEventListener('submit', e => { e.preventDefault(); handleLogin(); });

  ['loginCode', 'loginPassword'].forEach(id => {
    document.getElementById(id)?.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); handleLogin(); }
    });
  });
});

/* ─────────────────────────────────────────
   登入處理（async）
   ─────────────────────────────────────────  */
async function handleLogin() {
  _clearError();

  /* ① 防快速重送 */
  const now = Date.now();
  if (now - _lastSubmit < SUBMIT_DELAY) {
    _showError('操作過於頻繁，請稍候再試');
    return;
  }

  /* ② 取值 */
  const codeRaw     = (document.getElementById('loginCode')?.value     || '').trim();
  const passwordRaw = (document.getElementById('loginPassword')?.value || '').trim();

  /* ③ 前端基本驗證（快速回饋，不等 API）*/
  if (!codeRaw) {
    _showError('請輸入使用者編碼');
    document.getElementById('loginCode')?.focus();
    return;
  }
  if (!passwordRaw) {
    _showError('請輸入密碼');
    document.getElementById('loginPassword')?.focus();
    return;
  }

  /* ④ 呼叫後端 API */
  _lastSubmit = now;
  _setLoading(true);

  try {
    const res = await fetch('/api/login', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ code: codeRaw, password: passwordRaw }),
    });

    const data = await res.json();

    if (!res.ok) {
      // 後端傳回的 error 訊息直接顯示（已在後端 i18n 處理）
      _showError(data.error || '登入失敗，請再試一次');
      _setLoading(false);
      return;
    }

    /* ⑤ 成功：儲存 token + 使用者資訊到 sessionStorage */
    const session = {
      token: data.token,
      name:  data.user.name,
      code:  data.user.code,
      role:  data.user.role,
      exp:   _parseJwtExp(data.token),   // Unix 秒，方便 auth.js 快速檢查
    };
    sessionStorage.setItem(TOKEN_KEY, JSON.stringify(session));

    window.location.replace('index.html');

  } catch (err) {
    // 網路錯誤或 JSON 解析失敗
    console.error('[login] fetch error:', err);
    _showError('無法連線至伺服器，請確認網路後再試');
    _setLoading(false);
  }
}

/* ─────────────────────────────────────────
   解析 JWT payload 取得 exp（不驗證簽名，
   簽名驗證由後端負責）
   ─────────────────────────────────────────  */
function _parseJwtExp(token) {
  try {
    const payload = JSON.parse(atob(token.split('.')[1]));
    return typeof payload.exp === 'number' ? payload.exp : null;
  } catch (e) {
    return null;
  }
}

/* ─────────────────────────────────────────
   Session 讀取（與 auth.js 格式一致）
   ─────────────────────────────────────────  */
function _getStoredSession() {
  try {
    const raw = sessionStorage.getItem(TOKEN_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (s.exp && Math.floor(Date.now() / 1000) > s.exp) {
      sessionStorage.removeItem(TOKEN_KEY);
      return null;
    }
    return s;
  } catch (e) {
    return null;
  }
}

/* ─────────────────────────────────────────
   UI 工具
   ─────────────────────────────────────────  */
function _showError(msg) {
  const el = document.getElementById('loginError');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
}

function _clearError() {
  document.getElementById('loginError')?.classList.add('hidden');
}

function _setLoading(loading) {
  const btn     = document.getElementById('btnLogin');
  const icon    = document.getElementById('btnLoginIcon');
  const text    = document.getElementById('btnLoginText');
  const spinner = document.getElementById('loginSpinner');
  if (!btn) return;

  btn.disabled = loading;
  if (loading) {
    icon?.classList.add('hidden');
    text && (text.textContent = '登入中…');
    spinner?.classList.remove('hidden');
  } else {
    icon?.classList.remove('hidden');
    text && (text.textContent = '進入系統');
    spinner?.classList.add('hidden');
  }
}
