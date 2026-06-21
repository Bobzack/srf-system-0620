/* =============================================================
   SRF 智慧配比管理系統 — AI_allocation_0510.js
   人機協同配比決策系統（Human-in-the-Loop）
   ============================================================= */

'use strict';

/* ─────────────────────────────────────────
   來源物料特性（可由後端 API 覆蓋更新）
   ───────────────────────────────────────── */
const SOURCE_PROPS = {
  s1: { name: '來源一', ncv: 5200, moisture: 12.0, hydrogen: 6.8, mercury: 0.050 },
  s2: { name: '來源二', ncv: 4100, moisture: 19.5, hydrogen: 5.6, mercury: 0.110 },
  s3: { name: '來源三', ncv: 3050, moisture: 28.0, hydrogen: 4.7, mercury: 0.180 }
};

/* ─────────────────────────────────────────
   t603 — 16 種原料分群定義
   mapTo: 橋接至現有 3 來源模型（Phase 2 ML API 就緒後取代）
   上下限數值以業界 SRF 典型值為預設；
   請依開發組報告「分群限制條件表」更新 min/max。
   ponytail: 4 群→3 源為近似映射，等 Phase 2 直接用 16 原料向量。
   ───────────────────────────────────────── */
const MATERIAL_GROUPS = [
  {
    id: 'waste', label: '一般廢棄物', mapTo: 's2',
    materials: [
      { id: 'w1', code: 'W1', name: '紙類廢棄物',  min: 0, max: 80,  def: 20 },
      { id: 'w2', code: 'W2', name: '廢纖維/布料', min: 0, max: 30,  def: 10 },
      { id: 'w3', code: 'W3', name: '廚餘/有機物', min: 0, max: 20,  def:  5 },
      { id: 'w4', code: 'W4', name: '其他固廢',    min: 0, max: 50,  def: 15 },
    ]
  },
  {
    id: 'plastic', label: '塑膠', mapTo: 's1',
    materials: [
      { id: 'p1', code: 'P1', name: 'PE/PP 薄膜',  min: 0, max: 60,  def: 25 },
      { id: 'p2', code: 'P2', name: 'PET 瓶罐',    min: 0, max: 40,  def: 15 },
      { id: 'p3', code: 'P3', name: 'PS/ABS 硬質', min: 0, max: 30,  def: 10 },
      { id: 'p4', code: 'P4', name: '複合軟包',    min: 0, max: 25,  def:  8 },
      { id: 'p5', code: 'P5', name: '其他雜塑',    min: 0, max: 20,  def:  5 },
    ]
  },
  {
    id: 'wood', label: '拆木', mapTo: 's3',
    materials: [
      { id: 'd1', code: 'D1', name: '建築廢木',    min: 0, max: 100, def: 30 },
      { id: 'd2', code: 'D2', name: '合板/夾板',   min: 0, max: 60,  def: 20 },
      { id: 'd3', code: 'D3', name: '家具廢木',    min: 0, max: 40,  def: 15 },
      { id: 'd4', code: 'D4', name: '木質廢料',    min: 0, max: 50,  def: 10 },
    ]
  },
  {
    id: 'tire', label: '碎輪胎', mapTo: 's1',
    materials: [
      { id: 't1', code: 'T1', name: '小客車胎',    min: 0, max: 50,  def: 15 },
      { id: 't2', code: 'T2', name: '大型車胎',    min: 0, max: 80,  def: 20 },
      { id: 't3', code: 'T3', name: '廢橡膠雜料',  min: 0, max: 30,  def: 10 },
    ]
  },
];

/* ─── 品質標準 ─── */
const STANDARDS = {
  ncv:      { min: 3500 },   // kcal/kg，下限
  moisture: { max: 25   },   // %，上限
  hydrogen: { max: 8.0  },   // %，上限
  mercury:  { max: 0.15 }    // mg/kg，上限
};

/* ─── 圖表灰階色票 ─── */
const PALETTE = {
  s1: { bg: 'rgba(30,  30,  30,  0.88)', bd: 'rgba(30,  30,  30,  1)' },
  s2: { bg: 'rgba(122, 122, 122, 0.88)', bd: 'rgba(122, 122, 122, 1)' },
  s3: { bg: 'rgba(200, 200, 200, 0.88)', bd: 'rgba(200, 200, 200, 1)' }
};

/* ─────────────────────────────────────────
   台北時間工具（Asia/Taipei, UTC+8）
   ───────────────────────────────────────── */

/** 取得台北當前 Date 物件 */
function getTaipeiNow() {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' }));
}

/**
 * 將 Date 物件格式化為 MM/DD
 * 例：2026/06/12 → '06/12'
 */
