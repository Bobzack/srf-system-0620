/* =============================================================
   settings.js — 主題切換 (tg01/tg02) + 多語系 i18n (tg03/tg04)
   載入時機：<script src> 在 auth.js 之後、DOMContentLoaded 之前
   ============================================================= */
'use strict';

/* ─── 常數 ─── */
const THEME_KEY  = 'srf_theme';   // 'system' | 'light' | 'dark'
const LOCALE_KEY = 'srf_locale';  // 'zh-TW'  | 'en'

const THEME_CYCLE  = ['system', 'light', 'dark'];
const LOCALE_CYCLE = ['zh-TW', 'en'];

const THEME_ICONS  = { system: '🖥', light: '☀️', dark: '🌙' };
const LOCALE_LABELS = { 'zh-TW': '中', 'en': 'EN' };

/* ─── i18n 快取 ─── */
let _catalog = {};   // 目前載入的語系 key-value

/* =============================================================
   tg01 + tg02：主題系統
   ============================================================= */

function _getThemePref() {
  return localStorage.getItem(THEME_KEY) ?? 'system';
}

/** 判斷目前應套用的顏色模式（考慮 system pref） */
function _resolveTheme(pref) {
  if (pref === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return pref;
}

/** 把 data-theme 套到 <html>，並更新按鈕標籤 */
function applyTheme(pref) {
  if (!THEME_CYCLE.includes(pref)) pref = 'system';
  const resolved = _resolveTheme(pref);
  document.documentElement.dataset.theme = resolved;

  // 更新 Toggle 按鈕
  const btn = document.getElementById('btnThemeToggle');
  if (btn) {
    const icon = THEME_ICONS[pref] ?? THEME_ICONS.system;
    const label = _t(`theme.${pref}`, pref);
    btn.innerHTML = `<span class="s-icon" aria-hidden="true">${icon}</span><span>${label}</span>`;
    btn.title = label;
    btn.dataset.themeMode = pref;
  }
}

function cycleTheme() {
  const cur  = _getThemePref();
  const next = THEME_CYCLE[(THEME_CYCLE.indexOf(cur) + 1) % THEME_CYCLE.length];
  localStorage.setItem(THEME_KEY, next);
  applyTheme(next);
}

/* 跟隨系統偏好變化（prefers-color-scheme 媒體查詢監聽） */
window.matchMedia('(prefers-color-scheme: dark)')
  .addEventListener('change', () => {
    if (_getThemePref() === 'system') applyTheme('system');
  });

/* =============================================================
   tg03 + tg04：i18n 語系系統
   ============================================================= */

function _getLocale() {
  return localStorage.getItem(LOCALE_KEY) ?? 'zh-TW';
}

/**
 * 載入語系 JSON（同步 XHR，settings.js 在 defer 前執行所以安全；
 * 若失敗 graceful fallback 到 zh-TW）
 */
function _loadCatalog(locale) {
  try {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', `/i18n/${locale}.json`, false);  // 同步
    xhr.send();
    if (xhr.status === 200) {
      return JSON.parse(xhr.responseText);
    }
  } catch (_) { /* noop */ }
  return {};
}

/** 查詢翻譯，找不到 key 時回傳 fallback */
function _t(key, fallback) {
  return _catalog[key] ?? fallback ?? key;
}

/** 把 t() 暴露給 AI_allocation_0510.js 使用 */
window.SRFi18n = { t: _t };

/**
 * tg04：掃描所有帶 data-i18n 的元素，套用翻譯文字
 * 支援 data-i18n-attr 指定要替換哪個屬性（預設 textContent）
 */
function applyI18n() {
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const key  = el.dataset.i18n;
    const attr = el.dataset.i18nAttr;   // 例如 placeholder、aria-label
    const val  = _t(key);
    if (!val || val === key) return;    // key 找不到就不動

    if (attr) {
      el.setAttribute(attr, val);
    } else {
      // 只替換純文字節點，保留子元素（如 <strong>）
      const hasChildren = el.children.length > 0;
      if (!hasChildren) {
        el.textContent = val;
      }
    }
  });

  // 更新 <html lang>
  document.documentElement.lang = _getLocale() === 'en' ? 'en' : 'zh-TW';

  // 更新 <title>
  const titleKey = _catalog['site.title'];
  if (titleKey) document.title = titleKey;

  // 更新語系切換按鈕
  _updateLangBtn();
}

