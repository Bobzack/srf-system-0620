/* =============================================================
   SRF 智慧配比管理系統 — auth.js
   Session 管理（JWT token）+ 角色權限控制
   ============================================================= */

'use strict';

window.SRFAuth = (function () {

  const TOKEN_KEY = 'srf_token';

  /* ─────────────────────────────────────────
     角色階層（數字越高權限越高）
     ───────────────────────────────────────── */
  const ROLE_LEVEL = { viewer: 1, operator: 2, admin: 3 };

  const ROLE_LABEL = {
    admin:    'Admin',
    operator: 'Operator',
    viewer:   'Viewer',
  };

  /* ─────────────────────────────────────────
     t401 — Session 讀取（含 role）
     ───────────────────────────────────────── */
  /**
   * 取得目前有效的 Session。
   * 以 JWT exp（Unix 秒）判斷過期，無需呼叫 API。
   * @returns {{ token, name, code, role, exp } | null}
   */
  function getSession() {
    try {
      const raw = sessionStorage.getItem(TOKEN_KEY);
      if (!raw) return null;

      const session = JSON.parse(raw);

      if (session.exp && Math.floor(Date.now() / 1000) > session.exp) {
        sessionStorage.removeItem(TOKEN_KEY);
        return null;
      }

      return session;
    } catch (e) {
      sessionStorage.removeItem(TOKEN_KEY);
      return null;
    }
  }

  /* ─────────────────────────────────────────
     requireAuth — 驗證 + 套用角色限制
     ───────────────────────────────────────── */
  /** 要求登入（於需要驗證的頁面頂部同步呼叫）
   *  ⚠️ 此函式在 <head> 同步執行，document.body 尚未存在；
   *  DOM 操作統一延遲至 DOMContentLoaded。
   */
  function requireAuth() {
    const session = getSession();
    if (!session) {
      window.location.replace('login.html');
      return;
    }

    function _applyDom() {
      // t404：更新 Topbar 顯示
      _updateTopbar(session);
      // t401 + t402 + t403：套用角色權限
      _applyRoleRestrictions(session.role);
    }

    // 若 body 已存在（例如動態呼叫）直接執行，否則等 DOMContentLoaded
    if (document.body) {
      _applyDom();
    } else {
      document.addEventListener('DOMContentLoaded', _applyDom, { once: true });
    }
  }

  /* ─────────────────────────────────────────
     t403 — 頁面級角色守衛
     ───────────────────────────────────────── */
  /**
   * 要求特定角色才能進入此頁面。
   * 角色不足時導回主頁（或自訂 fallbackUrl）。
   *
   * @param {string[]} allowedRoles  允許的角色陣列，例如 ['admin']
   * @param {string}   [fallbackUrl] 不符時跳轉目標，預設 'index.html'
   *
   * 使用方式（admin.html 頂部）：
   *   <script>SRFAuth.requireAuth(); SRFAuth.requireRole(['admin']);</script>
   */
  function requireRole(allowedRoles, fallbackUrl = 'index.html') {
    const session = getSession();
    if (!session) return; // requireAuth 已處理未登入
    if (!allowedRoles.includes(session.role)) {
      window.location.replace(fallbackUrl);
    }
  }

  /* ─────────────────────────────────────────
     登出
     ───────────────────────────────────────── */
  function logout() {
    const session = getSession();
    if (session?.token) {
      fetch('/api/logout', {
        method:  'POST',
        headers: { 'Authorization': 'Bearer ' + session.token },
      }).catch(() => {});
    }
    sessionStorage.removeItem(TOKEN_KEY);
    window.location.replace('login.html');
  }

  /** 取得目前 JWT token 字串（供 API 呼叫使用） */
  function getToken() {
    return getSession()?.token ?? null;
  }

  /* ─────────────────────────────────────────
     t404 — Topbar 更新：姓名 + 角色 badge
     ───────────────────────────────────────── */
  function _updateTopbar(session) {
    // 使用者姓名 + 編碼
    const emailEl = document.getElementById('userEmail');
    if (emailEl) emailEl.textContent = `${session.name}（${session.code}）`;

    // 角色 badge
    const badgeEl = document.getElementById('navRoleBadge');
    if (badgeEl) {
      badgeEl.textContent  = ROLE_LABEL[session.role] ?? session.role;
      badgeEl.className    = `role-badge role-${session.role}`;
      badgeEl.title        = _roleDescription(session.role);
    }
  }

  function _roleDescription(role) {
    return {
      admin:    '系統管理員：完整操作權限',
      operator: '操作員：可執行 AI 優化與確認儲存',
      viewer:   '檢視員：僅限查看，不可操作',
    }[role] ?? role;
  }

  /* ─────────────────────────────────────────
     t402 — 套用角色權限限制
     ───────────────────────────────────────── */
  /**
   * 根據 role 對 DOM 元素進行隱藏或鎖定：
   *
   * data-role-min="operator"
   *   → viewer 看到此元素時隱藏並禁用
   *
   * data-role-readonly="viewer"
   *   → viewer 登入時元素變為唯讀
   *
   * @param {string} role
   */
  function _applyRoleRestrictions(role) {
    const level = ROLE_LEVEL[role] ?? 0;

    // ── body 加上角色 class（供 CSS 全域套用）──
    document.body.classList.add(`role-${role}`);

    // ── data-role-min：低於最低角色要求 → 隱藏 ──
    document.querySelectorAll('[data-role-min]').forEach(el => {
      const minRole  = el.dataset.roleMin;
      const minLevel = ROLE_LEVEL[minRole] ?? 0;
      if (level < minLevel) {
        el.style.display  = 'none';
        el.disabled       = true;
        el.setAttribute('aria-hidden', 'true');
      }
    });

    // ── data-role-readonly：viewer 鎖定 → readOnly ──
    document.querySelectorAll('[data-role-readonly]').forEach(el => {
      const targetRole = el.dataset.roleReadonly;
      if (role === targetRole) {
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
          el.readOnly = true;
          el.setAttribute('tabindex', '-1');
        } else {
          el.style.pointerEvents = 'none';
        }
      }
    });

    // ── viewer banner：顯示唯讀提示列 ──
    if (role === 'viewer') {
      document.getElementById('viewerBanner')?.classList.add('visible');
    }
  }

  /* ─────────────────────────────────────────
     Public API
     ───────────────────────────────────────── */
  return { requireAuth, requireRole, logout, getSession, getToken };
}());