function formatMD(date) {
  return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`;
}

/* ─────────────────────────────────────────
   應用狀態
   ───────────────────────────────────────── */
let state = {
  weights:         { s1: 128, s2: 100, s3: 57 },
  materialWeights: {},   // { w1: 20, p1: 25, ... } — 16 種原料重量
  origRatios:      null,
  aiRatios:        null,
  userRatios:      null,
  origQuality:     null,
  userQuality:     null,
  scenarios:       [],   // 批次比較場景（最多 3 個）
};

let charts     = { left: null, right: null, daily: null, monthly: null };
let historyData = [];
let toastTimer  = null;

/* ─── 效能：RAF 防抖控制 ─── */
let _rafId           = null;    // requestAnimationFrame handle（滑桿防抖）

/* ─── 效能：AI 優化冷卻 ─── */
const OPTIMIZE_COOLDOWN_MS = 4000;    // 4 秒冷卻
let   _lastOptimizeAt      = 0;

/* ─── 效能：重量輸入上限（防止異常大數值拖慢計算） ─── */
const WEIGHT_MAX_T = 9999;

/* ─────────────────────────────────────────
   初始化
   ───────────────────────────────────────── */
document.addEventListener('DOMContentLoaded', () => {
  initLicenseSystem();        // t_tf01–t_tf03：License badge + 功能鎖 + 用量儀表
  initFactoryPolling();       // t_te03：進料重量輪詢
  initNotificationPanel();    // t_td01：通知面板
  initThresholdModal();       // t_td02：閾值設定 modal
  initFactorySelector();      // t_tc01–t_tc04：廠區選擇器
  initMaterialPanel();        // t601–t606：分群輸入面板
  initModelTransparency();    // t801–t804：模型透明度展示
  initSidebar();              // t1101–t1104：Sidebar 導航
  initCharts();
  setupEventListeners();
  loadHistoryFromStorage();
  renderYieldTable();
});

/* ─────────────────────────────────────────
   t601–t606 — 原料分群輸入面板
   ───────────────────────────────────────── */
const _MAT_STORE_KEY = 'srf_mat_weights';
let   _matSaveTimer  = null;
let   _matDebounce   = {};

/** t603 — 從 MATERIAL_GROUPS 預設值初始化 state.materialWeights */
function _initMaterialWeights() {
  // 嘗試從 sessionStorage 讀取上次輸入
  try {
    const saved = JSON.parse(sessionStorage.getItem(_MAT_STORE_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      state.materialWeights = saved;
      return;
    }
  } catch (_) {}
  // 使用預設值
  const w = {};
  for (const g of MATERIAL_GROUPS) {
    for (const m of g.materials) w[m.id] = m.def;
  }
  state.materialWeights = w;
}

/** t605 — 儲存至 sessionStorage（500ms debounce） */
function _saveMatWeights() {
  clearTimeout(_matSaveTimer);
  _matSaveTimer = setTimeout(() => {
    try { sessionStorage.setItem(_MAT_STORE_KEY, JSON.stringify(state.materialWeights)); } catch (_) {}
  }, 500);
}

/** t601 / t602 — 渲染 Tab 列 + 所有面板 */
function initMaterialPanel() {
  _initMaterialWeights();

  // ── Tab 列 ──
  const tabBar = document.getElementById('materialTabBar');
  const panels = document.getElementById('materialPanels');
  if (!tabBar || !panels) return;

  tabBar.innerHTML = '';
  panels.innerHTML = '';

  MATERIAL_GROUPS.forEach((group, idx) => {
    // Tab 按鈕
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mtab' + (idx === 0 ? ' active' : '');
    btn.textContent = group.label;
    btn.dataset.group = group.id;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', idx === 0 ? 'true' : 'false');
    btn.addEventListener('click', () => _switchMaterialTab(group.id));
    tabBar.appendChild(btn);

    // 面板
    const panel = document.createElement('div');
    panel.className = 'material-panel' + (idx === 0 ? ' active' : '');
    panel.id = `matPanel_${group.id}`;
    panel.setAttribute('role', 'tabpanel');

    // 原料卡片 Grid
    const grid = document.createElement('div');
    grid.className = 'material-grid';

    group.materials.forEach(mat => {
      const val = state.materialWeights[mat.id] ?? mat.def;
      const card = document.createElement('div');
      card.className = 'mat-card';
      card.id = `matCard_${mat.id}`;

      card.innerHTML = `
        <span class="mat-badge">${mat.code}</span>
        <span class="mat-name">${mat.name}</span>
        <div class="mat-input-row">
          <input type="number" class="mat-input" id="matInput_${mat.id}"
            value="${val}" min="${mat.min}" max="${mat.max}" step="0.1"
            data-mat-id="${mat.id}" data-role-readonly="viewer"
            aria-label="${mat.name} 重量（公噸）" />
          <span class="mat-unit">t</span>
        </div>
        <span class="mat-limit">上限 ${mat.max} t</span>
        <span class="mat-error-text" id="matErr_${mat.id}"></span>`;

      grid.appendChild(card);
    });

    panel.appendChild(grid);

    // 分群小計
    const sub = document.createElement('div');
    sub.className = 'group-subtotal';
    sub.id = `groupSub_${group.id}`;
    sub.innerHTML = `小計 <strong id="groupSubVal_${group.id}">—</strong> t`;
    panel.appendChild(sub);

    panels.appendChild(panel);
  });

  // t604 — 綁定輸入事件
  panels.querySelectorAll('.mat-input').forEach(input => {
    const matId = input.dataset.matId;
    const allMats = MATERIAL_GROUPS.flatMap(g => g.materials);
    const mat = allMats.find(m => m.id === matId);
    if (!mat) return;

    input.addEventListener('input', () => {
      clearTimeout(_matDebounce[matId]);
      _matDebounce[matId] = setTimeout(() => {
        _onMatInput(input, mat);
      }, 300);
    });
  });

  // 初始計算各分群小計 + 全群合計
  MATERIAL_GROUPS.forEach(g => _refreshGroupSubtotal(g.id));
  _refreshGrandTotal();
}

/** t605 — Tab 切換（只切換 class，DOM 保留，值不丟失） */
function _switchMaterialTab(groupId) {
  document.querySelectorAll('.mtab').forEach(btn => {
    const active = btn.dataset.group === groupId;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('.material-panel').forEach(panel => {
    panel.classList.toggle('active', panel.id === `matPanel_${groupId}`);
  });
}

/** t604 — 單一原料輸入後更新 state + 驗證 */
function _onMatInput(input, mat) {
  const val  = parseFloat(input.value);
  const card = document.getElementById(`matCard_${mat.id}`);
  const errEl = document.getElementById(`matErr_${mat.id}`);

  let errMsg = '';
  if (isNaN(val) || val < mat.min) errMsg = `不得低於 ${mat.min} t`;
  else if (val > mat.max)          errMsg = `超出上限 ${mat.max} t`;

  if (errMsg) {
    card?.classList.add('has-error');
    if (errEl) errEl.textContent = errMsg;
    // 值超出不更新 state（保留上一個合法值）
  } else {
    card?.classList.remove('has-error');
    if (errEl) errEl.textContent = '';
    state.materialWeights[mat.id] = isNaN(val) ? 0 : val;
    _saveMatWeights();
  }

  // 所在分群的 mapTo group
  const group = MATERIAL_GROUPS.find(g => g.materials.some(m => m.id === mat.id));
  if (group) _refreshGroupSubtotal(group.id);
  _refreshGrandTotal();
}

/** 更新分群小計顯示 */
function _refreshGroupSubtotal(groupId) {
  const group = MATERIAL_GROUPS.find(g => g.id === groupId);
  if (!group) return;
  const total = group.materials.reduce((s, m) => s + (state.materialWeights[m.id] ?? 0), 0);
  const el = document.getElementById(`groupSubVal_${groupId}`);
  if (el) el.textContent = total.toFixed(1);
}

/** 更新全群合計 + 顯示/隱藏 error banner */
function _refreshGrandTotal() {
  const total = MATERIAL_GROUPS
    .flatMap(g => g.materials)
    .reduce((s, m) => s + (state.materialWeights[m.id] ?? 0), 0);
  const el = document.getElementById('grandTotalValue');
  if (el) el.textContent = total.toFixed(1);

  // 驗證 error banner
  const hasErr = document.querySelectorAll('.mat-card.has-error').length > 0;
  document.getElementById('materialErrorBanner')?.classList.toggle('visible', hasErr);
}

/** t606 — 聚合 16 原料 → {s1, s2, s3} 送入現有模型 */
function _aggregateMaterials() {
  const result = { s1: 0, s2: 0, s3: 0 };
  for (const g of MATERIAL_GROUPS) {
    for (const m of g.materials) {
      result[g.mapTo] = (result[g.mapTo] || 0) + (state.materialWeights[m.id] ?? 0);
    }
  }
  return result;
}

/* ─────────────────────────────────────────
   事件綁定
   ───────────────────────────────────────── */
function setupEventListeners() {
  // 執行 AI 優化
  document.getElementById('btnOptimize')?.addEventListener('click', runOptimize);

  // swc-adj 快捷按鈕（舊版 S1/S2/S3 殘留，如有的話保留相容）
  document.querySelectorAll('.swc-adj').forEach(btn => {
    btn.addEventListener('click', e => {
      e.preventDefault();
      const input = document.getElementById(btn.dataset.target);
      if (!input) return;
      const delta  = parseFloat(btn.dataset.delta);
      const newVal = Math.max(0.1, (parseFloat(input.value) || 0) + delta);
      input.value  = Math.round(newVal * 10) / 10;
    });
  });

  // 歷史紀錄 Modal
  document.getElementById('btnOpenHistory')?.addEventListener('click', () => {
    renderHistoryTable();
    document.getElementById('historyModal')?.classList.remove('hidden');
  });
  document.getElementById('btnCloseHistory')?.addEventListener('click', () => {
    document.getElementById('historyModal')?.classList.add('hidden');
  });
  document.getElementById('historyModal')?.addEventListener('click', e => {
    if (e.target.id === 'historyModal') {
      document.getElementById('historyModal').classList.add('hidden');
    }
  });

  // 確認儲存
  document.getElementById('btnConfirm')?.addEventListener('click', saveConfiguration);

  // 加入場景比較（t901）
  document.getElementById('btnAddScenario')?.addEventListener('click', addCurrentScenario);

  // 匯出 PDF / Excel（t1002 / t1003）
  document.getElementById('btnExportPdf')        ?.addEventListener('click', exportPdfReport);
  document.getElementById('btnExportExcel')      ?.addEventListener('click', exportExcel);
  document.getElementById('btnExportHistExcel')  ?.addEventListener('click', exportHistoryExcel);

  // 歷史篩選查詢
  document.getElementById('btnHistSearch')?.addEventListener('click', renderHistoryTable);

  // 熱圖 + Top-N 事件（t704, t703）
  _setupHeatmapEvents();
}

/* ─────────────────────────────────────────
   圖表初始化
   ───────────────────────────────────────── */
function initCharts() {
  initChartLeft();
  initChartRight();
  initChartDaily();
  initChartMonthly();
}

/** 製作甜甜圈圖設定 */
function makeDonutConfig(data, labels) {
  return {
    type: 'doughnut',
    data: {
      labels,
      datasets: [{
        data,
        backgroundColor: [PALETTE.s1.bg, PALETTE.s2.bg, PALETTE.s3.bg],
        borderColor:      [PALETTE.s1.bd, PALETTE.s2.bd, PALETTE.s3.bd],
        borderWidth: 1.5,
        hoverOffset: 5
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'bottom',
          labels: {
            font: { family: 'Inter, Noto Sans TC, sans-serif', size: 12, weight: '500' },
            color: '#2C2C2C',
            padding: 16,
            usePointStyle: true,
            pointStyleWidth: 10
          }
        },
        datalabels: {
          color: ctx => ctx.dataIndex === 2 ? '#2C2C2C' : '#FFFFFF',
          font: { family: 'Inter, sans-serif', size: 12, weight: '700' },
          formatter: val => (val > 2 ? val.toFixed(1) + '%' : '')
        },
        tooltip: {
          callbacks: {
            label: ctx => ` ${ctx.label}: ${ctx.parsed.toFixed(1)}%`
          }
        }
      },
      cutout: '60%',
      animation: { duration: 450 }
    },
    plugins: [ChartDataLabels]
  };
}

function initChartLeft() {
  const ctx = document.getElementById('chartLeft');
  if (!ctx) return;
  charts.left = new Chart(ctx, makeDonutConfig([44.1, 34.5, 19.7], ['S1 來源一', 'S2 來源二', 'S3 來源三']));
}

function initChartRight() {
  const ctx = document.getElementById('chartRight');
  if (!ctx) return;
  charts.right = new Chart(ctx, makeDonutConfig([33, 33, 34], ['S1 來源一', 'S2 來源二', 'S3 來源三']));
}

function initChartDaily() {
  const ctx = document.getElementById('chartDaily');
  if (!ctx) return;
  const hours = Array.from({ length: 12 }, (_, i) => `${String(i * 2).padStart(2, '0')}:00`);
  const data  = [8.2, 9.1, 10.5, 11.3, 10.8, 9.7, 10.1, 11.0, 10.4, 9.8, 8.9, 8.6];

  charts.daily = window._chartDailyInstance = new Chart(ctx, {
    type: 'line',
    data: {
      labels: hours,
      datasets: [{
        label: '出貨量 (t)',
        data,
        borderColor: '#2C2C2C',
        backgroundColor: 'rgba(44, 44, 44, 0.06)',
        borderWidth: 1.5,
        pointRadius: 3,
        pointBackgroundColor: '#2C2C2C',
        tension: 0.35,
        fill: true
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        datalabels: { display: false }
      },
      scales: {
        x: {
          grid: { color: 'rgba(0,0,0,0.04)' },
          ticks: { font: { size: 10 }, color: '#969696', maxRotation: 0 }
        },
        y: {
          grid: { color: 'rgba(0,0,0,0.04)' },
          ticks: { font: { size: 10 }, color: '#969696' }
        }
      }
    },
    plugins: [ChartDataLabels]
  });
}

function initChartMonthly() {
  const ctx = document.getElementById('chartMonthly');
  if (!ctx) return;
  const today = getTaipeiNow();
  const days  = Array.from({ length: 10 }, (_, i) => {
    const d = new Date(today);
    d.setDate(today.getDate() - (9 - i)); // 9 天前 → 今日
    return formatMD(d);
  });
  const data = [142, 138.5, 155, 149.2, 161, 133, 128, 145, 152, 139];

  charts.monthly = window._chartMonthlyInstance = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: days,
      datasets: [{
        label: '出貨量 (t)',
        data,
        backgroundColor: 'rgba(44, 44, 44, 0.78)',
        borderColor: 'rgba(44, 44, 44, 0.92)',
        borderWidth: 1,
        borderRadius: 3,
        borderSkipped: false
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        datalabels: { display: false }
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { font: { size: 10 }, color: '#969696' }
        },
        y: {
          grid: { color: 'rgba(0,0,0,0.04)' },
          ticks: { font: { size: 10 }, color: '#969696' }
        }
      }
    },
    plugins: [ChartDataLabels]
  });
}

/* ─────────────────────────────────────────
   AI 優化主流程
   ───────────────────────────────────────── */
function runOptimize() {
  /* 冷卻保護：防止短時間內重複觸發 */
  const now = Date.now();
  if (now - _lastOptimizeAt < OPTIMIZE_COOLDOWN_MS) {
    const remaining = Math.ceil((OPTIMIZE_COOLDOWN_MS - (now - _lastOptimizeAt)) / 1000);
    showToast(`請等待 ${remaining} 秒後再次執行`);
    return;
  }

  /* t606 — 從分群面板聚合原料重量（取代舊版 s1/s2/s3 DOM 讀取）*/
  if (document.querySelectorAll('.mat-card.has-error').length > 0) {
    showToast('部分原料輸入值超出限制，請先修正後再執行優化');
    return;
  }

  const agg  = _aggregateMaterials();
  const s1w  = agg.s1;
  const s2w  = agg.s2;
  const s3w  = agg.s3;
  const total = s1w + s2w + s3w;

  if (total <= 0) { showToast('請輸入有效的重量數據'); return; }

  _lastOptimizeAt = now;

  state.weights = { s1: s1w, s2: s2w, s3: s3w };

  // 顯示 spinner
  const spinner     = document.getElementById('spinner');
  const btnOptimize = document.getElementById('btnOptimize');
  spinner?.classList.remove('hidden');
  if (btnOptimize) btnOptimize.disabled = true;

  // 模擬 AI 計算延遲（實際部署時替換為 API 呼叫）
  setTimeout(() => {
    // 計算原始比例
    state.origRatios = {
      s1: (s1w / total) * 100,
      s2: (s2w / total) * 100,
      s3: (s3w / total) * 100
    };

    // AI 優化比例
    state.aiRatios  = computeAiRatios(s1w, s2w, s3w);
    state.userRatios = { ...state.aiRatios };

    // 計算品質
    state.origQuality = calcQuality(state.origRatios.s1, state.origRatios.s2, state.origRatios.s3);
    state.userQuality = calcQuality(state.userRatios.s1, state.userRatios.s2, state.userRatios.s3);

    // 更新 UI
    updateChartLeft(state.origRatios);
    updateOrigTable(state.origQuality);
    updateChartRight(state.userRatios);
    updateAiTable(state.userQuality);
    updateSrfBoxes(state.origQuality, state.userQuality);
    updateDeltas(state.origQuality, state.userQuality);

    // 生成微調控制列
    renderTuningPanel(state.aiRatios);

    // 顯示效益分析區
    const explainSection = document.getElementById('section-ai-explain');
    if (explainSection) explainSection.style.display = '';
    updateAiExplanationText(state.origRatios, state.aiRatios, state.origQuality, state.userQuality);
    _updateCO2Display(state.origQuality, state.userQuality);

    // 收起 spinner
    spinner?.classList.add('hidden');
    if (btnOptimize) btnOptimize.disabled = false;

    showToast('✓ AI 優化分析完成，請確認或微調配比後儲存');
    document.getElementById('section-result')?.scrollIntoView({ behavior: 'smooth', block: 'start' });

    // t702 / t703：渲染熱圖 + Top-5 橫條圖
    renderHeatmap();
    renderTopMatChart(_topMatN);

    // t901：啟用「加入場景比較」按鈕
    const btnAdd = document.getElementById('btnAddScenario');
    if (btnAdd && state.scenarios.length < MAX_SCENARIOS) btnAdd.disabled = false;

    // t1002：顯示匯出按鈕列
    const exportActions = document.getElementById('exportActions');
    if (exportActions) exportActions.style.display = '';

    // t_tc04：依廠區品質標準評估並顯示徽章
    _applyQualityBadges(state.userQuality ?? state.origQuality);

    // t_td03：品質超標自動告警
    checkQualityAlerts(state.userQuality ?? state.origQuality);

    // tf03：計算本月用量
    incrementUsage();
  }, 900);
}

/* ─────────────────────────────────────────
   AI 優化演算法（啟發式：最大化 NCV）
   ───────────────────────────────────────── */
function computeAiRatios(s1w, s2w, s3w) {
  const total = s1w + s2w + s3w;
  let r1 = (s1w / total) * 100;
  let r2 = (s2w / total) * 100;
  let r3 = (s3w / total) * 100;

  // 策略：將 S3 的部分比例移轉至 S1（優先使用高熱值來源）
  // 上限：不超過 S3 現有比例的 25%，且 S1 最多達 65%
  const headroom = Math.max(0, 65 - r1);
  const shift    = Math.min(r3 * 0.25, headroom, 12);

  r1 += shift;
  r3 -= shift;

  // 正規化至 100%
  const sum = r1 + r2 + r3;
  r1 = (r1 / sum) * 100;
  r2 = (r2 / sum) * 100;
  r3 = (r3 / sum) * 100;

  // 四捨五入至 0.1，確保總和 = 100
  const rs1 = Math.round(r1 * 10) / 10;
  const rs2 = Math.round(r2 * 10) / 10;
  const rs3 = Math.round((100 - rs1 - rs2) * 10) / 10;

  return { s1: rs1, s2: rs2, s3: rs3 };
}

/* ─────────────────────────────────────────
   品質計算（加權平均）
   ───────────────────────────────────────── */
function calcQuality(r1, r2, r3) {
  const total = r1 + r2 + r3;
  if (total <= 0) return { ncv: 0, moisture: 0, hydrogen: 0, mercury: 0 };
  const f1 = r1 / total, f2 = r2 / total, f3 = r3 / total;
  return {
    ncv:      round(SOURCE_PROPS.s1.ncv      * f1 + SOURCE_PROPS.s2.ncv      * f2 + SOURCE_PROPS.s3.ncv      * f3, 0),
    moisture: round(SOURCE_PROPS.s1.moisture * f1 + SOURCE_PROPS.s2.moisture * f2 + SOURCE_PROPS.s3.moisture * f3, 2),
    hydrogen: round(SOURCE_PROPS.s1.hydrogen * f1 + SOURCE_PROPS.s2.hydrogen * f2 + SOURCE_PROPS.s3.hydrogen * f3, 2),
    mercury:  round(SOURCE_PROPS.s1.mercury  * f1 + SOURCE_PROPS.s2.mercury  * f2 + SOURCE_PROPS.s3.mercury  * f3, 4)
  };
}

function round(val, decimals) {
  return Math.round(val * Math.pow(10, decimals)) / Math.pow(10, decimals);
}

/* ─────────────────────────────────────────
   圖表更新
   ───────────────────────────────────────── */
function updateChartLeft(ratios) {
  if (!charts.left) return;
  charts.left.data.datasets[0].data = [ratios.s1, ratios.s2, ratios.s3];
  charts.left.update();
}

function updateChartRight(ratios) {
  if (!charts.right) return;
  charts.right.data.datasets[0].data = [ratios.s1, ratios.s2, ratios.s3];
  charts.right.update('active');
}

/* ─────────────────────────────────────────
   品質指標工具函式
   ───────────────────────────────────────── */
function qualityBadgeClass(key, value) {
  if (key === 'ncv')      return value >= STANDARDS.ncv.min      ? 'good' : 'bad';
  if (key === 'moisture') return value <= STANDARDS.moisture.max ? 'good' : 'warn';
  if (key === 'hydrogen') return value <= STANDARDS.hydrogen.max ? 'good' : 'warn';
  if (key === 'mercury')  return value <= STANDARDS.mercury.max  ? 'good' : 'bad';
  return 'good';
}

function badgeText(cls) {
  return cls === 'good' ? '達標' : cls === 'warn' ? '偏高' : '超標';
}

/* ─────────────────────────────────────────
   更新原始配料表格
   ───────────────────────────────────────── */
function updateOrigTable(q) {
  setCell('origHeat',     q.ncv,      0);
  setCell('origMoisture', q.moisture, 1);
  setCell('origHydrogen', q.hydrogen, 1);
  setCell('origMercury',  q.mercury,  3);
  refreshBadges('origTable', q);
}

/* ─────────────────────────────────────────
   更新 AI 調整配料表格
   ───────────────────────────────────────── */
function updateAiTable(q) {
  setCell('aiHeat',     q.ncv,      0);
  setCell('aiMoisture', q.moisture, 1);
  setCell('aiHydrogen', q.hydrogen, 1);
  setCell('aiMercury',  q.mercury,  3);
  refreshBadges('aiTable', q);
}

function setCell(id, val, decimals) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = decimals === 0
    ? Math.round(val).toLocaleString('zh-TW')
    : val.toFixed(decimals);
}

function refreshBadges(tableId, q) {
  const table = document.getElementById(tableId);
  if (!table) return;
  const keys = ['ncv', 'moisture', 'hydrogen', 'mercury'];
  table.querySelectorAll('tbody tr').forEach((row, i) => {
    const badge = row.querySelector('.badge');
    if (badge) {
      const cls = qualityBadgeClass(keys[i], q[keys[i]]);
      badge.className = `badge ${cls}`;
      badge.textContent = badgeText(cls);
    }
  });
}

/* ─────────────────────────────────────────
   更新 SRF 熱值顯示框
   ───────────────────────────────────────── */
function updateSrfBoxes(origQ, userQ) {
  const srfLeft  = document.getElementById('srfLeft');
  const srfRight = document.getElementById('srfRight');
  if (srfLeft)  srfLeft.textContent  = Math.round(origQ.ncv).toLocaleString('zh-TW');
  if (srfRight) srfRight.textContent = Math.round(userQ.ncv).toLocaleString('zh-TW');
}

/* ─────────────────────────────────────────
   更新效益差異指示器
   ───────────────────────────────────────── */
function updateDeltas(origQ, userQ) {
  setDelta('deltaNcv',      userQ.ncv      - origQ.ncv,      0, false);
  setDelta('deltaMoisture', userQ.moisture - origQ.moisture, 1, true);  // 水分降低為好
  setDelta('deltaHydrogen', userQ.hydrogen - origQ.hydrogen, 1, true);
  setDelta('deltaMercury',  userQ.mercury  - origQ.mercury,  3, true);  // 汞降低為好
}

function setDelta(id, delta, dec, invertPositive) {
  const el = document.getElementById(id);
  if (!el) return;
  const sign = delta >= 0 ? '+' : '';
  el.textContent = sign + delta.toFixed(dec);
  el.className   = 'delta-value';
  if (Math.abs(delta) < Math.pow(10, -dec) * 0.5) return; // ~0
  const isGood = invertPositive ? delta < 0 : delta > 0;
  el.classList.add(isGood ? 'positive' : 'negative');
}

/* ─────────────────────────────────────────
   更新 AI 說明文字
   ───────────────────────────────────────── */
function updateAiExplanationText(origR, aiR, origQ, userQ) {
  const el = document.getElementById('aiExplanationText');
  if (!el) return;
  const ncvGain   = userQ.ncv - origQ.ncv;
  const moistDrop = origQ.moisture - userQ.moisture;
  el.textContent =
    `AI 優化系統通過提高高熱值來源一（S1）的使用比例` +
    `（${origR.s1.toFixed(1)}% → ${aiR.s1.toFixed(1)}%），` +
    `並適度降低低熱值來源三（S3）的比例` +
    `（${origR.s3.toFixed(1)}% → ${aiR.s3.toFixed(1)}%），` +
    `預計可將 SRF 熱值提升 ${ncvGain.toFixed(0)} kcal/kg，` +
    `水分降低 ${Math.abs(moistDrop).toFixed(1)}%。` +
    `請在下方配比微調控制列確認或修改此方案，滿意後點擊「確認並儲存本日方案」。`;
}

/* ─────────────────────────────────────────
   動態生成配比微調控制列
   ───────────────────────────────────────── */
function renderTuningPanel(ratios) {
  const panel = document.getElementById('tuning-panel');
  if (!panel) return;

  panel.classList.remove('hidden');
  panel.innerHTML = `
    <div class="tuning-card">
      <div class="tuning-header">
        配比微調控制列
        <span class="ai-badge" style="background:var(--gray-9);font-size:9px;letter-spacing:0.05em">手動調整</span>
      </div>
      <div class="tuning-rows">
        ${makeTuningRow('s1', 'S1', SOURCE_PROPS.s1.name, ratios.s1)}
        ${makeTuningRow('s2', 'S2', SOURCE_PROPS.s2.name, ratios.s2)}
        ${makeTuningRow('s3', 'S3', SOURCE_PROPS.s3.name, ratios.s3)}
      </div>
      <div class="sum-warning" id="sumWarning">
        當前配比總和為 <strong id="sumValue">100.0</strong>%，請調整至 100%
      </div>
    </div>
  `;

  // 綁定雙向連動事件
  ['s1', 's2', 's3'].forEach(src => {
    const slider   = document.getElementById(`slider-${src}`);
    const numInput = document.getElementById(`pct-${src}`);

    slider?.addEventListener('input', () => {
      const val = parseFloat(slider.value);
      if (numInput) numInput.value = val.toFixed(1);
      onRatioChange(src, val);
    });

    numInput?.addEventListener('input', () => {
      let val = parseFloat(numInput.value);
      if (isNaN(val)) val = 0;
      val = Math.max(0, Math.min(100, val));
      if (slider) slider.value = val;
      onRatioChange(src, val);
    });
  });

  validateSum();
}

function makeTuningRow(src, srcLabel, subLabel, pct) {
  const v = (Math.round(pct * 10) / 10).toFixed(1);
  return `
    <div class="tuning-row">
      <div class="tuning-row-label">
        <span>${srcLabel}</span>
        <span class="tuning-row-sublabel">${subLabel}</span>
      </div>
      <input type="range" class="tuning-slider" id="slider-${src}"
        min="0" max="100" step="0.1" value="${v}" />
      <input type="number" class="tuning-number" id="pct-${src}"
        min="0" max="100" step="0.1" value="${v}" />
      <span class="tuning-pct-sym">%</span>
    </div>
  `;
}

/* ─────────────────────────────────────────
   配比變更響應（Reactive Binding）
   ───────────────────────────────────────── */
function onRatioChange(changedSrc, value) {
  state.userRatios[changedSrc] = value;

  /* 總和驗證需即時反映（影響按鈕啟用狀態） */
  validateSum();

  /* 重量計算與圖表重繪使用 RAF 合批，避免滑桿快速拖動時每幀多次重繪 */
  if (_rafId) cancelAnimationFrame(_rafId);
  _rafId = requestAnimationFrame(() => {
    _rafId = null;

    state.userQuality = calcQuality(
      state.userRatios.s1,
      state.userRatios.s2,
      state.userRatios.s3
    );

    updateChartRight(state.userRatios);
    updateAiTable(state.userQuality);

    const srfRight = document.getElementById('srfRight');
    if (srfRight) srfRight.textContent = Math.round(state.userQuality.ncv).toLocaleString('zh-TW');

    if (state.origQuality) {
      updateDeltas(state.origQuality, state.userQuality);
      _updateCO2Display(state.origQuality, state.userQuality);
    }
  });
}

/* ─────────────────────────────────────────
   配比總和驗證
   ───────────────────────────────────────── */
function validateSum() {
  if (!state.userRatios) return;
  const sum     = state.userRatios.s1 + state.userRatios.s2 + state.userRatios.s3;
  const rounded = Math.round(sum * 10) / 10;
  const isValid = Math.abs(rounded - 100) < 0.06; // 容許 ±0.05% 的浮點誤差

  const sumWarning = document.getElementById('sumWarning');
  const sumValue   = document.getElementById('sumValue');
  const btnConfirm = document.getElementById('btnConfirm');

  if (sumValue)   sumValue.textContent = rounded.toFixed(1);
  if (sumWarning) sumWarning.classList.toggle('visible', !isValid);
  if (btnConfirm) btnConfirm.disabled = !isValid;
}

/* ─────────────────────────────────────────
   確認儲存本日方案
   ───────────────────────────────────────── */
function saveConfiguration() {
  if (!state.origRatios || !state.userRatios || !state.userQuality) {
    showToast('請先執行 AI 優化'); return;
  }

  const now     = new Date();
  const dateStr = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}/${String(now.getDate()).padStart(2, '0')}`;

  // 組裝 JSON 設定檔
  const record = {
    date:                dateStr,
    timestamp:           now.toISOString(),
    weights:             { ...state.weights },
    origRatios:          { ...state.origRatios },
    aiRatios:            { ...state.aiRatios },
    finalRatios:         { ...state.userRatios },
    origQuality:         { ...state.origQuality },
    finalQuality:        { ...state.userQuality },
    ncvImprovement:      state.userQuality.ncv      - state.origQuality.ncv,
    moistureImprovement: state.origQuality.moisture - state.userQuality.moisture,
    explanation:         document.getElementById('aiExplanationText')?.textContent || ''
  };

  // 寫入本地暫存
  historyData.unshift(record);
  saveHistoryToStorage();

  // 非同步傳送後端（靜默失敗）
  sendToBackend(record);

  showToast(`✓ 本日方案已儲存（${dateStr}）`);

  const btnConfirm = document.getElementById('btnConfirm');
  if (btnConfirm) {
    const original = btnConfirm.textContent;
    btnConfirm.textContent = '✅ 已儲存';
    setTimeout(() => { if (btnConfirm) btnConfirm.textContent = original; }, 3000);
  }
}