function _updateLangBtn() {
  const btn    = document.getElementById('btnLangToggle');
  const locale = _getLocale();
  if (btn) {
    btn.innerHTML = `<span class="s-icon" aria-hidden="true">🌐</span><span>${LOCALE_LABELS[locale] ?? locale}</span>`;
    btn.title = locale === 'en' ? 'Switch to 中文' : 'Switch to English';
  }
}

function cycleLocale() {
  const cur  = _getLocale();
  const next = LOCALE_CYCLE[(LOCALE_CYCLE.indexOf(cur) + 1) % LOCALE_CYCLE.length];
  localStorage.setItem(LOCALE_KEY, next);
  _catalog = _loadCatalog(next);
  applyI18n();
  // 通知其他模組語系已切換
  document.dispatchEvent(new CustomEvent('localeChanged', { detail: { locale: next } }));
}

/* =============================================================
   初始化（在 DOM ready 之前盡早執行，避免主題閃白）
   ============================================================= */

// 主題：盡早套用（script 執行即套用，不用等 DOM）
(function earlyTheme() {
  const pref     = _getThemePref();
  const resolved = _resolveTheme(pref);
  document.documentElement.dataset.theme = resolved;
})();

// 語系：載入 catalog（同步，在 DOMContentLoaded 前就可用）
(function earlyLocale() {
  const locale = _getLocale();
  _catalog = _loadCatalog(locale);
})();

/* DOMContentLoaded 後：渲染按鈕 + 套用所有 data-i18n */
document.addEventListener('DOMContentLoaded', function initSettings() {
  // tg02：渲染主題切換按鈕狀態
  applyTheme(_getThemePref());

  // tg04：套用所有靜態文字翻譯
  applyI18n();

  // tg02：主題按鈕事件
  document.getElementById('btnThemeToggle')?.addEventListener('click', cycleTheme);

  // tg04：語系按鈕事件
  document.getElementById('btnLangToggle')?.addEventListener('click', cycleLocale);
});

/* =============================================================
   th01 + th02：SLA 健康狀態輪詢
   ============================================================= */

const HC_ENDPOINT     = '/api/healthcheck';
const HC_INTERVAL_MS  = 30_000;       // 30 秒
const HC_TIMEOUT_MS   = 8_000;        // 請求逾時
const HC_FAIL_THRESH  = 3;            // 連續失敗 N 次 → down

const SLA_LABELS = {
  ok:          '系統正常',
  degraded:    '效能降低',
  down:        '服務中斷',
  maintenance: '維護中',
  checking:    '連線中',
};
const SLA_LABELS_EN = {
  ok:          'Healthy',
  degraded:    'Degraded',
  down:        'Outage',
  maintenance: 'Maintenance',
  checking:    'Checking',
};

let _hcTimer       = null;
let _hcFailCount   = 0;
let _hcLastStatus  = 'checking';

function _slaLabel(status) {
  const locale = localStorage.getItem(LOCALE_KEY) ?? 'zh-TW';
  return (locale === 'en' ? SLA_LABELS_EN : SLA_LABELS)[status] ?? status;
}