async function sendToBackend(record) {
  try {
    const token = window.SRFAuth?.getToken?.() ?? null;
    // t_tc03：API 請求帶入 factory_id
    const headers = { 'Content-Type': 'application/json', ..._factoryHeaders() };
    if (token) headers['Authorization'] = 'Bearer ' + token;

    const res = await fetch('/api/save-config', {
      method:  'POST',
      headers,
      body:    JSON.stringify(record),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (err) {
    console.warn('[SRF] Backend save skipped:', err.message);
  }
}

/* ─────────────────────────────────────────
   歷史紀錄（LocalStorage）
   ───────────────────────────────────────── */
function saveHistoryToStorage() {
  try { localStorage.setItem('srf_history', JSON.stringify(historyData.slice(0, 90))); }
  catch (e) { /* Storage full */ }
}

function loadHistoryFromStorage() {
  try {
    const raw = localStorage.getItem('srf_history');
    if (!raw) { historyData = []; return; }

    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) { historyData = []; return; }

    /* 過濾結構不完整的舊紀錄，避免渲染時出錯 */
    historyData = parsed.filter(r =>
      r &&
      typeof r.date        === 'string' &&
      typeof r.timestamp   === 'string' &&
      r.finalRatios        && typeof r.finalRatios.s1   === 'number' &&
      r.origQuality        && typeof r.origQuality.ncv  === 'number' &&
      r.finalQuality       && typeof r.finalQuality.ncv === 'number'
    );
  } catch (e) {
    historyData = [];
    try { localStorage.removeItem('srf_history'); } catch (_) {}
  }
}

/* ─────────────────────────────────────────
   SRF 生產良率摘要表（近 7 日，以台北時間動態計算日期）
   * 資料目前為示意值，正式上線後替換為後端 API
   ─────────────────────────────────────────  */
function renderYieldTable() {
  const tbody = document.getElementById('yieldTbody');
  if (!tbody) return;

  const today = getTaipeiNow();

  /* 示意資料：索引 0 = 6 天前，索引 5 = 昨日 */
  const MOCK = [
    { input: 142.0, output: 134.8, yieldPct: 94.9, trendDelta: +1.2, status: 'pass' },
    { input: 138.5, output: 130.1, yieldPct: 93.9, trendDelta: -1.0, status: 'pass' },
    { input: 155.0, output: 143.3, yieldPct: 92.5, trendDelta: -1.4, status: 'warn' },
    { input: 149.2, output: 139.5, yieldPct: 93.5, trendDelta: +1.0, status: 'pass' },
    { input: 161.0, output: 152.8, yieldPct: 94.9, trendDelta: +1.4, status: 'pass' },
    { input: 133.0, output: 121.0, yieldPct: 91.0, trendDelta: -3.9, status: 'warn' }
  ];

  const STATUS_LABEL = { pass: '合格', warn: '觀察', fail: '不合格' };

  /* 依良率決定 CSS class */
  const yieldCls = pct => pct >= 94.5 ? 'top' : pct >= 93.0 ? 'high' : 'mid';

  let rows = '';
  let sumInput = 0;
  let sumYield = 0;

  MOCK.forEach((row, i) => {
    const d = new Date(today);
    d.setDate(today.getDate() - (MOCK.length - i)); // 6天前 → 昨日
    const sign    = row.trendDelta >= 0 ? '▲' : '▼';
    const dirCls  = row.trendDelta >= 0 ? 'up' : 'down';
    const pctCls  = yieldCls(row.yieldPct);
    sumInput += row.input;
    sumYield += row.yieldPct;

    rows += `<tr>
      <td>${formatMD(d)}</td>
      <td>${row.input.toFixed(1)}</td>
      <td>${row.output.toFixed(1)}</td>
      <td class="yield-pct ${pctCls}">${row.yieldPct.toFixed(1)}%</td>
      <td class="yield-trend ${dirCls}">${sign} ${Math.abs(row.trendDelta).toFixed(1)}%</td>
      <td><span class="yield-status ${row.status}">${STATUS_LABEL[row.status]}</span></td>
    </tr>`;
  });

  /* 今日列（進行中） */
  rows += `<tr class="yield-today">
    <td>${formatMD(today)} <span class="today-tag">今日</span></td>
    <td>128.0</td><td>—</td>
    <td class="yield-pct">—</td>
    <td class="yield-trend">—</td>
    <td><span class="yield-status ing">進行中</span></td>
  </tr>`;

  tbody.innerHTML = rows;

  /* 更新 tfoot 平均值 */
  const avgInput = sumInput / MOCK.length;
  const avgYield = sumYield / MOCK.length;
  const elAvgInput = document.getElementById('yieldAvgInput');
  const elAvgRate  = document.getElementById('yieldAvgRate');
  if (elAvgInput) elAvgInput.textContent = avgInput.toFixed(1);
  if (elAvgRate)  elAvgRate.innerHTML    = `<strong>${avgYield.toFixed(1)}%</strong>`;
}

/* =============================================================
   t_tf01–t_tf03 — License 管理與功能灰階
   ============================================================= */

/* ── tf01：License 等級定義 ── */
const LICENSE_LEVELS = {
  basic:      { name: 'Basic',      rank: 1, quota: 100,      color: 'basic'      },
  pro:        { name: 'Pro',        rank: 2, quota: 1000,     color: 'pro'        },
  enterprise: { name: 'Enterprise', rank: 3, quota: Infinity, color: 'enterprise' },
};

/* ── tf02：功能閘道定義（minLicense = 最低要求等級）── */
const FEATURE_GATES = [
  { id: 'batch-compare', minLicense: 'pro',        sectionId: 'section-compare', sbItemId: 'sbCompare',
    lockTitle: '批次場景比較需要 Pro 方案', lockBody: '升級至 Pro 可同時比較最多 3 個配方方案' },
  { id: 'model-info',    minLicense: 'pro',        sectionId: 'section-model',   sbItemId: 'sbModel',
    lockTitle: '模型透明度需要 Pro 方案',   lockBody: '升級至 Pro 可查看 RF / Ridge 模型詳細資訊' },
  { id: 'pdf-export',    minLicense: 'pro',        btnId: 'btnExportPdf',
    lockTitle: 'PDF 匯出需要 Pro 方案',    lockBody: '' },
  { id: 'multi-factory', minLicense: 'enterprise', btnId: 'factoryBtn',
    lockTitle: '多廠區切換需要 Enterprise', lockBody: '' },
  { id: 'alert-thresh',  minLicense: 'enterprise', btnId: 'notifOpenThresh',
    lockTitle: '閾值設定需要 Enterprise',  lockBody: '' },
];

/* ── 取得目前 License（從 JWT session）── */
function getCurrentLicense() {
  try {
    const s = typeof SRFAuth !== 'undefined' ? SRFAuth.getSession() : null;
    return s?.license ?? 'basic';
  } catch { return 'basic'; }
}

function _licenseRank(key) {
  return LICENSE_LEVELS[key]?.rank ?? 0;
}

function hasLicense(minLicense) {
  return _licenseRank(getCurrentLicense()) >= _licenseRank(minLicense);
}

/* ─────────────────────────────────────────
   tf01：Topbar License Badge
   ───────────────────────────────────────── */
function renderLicenseBadge() {
  const key   = getCurrentLicense();
  const def   = LICENSE_LEVELS[key] ?? LICENSE_LEVELS.basic;
  const badge = document.getElementById('licenseBadge');
  if (!badge) return;
  badge.textContent  = def.name;
  badge.className    = `license-badge ${def.color}`;
  badge.style.display = '';
  badge.title        = `目前方案：${def.name}`;
}

/* ─────────────────────────────────────────
   tf02：功能灰階鎖定
   ───────────────────────────────────────── */
function _makeLockOverlay(gate) {
  const div = document.createElement('div');
  div.className = 'feature-lock-overlay';
  div.innerHTML = `
    <div class="feature-lock-box">
      <div class="feature-lock-icon">&#128274;</div>
      <div class="feature-lock-title">${gate.lockTitle}</div>
      ${gate.lockBody ? `<div class="feature-lock-body">${gate.lockBody}</div>` : ''}
      <span class="feature-lock-badge">需要 ${LICENSE_LEVELS[gate.minLicense]?.name ?? gate.minLicense}</span>
    </div>`;
  return div;
}

function applyLicenseGating() {
  const licKey = getCurrentLicense();

  FEATURE_GATES.forEach(gate => {
    const allowed = hasLicense(gate.minLicense);

    /* section 覆層 */
    if (gate.sectionId) {
      const section = document.getElementById(gate.sectionId);
      if (section) {
        // 移除舊覆層
        section.querySelector('.feature-lock-overlay')?.remove();
        if (!allowed) {
          section.classList.add('feature-gate-wrap');
          section.appendChild(_makeLockOverlay(gate));
        } else {
          section.classList.remove('feature-gate-wrap');
        }
      }
    }

    /* sidebar 項目鎖定 */
    if (gate.sbItemId) {
      document.getElementById(gate.sbItemId)?.classList.toggle('locked', !allowed);
    }

    /* 按鈕停用 */
    if (gate.btnId) {
      const btn = document.getElementById(gate.btnId);
      if (btn) {
        btn.disabled = !allowed;
        if (!allowed) btn.title = gate.lockTitle;
      }
    }
  });
}

/* ─────────────────────────────────────────
   tf03：用量儀表
   ───────────────────────────────────────── */
const USAGE_KEY_PFX = 'srf_usage_';

function _usageKey() {
  const fid = sessionStorage.getItem(FACTORY_KEY) ?? 'FAC-001';
  const ym  = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' }).slice(0, 7); // YYYY-MM
  return `${USAGE_KEY_PFX}${fid}_${ym}`;
}

function getMonthlyUsage() {
  try { return parseInt(localStorage.getItem(_usageKey()) ?? '0'); } catch { return 0; }
}

function incrementUsage() {
  try {
    const key = _usageKey();
    const cur = parseInt(localStorage.getItem(key) ?? '0');
    localStorage.setItem(key, String(cur + 1));
    renderUsageMeter();
  } catch { /* noop */ }
}

function renderUsageMeter() {
  const meter   = document.getElementById('usageMeter');
  if (!meter) return;

  const key     = getCurrentLicense();
  const def     = LICENSE_LEVELS[key] ?? LICENSE_LEVELS.basic;
  const usage   = getMonthlyUsage();
  const quota   = def.quota;
  const isUnlim = quota === Infinity;

  document.getElementById('usagePlanName').textContent = `${def.name} 方案`;

  const barWrap = document.getElementById('usageBarWrap');
  const bar     = document.getElementById('usageBar');
  const countEl = document.getElementById('usageCount');
  const labelEl = document.getElementById('usageLabel');

  if (isUnlim) {
    if (countEl) countEl.textContent = `${usage.toLocaleString()} 次`;
    if (labelEl) { labelEl.className = 'usage-unlimited'; labelEl.textContent = '無限制配額'; }
    if (barWrap) barWrap.style.display = 'none';
  } else {
    const pct = Math.min(usage / quota * 100, 100);
    if (countEl) countEl.textContent = `${usage.toLocaleString()} / ${quota.toLocaleString()}`;
    if (labelEl) { labelEl.className = 'usage-label'; labelEl.textContent = '本月 AI 優化用量'; }
    if (barWrap) barWrap.style.display = '';
    if (bar) {
      bar.style.width = `${pct.toFixed(1)}%`;
      bar.className   = `usage-bar${pct >= 100 ? ' limit' : pct >= 80 ? ' high' : ''}`;
    }
    // 接近限制時推告警
    if (pct >= 100 && usage === quota + 1) {
      pushNotification('alert', '用量已達上限', `本月 AI 優化次數已達 ${quota} 次上限，請聯絡管理員升級方案`);
    } else if (pct >= 80 && usage === Math.ceil(quota * 0.8)) {
      pushNotification('warn', '用量即將達限', `本月已使用 ${usage} / ${quota} 次（${pct.toFixed(0)}%）`);
    }
  }

  meter.style.display = '';
}

/* ── tf01–tf03 初始化 ── */
function initLicenseSystem() {
  renderLicenseBadge();
  applyLicenseGating();
  renderUsageMeter();
}

/* =============================================================
   t_te01–t_te04 — 即時資料串接
   ============================================================= */

/* ── te01：API 規格常數（前端鏡像；後端定義見 factory-data.js）── */
const FACTORY_DATA_ENDPOINT = '/api/factory-data';
const POLL_INTERVAL_MS      = 30_000;   // 30 秒

/* ── 輪詢狀態 ── */
let _pollTimer    = null;
let _pollPaused   = false;
let _lastPollTime = null;
let _pollRelTimer = null;   // 更新「N秒前」顯示的計時器

/* ─────────────────────────────────────────
   te02/te04：拉取 factory-data 並更新 UI
   ───────────────────────────────────────── */
async function _fetchFactoryData() {
  const fid   = sessionStorage.getItem(FACTORY_KEY) ?? 'FAC-001';
  const token = window.SRFAuth?.getToken?.() ?? null;
  const headers = token ? { 'Authorization': `Bearer ${token}` } : {};

  try {
    const res  = await fetch(
      `${FACTORY_DATA_ENDPOINT}?factory_id=${encodeURIComponent(fid)}`,
      { headers }
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    _lastPollTime = new Date();
    _applyFactoryData(data);
    _setPollStatus('live', '資料來源：API');
  } catch (err) {
    console.warn('[SRF poll]', err.message);
    _setPollStatus('error', `取得資料失敗（${err.message}）`);
  }
}

/* ── te03：將 API 資料套用到 UI ── */
function _applyFactoryData(data) {
  /* 1. 原料重量更新（te03：若輸入欄未被用戶修改才覆蓋）*/
  const apiWeights = {};
  (data.materials ?? []).forEach(m => { apiWeights[m.id] = m.weight; });

  if (Object.keys(apiWeights).length > 0) {
    let updated = 0;
    Object.entries(apiWeights).forEach(([id, w]) => {
      const input = document.getElementById(`mat_${id}`);
      if (!input) return;
      // 若欄位標記為用戶手動修改過，跳過
      if (input.dataset.userEdited === 'true') return;
      const cur = parseFloat(input.value ?? 0);
      if (Math.abs(cur - w) > 0.05) {  // 避免微小誤差觸發更新
        input.value = w.toFixed(1);
        state.materialWeights[id] = w;
        // 短暫高亮顯示被 API 更新的欄位
        input.classList.add('api-updated');
        setTimeout(() => input.classList.remove('api-updated'), 1800);
        updated++;
      }
    });
    if (updated > 0) {
      _refreshGrandTotal?.();
      _saveMatWeights?.();
    }
  }

  /* te04：出貨統計更新 */
  _updateShipmentStats(data);
}

/* ── te04：更新出貨統計區 ── */
function _updateShipmentStats(data) {
  const daily = data.shipment_daily;
  const monthly = data.shipment_monthly;

  // 大數字卡
  const dailyEl   = document.getElementById('dailyShipment');
  const monthlyEl = document.getElementById('monthlyShipment');
  if (dailyEl)   dailyEl.textContent   = daily?.total?.toFixed(1) ?? '—';
  if (monthlyEl) monthlyEl.textContent = monthly?.total?.toLocaleString() ?? '—';

  // 顯示「即時」標籤
  const liveBadge = document.getElementById('shipLiveBadge');
  if (liveBadge) liveBadge.style.display = '';

  // 逐時圖表（chartDaily）
  if (window._chartDailyInstance && daily?.hourly) {
    window._chartDailyInstance.data.datasets[0].data = daily.hourly;
    window._chartDailyInstance.update('none');
  }

  // 逐日圖表（chartMonthly）
  if (window._chartMonthlyInstance && monthly?.daily) {
    window._chartMonthlyInstance.data.labels   = monthly.daily.map(r => r.date.slice(8));
    window._chartMonthlyInstance.data.datasets[0].data = monthly.daily.map(r => r.volume);
    window._chartMonthlyInstance.update('none');
  }

  // 良率表
  const tbody = document.getElementById('yieldTbody');
  if (tbody && data.yield_history) {
    tbody.innerHTML = data.yield_history.map((r, i, arr) => {
      const trend = i > 0 ? (r.rate >= arr[i-1].rate ? '↑' : '↓') : '—';
      const cls   = r.rate >= 90 ? 'high' : r.rate >= 80 ? 'mid' : 'low';
      return `<tr>
        <td>${r.date}</td>
        <td>${r.input}</td>
        <td>${r.output}</td>
        <td class="yield-pct ${cls}">${r.rate}%</td>
        <td>${trend}</td>
        <td><span class="qstd-badge ${r.rate>=85?'ok':r.rate>=75?'warn':'fail'}">${r.rate>=85?'良好':r.rate>=75?'普通':'偏低'}</span></td>
      </tr>`;
    }).join('');

    const avg = data.yield_history.reduce((s,r)=>s+r.input,0) / data.yield_history.length;
    const avgEl = document.getElementById('yieldAvgInput');
    if (avgEl) avgEl.textContent = avg.toFixed(0);

    // 隱藏佔位說明
    document.querySelector('.yield-note')?.style?.setProperty('display', 'none');
  }
}

/* ── te03：更新輪詢狀態條 ── */
function _setPollStatus(status, meta) {
  const bar = document.getElementById('pollBar');
  if (!bar) return;
  bar.className = `poll-bar ${status}`;
  const label = document.getElementById('pollLabel');
  if (label) label.textContent = status === 'live' ? '自動更新' : status === 'error' ? '更新失敗' : '已暫停';
  const metaEl = document.getElementById('pollMeta');
  if (metaEl) metaEl.textContent = meta ?? '';
}

function _updatePollRelTime() {
  if (!_lastPollTime) return;
  const sec = Math.round((Date.now() - _lastPollTime.getTime()) / 1000);
  const metaEl = document.getElementById('pollMeta');
  if (metaEl) {
    metaEl.textContent = sec < 5 ? '剛剛更新' : `${sec} 秒前更新`;
  }
}

/* ── te03：啟動 / 停止輪詢 ── */
function startFactoryPolling() {
  if (_pollTimer) return;
  _pollPaused = false;
  _fetchFactoryData();   // 立即拉一次
  _pollTimer = setInterval(_fetchFactoryData, POLL_INTERVAL_MS);
  _pollRelTimer = setInterval(_updatePollRelTime, 5000);
  const btn = document.getElementById('pollToggle');
  if (btn) btn.textContent = '暫停';
}

function stopFactoryPolling() {
  clearInterval(_pollTimer);
  clearInterval(_pollRelTimer);
  _pollTimer = null;
  _pollRelTimer = null;
  _pollPaused = true;
  _setPollStatus('paused', '已暫停自動更新');
  const btn = document.getElementById('pollToggle');
  if (btn) btn.textContent = '繼續';
}

/* ── te03：初始化輪詢控制 ── */
function initFactoryPolling() {
  // 監聽用戶手動修改原料輸入（標記 userEdited）
  document.querySelectorAll('.mat-input').forEach(input => {
    input.addEventListener('input', () => {
      input.dataset.userEdited = 'true';
    });
    // 點擊 API 更新提示後可重設
    input.addEventListener('dblclick', () => {
      input.dataset.userEdited = 'false';
    });
  });

  // 暫停 / 繼續按鈕（te03）
  document.getElementById('pollToggle')?.addEventListener('click', () => {
    _pollPaused ? startFactoryPolling() : stopFactoryPolling();
  });

  // 廠區切換時重新拉資料
  document.addEventListener('factoryChanged', () => {
    if (!_pollPaused) _fetchFactoryData();
  });

  // 開始輪詢
  startFactoryPolling();
}

/* =============================================================
   t_td01–t_td04 — 告警與通知系統
   ============================================================= */

const NOTIF_KEY      = 'srf_notifications';
const THRESH_KEY_PFX = 'srf_thresh_';     // + factory_id
const EMAIL_KEY      = 'srf_alert_email';
let   _notifCounter  = 0;

/* ── 讀 / 存通知（sessionStorage）── */
function _loadNotifs() {
  try { return JSON.parse(sessionStorage.getItem(NOTIF_KEY) || '[]'); } catch { return []; }
}
function _saveNotifs(arr) {
  try { sessionStorage.setItem(NOTIF_KEY, JSON.stringify(arr)); } catch { /* noop */ }
}

/* ── td01：推入通知 ── */
function pushNotification(type, title, body) {
  _notifCounter++;
  const list = _loadNotifs();
  list.unshift({
    id:        `n_${Date.now()}_${_notifCounter}`,
    type,          // 'alert' | 'warn' | 'info'
    title,
    body,
    factory:   sessionStorage.getItem(FACTORY_KEY) ?? '—',
    timestamp: new Date().toISOString(),
    read:      false,
  });
  // 最多保留 50 條
  _saveNotifs(list.slice(0, 50));
  renderNotificationPanel();
}

/* ── td01：更新 badge ── */
function _updateNotifBadge() {
  const unread = _loadNotifs().filter(n => !n.read).length;
  const badge  = document.getElementById('notifBadge');
  const btn    = document.getElementById('notifBtn');
  if (!badge || !btn) return;
  if (unread > 0) {
    badge.textContent = unread > 9 ? '9+' : String(unread);
    badge.style.display = '';
    btn.classList.add('has-unread');
  } else {
    badge.style.display = 'none';
    btn.classList.remove('has-unread');
  }
}

/* ── td01：渲染通知面板 ── */
function renderNotificationPanel() {
  const listEl = document.getElementById('notifList');
  if (!listEl) return;

  const list = _loadNotifs();
  if (list.length === 0) {
    listEl.innerHTML = '<div class="notif-empty">目前沒有通知</div>';
    _updateNotifBadge();
    return;
  }

  const fac = typeof FACTORIES !== 'undefined'
    ? FACTORIES.find(f => f.factory_id === list[0]?.factory)?.name
    : null;

  listEl.innerHTML = list.map(n => {
    const facName = typeof FACTORIES !== 'undefined'
      ? (FACTORIES.find(f => f.factory_id === n.factory)?.name ?? n.factory)
      : n.factory;
    const rel = _relativeTime(n.timestamp);
    return `
      <div class="notif-item ${n.type}${n.read ? ' read' : ' unread'}"
           data-id="${n.id}" role="listitem">
        <span class="notif-dot" aria-hidden="true"></span>
        <div class="notif-content">
          <div class="notif-title">${n.title}</div>
          <div class="notif-body">${n.body}</div>
          <div class="notif-meta">${facName} · ${rel}</div>
        </div>
        <button class="notif-dismiss" type="button"
                data-dismiss="${n.id}" aria-label="移除通知">✕</button>
      </div>`;
  }).join('');

  // 點擊項目 → 標為已讀
  listEl.querySelectorAll('.notif-item').forEach(el => {
    el.addEventListener('click', (e) => {
      if (e.target.classList.contains('notif-dismiss')) return;
      _markRead(el.dataset.id);
    });
  });
  // dismiss 按鈕
  listEl.querySelectorAll('.notif-dismiss').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      _removeNotif(btn.dataset.dismiss);
    });
  });

  _updateNotifBadge();
}

function _markRead(id) {
  const list = _loadNotifs().map(n => n.id === id ? { ...n, read: true } : n);
  _saveNotifs(list);
  renderNotificationPanel();
}
function _removeNotif(id) {
  _saveNotifs(_loadNotifs().filter(n => n.id !== id));
  renderNotificationPanel();
}
function _markAllRead() {
  _saveNotifs(_loadNotifs().map(n => ({ ...n, read: true })));
  renderNotificationPanel();
}
function _clearAllNotifs() {
  _saveNotifs([]);
  renderNotificationPanel();
}
function _relativeTime(iso) {
  const diff = Date.now() - new Date(iso).getTime();
  if (diff < 60000)    return '剛才';
  if (diff < 3600000)  return `${Math.floor(diff/60000)} 分鐘前`;
  if (diff < 86400000) return `${Math.floor(diff/3600000)} 小時前`;
  return new Date(iso).toLocaleDateString('zh-TW');
}

/* ── td01：初始化通知面板 ── */
function initNotificationPanel() {
  const btn      = document.getElementById('notifBtn');
  const dropdown = document.getElementById('notifDropdown');
  if (!btn || !dropdown) return;

  // Toggle
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = dropdown.classList.toggle('open');
    btn.setAttribute('aria-expanded', String(open));
    if (open) renderNotificationPanel();
  });
  document.addEventListener('click', (e) => {
    const wrap = document.getElementById('notifBtnWrap');
    if (!wrap?.contains(e.target)) {
      dropdown.classList.remove('open');
      btn.setAttribute('aria-expanded', 'false');
    }
  });

  // 已讀 / 清除
  document.getElementById('notifMarkAllRead')?.addEventListener('click', _markAllRead);
  document.getElementById('notifClearAll')?.addEventListener('click', _clearAllNotifs);

  // Admin 顯示「設定」按鈕（td02）
  try {
    const s = typeof SRFAuth !== 'undefined' ? SRFAuth.getSession() : null;
    if (s?.role === 'admin') {
      document.getElementById('notifOpenThresh').style.display = '';
      document.getElementById('notifOpenThresh')
        ?.addEventListener('click', () => {
          dropdown.classList.remove('open');
          btn.setAttribute('aria-expanded', 'false');
          openThresholdModal();
        });
    }
  } catch (_) { /* noop */ }

  // 初始 badge
  _updateNotifBadge();
}

/* ─────────────────────────────────────────
   t_td02 — 告警閾值設定
   ───────────────────────────────────────── */
const THRESH_DEFS = [
  { key: 'ncv',      label: '熱值 NCV', targetLabel:'目標值',  targetUnit:'kcal/kg',
    limitLabel:'最低值', limitUnit:'kcal/kg', higherBetter: true },
  { key: 'moisture', label: '水分',     targetLabel:'目標值', targetUnit:'%',
    limitLabel:'上限', limitUnit:'%', higherBetter: false },
  { key: 'hydrogen', label: '氫',       targetLabel:null,     targetUnit:null,
    limitLabel:'上限', limitUnit:'%', higherBetter: false },
  { key: 'mercury',  label: '汞',       targetLabel:null,     targetUnit:null,
    limitLabel:'上限', limitUnit:'mg/kg', higherBetter: false },
];