/** 更新 Topbar SLA 指示器 */
function _renderSlaIndicator(status, latencyMs) {
  const ind     = document.getElementById('slaIndicator');
  const textEl  = document.getElementById('slaText');
  const latEl   = document.getElementById('slaLatency');
  if (!ind) return;

  ind.dataset.status   = status;
  ind.title            = `系統狀態：${_slaLabel(status)}` + (latencyMs != null ? `（${latencyMs} ms）` : '');
  if (textEl) textEl.textContent = _slaLabel(status);
  if (latEl)  latEl.textContent  = latencyMs != null ? `${latencyMs} ms` : '';
}

/** th03：維護模式覆層開關 */
function _showMaintenanceOverlay(data) {
  const overlay  = document.getElementById('maintenanceOverlay');
  const bodyEl   = document.getElementById('maintBody');
  const recovEl  = document.getElementById('maintRecovery');
  if (!overlay) return;

  if (data?.message && bodyEl)   bodyEl.innerHTML   = data.message;
  if (data?.estimated_recovery) {
    if (recovEl) { recovEl.textContent = `預計恢復：${data.estimated_recovery}`; recovEl.style.display = ''; }
  }
  overlay.classList.add('active');
}

function _hideMaintenanceOverlay() {
  document.getElementById('maintenanceOverlay')?.classList.remove('active');
}

/** 單次 healthcheck 請求 */
async function _pingHealthcheck() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), HC_TIMEOUT_MS);
  const t0    = Date.now();

  try {
    const res      = await fetch(HC_ENDPOINT, { cache: 'no-store', signal: ctrl.signal });
    const latency  = Date.now() - t0;
    const data     = await res.json().catch(() => ({}));
    clearTimeout(timer);

    if (data.status === 'maintenance') {
      _hcFailCount  = 0;
      _hcLastStatus = 'maintenance';
      _renderSlaIndicator('maintenance', null);
      _showMaintenanceOverlay(data);
      return;
    }

    _hideMaintenanceOverlay();
    _hcFailCount = 0;

    /* 依延遲判斷 ok / degraded */
    const status = latency > 1500 ? 'degraded' : 'ok';
    _hcLastStatus = status;
    _renderSlaIndicator(status, latency);

    /* 離開 degraded 後恢復通知 */
    if (status === 'ok' && _hcLastStatus === 'degraded') {
      if (typeof pushNotification !== 'undefined') {
        pushNotification('info', '系統效能已恢復', '健康檢查回應正常');
      }
    }

  } catch (err) {
    clearTimeout(timer);
    _hcFailCount++;

    if (_hcFailCount >= HC_FAIL_THRESH) {
      _hcLastStatus = 'down';
      _renderSlaIndicator('down', null);
      if (_hcFailCount === HC_FAIL_THRESH) {   // 只推一次告警
        if (typeof pushNotification !== 'undefined') {
          pushNotification('alert', '系統連線中斷', `健康檢查連續失敗 ${HC_FAIL_THRESH} 次，請確認網路狀態`);
        }
      }
    } else {
      _hcLastStatus = 'degraded';
      _renderSlaIndicator('degraded', null);
    }
  }
}

/** th02：啟動 30 秒輪詢 */
function startHealthPolling() {
  if (_hcTimer) return;
  _pingHealthcheck();                              // 立即首次
  _hcTimer = setInterval(_pingHealthcheck, HC_INTERVAL_MS);
}

function stopHealthPolling() {
  if (_hcTimer) { clearInterval(_hcTimer); _hcTimer = null; }
}

/* 語系切換後更新 SLA 文字 */
document.addEventListener('localeChanged', () => {
  _renderSlaIndicator(_hcLastStatus);
});

/* DOMContentLoaded 已在上方設定，這裡插入 Health polling 啟動 */
document.addEventListener('DOMContentLoaded', () => {
  startHealthPolling();
});

/* 暴露給需要查詢語系的其他模組 */
window.SRFSettings = {
  applyTheme, cycleTheme, applyI18n, cycleLocale, t: _t,
  startHealthPolling, stopHealthPolling,
  pingHealthcheck: _pingHealthcheck,
};