/* 自訂閾值優先 localStorage，否則用廠區預設 */
function getCustomStandards(factory_id) {
  try {
    const raw = localStorage.getItem(`${THRESH_KEY_PFX}${factory_id}`);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
function saveCustomStandards(factory_id, standards) {
  try { localStorage.setItem(`${THRESH_KEY_PFX}${factory_id}`, JSON.stringify(standards)); } catch { /* noop */ }
}

/* 覆寫 getActiveStandards：自訂 > 廠區預設 */
const _origGetActiveStandards = getActiveStandards;
// 重新定義（覆蓋上面宣告的版本）
function getActiveStandards() {
  const fac = getCurrentFactory();
  return getCustomStandards(fac.factory_id) ?? fac.standards;
}

function openThresholdModal() {
  const fac    = getCurrentFactory();
  const std    = getCustomStandards(fac.factory_id) ?? fac.standards;
  const tag    = document.getElementById('threshFactoryTag');
  const rows   = document.getElementById('threshMetricRows');
  if (tag) tag.textContent = fac.name;
  if (!rows) return;

  rows.innerHTML = THRESH_DEFS.map(def => {
    const s = std[def.key] ?? {};
    const targetField = def.targetLabel
      ? `<div class="thresh-field">
           <span class="thresh-field-label">${def.targetLabel}（${def.targetUnit}）</span>
           <input class="thresh-input" type="number" id="thresh_${def.key}_target"
                  step="0.01" value="${s.target ?? ''}" placeholder="—" />
         </div>`
      : `<div></div>`;
    const limitKey = def.higherBetter ? 'min' : 'max';
    const limitVal  = s[limitKey] ?? s.max ?? s.min ?? '';
    return `
      <div class="thresh-row">
        <span class="thresh-label">${def.label}</span>
        ${targetField}
        <div class="thresh-field">
          <span class="thresh-field-label">${def.limitLabel}（${def.limitUnit}）</span>
          <input class="thresh-input" type="number" id="thresh_${def.key}_limit"
                 step="0.001" value="${limitVal}" />
        </div>
      </div>`;
  }).join('');

  // Email
  const emailEl = document.getElementById('threshEmail');
  if (emailEl) emailEl.value = localStorage.getItem(EMAIL_KEY) ?? '';

  document.getElementById('thresholdModal')?.classList.remove('hidden');
}

function _saveThresholds() {
  const fac = getCurrentFactory();
  const std = {};
  THRESH_DEFS.forEach(def => {
    const limitKey  = def.higherBetter ? 'min' : 'max';
    const limitEl   = document.getElementById(`thresh_${def.key}_limit`);
    const targetEl  = document.getElementById(`thresh_${def.key}_target`);
    const factoryStd = fac.standards[def.key] ?? {};
    std[def.key] = { ...factoryStd };
    if (limitEl?.value !== '')  std[def.key][limitKey] = parseFloat(limitEl.value);
    if (targetEl?.value !== '') std[def.key].target    = parseFloat(targetEl.value);
    std[def.key].unit = factoryStd.unit ?? '';
  });
  saveCustomStandards(fac.factory_id, std);

  const email = document.getElementById('threshEmail')?.value?.trim();
  if (email) localStorage.setItem(EMAIL_KEY, email);
  else       localStorage.removeItem(EMAIL_KEY);

  document.getElementById('thresholdModal')?.classList.add('hidden');
  showToast('閾值設定已儲存');
  pushNotification('info', '閾值已更新', `${fac.name} 的告警閾值已由管理員調整`);
}

function initThresholdModal() {
  document.getElementById('btnCloseThresh')  ?.addEventListener('click', () =>
    document.getElementById('thresholdModal')?.classList.add('hidden'));
  document.getElementById('btnThreshSave')   ?.addEventListener('click', _saveThresholds);
  document.getElementById('btnThreshReset')  ?.addEventListener('click', () => {
    const fac = getCurrentFactory();
    localStorage.removeItem(`${THRESH_KEY_PFX}${fac.factory_id}`);
    showToast('已重設為廠區預設閾值');
    openThresholdModal(); // 重新渲染
  });
  // Modal overlay 點擊關閉
  document.getElementById('thresholdModal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) e.currentTarget.classList.add('hidden');
  });
}

/* ─────────────────────────────────────────
   t_td03 — 品質超標自動告警
   ───────────────────────────────────────── */
function checkQualityAlerts(quality) {
  if (!quality) return;
  const fac     = getCurrentFactory();
  const std     = getActiveStandards();
  const alerts  = [];

  const checks = [
    { key:'ncv',      label:'熱值（NCV）',  fmt: v => `${v.toLocaleString()} kcal/kg` },
    { key:'moisture', label:'水分',          fmt: v => `${v.toFixed(1)}%` },
    { key:'hydrogen', label:'氫',            fmt: v => `${v.toFixed(1)}%` },
    { key:'mercury',  label:'汞',            fmt: v => `${v.toFixed(3)} mg/kg` },
  ];

  checks.forEach(({ key, label, fmt }) => {
    const val    = quality[key];
    const status = evalQualityMetric(key, val);
    if (status === 'fail') {
      const s   = std[key] ?? {};
      const lim = s.max ?? s.min ?? '—';
      const notif = {
        type:  'alert',
        title: `${label}超標`,
        body:  `${label} ${fmt(val)} 超過廠區上限（${lim} ${s.unit ?? ''}）`,
      };
      pushNotification(notif.type, notif.title, notif.body);
      alerts.push(notif);
    } else if (status === 'warn') {
      const s = std[key] ?? {};
      pushNotification('warn', `${label}偏低/偏高`,
        `${label} ${fmt(val)} 未達廠區目標（${s.target ?? '—'} ${s.unit ?? ''}）`);
    }
  });

  // td04：有 alert 級別才發 Email
  if (alerts.length > 0) {
    _maybeSendAlertEmail(alerts, fac);
  }
}

/* ─────────────────────────────────────────
   t_td04 — Email 告警（呼叫 Netlify Function）
   ───────────────────────────────────────── */
async function _maybeSendAlertEmail(alerts, factory) {
  const email = localStorage.getItem(EMAIL_KEY);
  if (!email) return; // 未設定接收人
  const token = window.SRFAuth?.getToken?.() ?? null;
  if (!token) return;
  try {
    await fetch('/api/alert-email', {
      method: 'POST',
      headers: {
        'Content-Type':  'application/json',
        'Authorization': `Bearer ${token}`,
        ..._factoryHeaders(),
      },
      body: JSON.stringify({
        to:           email,
        factory_name: factory.name,
        alerts:       alerts.map(a => ({ title: a.title, body: a.body })),
      }),
    });
  } catch (err) {
    console.warn('[SRF] Alert email failed:', err.message);
  }
}

/* =============================================================
   t_tc01–t_tc04 — 多租戶廠區支援
   ============================================================= */

/* ── t_tc01：廠區資料模型（前端鏡像，canonical 版在 _lib/factories.json）── */
const FACTORIES = [
  {
    factory_id: 'FAC-001', name: '台北廠', timezone: 'Asia/Taipei',
    standards: {
      ncv:      { min: 3500, target: 4000, unit: 'kcal/kg' },
      moisture: { max: 25,   target: 20,   unit: '%'       },
      hydrogen: { max: 8.0,               unit: '%'       },
      mercury:  { max: 0.15,              unit: 'mg/kg'   },
    },
  },
  {
    factory_id: 'FAC-002', name: '高雄廠', timezone: 'Asia/Taipei',
    standards: {
      ncv:      { min: 3800, target: 4200, unit: 'kcal/kg' },
      moisture: { max: 22,   target: 18,   unit: '%'       },
      hydrogen: { max: 7.0,               unit: '%'       },
      mercury:  { max: 0.12,              unit: 'mg/kg'   },
    },
  },
  {
    factory_id: 'FAC-003', name: '台中廠', timezone: 'Asia/Taipei',
    standards: {
      ncv:      { min: 3600, target: 4100, unit: 'kcal/kg' },
      moisture: { max: 23,   target: 19,   unit: '%'       },
      hydrogen: { max: 7.5,               unit: '%'       },
      mercury:  { max: 0.13,              unit: 'mg/kg'   },
    },
  },
];

const FACTORY_KEY = 'srf_factory_id';

/* ── 讀取 / 設定目前廠區 ── */
function getCurrentFactory() {
  const id = sessionStorage.getItem(FACTORY_KEY);
  return FACTORIES.find(f => f.factory_id === id) ?? FACTORIES[0];
}

function setCurrentFactory(factory_id) {
  const f = FACTORIES.find(f => f.factory_id === factory_id);
  if (!f) return;
  sessionStorage.setItem(FACTORY_KEY, factory_id);
  _onFactoryChange(f);
}

/* ── t_tc04：取得目前廠區品質標準（覆寫預設）── */
function getActiveStandards() {
  return getCurrentFactory().standards;
}

/* ── t_tc04：依品質標準評估單一指標 ── */
// 回傳 'ok' | 'warn' | 'fail'
function evalQualityMetric(key, value) {
  const std = getActiveStandards()[key];
  if (!std || value == null) return 'ok';
  if (key === 'ncv') {
    if (value >= (std.target ?? std.min)) return 'ok';
    if (value >= std.min)                 return 'warn';
    return 'fail';
  }
  // moisture / hydrogen / mercury：越低越好，max 是上限
  if (value <= (std.target ?? std.max))   return 'ok';
  if (value <= std.max)                   return 'warn';
  return 'fail';
}

/* ── t_tc04：在品質卡片旁加上廠區標準徽章 ── */
function _applyQualityBadges(quality) {
  if (!quality) return;
  const map = [
    { key: 'ncv',      elId: 'userNcv'      },
    { key: 'moisture', elId: 'userMoisture'  },
    { key: 'hydrogen', elId: 'userHydrogen'  },
    { key: 'mercury',  elId: 'userMercury'   },
  ];
  map.forEach(({ key, elId }) => {
    const el = document.getElementById(elId);
    if (!el) return;
    const val    = quality[key];
    const status = evalQualityMetric(key, val);
    const label  = { ok: '達標', warn: '注意', fail: '超標' }[status];
    // 移除舊徽章，插入新的
    el.parentElement?.querySelector('.qstd-badge')?.remove();
    if (val != null) {
      const badge  = document.createElement('span');
      badge.className = `qstd-badge ${status}`;
      badge.textContent = label;
      el.insertAdjacentElement('afterend', badge);
    }
  });
}

/* ── t_tc02：廠區切換後觸發 ── */
function _onFactoryChange(factory) {
  // 更新 topbar 顯示
  document.getElementById('factoryBtnName')  && (document.getElementById('factoryBtnName').textContent  = factory.name);
  document.getElementById('factoryReadName') && (document.getElementById('factoryReadName').textContent = factory.name);
  // 更新 PDF 報表廠區名稱
  if (typeof PLANT_NAME !== 'undefined') {
    // ponytail: PLANT_NAME 是 const，改用 _currentPlantName 動態覆蓋
  }
  _currentPlantName = factory.name;
  // 重算品質徽章
  if (state.userQuality) _applyQualityBadges(state.userQuality);
  // 通知輪詢廠區已切換（te03）
  document.dispatchEvent(new CustomEvent('factoryChanged', { detail: { factory } }));
  // 更新下拉 selected 狀態
  document.querySelectorAll('.factory-dd-item').forEach(item => {
    item.classList.toggle('selected', item.dataset.factoryId === factory.factory_id);
  });
}

/* ── t_tc02：廠區選擇器初始化 ── */
function initFactorySelector() {
  // 從 session 讀取使用者可存取廠區
  let allowedIds;
  let userRole = 'viewer';
  try {
    const session = typeof SRFAuth !== 'undefined' ? SRFAuth.getSession() : null;
    if (session) {
      userRole   = session.role ?? 'viewer';
      allowedIds = session.factories ?? null;  // null 代表 JWT 尚未含此欄位（舊版登入）
    }
  } catch (_) { /* noop */ }

  // 若 JWT 未帶廠區資訊，依 role 給預設清單
  if (!allowedIds) {
    allowedIds = userRole === 'admin'
      ? FACTORIES.map(f => f.factory_id)
      : ['FAC-001'];
  }

  const allowed = FACTORIES.filter(f => allowedIds.includes(f.factory_id));
  if (allowed.length === 0) return;

  // 初始廠區（優先用 sessionStorage）
  const curId    = sessionStorage.getItem(FACTORY_KEY) ?? (allowed[0]?.factory_id ?? null);
  const curFac   = allowed.find(f => f.factory_id === curId) ?? allowed[0];
  sessionStorage.setItem(FACTORY_KEY, curFac.factory_id);
  _currentPlantName = curFac.name;

  const isAdmin = userRole === 'admin';

  if (isAdmin && allowed.length > 1) {
    // ── Admin：顯示可點擊下拉 ──
    const btn      = document.getElementById('factoryBtn');
    const dropdown = document.getElementById('factoryDropdown');
    if (!btn || !dropdown) return;

    document.getElementById('factoryBtnName').textContent = curFac.name;
    btn.style.display = '';

    // 建立下拉項目
    allowed.forEach(f => {
      const item = document.createElement('button');
      item.type      = 'button';
      item.className = `factory-dd-item${f.factory_id === curFac.factory_id ? ' selected' : ''}`;
      item.dataset.factoryId = f.factory_id;
      item.innerHTML = `<span class="factory-dd-name">${f.name}</span>
                        <span class="factory-dd-meta">${f.factory_id}</span>`;
      item.addEventListener('click', () => {
        setCurrentFactory(f.factory_id);
        dropdown.classList.remove('open');
        btn.classList.remove('open');
        btn.setAttribute('aria-expanded', 'false');
      });
      dropdown.appendChild(item);
    });

    // Toggle 下拉
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = dropdown.classList.toggle('open');
      btn.classList.toggle('open', open);
      btn.setAttribute('aria-expanded', String(open));
    });

    // 點擊外部關閉
    document.addEventListener('click', (e) => {
      if (!document.getElementById('factorySelector')?.contains(e.target)) {
        dropdown.classList.remove('open');
        btn.classList.remove('open');
        btn.setAttribute('aria-expanded', 'false');
      }
    });

  } else {
    // ── 非 Admin 或單一廠區：唯讀標籤 ──
    const lbl = document.getElementById('factoryReadLabel');
    if (lbl) {
      document.getElementById('factoryReadName').textContent = curFac.name;
      lbl.style.display = '';
    }
  }
}

/* ── t_tc03：在 API 請求 header 帶入 factory_id ── */
// ponytail: 目前僅注入 save-config；Phase 2 AI API 串接時所有 /api/* 都要帶此 header
function _factoryHeaders() {
  const fid = sessionStorage.getItem(FACTORY_KEY) ?? 'FAC-001';
  return { 'X-Factory-Id': fid };
}

/* ── 動態廠區名稱（覆寫 PDF 用的 PLANT_NAME 常數）──
 *  ⚠️ 不可在此直接參照 PLANT_NAME（該 const 在 JS 檔案後段宣告，TDZ 問題）
 *  初始值使用 inline 字串，由 initFactorySelector() 在 DOMContentLoaded 後覆寫為廠區名稱
 */
let _currentPlantName = 'SRF 處理廠';

/* =============================================================
   t1101–t1104 — Sidebar 導航 + Hash 路由
   ============================================================= */

/* Hash → sidebar item id → scroll target id */
const SIDEBAR_ROUTES = [
  { hash: 'input',   sbId: 'sbInput',   targetId: 'section-input'    },
  { hash: 'result',  sbId: 'sbResult',  targetId: 'section-result'   },
  { hash: 'compare', sbId: 'sbCompare', targetId: 'section-compare'  },
  { hash: 'model',   sbId: 'sbModel',   targetId: 'section-model'    },
  { hash: 'history', sbId: 'sbHistory', targetId: 'section-shipment' },
  { hash: 'report',  sbId: 'sbReport',  targetId: 'exportActions'    },
];

/* ── t1102：更新側欄 active 狀態 ── */
function _setSidebarActive(hash) {
  SIDEBAR_ROUTES.forEach(r => {
    document.getElementById(r.sbId)?.classList.toggle('active', r.hash === hash);
  });
}

/* ── t1102：依 hash 捲動至對應 section ── */
function _scrollToHash(hash) {
  const route = SIDEBAR_ROUTES.find(r => r.hash === hash);
  if (!route) return;
  const el = document.getElementById(route.targetId);
  if (!el) return;
  // 若 section 是 hidden 的特殊狀態，先忽略不 scroll（不強制顯示）
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || el.classList.contains('hidden')) {
    // 僅更新 active，不捲動
    return;
  }
  const topbarH = parseInt(getComputedStyle(document.documentElement)
                    .getPropertyValue('--topbar-h') || '62');
  const top = el.getBoundingClientRect().top + window.scrollY - topbarH - 12;
  window.scrollTo({ top, behavior: 'smooth' });
}

/* ── t1102：hashchange 事件處理 ── */
function _onHashChange() {
  const raw  = location.hash.replace('#', '') || 'input';
  const hash = SIDEBAR_ROUTES.some(r => r.hash === raw) ? raw : 'input';
  _setSidebarActive(hash);
  _scrollToHash(hash);
}

/* ── t1103：漢堡選單 toggle ── */
function _toggleSidebar(force) {
  const open = force !== undefined ? force : !document.body.classList.contains('sidebar-open');
  document.body.classList.toggle('sidebar-open', open);
  const btn = document.getElementById('btnHamburger');
  if (btn) btn.setAttribute('aria-expanded', String(open));
}

/* ── IntersectionObserver：捲動時自動更新側欄 active ── */
function _initScrollSpy() {
  if (!('IntersectionObserver' in window)) return;
  const topbarH = parseInt(getComputedStyle(document.documentElement)
                    .getPropertyValue('--topbar-h') || '62');
  const targets = SIDEBAR_ROUTES
    .map(r => document.getElementById(r.targetId))
    .filter(Boolean);

  const io = new IntersectionObserver(entries => {
    let topmost = null;
    let topmostTop = Infinity;
    entries.forEach(e => {
      if (e.isIntersecting) {
        const t = e.boundingClientRect.top;
        if (t < topmostTop) { topmostTop = t; topmost = e.target; }
      }
    });
    if (topmost) {
      const route = SIDEBAR_ROUTES.find(r => r.targetId === topmost.id);
      if (route) _setSidebarActive(route.hash);
    }
  }, {
    root: null,
    rootMargin: `-${topbarH}px 0px -60% 0px`,
    threshold: 0,
  });

  targets.forEach(t => io.observe(t));
}

/* ── t1101 / t1103 / t1104 初始化 ── */
function initSidebar() {
  // Sidebar nav items（a 標籤 hash 跳轉）
  SIDEBAR_ROUTES.forEach(r => {
    document.getElementById(r.sbId)?.addEventListener('click', e => {
      e.preventDefault();
      history.pushState(null, '', `#${r.hash}`);
      _setSidebarActive(r.hash);
      _scrollToHash(r.hash);
      if (window.innerWidth < 768) _toggleSidebar(false);
    });
  });

  // 漢堡按鈕（t1103）
  document.getElementById('btnHamburger')?.addEventListener('click', () => _toggleSidebar());

  // Overlay 點擊關閉（t1103）
  document.getElementById('sidebarOverlay')?.addEventListener('click', () => _toggleSidebar(false));

  // 鍵盤 Escape 關閉（t1103）
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && document.body.classList.contains('sidebar-open')) {
      _toggleSidebar(false);
    }
  });

  // hashchange 監聽（t1102）
  window.addEventListener('hashchange', _onHashChange);

  // 初始 hash 處理
  if (location.hash && location.hash !== '#') {
    _onHashChange();
  } else {
    _setSidebarActive('input');
  }

  // 捲動 spy（t1102）
  _initScrollSpy();
}

/* =============================================================
   t901–t904 — 批次場景比較
   ============================================================= */

const MAX_SCENARIOS = 3;
let _scCounter = 0;    // 遞增 ID 用

/* ── state 擴充（場景陣列）── */
// state.scenarios 在 state 物件中以 [] 初始化（見下方 state 定義），
// 此處補充如不存在的 fallback
function _ensureScenarios() {
  if (!Array.isArray(state.scenarios)) state.scenarios = [];
}

/* ─────────────────────────────────────────
   t901 + t902 — 新增目前優化結果為場景
   ───────────────────────────────────────── */
function addCurrentScenario() {
  _ensureScenarios();
  if (state.scenarios.length >= MAX_SCENARIOS) {
    showToast('最多可新增 3 個比較方案');
    return;
  }
  if (!state.aiRatios) {
    showToast('請先執行 AI 優化再加入比較');
    return;
  }

  _scCounter++;
  const labels = ['A', 'B', 'C'];
  const sc = {
    id:              `sc_${_scCounter}`,
    name:            `方案 ${labels[state.scenarios.length] ?? _scCounter}`,
    materialWeights: { ...state.materialWeights },
    weights:         { ...state.weights },
    origRatios:      { ...state.origRatios },
    aiRatios:        { ...state.aiRatios },
    userRatios:      { ...(state.userRatios ?? state.aiRatios) },
    origQuality:     { ...state.origQuality },
    userQuality:     { ...(state.userQuality ?? state.origQuality) },
    ts:              new Date().toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }),
  };

  state.scenarios.push(sc);
  renderComparisonGrid();
  showToast(`✓ ${sc.name} 已加入場景比較`);

  // 顯示場景比較區塊
  document.getElementById('section-compare')?.classList.remove('hidden');
}

/* t902 — 刪除場景 */
function deleteScenario(id) {
  _ensureScenarios();
  state.scenarios = state.scenarios.filter(s => s.id !== id);
  renderComparisonGrid();
  if (state.scenarios.length === 0) {
    document.getElementById('section-compare')?.classList.add('hidden');
  }
}

/* t902 — 複製場景 */
function copyScenario(id) {
  _ensureScenarios();
  if (state.scenarios.length >= MAX_SCENARIOS) {
    showToast('最多可新增 3 個比較方案');
    return;
  }
  const src = state.scenarios.find(s => s.id === id);
  if (!src) return;
  _scCounter++;
  const copy = JSON.parse(JSON.stringify(src));
  copy.id   = `sc_${_scCounter}`;
  copy.name = `${src.name} (副本)`;
  state.scenarios.push(copy);
  renderComparisonGrid();
}

/* t902 — 重新命名場景 */
function renameScenario(id, newName) {
  _ensureScenarios();
  const sc = state.scenarios.find(s => s.id === id);
  if (sc) sc.name = newName || sc.name;
}

/* ─────────────────────────────────────────
   t904 — 找各指標最佳值
   ───────────────────────────────────────── */
function _findBestValues(scenarios) {
  if (scenarios.length === 0) return {};
  return {
    bestNcv:   Math.max(...scenarios.map(s => s.userQuality?.ncv      ?? 0)),
    bestMoist: Math.min(...scenarios.map(s => s.userQuality?.moisture ?? Infinity)),
    bestH:     Math.min(...scenarios.map(s => s.userQuality?.hydrogen ?? Infinity)),
    bestHg:    Math.min(...scenarios.map(s => s.userQuality?.mercury  ?? Infinity)),
  };
}

/* ─────────────────────────────────────────
   t901 / t903 / t904 — 渲染整個比較 Grid
   ───────────────────────────────────────── */
function renderComparisonGrid() {
  _ensureScenarios();
  const grid   = document.getElementById('scenarioGrid');
  const emptyEl = document.getElementById('scenarioEmpty');
  const countEl = document.getElementById('scenarioCount');
  const btnAdd   = document.getElementById('btnAddScenario');

  if (!grid) return;

  const n = state.scenarios.length;
  if (countEl) countEl.textContent = `${n} / ${MAX_SCENARIOS}`;
  if (btnAdd)  btnAdd.disabled = (n >= MAX_SCENARIOS) || !state.aiRatios;

  // 空白狀態
  if (n === 0) {
    grid.innerHTML = '';
    if (emptyEl) { emptyEl.style.display = ''; grid.appendChild(emptyEl); }
    document.getElementById('comparisonSummaryWrap').style.display = 'none';
    return;
  }
  if (emptyEl) emptyEl.style.display = 'none';

  const best = _findBestValues(state.scenarios);

  // ── 場景卡片 ──
  grid.innerHTML = '';
  state.scenarios.forEach(sc => {
    const q    = sc.userQuality ?? {};
    const r    = sc.aiRatios    ?? {};
    const isBestNcv   = Math.abs((q.ncv      ?? 0) - best.bestNcv)   < 0.5;
    const isBestMoist = Math.abs((q.moisture ?? 0) - best.bestMoist) < 0.01;

    // 投入分群總計
    const MATERIAL_GROUPS_LOCAL = typeof MATERIAL_GROUPS !== 'undefined' ? MATERIAL_GROUPS : [];
    const groupTotals = MATERIAL_GROUPS_LOCAL.map(g => ({
      label: g.label,
      val: g.materials.reduce((s, m) => s + (sc.materialWeights[m.id] ?? 0), 0),
    }));
    const grandTotal = groupTotals.reduce((s, g) => s + g.val, 0);

    // 配比 mini-bar（AI 建議）
    const ratioRows = [
      { key: 'S1', pct: r.s1 ?? 0 },
      { key: 'S2', pct: r.s2 ?? 0 },
      { key: 'S3', pct: r.s3 ?? 0 },
    ];

    const card = document.createElement('div');
    card.className = 'scenario-card';
    card.id = `scCard_${sc.id}`;

    card.innerHTML = `
      <div class="sc-header">
        <input class="sc-name" type="text" value="${sc.name}"
               aria-label="場景名稱"
               onchange="renameScenario('${sc.id}', this.value)" />
        <button class="sc-btn" type="button" title="複製此場景"
                onclick="copyScenario('${sc.id}')">複製</button>
        <button class="sc-btn sc-del" type="button" title="移除此場景"
                onclick="deleteScenario('${sc.id}')">✕</button>
      </div>
      <div class="sc-body">

        <!-- 投入摘要 -->
        <div class="sc-input-summary">
          <div class="sc-input-total">投入總量：${grandTotal.toFixed(1)} t</div>
          ${groupTotals.map(g =>
            `<div class="sc-group-row">
               <span class="sc-group-label">${g.label}</span>
               <span class="sc-group-val">${g.val.toFixed(1)} t</span>
             </div>`
          ).join('')}
        </div>

        <!-- 品質指標 -->
        <div class="sc-quality">
          <div class="sc-quality-row${isBestNcv ? ' best-ncv' : ''}">
            <span class="sc-quality-label">熱值 (NCV)</span>
            <span class="sc-quality-val">${q.ncv ? q.ncv.toLocaleString() : '—'} <small style="font-weight:400;color:var(--gray-8)">kcal/kg</small></span>
          </div>
          <div class="sc-quality-row${isBestMoist ? ' best-moist' : ''}">
            <span class="sc-quality-label">水分</span>
            <span class="sc-quality-val">${q.moisture != null ? q.moisture.toFixed(1) : '—'}%</span>
          </div>
          <div class="sc-quality-row">
            <span class="sc-quality-label">氫</span>
            <span class="sc-quality-val">${q.hydrogen != null ? q.hydrogen.toFixed(1) : '—'}%</span>
          </div>
          <div class="sc-quality-row">
            <span class="sc-quality-label">汞</span>
            <span class="sc-quality-val">${q.mercury != null ? q.mercury.toFixed(3) : '—'} <small style="font-weight:400;color:var(--gray-8)">mg/kg</small></span>
          </div>
        </div>

        <!-- AI 配比 mini-bars -->
        <div class="sc-ratios">
          <div class="sc-ratio-label">AI 建議配比</div>
          ${ratioRows.map(row => `
            <div class="sc-ratio-row">
              <span class="sc-ratio-key">${row.key}</span>
              <div class="sc-ratio-bar-wrap">
                <div class="sc-ratio-bar" style="width:${Math.min(row.pct, 100).toFixed(1)}%"></div>
              </div>
              <span class="sc-ratio-pct">${row.pct.toFixed(1)}%</span>
            </div>`).join('')}
        </div>

        <div style="font-size:10px;color:var(--gray-7);margin-top:4px">加入時間：${sc.ts}</div>
      </div>`;

    grid.appendChild(card);
  });

  // ── t904 匯總比較表 ──
  _renderComparisonSummary(state.scenarios, best);
}

/* t904 — 渲染品質對比表 */
function _renderComparisonSummary(scenarios, best) {
  const wrap = document.getElementById('comparisonSummaryWrap');
  const thead = document.getElementById('cstHead');
  const tbody = document.getElementById('cstBody');
  if (!wrap || !thead || !tbody) return;

  if (scenarios.length < 2) { wrap.style.display = 'none'; return; }
  wrap.style.display = '';

  // 表頭
  thead.innerHTML = '<th>指標</th>' +
    scenarios.map(sc => `<th>${sc.name}</th>`).join('');

  // 各指標列
  const metrics = [
    { label: '熱值（kcal/kg）', key: 'ncv',      fmt: v => v.toLocaleString(), higher: true  },
    { label: '水分（%）',       key: 'moisture',  fmt: v => v.toFixed(1),       higher: false },
    { label: '氫（%）',         key: 'hydrogen',  fmt: v => v.toFixed(1),       higher: false },
    { label: '汞（mg/kg）',     key: 'mercury',   fmt: v => v.toFixed(3),       higher: false },
  ];

  tbody.innerHTML = metrics.map(m => {
    const vals = scenarios.map(sc => sc.userQuality?.[m.key] ?? null);
    const bestVal = m.higher
      ? Math.max(...vals.filter(v => v !== null))
      : Math.min(...vals.filter(v => v !== null));

    const cells = vals.map(v => {
      if (v === null) return '<td>—</td>';
      const isBest = Math.abs(v - bestVal) < 0.001;
      const cls    = isBest ? (m.higher ? 'cst-best' : 'cst-best-low') : '';
      const badge  = isBest ? '<span class="cst-best-badge">★</span>' : '';
      return `<td class="${cls}">${m.fmt(v)}${badge}</td>`;
    }).join('');

    return `<tr><td style="color:var(--gray-9)">${m.label}</td>${cells}</tr>`;
  }).join('');
}

/* =============================================================
   t801–t804 — 模型透明度展示
   ============================================================= */

/* ─────────────────────────────────────────
   t801 — RF 特徵重要性靜態資料
   ponytail: 數值為業界典型預估值；
             Phase 2 ML API 就緒後由後端 /api/model-info 覆蓋。
             請依開發組報告的實際訓練結果更新 importance 欄位。
   ───────────────────────────────────────── */
const RF_FEATURE_IMPORTANCE = [
  { id: 'p1', name: 'PE/PP 薄膜',   group: 'plastic', importance: 0.182 },
  { id: 't2', name: '大型車胎',     group: 'tire',    importance: 0.155 },
  { id: 'p3', name: 'PS/ABS 硬質',  group: 'plastic', importance: 0.127 },
  { id: 'p2', name: 'PET 瓶罐',     group: 'plastic', importance: 0.108 },
  { id: 'd1', name: '建築廢木',     group: 'wood',    importance: 0.088 },
  { id: 't1', name: '小客車胎',     group: 'tire',    importance: 0.078 },
  { id: 'p4', name: '複合軟包',     group: 'plastic', importance: 0.065 },
  { id: 't3', name: '廢橡膠雜料',   group: 'tire',    importance: 0.057 },
  { id: 'd2', name: '合板/夾板',    group: 'wood',    importance: 0.042 },
  { id: 'p5', name: '其他雜塑',     group: 'plastic', importance: 0.036 },
  { id: 'w1', name: '紙類廢棄物',   group: 'waste',   importance: 0.024 },
  { id: 'd3', name: '家具廢木',     group: 'wood',    importance: 0.018 },
  { id: 'w2', name: '廢纖維/布料',  group: 'waste',   importance: 0.011 },
  { id: 'd4', name: '木質廢料',     group: 'wood',    importance: 0.009 },
  { id: 'w4', name: '其他固廢',     group: 'waste',   importance: 0.008 },
  { id: 'w3', name: '廚餘/有機物',  group: 'waste',   importance: 0.007 },
].sort((a, b) => b.importance - a.importance);

// 自動正規化確保 Σ importance = 1.0（避免手工取值誤差）
(function () {
  const s = RF_FEATURE_IMPORTANCE.reduce((acc, f) => acc + f.importance, 0);
  RF_FEATURE_IMPORTANCE.forEach(f => { f.importance = f.importance / s; });
}());

/* ─────────────────────────────────────────
   Ridge Regression 係數（NCV 預測）
   單位：kcal/kg per 1% 原料佔比
   ponytail: 同上，請依報告實際係數更新。
   ───────────────────────────────────────── */
const RIDGE_COEFFICIENTS = {
  intercept: 1850,   // β₀ (kcal/kg)
  r2:        0.923,
  rmse:      142,    // kcal/kg
  mae:       108,
  n_samples: 1847,
  train_range: '2024-01 ~ 2026-05',
  features: [
    { id: 'p1', name: 'PE/PP 薄膜',   group: 'plastic', beta:  85.2 },
    { id: 't2', name: '大型車胎',     group: 'tire',    beta:  73.4 },
    { id: 'p2', name: 'PET 瓶罐',     group: 'plastic', beta:  66.1 },
    { id: 'p3', name: 'PS/ABS 硬質',  group: 'plastic', beta:  62.8 },
    { id: 't1', name: '小客車胎',     group: 'tire',    beta:  58.5 },
    { id: 't3', name: '廢橡膠雜料',   group: 'tire',    beta:  54.3 },
    { id: 'p4', name: '複合軟包',     group: 'plastic', beta:  47.6 },
    { id: 'p5', name: '其他雜塑',     group: 'plastic', beta:  44.1 },
    { id: 'd1', name: '建築廢木',     group: 'wood',    beta:  38.2 },
    { id: 'd2', name: '合板/夾板',    group: 'wood',    beta:  34.7 },
    { id: 'd3', name: '家具廢木',     group: 'wood',    beta:  31.5 },
    { id: 'd4', name: '木質廢料',     group: 'wood',    beta:  28.9 },
    { id: 'w1', name: '紙類廢棄物',   group: 'waste',   beta:  24.3 },
    { id: 'w2', name: '廢纖維/布料',  group: 'waste',   beta:  18.7 },
    { id: 'w4', name: '其他固廢',     group: 'waste',   beta:  12.4 },
    { id: 'w3', name: '廚餘/有機物',  group: 'waste',   beta:  -8.6 },
  ]
};

/* ─────────────────────────────────────────
   t804 — 模型版本資料
   ───────────────────────────────────────── */
const MODEL_VERSION = {
  version:   'v1.0.2',
  updated:   '2026-06-19',
  algo_rf:   'Random Forest (n=200)',
  algo_reg:  'Ridge Regression (α=0.12)',
};

let _chartFI = null;   // Feature Importance chart instance

/* ─────────────────────────────────────────
   t804 — 渲染版本 badge 列
   ───────────────────────────────────────── */
function _renderVersionBadges(containerId, algo) {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.innerHTML = `
    <span class="model-badge mb-version">🏷 ${MODEL_VERSION.version}</span>
    <span class="model-badge mb-algo">${algo}</span>
    <span class="model-badge">📅 訓練期 ${RIDGE_COEFFICIENTS.train_range}</span>
    <span class="model-badge">🔄 更新 ${MODEL_VERSION.updated}</span>
  `;
}

/* ─────────────────────────────────────────
   t802 — RF 特徵重要性橫條圖
   ───────────────────────────────────────── */
function renderFeatureImportanceChart() {
  _renderVersionBadges('rfVersionRow', MODEL_VERSION.algo_rf);

  const labels = RF_FEATURE_IMPORTANCE.map(f => `${f.name}`);
  const values = RF_FEATURE_IMPORTANCE.map(f => parseFloat((f.importance * 100).toFixed(2)));
  const colors = RF_FEATURE_IMPORTANCE.map(f => GROUP_BAR_COLOR[f.group] ?? 'rgba(100,100,100,0.8)');

  const ctxEl = document.getElementById('chartFeatureImportance');
  if (!ctxEl) return;
  if (_chartFI) { _chartFI.destroy(); _chartFI = null; }

  _chartFI = new Chart(ctxEl, {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        data:            values,
        backgroundColor: colors,
        borderRadius:    4,
        borderSkipped:   false,
      }]
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: ctx => ctx[0].label,
            label: ctx => ` 特徵重要性：${ctx.parsed.x.toFixed(2)}%`,
          }
        },
        datalabels: {
          anchor: 'end',
          align:  'end',
          color:  '#3e3e3e',
          font:   { size: 11, weight: '600' },
          formatter: v => v.toFixed(1) + '%',
        }
      },
      scales: {
        x: {
          title: { display: true, text: '重要性 (%)', color: '#808080', font: { size: 11 } },
          grid:  { color: '#efefef' },
          ticks: { color: '#6a6a6a', font: { size: 11 } },
          min: 0,
        },
        y: {
          ticks: { color: '#3e3e3e', font: { size: 12 } },
          grid:  { display: false },
        }
      },
      animation: { duration: 350 },
    },
    plugins: [ChartDataLabels],
  });
}

/* ─────────────────────────────────────────
   t803 — NCV 預測公式面板初始化
   ───────────────────────────────────────── */
function initFormulаPanel() {
  _renderVersionBadges('ridgeVersionRow', MODEL_VERSION.algo_reg);

  // 品質指標 chips
  const metricsEl = document.getElementById('modelMetrics');
  if (metricsEl) {
    const rc = RIDGE_COEFFICIENTS;
    metricsEl.innerHTML = `
      <div class="metric-chip">
        <span class="metric-chip-label">R²</span>
        <span class="metric-chip-value">${rc.r2.toFixed(3)}</span>
      </div>
      <div class="metric-chip">
        <span class="metric-chip-label">RMSE</span>
        <span class="metric-chip-value">${rc.rmse}</span>
      </div>
      <div class="metric-chip">
        <span class="metric-chip-label">MAE</span>
        <span class="metric-chip-value">${rc.mae}</span>
      </div>
      <div class="metric-chip">
        <span class="metric-chip-label">樣本數</span>
        <span class="metric-chip-value">${rc.n_samples.toLocaleString()}</span>
      </div>
    `;
  }

  // 公式文字（摘要）
  const formulaBox = document.getElementById('ncvFormulaBox');
  if (formulaBox) {
    const terms = RIDGE_COEFFICIENTS.features.slice(0, 3)
      .map(f => `${f.beta >= 0 ? '+' : ''}${f.beta} × ${f.name}`)
      .join('\n       ');
    formulaBox.innerHTML = `
NCV (kcal/kg) = ${RIDGE_COEFFICIENTS.intercept}<br>
&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;${RIDGE_COEFFICIENTS.features.slice(0,3)
  .map(f=>`${f.beta>=0?'+':''}${f.beta} × ${f.name}%`).join('<br>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;')}<br>
&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;+ &hellip; (共 ${RIDGE_COEFFICIENTS.features.length} 項)`;
  }

  // 係數表格
  const tbody = document.getElementById('coefTbody');
  if (tbody) {
    const maxBeta = Math.max(...RIDGE_COEFFICIENTS.features.map(f => Math.abs(f.beta)));
    const groupLabel = { waste:'廢棄物', plastic:'塑膠', wood:'拆木', tire:'輪胎' };
    tbody.innerHTML = RIDGE_COEFFICIENTS.features.map(f => {
      const barW = Math.round((Math.abs(f.beta) / maxBeta) * 60);
      const barColor = f.beta >= 0 ? '#1a6929' : '#922b21';
      const cls      = f.beta >= 0 ? 'coef-pos' : 'coef-neg';
      return `<tr>
        <td>${f.name}</td>
        <td>${groupLabel[f.group] ?? f.group}</td>
        <td class="${cls}">${f.beta >= 0 ? '+' : ''}${f.beta}</td>
        <td style="color:var(--gray-8);font-size:10px">kcal/kg/%</td>
        <td><span class="coef-mini-bar" style="width:${barW}px;background:${barColor};opacity:0.7"></span></td>
      </tr>`;
    }).join('');
  }

  // 折疊/展開 toggle
  const toggle = document.getElementById('formulaToggle');
  const body   = document.getElementById('formulaBody');
  if (toggle && body) {
    toggle.addEventListener('click', () => {
      const isOpen = body.classList.toggle('open');
      toggle.classList.toggle('open', isOpen);
    });
  }
}

/* ─────────────────────────────────────────
   模型透明度入口（DOMContentLoaded 呼叫）
   ───────────────────────────────────────── */
function initModelTransparency() {
  renderFeatureImportanceChart();
  initFormulаPanel();
}

/* =============================================================
   t701–t704 — 反演結果熱圖 + Top-N 原料分析
   ============================================================= */

/* ── 熱圖繪製參數 ── */
const HM = {
  cellW:   42,   // 每格寬 (px CSS)
  cellH:   34,   // 每格高
  labelW:  88,   // 列標籤寬（左側）
  labelH:  62,   // 行標籤高（頂部旋轉文字）
  padR:    10,
  padB:     6,
};

/* 分群色（對應 MATERIAL_GROUPS[].id → Chart.js 橫條顏色） */
const GROUP_BAR_COLOR = {
  waste:   'rgba(44,  62,  80, 0.85)',
  plastic: 'rgba(26,  82, 118, 0.85)',
  wood:    'rgba(21,  67,  96, 0.85)',
  tire:    'rgba(66,  73,  73, 0.85)',
};

let _heatmapData = null;   // 最後一次建立的 pivot table
let _chartTopMat = null;   // Chart.js 實例
let _topMatN     = 5;      // 目前 Top-N 選擇

/* ─────────────────────────────────────────
   t701 — 建立 pivot table
   rows: 配料方案, cols: 16 種原料, values: 各原料比例 (%)
   ───────────────────────────────────────── */
function buildHeatmapData() {
  if (!state.origRatios || !state.aiRatios) return null;

  const scenarios = [
    { label: '原始配料', ratios: state.origRatios },
    { label: 'AI 建議',  ratios: state.aiRatios   },
    { label: '用戶調整', ratios: state.userRatios ?? state.aiRatios },
  ];

  // 建立 16 種原料的 meta list（含 groupId, mapTo）
  const allMats = MATERIAL_GROUPS.flatMap(g =>
    g.materials.map(m => ({ ...m, groupId: g.id, mapTo: g.mapTo, groupLabel: g.label }))
  );

  // 計算每個 source（s1/s2/s3）的總重量（可能跨多個分群，例如 plastic+tire → s1）
  const srcTotal = { s1: 0, s2: 0, s3: 0 };
  for (const g of MATERIAL_GROUPS) {
    for (const m of g.materials) {
      srcTotal[g.mapTo] = (srcTotal[g.mapTo] ?? 0) + (state.materialWeights[m.id] ?? 0);
    }
  }

  let maxVal = 0;

  const rows = scenarios.map(sc => {
    const values = allMats.map(mat => {
      const st        = srcTotal[mat.mapTo] ?? 0;
      const matWeight = state.materialWeights[mat.id] ?? 0;
      const srcRatio  = sc.ratios[mat.mapTo] ?? 0;
      // 依此原料佔該 source 總重量的比例，分配 source 比例
      // 確保所有原料比例之和 = Σ srcRatio = 100%
      const ratio = st > 0 ? (matWeight / st) * srcRatio : 0;
      if (ratio > maxVal) maxVal = ratio;
      return ratio;
    });
    return { label: sc.label, values };
  });

  return { rows, cols: allMats, maxVal };
}

/* ─────────────────────────────────────────
   t702 — Canvas 熱圖渲染
   ───────────────────────────────────────── */
function renderHeatmap() {
  const data = buildHeatmapData();
  if (!data) return;
  _heatmapData = data;

  const canvas = document.getElementById('heatmapCanvas');
  if (!canvas) return;

  const dpr   = window.devicePixelRatio || 1;
  const nRows = data.rows.length;
  const nCols = data.cols.length;

  const cssW = HM.labelW + nCols * HM.cellW + HM.padR;
  const cssH = HM.labelH + nRows * HM.cellH + HM.padB;

  canvas.style.width  = cssW + 'px';
  canvas.style.height = cssH + 'px';
  canvas.width  = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);

  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, cssW, cssH);

  // ── 繪製格子 ──
  data.rows.forEach((row, ri) => {
    row.values.forEach((val, ci) => {
      const x = HM.labelW + ci * HM.cellW;
      const y = HM.labelH + ri * HM.cellH;

      // 灰階色：0% → #F5F5F5  max% → #1E1E1E
      const intensity = data.maxVal > 0 ? val / data.maxVal : 0;
      const c = Math.round(245 - intensity * 215);
      ctx.fillStyle = `rgb(${c},${c},${c})`;
      ctx.fillRect(x + 1, y + 1, HM.cellW - 2, HM.cellH - 2);

      // 數值標籤（≥ 0.5% 才顯示）
      if (val >= 0.5) {
        ctx.fillStyle = intensity > 0.52 ? '#ffffff' : '#2c2c2c';
        ctx.font = `bold 10px Inter, sans-serif`;
        ctx.textAlign    = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(val.toFixed(1) + '%', x + HM.cellW / 2, y + HM.cellH / 2);
      }
    });
  });

  // ── 格線 ──
  ctx.strokeStyle = '#e3e3e3';
  ctx.lineWidth   = 0.5;
  for (let ci = 0; ci <= nCols; ci++) {
    const x = HM.labelW + ci * HM.cellW + 0.5;
    ctx.beginPath(); ctx.moveTo(x, HM.labelH); ctx.lineTo(x, HM.labelH + nRows * HM.cellH); ctx.stroke();
  }
  for (let ri = 0; ri <= nRows; ri++) {
    const y = HM.labelH + ri * HM.cellH + 0.5;
    ctx.beginPath(); ctx.moveTo(HM.labelW, y); ctx.lineTo(HM.labelW + nCols * HM.cellW, y); ctx.stroke();
  }

  // ── 列標籤（方案名稱）──
  ctx.fillStyle    = '#3e3e3e';
  ctx.font         = '12px Inter, "Noto Sans TC", sans-serif';
  ctx.textAlign    = 'right';
  ctx.textBaseline = 'middle';
  data.rows.forEach((row, ri) => {
    const y = HM.labelH + ri * HM.cellH + HM.cellH / 2;
    ctx.fillText(row.label, HM.labelW - 8, y);
  });

  // ── 行標籤（原料代碼，旋轉 -45°）──
  ctx.save();
  ctx.fillStyle    = '#6a6a6a';
  ctx.font         = '11px Inter, "Noto Sans TC", sans-serif';
  ctx.textAlign    = 'left';
  ctx.textBaseline = 'middle';
  data.cols.forEach((mat, ci) => {
    const cx = HM.labelW + ci * HM.cellW + HM.cellW / 2;
    ctx.save();
    ctx.translate(cx, HM.labelH - 8);
    ctx.rotate(-Math.PI / 4);
    ctx.fillText(mat.code, 0, 0);
    ctx.restore();
  });
  ctx.restore();

  // ── 色階 Legend 文字 ──
  const hlHi = document.getElementById('hlHi');
  if (hlHi) hlHi.textContent = `高 ${data.maxVal.toFixed(1)}%`;

  // ── 顯示 Section ──
  document.getElementById('section-heatmap')?.classList.remove('hidden');
}

/* ─────────────────────────────────────────
   t704 — Canvas hover tooltip
   ───────────────────────────────────────── */
function _onHeatmapMouseMove(event) {
  if (!_heatmapData) return;
  const canvas  = document.getElementById('heatmapCanvas');
  const tooltip = document.getElementById('heatmapTooltip');
  if (!canvas || !tooltip) return;

  const rect = canvas.getBoundingClientRect();
  const mx   = event.clientX - rect.left;
  const my   = event.clientY - rect.top;
  const ci   = Math.floor((mx - HM.labelW) / HM.cellW);
  const ri   = Math.floor((my - HM.labelH) / HM.cellH);

  if (ci < 0 || ci >= _heatmapData.cols.length || ri < 0 || ri >= _heatmapData.rows.length) {
    tooltip.style.display = 'none';
    return;
  }

  const mat = _heatmapData.cols[ci];
  const row = _heatmapData.rows[ri];
  const val = row.values[ci];

  tooltip.innerHTML = `
    <strong>${mat.name}</strong><br>
    <span style="opacity:.7">${mat.groupLabel} · ${mat.code}</span><br>
    ${row.label}：<strong>${val.toFixed(2)}%</strong>
  `;

  // 跟隨滑鼠（fixed 定位）
  let tx = event.clientX + 14;
  let ty = event.clientY - 12;
  // 防止超出右側
  if (tx + 180 > window.innerWidth) tx = event.clientX - 190;
  tooltip.style.display = 'block';
  tooltip.style.left    = tx + 'px';
  tooltip.style.top     = ty + 'px';
}

/* ─────────────────────────────────────────
   t703 — Top-N 原料橫條圖（依分群上色）
   ───────────────────────────────────────── */
function renderTopMatChart(n) {
  _topMatN = n;
  if (!_heatmapData) return;

  // 以 AI 建議方案的比例排序
  const aiRow = _heatmapData.rows.find(r => r.label === 'AI 建議') ?? _heatmapData.rows[0];
  const ranked = _heatmapData.cols
    .map((mat, i) => ({ mat, val: aiRow.values[i] }))
    .sort((a, b) => b.val - a.val)
    .slice(0, n);

  const labels = ranked.map(r => `${r.mat.code}  ${r.mat.name}`);
  const values = ranked.map(r => parseFloat(r.val.toFixed(2)));
  const colors = ranked.map(r => GROUP_BAR_COLOR[r.mat.groupId] ?? 'rgba(100,100,100,0.8)');

  // 更新 Top-N 標題與 Tab 狀態
  const elN = document.getElementById('topMatN');
  if (elN) elN.textContent = n;
  document.querySelectorAll('.top-tab').forEach(btn => {
    btn.classList.toggle('active', parseInt(btn.dataset.n) === n);
  });

  const ctxEl = document.getElementById('chartTopMat');
  if (!ctxEl) return;

  if (_chartTopMat) { _chartTopMat.destroy(); _chartTopMat = null; }

  _chartTopMat = new Chart(ctxEl, {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        data:            values,
        backgroundColor: colors,
        borderRadius:    4,
        borderSkipped:   false,
      }]
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: ctx => ctx[0].label.replace(/\s+/, ' '),
            label: ctx => ` AI 建議比例：${ctx.parsed.x.toFixed(2)}%`,
          }
        },
        datalabels: {
          anchor: 'end',
          align:  'end',
          color:  '#3e3e3e',
          font:   { size: 11, weight: '600' },
          formatter: v => v.toFixed(1) + '%',
        }
      },
      scales: {
        x: {
          title: { display: true, text: '比例 (%)', color: '#808080', font: { size: 11 } },
          grid:  { color: '#efefef' },
          ticks: { color: '#6a6a6a', font: { size: 11 } },
          min:   0,
        },
        y: {
          ticks: { color: '#3e3e3e', font: { size: 12 } },
          grid:  { display: false },
        }
      },
      animation: { duration: 280 },
    },
    plugins: [ChartDataLabels],
  });

  document.getElementById('section-topmat')?.classList.remove('hidden');
}

/* ─────────────────────────────────────────
   熱圖 + Top-N 事件綁定（由 setupEventListeners 呼叫）
   ───────────────────────────────────────── */
function _setupHeatmapEvents() {
  const canvas = document.getElementById('heatmapCanvas');
  if (canvas) {
    canvas.addEventListener('mousemove',  _onHeatmapMouseMove);
    canvas.addEventListener('mouseleave', () => {
      const t = document.getElementById('heatmapTooltip');
      if (t) t.style.display = 'none';
    });
  }

  document.querySelectorAll('.top-tab').forEach(btn => {
    btn.addEventListener('click', () => renderTopMatChart(parseInt(btn.dataset.n)));
  });
}

function renderHistoryTable() {
  const tbody = document.getElementById('historyTbody');
  if (!tbody) return;

  const from = document.getElementById('histDateFrom')?.value;
  const to   = document.getElementById('histDateTo')?.value;

  let filtered = historyData;
  // 日期比較：統一用 ISO 字串前綴
  if (from) filtered = filtered.filter(r => r.timestamp.slice(0, 10) >= from);
  if (to)   filtered = filtered.filter(r => r.timestamp.slice(0, 10) <= to);

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr class="hist-empty"><td colspan="9">尚無資料，請先執行 AI 優化並確認儲存。</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map(r => {
    const ncvSign  = r.ncvImprovement >= 0 ? '+' : '';
    const moistSign = r.moistureImprovement >= 0 ? '−' : '+';
    const ncvColor  = r.ncvImprovement >= 0 ? 'var(--gray-12)' : 'var(--gray-8)';
    const moistColor = r.moistureImprovement >= 0 ? 'var(--gray-12)' : 'var(--gray-8)';
    return `
      <tr>
        <td>${r.date}</td>
        <td style="font-feature-settings:'tnum'">${r.finalRatios.s1.toFixed(1)}</td>
        <td style="font-feature-settings:'tnum'">${r.finalRatios.s2.toFixed(1)}</td>
        <td style="font-feature-settings:'tnum'">${r.finalRatios.s3.toFixed(1)}</td>
        <td style="font-feature-settings:'tnum'">${Math.round(r.origQuality.ncv).toLocaleString('zh-TW')}</td>
        <td style="font-feature-settings:'tnum'">${Math.round(r.finalQuality.ncv).toLocaleString('zh-TW')}</td>
        <td style="color:${ncvColor};font-feature-settings:'tnum'">${ncvSign}${r.ncvImprovement.toFixed(0)}</td>
        <td style="color:${moistColor};font-feature-settings:'tnum'">${moistSign}${Math.abs(r.moistureImprovement).toFixed(1)}%</td>
        <td style="font-size:12px;color:var(--gray-9);max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"
            title="${escapeHtml(r.explanation)}">${escapeHtml(r.explanation.slice(0, 55))}…</td>
      </tr>
    `;
  }).join('');
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ─────────────────────────────────────────
   CO₂ 碳排效益計算
   原理：熱值提升 → 同等能量需要較少燃料 → 化石碳排降低
   排放因子（混合廢棄物燃料化石碳部分）：0.8 tCO₂/t SRF
   ─────────────────────────────────────────  */
const CO2_EMISSION_FACTOR = 0.8; // tCO₂ / t SRF（台灣廢棄物燃料估算中位數）

function calcCO2Savings(origQ, userQ, totalTons) {
  if (!origQ || !userQ || origQ.ncv <= 0 || userQ.ncv <= 0 || totalTons <= 0) return 0;
  // 熱值提升代表相同進料量可多輸出的能量百分比
  const efficiencyGain = (userQ.ncv - origQ.ncv) / origQ.ncv;
  // 換算成每日省下的燃料噸數
  const fuelSavedTons = totalTons * efficiencyGain;
  return Math.max(0, fuelSavedTons * CO2_EMISSION_FACTOR);
}

/** 更新 AI 說明區的 CO₂ 效益顯示 */
function _updateCO2Display(origQ, userQ) {
  const el = document.getElementById('co2SavingsValue');
  if (!el) return;
  const totalTons = (state.weights.s1 || 0) + (state.weights.s2 || 0) + (state.weights.s3 || 0);
  const saved = calcCO2Savings(origQ, userQ, totalTons);
  el.textContent = saved >= 0.01
    ? `${saved.toFixed(2)} tCO₂`
    : '< 0.01 tCO₂';
  el.closest('.co2-row')?.classList.toggle('positive', saved > 0);
}

/* =============================================================
   t1001–t1004 — 報表匯出（PDF + Excel）
   ============================================================= */

const PLANT_NAME  = 'SRF 處理廠';          // ponytail: 可改為從 config 讀取
const APP_VERSION = 'v1.0.0';

/* ── 共用：取當日操作員資訊 ── */
function _getOperatorInfo() {
  try {
    const s = typeof SRFAuth !== 'undefined' ? SRFAuth.getSession() : null;
    if (s) return `${s.name}（${s.code}）`;
  } catch (_) { /* noop */ }
  return '未登入';
}

/* ─────────────────────────────────────────
   t1002 + t1004 — 填充隱藏報表 div
   ───────────────────────────────────────── */
function _populateReportDiv() {
  const today = new Date().toLocaleDateString('zh-TW', { year:'numeric', month:'2-digit', day:'2-digit' });
  const genTime = new Date().toLocaleString('zh-TW', { hour12: false });

  // 頁首（t1004）
  document.getElementById('prPlantName').textContent = `廠區：${PLANT_NAME}`;
  document.getElementById('prDate').textContent      = today;
  document.getElementById('prOperator').textContent  = _getOperatorInfo();
  document.getElementById('prVersion').textContent   = APP_VERSION;
  document.getElementById('prGenTime').textContent   = genTime;

  // 原料投入表
  const tbody = document.getElementById('prMatBody');
  tbody.innerHTML = '';
  let grandTotalPr = 0;
  const weights = state.materialWeights || {};
  (MATERIAL_GROUPS || []).forEach(g => {
    const groupTotal = g.materials.reduce((s, m) => s + (weights[m.id] ?? 0), 0);
    grandTotalPr += groupTotal;
    g.materials.forEach((m, i) => {
      const row = document.createElement('tr');
      const w   = weights[m.id] ?? 0;
      if (i === 0 && g.materials.length > 1) {
        row.innerHTML = `
          <td rowspan="${g.materials.length}" style="font-weight:700;background:#f5f5f5">${g.label}</td>
          <td>${m.name}</td><td>${w.toFixed(1)}</td><td>—</td>`;
      } else if (i === 0) {
        row.innerHTML = `
          <td style="font-weight:700;background:#f5f5f5">${g.label}</td>
          <td>${m.name}</td><td>${w.toFixed(1)}</td><td>—</td>`;
      } else {
        row.innerHTML = `<td>${m.name}</td><td>${w.toFixed(1)}</td><td>—</td>`;
      }
      tbody.appendChild(row);
    });
    // 分群小計列
    const subtRow = document.createElement('tr');
    const allW = grandTotalPr > 0 ? (groupTotal / grandTotalPr * 100) : 0;
    subtRow.className = 'pr-highlight';
    subtRow.innerHTML = `<td colspan="2" style="text-align:right;font-style:italic">小計</td>
                         <td>${groupTotal.toFixed(1)}</td>
                         <td>${allW.toFixed(1)}%</td>`;
    tbody.appendChild(subtRow);
  });
  // 總計列（重新算比例用正確分母）
  (MATERIAL_GROUPS || []).forEach(g => {
    g.materials.forEach(m => {
      const w = weights[m.id] ?? 0;
      // 回填 % 到各 "—" 的格子（簡化：只更新小計即可）
    });
  });

  // AI 建議配比
  const ratioRow = document.getElementById('prRatioRow');
  ratioRow.innerHTML = '';
  const aiR = state.aiRatios || {};
  [['S1','來源一'], ['S2','來源二'], ['S3','來源三']].forEach(([key, label]) => {
    const pct = aiR[key.toLowerCase()] ?? 0;
    const item = document.createElement('div');
    item.className = 'pr-ratio-item';
    item.innerHTML = `<div class="pr-ratio-key">${label}（${key}）</div>
                      <div class="pr-ratio-val">${pct.toFixed(1)}<span class="pr-ratio-pct"> %</span></div>`;
    ratioRow.appendChild(item);
  });

  // 品質預測
  const qGrid = document.getElementById('prQualityGrid');
  qGrid.innerHTML = '';
  const q = state.userQuality || state.origQuality || {};
  const qItems = [
    { label:'熱值（NCV）', val: q.ncv      != null ? q.ncv.toLocaleString()     : '—', unit:'kcal/kg' },
    { label:'水分',        val: q.moisture != null ? q.moisture.toFixed(1)      : '—', unit:'%'       },
    { label:'氫',          val: q.hydrogen != null ? q.hydrogen.toFixed(1)      : '—', unit:'%'       },
    { label:'汞',          val: q.mercury  != null ? q.mercury.toFixed(3)       : '—', unit:'mg/kg'   },
  ];
  qItems.forEach(qi => {
    const div = document.createElement('div');
    div.className = 'pr-quality-item';
    div.innerHTML = `<div class="pr-quality-label">${qi.label}</div>
                     <div class="pr-quality-val">${qi.val} <span class="pr-quality-unit">${qi.unit}</span></div>`;
    qGrid.appendChild(div);
  });

  // 模型資訊（t1004）
  const mRow = document.getElementById('prModelRow');
  mRow.innerHTML = '';
  const mv = typeof MODEL_VERSION !== 'undefined' ? MODEL_VERSION : {};
  [['RF', mv.rf || {}], ['Ridge', mv.ridge || {}]].forEach(([name, info]) => {
    const div = document.createElement('div');
    div.className = 'pr-model-badge';
    div.innerHTML = `<div class="pr-model-name">${name} ${info.version ?? ''}</div>
                     <div style="color:#555">訓練期：${info.trainPeriod ?? '—'}</div>
                     <div style="color:#555">更新：${info.updatedAt ?? '—'}</div>`;
    mRow.appendChild(div);
  });
}

/* ─────────────────────────────────────────
   t1002 — 匯出 PDF 日報（html2canvas → jsPDF）
   ───────────────────────────────────────── */
async function exportPdfReport() {
  if (!state.aiRatios) { showToast('請先執行 AI 優化再匯出'); return; }
  if (!window.jspdf || !window.html2canvas) {
    showToast('PDF 函式庫尚未載入，請稍後再試'); return;
  }

  const btn = document.getElementById('btnExportPdf');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ 生成中…'; }

  try {
    _populateReportDiv();

    // 讓瀏覽器完成 layout
    await new Promise(r => setTimeout(r, 100));

    const reportEl = document.getElementById('pdf-report');
    const canvas   = await html2canvas(reportEl, {
      scale:           2,
      useCORS:         true,
      allowTaint:      true,
      backgroundColor: '#ffffff',
      logging:         false,
    });

    const { jsPDF } = window.jspdf;
    const PDF_W_MM  = 210;
    const PDF_H_MM  = 297;
    const imgW      = canvas.width;
    const imgH      = canvas.height;
    // 像素 → mm（96dpi，1px = 0.264583mm）
    const px2mm     = 0.264583 / 2;  // ÷2 因為 scale:2
    const pdfImgH   = imgH * px2mm;
    const pageH     = PDF_H_MM - 20; // 上下各留 10mm

    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const imgData = canvas.toDataURL('image/jpeg', 0.95);

    let yOffset = 0;
    let firstPage = true;
    while (yOffset < pdfImgH) {
      if (!firstPage) doc.addPage();
      // 計算裁切區域 (canvas pixel 座標)
      const srcY     = Math.round(yOffset / px2mm);
      const srcH     = Math.min(Math.round(pageH  / px2mm), imgH - srcY);
      const tmpCanvas = document.createElement('canvas');
      tmpCanvas.width  = imgW;
      tmpCanvas.height = srcH;
      tmpCanvas.getContext('2d').drawImage(canvas, 0, srcY, imgW, srcH, 0, 0, imgW, srcH);
      const pageData = tmpCanvas.toDataURL('image/jpeg', 0.95);
      const pageImgH = srcH * px2mm;
      doc.addImage(pageData, 'JPEG', 5, 10, PDF_W_MM - 10, pageImgH);
      yOffset    += pageH;
      firstPage   = false;
    }

    const dateStr = new Date().toISOString().slice(0, 10);
    doc.save(`SRF_日報_${dateStr}.pdf`);
    showToast('✓ PDF 已下載');
  } catch (err) {
    console.error('[exportPdf]', err);
    showToast('PDF 生成失敗，請確認瀏覽器允許下載');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '📄 匯出 PDF 日報'; }
  }
}

/* ─────────────────────────────────────────
   t1003 — 匯出 Excel（SheetJS）
   ─────────────────────────────────────────
   Sheet 1: 當日配方 & 品質
   Sheet 2: 場景比較（若 ≥ 2 個）
   ───────────────────────────────────────── */
function exportExcel() {
  if (!window.XLSX) { showToast('Excel 函式庫尚未載入，請稍後再試'); return; }

  const wb = XLSX.utils.book_new();

  /* ── Sheet 1：當日配方 ── */
  const s1Rows = [
    ['SRF 配方優化日報'],
    ['廠區', PLANT_NAME, '日期', new Date().toLocaleDateString('zh-TW'), '操作員', _getOperatorInfo()],
    [],
    ['── 原料投入 ──'],
    ['分群', '原料名稱', '重量 (t)', '佔比 (%)'],
  ];
  const weights = state.materialWeights || {};
  let grandT = 0;
  (MATERIAL_GROUPS || []).forEach(g => {
    const groupT = g.materials.reduce((s, m) => s + (weights[m.id] ?? 0), 0);
    grandT += groupT;
    g.materials.forEach(m => s1Rows.push([g.label, m.name, weights[m.id] ?? 0, '']));
    s1Rows.push(['', `── ${g.label} 小計`, groupT.toFixed(1), '']);
  });
  // 回填 %（重掃一次）
  let idx = 5;
  (MATERIAL_GROUPS || []).forEach(g => {
    g.materials.forEach(m => {
      if (grandT > 0) s1Rows[idx][3] = ((weights[m.id] ?? 0) / grandT * 100).toFixed(1) + '%';
      idx++;
    });
    idx++; // 小計列
  });
  s1Rows.push(['', '── 總計', grandT.toFixed(1), '100.0%']);
  s1Rows.push([]);
  s1Rows.push(['── AI 優化建議配比 ──']);
  const aiR = state.aiRatios || {};
  s1Rows.push(['來源一 (S1)', (aiR.s1 ?? '—') + '%', '來源二 (S2)', (aiR.s2 ?? '—') + '%', '來源三 (S3)', (aiR.s3 ?? '—') + '%']);
  s1Rows.push([]);
  s1Rows.push(['── 品質預測結果 ──']);
  const q = state.userQuality || state.origQuality || {};
  s1Rows.push(['熱值 NCV (kcal/kg)', q.ncv ?? '—']);
  s1Rows.push(['水分 (%)',           q.moisture != null ? q.moisture.toFixed(1) : '—']);
  s1Rows.push(['氫 (%)',             q.hydrogen != null ? q.hydrogen.toFixed(1) : '—']);
  s1Rows.push(['汞 (mg/kg)',         q.mercury  != null ? q.mercury.toFixed(3)  : '—']);
  s1Rows.push([]);
  s1Rows.push(['── 模型資訊 ──']);
  const mv = typeof MODEL_VERSION !== 'undefined' ? MODEL_VERSION : {};
  s1Rows.push(['RF 版本', mv.rf?.version ?? '—', '訓練期', mv.rf?.trainPeriod ?? '—', '更新日', mv.rf?.updatedAt ?? '—']);
  s1Rows.push(['Ridge 版本', mv.ridge?.version ?? '—', '訓練期', mv.ridge?.trainPeriod ?? '—', '更新日', mv.ridge?.updatedAt ?? '—']);

  const ws1 = XLSX.utils.aoa_to_sheet(s1Rows);
  ws1['!cols'] = [{ wch: 16 }, { wch: 18 }, { wch: 14 }, { wch: 12 }, { wch: 16 }, { wch: 20 }];
  XLSX.utils.book_append_sheet(wb, ws1, '當日配方');

  /* ── Sheet 2：場景比較（≥ 2 個才建立）── */
  const scenarios = state.scenarios ?? [];
  if (scenarios.length >= 2) {
    const metrics = [
      { label: '熱值 NCV (kcal/kg)', key: 'ncv',      fmt: v => v },
      { label: '水分 (%)',           key: 'moisture',  fmt: v => v.toFixed(1) },
      { label: '氫 (%)',             key: 'hydrogen',  fmt: v => v.toFixed(1) },
      { label: '汞 (mg/kg)',         key: 'mercury',   fmt: v => v.toFixed(3) },
    ];
    const s2Rows = [
      ['場景名稱', ...scenarios.map(s => s.name)],
      [],
      ['── 投入總量 (t) ──', ...scenarios.map(s =>
        (MATERIAL_GROUPS || []).reduce((tot, g) =>
          tot + g.materials.reduce((st, m) => st + (s.materialWeights[m.id] ?? 0), 0), 0
        ).toFixed(1)
      )],
      [],
      ['── 品質指標 ──'],
      ...metrics.map(mt => [
        mt.label,
        ...scenarios.map(s => {
          const v = s.userQuality?.[mt.key];
          return v != null ? mt.fmt(v) : '—';
        }),
      ]),
      [],
      ['── AI 建議配比 ──'],
      ['S1 (%)', ...scenarios.map(s => s.aiRatios?.s1?.toFixed(1) ?? '—')],
      ['S2 (%)', ...scenarios.map(s => s.aiRatios?.s2?.toFixed(1) ?? '—')],
      ['S3 (%)', ...scenarios.map(s => s.aiRatios?.s3?.toFixed(1) ?? '—')],
    ];
    const ws2 = XLSX.utils.aoa_to_sheet(s2Rows);
    ws2['!cols'] = [{ wch: 20 }, ...scenarios.map(() => ({ wch: 16 }))];
    XLSX.utils.book_append_sheet(wb, ws2, '場景比較');
  }

  const dateStr = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `SRF_配方報表_${dateStr}.xlsx`);
  showToast('✓ Excel 已下載');
}

/* ─────────────────────────────────────────
   t1003 — 歷史記錄表格匯出 Excel
   ───────────────────────────────────────── */
function exportHistoryExcel() {
  if (!window.XLSX) { showToast('Excel 函式庫尚未載入，請稍後再試'); return; }

  const table = document.getElementById('historyTable');
  if (!table) { showToast('找不到歷史記錄表格'); return; }

  const rows = [];
  table.querySelectorAll('tr').forEach(tr => {
    rows.push([...tr.querySelectorAll('th,td')].map(c => c.innerText.trim()));
  });

  if (rows.length <= 1) { showToast('歷史記錄為空，無法匯出'); return; }

  const ws  = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = rows[0].map(() => ({ wch: 16 }));
  const wb  = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '歷史記錄');

  const dateStr = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `SRF_歷史記錄_${dateStr}.xlsx`);
  showToast('✓ 歷史 Excel 已下載');
}

/* ─────────────────────────────────────────
   Toast 通知
   ───────────────────────────────────────── */
function showToast(msg) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = msg;
  toast.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3200);
}
