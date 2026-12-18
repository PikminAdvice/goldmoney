// Gold有錢 - AI美股戰情室 v4.261218.1700
// 前端核心引擎模組：app-core.js
// 職責：狀態與金鑰管理、投資組合精算、碎股過濾、Wilder 技術指標、Finnhub/TwelveData 行情、
//      GitHub Gist v4 雙檔同步、免費主力 4-hydrogen + 純手動 Pro 深度策略分析引擎、掛單差異比對與排程/推播核心

// =========================================================================
// 0. 系統常數、安全金鑰儲存（排除雲端同步）與初始狀態
// =========================================================================
const APP_VERSION = 'v4.261218.1700';
const STORAGE_KEY = 'gold_us_stock_state_v4';
const SECRETS_STORAGE_KEY = 'gold_us_stock_secrets_v2';
const MAX_UNDO_STEPS = 30;
const INITIAL_SNAPSHOT_NET_WORTH = 51059.63;
const DUST_POSITION_USD = 50; // 低於 $50 美元的殘留碎股（如 0.00457 股）策略面視同空手

// 真實六維加權比重（總和 = 1.00）
const SCORE_WEIGHTS = {
  fundamentals: 0.20,
  valuation: 0.20,
  technicals: 0.20,
  moat: 0.15,
  earnings: 0.15,
  macro: 0.10
};

const CHART_COLORS = ['#3B82F6', '#00D084', '#F59E0B', '#A855F7', '#EC4899', '#06B6D4', '#94A3B8'];

const USER_STATE_FILE = 'gold_us_stock_state.json';
const AI_RESULT_FILE = 'gold_ai_result.json';

// 2026–2027 美股（NYSE / NASDAQ）國定休市日（YYYY-MM-DD，美東日期）
const US_MARKET_HOLIDAYS = new Set([
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25',
  '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31',
  '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24'
]);

const US_EARLY_CLOSE_DAYS = new Set(['2026-11-27', '2026-12-24', '2027-11-26']);

const DEFAULT_SETTINGS = {
  maxSingleStockPct: 55,
  maxBuyPositionPct: 25,
  minBuyOrderAmount: 1000,
  maxMarginPct: 20,
  minCashThreshold: 5000,
  defaultBuyAlloc: 6000,
  deadbandPct: 1.0,
  pushHideAmounts: true,
  actionStaleHours: 2,
  initialCapital: 51059.63
};

const DEFAULT_SECRETS = {
  finnhubApiKey: '',
  twelveDataApiKey: '',
  geminiApiKey: '',
  geminiModel: 'gemini-4-hydrogen',
  proModel: 'gemini-4-hydrogen',
  enableGoogleSearch: true,
  githubToken: '',
  gistId: '',
  cloudSyncEnabled: false,
  ntfyServer: 'https://ntfy.sh',
  ntfyTopic: '',
  ntfyToken: '',
  pushEnabled: true,
  autoScheduleEnabled: true
};

const DEFAULT_STATE = {
  activeView: 'radar',
  selectedTicker: 'MU',
  tvInterval: 'D',
  baselineCash: 326.03,
  cash: 326.03,
  netWorthAdjust: 0,
  calibratedAt: '2026-12-12 03:06',
  realizedPnl: 0,
  aiLastSummary: '',
  aiLastSummaryTime: '',
  aiLastUpdatedMs: 0,
  proLastReport: '',
  proLastReportTime: '',
  lastMergedCloudAiMs: 0,
  previousAiSnapshot: null,
  dismissedDiffKeys: [],
  schemaVersion: 4,
  updatedAtMs: 0,
  settings: { ...DEFAULT_SETTINGS },
  cashFlows: [],
  lastAutoRunMeta: null,
  lastScheduledSlotKey: '',
  latestNotification: null,
  dismissedNotificationId: '',
  sourceHealth: {},
  failureAlertState: { isFailing: false, lastError: null, failedAt: null },
  equityHistory: [
    { dateKey: '2026-12-08', label: '12/08 初始', value: 51059.63 }
  ],
  baselineHoldings: {
    MU: { shares: 65.00457, avgCost: 759.55 },
    SPCX: { shares: 30, avgCost: 183.00 },
    AVGO: { shares: 0, avgCost: 0 },
    PLTR: { shares: 0, avgCost: 0 },
    NVDA: { shares: 0, avgCost: 0 }
  },
  pendingOrders: [],
  trades: [],
  stocks: [
    {
      ticker: 'MU',
      name: '美光科技',
      sector: 'AI 記憶體 / HBM / 車規 LPDDR6',
      price: 759.41,
      prevClose: 709.80,
      shares: 65.00457,
      avgCost: 759.55,
      buyTarget: 712.00,
      sellTarget: 759.00,
      stopLoss: 698.00,
      suggestedAction: 'SELL',
      suggestedShares: 33,
      targetWeight: 42,
      badgeText: '優先減碼鎖利',
      badgeTone: 'amber',
      isLive: false,
      catalyst: '車規 LPDDR6 出貨 + 庫藏股授權解禁 + 記憶體週期擴張',
      instruction: '優先掛 90 天 GTC 限價賣出 33 股 @ $759.00，回收 ~$25,047 真實現金降低單股集中度；剩餘部位持續追蹤財報與 HBM 動能，跌破 $698.00 防守。',
      scores: { fundamentals: 92, valuation: 90, moat: 86, earnings: 88, technicals: 84, macro: 88 },
      baseScores: { fundamentals: 92, valuation: 90, moat: 86, earnings: 88, technicals: 84, macro: 88 },
      metrics: null,
      technicalsData: null,
      history30: [759.41],
      historySource: 'local'
    },
    {
      ticker: 'AVGO',
      name: '博通',
      sector: '客製化 AI ASIC / 網通晶片',
      price: 353.00,
      prevClose: 322.67,
      shares: 0,
      avgCost: 0,
      buyTarget: 336.00,
      sellTarget: 356.00,
      stopLoss: 318.00,
      suggestedAction: 'BUY',
      suggestedShares: 22,
      targetWeight: 18,
      badgeText: '財報強勢回踩',
      badgeTone: 'green',
      isLive: false,
      catalyst: '雲端巨頭客製化 AI ASIC 訂單強勁 + 網通高毛利護城河',
      instruction: '嚴禁追高！等待跳空缺口回測，設定 90 天 GTC 限價買進 22 股 @ $336.00（約 $7,392），成交後再依最新盤勢補掛停利賣單 @ $356.00，跌破 $318.00 防守。',
      scores: { fundamentals: 95, valuation: 82, moat: 94, earnings: 96, technicals: 90, macro: 90 },
      baseScores: { fundamentals: 95, valuation: 82, moat: 94, earnings: 96, technicals: 90, macro: 90 },
      metrics: null,
      technicalsData: null,
      history30: [353.00],
      historySource: 'local'
    },
    {
      ticker: 'PLTR',
      name: 'Palantir',
      sector: '企業 AI 作業系統 / 國防情報',
      price: 180.18,
      prevClose: 181.25,
      shares: 0,
      avgCost: 0,
      buyTarget: 176.50,
      sellTarget: 187.10,
      stopLoss: 167.00,
      suggestedAction: 'BUY',
      suggestedShares: 42,
      targetWeight: 18,
      badgeText: '高勝率波段機',
      badgeTone: 'green',
      isLive: false,
      catalyst: '企業 AIP 商業營收高速成長 + 高毛利率與強動能結構',
      instruction: '標準區間波段操作：設定 90 天 GTC 限價買進 42 股 @ $176.50（約 $7,413），成交後補掛停利賣單 @ $187.10，防守停損 $167.00。',
      scores: { fundamentals: 88, valuation: 72, moat: 90, earnings: 92, technicals: 89, macro: 86 },
      baseScores: { fundamentals: 88, valuation: 72, moat: 90, earnings: 92, technicals: 89, macro: 86 },
      metrics: null,
      technicalsData: null,
      history30: [180.18],
      historySource: 'local'
    },
    {
      ticker: 'SPCX',
      name: 'SpaceX',
      sector: '商業航太 / 星鏈低軌衛星',
      price: 139.25,
      prevClose: 137.98,
      shares: 30,
      avgCost: 183.00,
      buyTarget: 131.50,
      sellTarget: 152.00,
      stopLoss: 124.00,
      suggestedAction: 'HOLD',
      suggestedShares: 30,
      targetWeight: 14,
      badgeText: '利空出盡打底',
      badgeTone: 'blue',
      isLive: false,
      catalyst: '全球商業火箭發射與星鏈低軌衛星壟斷壁壘',
      instruction: '現有 30 股續抱並掛 90 天 GTC 反彈減虧賣單 @ $152.00，跌破 $124.00 嚴守防守。',
      scores: { fundamentals: 84, valuation: 74, moat: 98, earnings: 80, technicals: 76, macro: 85 },
      baseScores: { fundamentals: 84, valuation: 74, moat: 98, earnings: 80, technicals: 76, macro: 85 },
      metrics: null,
      technicalsData: null,
      history30: [139.25],
      historySource: 'local'
    },
    {
      ticker: 'NVDA',
      name: '輝達',
      sector: 'AI 算力晶片龍頭',
      price: 127.91,
      prevClose: 125.56,
      shares: 0,
      avgCost: 0,
      buyTarget: 122.00,
      sellTarget: 136.00,
      stopLoss: 118.00,
      suggestedAction: 'WATCH',
      suggestedShares: 0,
      targetWeight: 0,
      badgeText: '暫緩觀察',
      badgeTone: 'red',
      isLive: false,
      catalyst: '監管與出口流向消息壓抑短線籌碼，靜待轉強確認',
      instruction: '【暫緩進場】短線受監管消息干擾，在重新帶量轉強或確認下檔支撐前暫不動用現金。',
      scores: { fundamentals: 94, valuation: 86, moat: 96, earnings: 82, technicals: 60, macro: 64 },
      baseScores: { fundamentals: 94, valuation: 86, moat: 96, earnings: 82, technicals: 60, macro: 64 },
      metrics: null,
      technicalsData: null,
      history30: [127.91],
      historySource: 'local'
    }
  ]
};

// 安全呼叫 UI 渲染函式的橋接工具（避免載入期間或部分載入時拋錯）
function safeUiCall(fnName, ...args) {
  try {
    if (typeof window[fnName] === 'function') {
      return window[fnName](...args);
    }
  } catch (e) {
    console.warn(`[UI Bridge] 呼叫 ${fnName} 失敗：`, e);
  }
  return undefined;
}

// 嚴格代號與 ID 白名單消毒
function sanitizeTicker(raw) {
  const cleaned = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9.-]/g, '');
  return /^[A-Z0-9.-]{1,10}$/.test(cleaned) ? cleaned : '';
}

function sanitizeId(raw, prefix = 'id') {
  const s = String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return s || `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

// 相容各版本 iOS Safari / 瀏覽器的逾時請求工具（防止手機網路不穩導致按鈕永久卡死）
async function fetchWithTimeout(url, opts = {}, timeoutMs = 25000) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, controller ? { ...opts, signal: controller.signal } : opts);
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error(`連線逾時（超過 ${Math.round(timeoutMs / 1000)} 秒），請稍後重試`);
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// =========================================================================
// 1. 狀態持久化、本機金鑰讀寫與安全防護
// =========================================================================
function loadSecrets() {
  try {
    const raw = localStorage.getItem(SECRETS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SECRETS };
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_SECRETS, ...parsed };
  } catch (e) {
    return { ...DEFAULT_SECRETS };
  }
}

function saveSecrets() {
  try {
    localStorage.setItem(SECRETS_STORAGE_KEY, JSON.stringify(appSecrets));
  } catch (e) {
    console.warn('無法儲存本機設定：', e);
  }
}

function sanitizeStateObject(parsed) {
  const base = JSON.parse(JSON.stringify(DEFAULT_STATE));
  if (!parsed || typeof parsed !== 'object') return base;
  const merged = { ...base, ...parsed };
  merged.settings = { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) };
  if (!['radar', 'detail'].includes(merged.activeView)) {
    merged.activeView = (merged.activeLayout === 1 || merged.activeLayout === 3) ? 'detail' : 'radar';
  }
  if (!Array.isArray(merged.stocks) || merged.stocks.length === 0) {
    merged.stocks = base.stocks;
  }
  merged.stocks = merged.stocks.slice(0, 6).map(s => {
    const tk = sanitizeTicker(s?.ticker) || 'STOCK';
    const px = Number(s?.price) > 0 ? Number(s.price) : 100;
    const sc = (s && typeof s.scores === 'object' && s.scores)
      ? s.scores
      : { fundamentals: 80, valuation: 80, moat: 80, earnings: 80, technicals: 80, macro: 80 };
    return {
      ...s,
      ticker: tk,
      name: String(s?.name || tk).slice(0, 40),
      sector: String(s?.sector || '美股精選').slice(0, 60),
      price: px,
      prevClose: Number(s?.prevClose) > 0 ? Number(s.prevClose) : px,
      shares: Math.max(0, Number(s?.shares || 0)),
      avgCost: Math.max(0, Number(s?.avgCost || 0)),
      buyTarget: Number(s?.buyTarget) > 0 ? Number(s.buyTarget) : Number((px * 0.96).toFixed(2)),
      sellTarget: Number(s?.sellTarget) > 0 ? Number(s.sellTarget) : Number((px * 1.06).toFixed(2)),
      stopLoss: Number(s?.stopLoss) > 0 ? Number(s.stopLoss) : Number((px * 0.90).toFixed(2)),
      suggestedAction: ['SELL', 'BUY', 'HOLD', 'WATCH'].includes(s?.suggestedAction) ? s.suggestedAction : 'WATCH',
      suggestedShares: Math.max(0, Number(s?.suggestedShares || 0)),
      badgeTone: ['amber', 'green', 'blue', 'red'].includes(s?.badgeTone) ? s.badgeTone : 'blue',
      scores: { ...sc },
      baseScores: s?.baseScores ? { ...s.baseScores } : { ...sc },
      history30: Array.isArray(s?.history30) ? s.history30.filter(v => isFinite(v) && v > 0).slice(-30) : [px]
    };
  });
  merged.trades = Array.isArray(merged.trades) ? merged.trades.map(t => ({
    id: sanitizeId(t?.id, 'tr'),
    ticker: sanitizeTicker(t?.ticker) || 'STOCK',
    side: t?.side === 'SELL' ? 'SELL' : 'BUY',
    shares: Math.max(0, Number(t?.shares || 0)),
    price: Math.max(0, Number(t?.price || 0)),
    time: String(t?.time || ''),
    note: String(t?.note || '').slice(0, 120)
  })).filter(t => t.shares > 0 && t.price > 0) : [];
  merged.pendingOrders = Array.isArray(merged.pendingOrders) ? merged.pendingOrders.map(o => ({
    id: sanitizeId(o?.id, 'po'),
    ticker: sanitizeTicker(o?.ticker) || 'STOCK',
    side: o?.side === 'SELL' ? 'SELL' : 'BUY',
    shares: Math.max(0, Number(o?.shares || 0)),
    price: Math.max(0, Number(o?.price || 0)),
    createdAt: String(o?.createdAt || ''),
    updatedAt: o?.updatedAt ? String(o.updatedAt) : ''
  })).filter(o => o.shares > 0 && o.price > 0) : [];
  merged.cashFlows = Array.isArray(merged.cashFlows) ? merged.cashFlows.map(cf => ({
    id: sanitizeId(cf?.id, 'cf'),
    type: cf?.type === 'WITHDRAW' ? 'WITHDRAW' : 'DEPOSIT',
    amount: Math.max(0, Number(cf?.amount || 0)),
    time: String(cf?.time || ''),
    note: String(cf?.note || '').slice(0, 80)
  })).filter(cf => cf.amount > 0) : [];
  merged.dismissedDiffKeys = Array.isArray(merged.dismissedDiffKeys) ? merged.dismissedDiffKeys.slice(-50) : [];
  merged.proLastReport = String(merged.proLastReport || '');
  merged.proLastReportTime = String(merged.proLastReportTime || '');
  if (!Array.isArray(merged.equityHistory) || merged.equityHistory.length === 0) {
    merged.equityHistory = [{ dateKey: '2026-12-08', label: '12/08 初始', value: INITIAL_SNAPSHOT_NET_WORTH }];
  }
  if (!merged.baselineHoldings || typeof merged.baselineHoldings !== 'object') {
    merged.baselineHoldings = {};
    merged.stocks.forEach(s => {
      merged.baselineHoldings[s.ticker] = { shares: Number(s.shares || 0), avgCost: Number(s.avgCost || 0) };
    });
  }
  if (!merged.sourceHealth || typeof merged.sourceHealth !== 'object') merged.sourceHealth = {};
  return merged;
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return sanitizeStateObject(null);
    return sanitizeStateObject(JSON.parse(raw));
  } catch (e) {
    console.warn('載入本機狀態失敗，改用預設值：', e);
    return sanitizeStateObject(null);
  }
}

function saveState(skipCloudPush = false, bumpTimestamp = true) {
  try {
    if (bumpTimestamp) appState.updatedAtMs = Date.now();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(appState));
    if (!skipCloudPush && appSecrets.cloudSyncEnabled && appSecrets.githubToken && appSecrets.gistId) {
      scheduleCloudPush();
    }
  } catch (e) {
    console.warn('無法寫入本機狀態：', e);
  }
}

// 全站共用執行期狀態變數
let appSecrets = loadSecrets();
let appState = loadState();
let undoStack = [];
let redoStack = [];
let currentAlertContext = null;
let stage2Context = null;
let activeLedgerTab = 'portfolio';
let finnhubWs = null;
let finnhubPollTimer = null;
let cloudPushTimer = null;
let toastTimer = null;
let wsRenderTimer = null;
let wsSaveTimer = null;
let autoScheduleTimer = null;
let lastBattleNews = [];
let triggeredAlertCooldown = {};
let lastKnownCloudUserStateMs = 0;
let lastCloudPullMs = 0;
let lastTwelveDataFetchMs = 0;
let wsReconnectTimer = null;
let wsReconnectDelay = 3000;
let runtimeHealth = {
  finnhubQuote: { ok: false, lastSuccessAt: null, error: null },
  finnhubFundamentals: { ok: false, lastSuccessAt: null, error: null },
  twelveData: { ok: false, lastSuccessAt: null, error: null },
  gistSync: { ok: false, lastSuccessAt: null, error: null },
  gemini: { ok: false, modelUsed: null, usedWebSearch: false, searchQueriesCount: 0, lastSuccessAt: null, error: null }
};

function scheduleThrottledWsRender() {
  if (wsRenderTimer) return;
  wsRenderTimer = setTimeout(() => {
    wsRenderTimer = null;
    safeUiCall('renderAll');
  }, 1000);
}

function scheduleThrottledSave() {
  if (wsSaveTimer) return;
  wsSaveTimer = setTimeout(() => {
    wsSaveTimer = null;
    saveState(true, false);
  }, 5000);
}

function recordEquitySnapshot(customLabel = null, forceUpdate = false) {
  const m = computePortfolioMetrics();
  if (!m || !isFinite(m.netWorth) || m.netWorth <= 0) return;
  const now = new Date();
  const dateKey = now.toISOString().slice(0, 10);
  const label = customLabel || `${String(now.getMonth() + 1).padStart(2, '0')}/${String(now.getDate()).padStart(2, '0')}`;
  if (!Array.isArray(appState.equityHistory)) appState.equityHistory = [];
  const existingIdx = appState.equityHistory.findIndex(p => p.dateKey === dateKey);
  if (existingIdx >= 0) {
    if (forceUpdate || Math.abs(appState.equityHistory[existingIdx].value - m.netWorth) >= 1) {
      appState.equityHistory[existingIdx].value = Number(m.netWorth.toFixed(2));
      if (customLabel) appState.equityHistory[existingIdx].label = customLabel;
    }
  } else {
    appState.equityHistory.push({ dateKey, label, value: Number(m.netWorth.toFixed(2)) });
    if (appState.equityHistory.length > 30) {
      appState.equityHistory = [appState.equityHistory[0], ...appState.equityHistory.slice(-29)];
    }
  }
}

function appendLocalPricePoint(stock, px) {
  if (!stock || !isFinite(px) || px <= 0) return;
  if (!Array.isArray(stock.history30)) stock.history30 = [];
  if (stock.historySource === 'twelvedata' && stock.history30.length > 0) {
    stock.history30[stock.history30.length - 1] = px;
    return;
  }
  const last = stock.history30[stock.history30.length - 1];
  if (stock.history30.length === 0 || Math.abs(last - px) >= 0.01) {
    stock.history30.push(px);
    if (stock.history30.length > 30) stock.history30.shift();
  }
}

// =========================================================================
// 2. 「↩️ 上一步 (Undo)」與「↪️ 下一步 (Redo)」系統（最多 30 步 + 快捷鍵）
// =========================================================================
function pushUndoSnapshot(actionLabel = '操作') {
  try {
    undoStack.push({
      label: actionLabel,
      state: JSON.parse(JSON.stringify(appState))
    });
    if (undoStack.length > MAX_UNDO_STEPS) undoStack.shift();
    redoStack = [];
    updateUndoButtonsUI();
  } catch (e) {
    console.warn('無法建立上一步快照：', e);
  }
}

function updateUndoButtonsUI() {
  const undoCount = undoStack.length;
  const lastUndoLabel = undoCount > 0 ? undoStack[undoCount - 1].label : '';
  [document.getElementById('undoStepBtn'), document.getElementById('modalUndoStepBtn')].forEach(btn => {
    if (!btn) return;
    btn.disabled = undoCount === 0;
    btn.title = undoCount > 0 ? `返回上一步（復原：${lastUndoLabel}）` : '目前沒有可返回的上一步';
  });

  const redoCount = redoStack.length;
  const lastRedoLabel = redoCount > 0 ? redoStack[redoCount - 1].label : '';
  [document.getElementById('redoStepBtn'), document.getElementById('modalRedoStepBtn')].forEach(btn => {
    if (!btn) return;
    btn.disabled = redoCount === 0;
    btn.title = redoCount > 0 ? `返回下一步（重做：${lastRedoLabel}）` : '目前沒有可返回的下一步';
  });
}

function undoLastStep() {
  if (undoStack.length === 0) {
    safeUiCall('showToast', '目前沒有可返回的上一步操作。', 'info');
    return;
  }
  const last = undoStack.pop();
  redoStack.push({ label: last.label, state: JSON.parse(JSON.stringify(appState)) });
  if (redoStack.length > MAX_UNDO_STEPS) redoStack.shift();
  appState = last.state;
  recalculatePortfolioFromLedger(appState);
  saveState(false);
  safeUiCall('switchView', appState.activeView || 'radar', true);
  safeUiCall('renderAll');
  if (!document.getElementById('ledgerModal')?.classList.contains('hidden')) safeUiCall('renderLedgerModal');
  if (!document.getElementById('battleReportModal')?.classList.contains('hidden')) {
    safeUiCall('renderBattleAiSummary');
    safeUiCall('renderBattleProReport');
    safeUiCall('renderBattleGtcAudit');
  }
  safeUiCall('showToast', `↩️ 已返回上一步（復原：${last.label}）`, 'success');
}

function redoNextStep() {
  if (redoStack.length === 0) {
    safeUiCall('showToast', '目前沒有可返回的下一步操作。', 'info');
    return;
  }
  const next = redoStack.pop();
  undoStack.push({ label: next.label, state: JSON.parse(JSON.stringify(appState)) });
  if (undoStack.length > MAX_UNDO_STEPS) undoStack.shift();
  appState = next.state;
  recalculatePortfolioFromLedger(appState);
  saveState(false);
  safeUiCall('switchView', appState.activeView || 'radar', true);
  safeUiCall('renderAll');
  if (!document.getElementById('ledgerModal')?.classList.contains('hidden')) safeUiCall('renderLedgerModal');
  if (!document.getElementById('battleReportModal')?.classList.contains('hidden')) {
    safeUiCall('renderBattleAiSummary');
    safeUiCall('renderBattleProReport');
    safeUiCall('renderBattleGtcAudit');
  }
  safeUiCall('showToast', `↪️ 已返回下一步（重做：${next.label}）`, 'success');
}

document.addEventListener('keydown', function (e) {
  const tag = (document.activeElement?.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  const key = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && key === 'z') {
    if (undoStack.length > 0) { e.preventDefault(); undoLastStep(); }
  } else if (((e.ctrlKey || e.metaKey) && e.shiftKey && key === 'z') || (e.ctrlKey && !e.shiftKey && key === 'y')) {
    if (redoStack.length > 0) { e.preventDefault(); redoNextStep(); }
  }
});

// =========================================================================
// 3. 格式化工具、碎股過濾、盈虧防呆、Wilder 指標與核心投資組合精算引擎
// =========================================================================
function fmtUSD(num) {
  const n = Number(num || 0);
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtSignedUSD(num) {
  const n = Number(num || 0);
  const sign = n > 0 ? '+' : n < 0 ? '-' : '';
  return sign + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtPct(num) {
  const n = Number(num || 0);
  const sign = n > 0 ? '+' : '';
  return `${sign}${n.toFixed(2)}%`;
}

function fmtShares(num) {
  const n = Number(num || 0);
  if (Math.abs(n - Math.round(n)) < 0.0001) return Math.round(n).toString();
  return parseFloat(n.toFixed(5)).toString();
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clampScore(v) {
  return Math.max(20, Math.min(99, Math.round(Number(v || 75))));
}

function formatIsoShort(isoStr) {
  if (!isoStr) return '尚未同步';
  try {
    return new Date(isoStr).toLocaleString('zh-TW', { hour12: false }).slice(5, 16);
  } catch (e) {
    return String(isoStr).slice(0, 16);
  }
}

// 判斷是否為「實質持倉」（排除賣出殘留的低於 $50 美元碎股，如 0.00457 股）
function isMeaningfulHolding(stock) {
  if (!stock) return false;
  const sh = Number(stock.shares || 0);
  if (sh <= 0) return false;
  const px = Number(stock.price || stock.avgCost || 0);
  if (px > 0) return (sh * px) >= DUST_POSITION_USD;
  return sh >= 0.05;
}

// 計算距離下次財報日天數（以美東日期為基準）
function getDaysUntilEarnings(nextDateStr, nowDate = new Date()) {
  if (!nextDateStr) return null;
  const ny = getTzParts(nowDate, 'America/New_York');
  const t1 = Date.parse(`${ny.year}-${ny.month}-${ny.day}T00:00:00Z`);
  const t2 = Date.parse(`${String(nextDateStr).slice(0, 10)}T00:00:00Z`);
  if (!isFinite(t1) || !isFinite(t2)) return null;
  return Math.round((t2 - t1) / 86400000);
}

// 強健 JSON 抽取器（相容聯網搜尋開啟時偶發的外圍說明文字或程式碼圍欄）
function extractJsonObject(rawText) {
  const cleaned = String(rawText || '')
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch (e) {
    const first = cleaned.indexOf('{');
    const last = cleaned.lastIndexOf('}');
    if (first >= 0 && last > first) {
      return JSON.parse(cleaned.slice(first, last + 1));
    }
    throw new Error(`無法解析為有效 JSON：${cleaned.slice(0, 140)}`);
  }
}

// 盈虧與碎股用詞防呆消毒（虧損賣出絕不誤寫獲利了結，碎股不寫微型部位）
function sanitizeInstructionWording(text, stock, sellTarget) {
  let out = String(text || '').trim();
  if (!out || !stock) return out;
  if (isMeaningfulHolding(stock) && Number(stock.avgCost || 0) > 0 && Number(sellTarget || 0) < Number(stock.avgCost)) {
    out = out
      .replace(/獲利了結/g, '反彈減虧出場')
      .replace(/停利出場/g, '反彈減碼出場')
      .replace(/獲利落袋/g, '反彈減虧換現')
      .replace(/逢高獲利/g, '逢彈減虧');
  }
  if (!isMeaningfulHolding(stock) && Number(stock.shares || 0) > 0) {
    out = out
      .replace(/維持微型部位/g, '維持空手')
      .replace(/微型部位/g, '空手（僅餘碎股）')
      .replace(/小倉位/g, '空手');
  }
  return out;
}

// 標準 Wilder 平滑（RMA）計算 RSI14 與 ATR14（100 根 K 棒與 TradingView 對齊）
function computeWilderTechnicals(bars) {
  if (!Array.isArray(bars) || bars.length < 20) return null;
  const closes = bars.map(b => b.close);
  const ma20Slice = closes.slice(-20);
  const ma20 = ma20Slice.reduce((a, b) => a + b, 0) / ma20Slice.length;
  const period = 14;

  let avgGain = 0, avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const chg = closes[i] - closes[i - 1];
    if (chg > 0) avgGain += chg;
    else avgLoss += Math.abs(chg);
  }
  avgGain /= period;
  avgLoss /= period;
  for (let i = period + 1; i < closes.length; i++) {
    const chg = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (chg > 0 ? chg : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (chg < 0 ? Math.abs(chg) : 0)) / period;
  }
  const rsi14 = avgLoss === 0 ? 100 : 100 - (100 / (1 + avgGain / avgLoss));

  const trs = [];
  for (let i = 1; i < bars.length; i++) {
    const pc = bars[i - 1].close;
    trs.push(Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - pc), Math.abs(bars[i].low - pc)));
  }
  let atr14 = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr14 = (atr14 * (period - 1) + trs[i]) / period;
  }
  const vols = bars.map(b => Number(b.volume || 0)).filter(v => v > 0);
  let avgVol20 = null, latestVol = null, volRatio = null;
  if (vols.length >= 20) {
    const v20 = vols.slice(-20);
    avgVol20 = Math.round(v20.reduce((a, b) => a + b, 0) / v20.length);
    latestVol = Math.round(vols[vols.length - 1]);
    volRatio = avgVol20 > 0 ? Number((latestVol / avgVol20).toFixed(2)) : null;
  }
  return {
    ma20: Number(ma20.toFixed(2)),
    rsi14: Number(rsi14.toFixed(2)),
    atr14: Number(atr14.toFixed(2)),
    avgVol20,
    latestVol,
    volRatio,
    barsCount: bars.length
  };
}

function getEffectiveScores(stock) {
  const base = stock.baseScores || stock.scores || { fundamentals: 75, valuation: 75, moat: 75, earnings: 75, technicals: 75, macro: 75 };
  const px = Number(stock.price || 0);
  let valScore = Number(base.valuation || 75);
  let techScore = Number(base.technicals || 75);
  let fundScore = Number(base.fundamentals || 75);
  let earnScore = Number(base.earnings || 75);

  const mt = stock.metrics || {};
  if (typeof mt.pe === 'number' && mt.pe > 0) {
    if (mt.pe <= 22) valScore += 7;
    else if (mt.pe <= 35) valScore += 3;
    else if (mt.pe >= 80) valScore -= 8;
    else if (mt.pe >= 55) valScore -= 4;
  }
  if (typeof mt.high52 === 'number' && typeof mt.low52 === 'number' && mt.high52 > mt.low52 && px > 0) {
    const pos52 = (px - mt.low52) / (mt.high52 - mt.low52);
    if (pos52 < 0.35) valScore += 5;
    else if (pos52 > 0.90) valScore -= 6;
  }
  if (typeof mt.grossMargin === 'number' && mt.grossMargin >= 60) fundScore += 3;
  if (typeof mt.roe === 'number' && mt.roe >= 25) fundScore += 3;
  if (typeof mt.lastSurprisePct === 'number') {
    if (mt.lastSurprisePct >= 8) earnScore += 5;
    else if (mt.lastSurprisePct < 0) earnScore -= 6;
  }

  if (px > 0 && stock.stopLoss > 0) {
    if (px <= stock.stopLoss) techScore -= 18;
    else if (px <= stock.stopLoss * 1.02) techScore -= 8;
  }
  if (stock.technicalsData) {
    const { ma20, rsi14 } = stock.technicalsData;
    if (ma20 > 0) techScore += px >= ma20 ? 5 : -6;
    if (rsi14 > 0) {
      if (rsi14 >= 45 && rsi14 <= 65) techScore += 4;
      else if (rsi14 > 78) techScore -= 8;
      else if (rsi14 < 30) techScore -= 4;
    }
  }

  return {
    fundamentals: clampScore(fundScore),
    valuation: clampScore(valScore),
    moat: clampScore(base.moat),
    earnings: clampScore(earnScore),
    technicals: clampScore(techScore),
    macro: clampScore(base.macro)
  };
}

function calcCompositeScore(stock) {
  const sc = getEffectiveScores(stock);
  return Math.round(
    sc.fundamentals * SCORE_WEIGHTS.fundamentals +
    sc.valuation * SCORE_WEIGHTS.valuation +
    sc.technicals * SCORE_WEIGHTS.technicals +
    sc.moat * SCORE_WEIGHTS.moat +
    sc.earnings * SCORE_WEIGHTS.earnings +
    sc.macro * SCORE_WEIGHTS.macro
  );
}

function evaluateCoolingStatus(s) {
  if (!s || isMeaningfulHolding(s)) return { isCooling: false, reasons: [] };
  const reasons = [];
  const vr = s.technicalsData?.volRatio;
  const nc = s.newsCount7d;
  const isWatch = String(s.suggestedAction || '').toUpperCase() === 'WATCH';
  const score = calcCompositeScore(s);
  if (typeof vr === 'number' && vr > 0 && vr < 0.55) {
    reasons.push(`量縮至 20日均量 ${(vr * 100).toFixed(0)}%`);
  }
  if (typeof nc === 'number' && nc <= 1) {
    reasons.push(`近 7 日僅 ${nc} 則新聞`);
  }
  const isCooling = (reasons.length >= 2) || (isWatch && reasons.length >= 1) || (isWatch && score < 72);
  return { isCooling, reasons };
}

function getBadgeClasses(tone) {
  switch (tone) {
    case 'amber': return 'bg-amber-500/20 text-amber-300 border-amber-500/40';
    case 'green': return 'bg-emerald-500/15 text-[#00D084] border-emerald-500/35';
    case 'blue':  return 'bg-blue-500/15 text-blue-300 border-blue-500/35';
    case 'red':   return 'bg-rose-500/15 text-[#FF4D4F] border-rose-500/35';
    default:      return 'bg-slate-800 text-slate-300 border-slate-700';
  }
}

function recalculatePortfolioFromLedger(state = appState) {
  let cash = Number(state.baselineCash || 0);
  let realized = 0;
  let oversellWarnings = [];
  const posMap = {};

  (state.cashFlows || []).forEach(cf => {
    const amt = Number(cf.amount || 0);
    if (amt <= 0) return;
    cash += cf.type === 'WITHDRAW' ? -amt : amt;
  });

  state.stocks.forEach(s => {
    const base = state.baselineHoldings?.[s.ticker];
    posMap[s.ticker] = {
      shares: base ? Number(base.shares || 0) : 0,
      avgCost: base ? Number(base.avgCost || 0) : 0
    };
  });

  const sortedTrades = [...(state.trades || [])].sort((a, b) => new Date(a.time || 0) - new Date(b.time || 0));
  sortedTrades.forEach(t => {
    const tk = sanitizeTicker(t.ticker);
    if (!tk) return;
    if (!posMap[tk]) posMap[tk] = { shares: 0, avgCost: 0 };
    const qty = Number(t.shares || 0);
    const px = Number(t.price || 0);
    if (qty <= 0 || px <= 0) return;

    if (t.side === 'BUY') {
      const oldVal = posMap[tk].shares * posMap[tk].avgCost;
      const newShares = posMap[tk].shares + qty;
      posMap[tk].avgCost = newShares > 0 ? (oldVal + qty * px) / newShares : 0;
      posMap[tk].shares = newShares;
      cash -= qty * px;
    } else if (t.side === 'SELL') {
      const sellQty = Math.min(qty, posMap[tk].shares);
      if (qty - posMap[tk].shares > 0.0001) {
        oversellWarnings.push(`${tk} 紀錄賣出 ${fmtShares(qty)} 股超過當時持股 ${fmtShares(posMap[tk].shares)} 股`);
      }
      const pnl = (px - posMap[tk].avgCost) * sellQty;
      realized += pnl;
      posMap[tk].shares = Math.max(0, posMap[tk].shares - sellQty);
      if (posMap[tk].shares < 0.00001) {
        posMap[tk].shares = 0;
        posMap[tk].avgCost = 0;
      }
      cash += sellQty * px;
    }
  });

  state.cash = Number(cash.toFixed(2));
  state.realizedPnl = Number(realized.toFixed(2));
  state.oversellWarnings = oversellWarnings;
  state.stocks.forEach(s => {
    const p = posMap[s.ticker] || { shares: 0, avgCost: 0 };
    s.shares = Number(p.shares.toFixed(5));
    s.avgCost = Number(p.avgCost.toFixed(4));
  });
}

function computePortfolioMetrics() {
  let holdingsValue = 0;
  let totalCost = 0;
  let topHolding = { ticker: '-', pct: 0, value: 0, stock: null };

  appState.stocks.forEach(s => {
    const val = Number(s.shares || 0) * Number(s.price || 0);
    const cost = Number(s.shares || 0) * Number(s.avgCost || 0);
    holdingsValue += val;
    totalCost += cost;
  });

  const cash = Number(appState.cash || 0);
  const adjust = Number(appState.netWorthAdjust || 0);
  const netWorth = holdingsValue + cash + adjust;
  const unrealizedPnl = holdingsValue - totalCost;
  const unrealizedPct = totalCost > 0 ? (unrealizedPnl / totalCost) * 100 : 0;
  const netCashFlows = (appState.cashFlows || []).reduce(
    (sum, cf) => sum + (cf.type === 'WITHDRAW' ? -Number(cf.amount || 0) : Number(cf.amount || 0)),
    0
  );
  const totalInvested = Math.max(1, Number(appState.settings?.initialCapital || INITIAL_SNAPSHOT_NET_WORTH) + netCashFlows);
  const vsInitial = netWorth - totalInvested;
  const vsInitialPct = (vsInitial / totalInvested) * 100;

  appState.stocks.forEach(s => {
    const val = Number(s.shares || 0) * Number(s.price || 0);
    const pct = netWorth > 0 ? (val / netWorth) * 100 : 0;
    if (pct > topHolding.pct) {
      topHolding = { ticker: s.ticker, pct, value: val, stock: s };
    }
  });

  let reservedCash = 0;
  (appState.pendingOrders || []).forEach(o => {
    if (o.side === 'BUY') reservedCash += Number(o.shares || 0) * Number(o.price || 0);
  });

  return {
    holdingsValue,
    totalCost,
    cash,
    adjust,
    netWorth,
    unrealizedPnl,
    unrealizedPct,
    totalInvested,
    netCashFlows,
    vsInitial,
    vsInitialPct,
    exposurePct: netWorth > 0 ? (holdingsValue / netWorth) * 100 : 0,
    cashPct: netWorth > 0 ? (cash / netWorth) * 100 : 0,
    topHolding,
    reservedCash,
    freeCashAfterPending: Math.max(0, cash - reservedCash)
  };
}

// 全站唯一權威方向判定函式（支援 $50 以下碎股自動視為空手 + 均價盈虧標籤自動核對）
function resolveStockOrderIntent(s) {
  if (!s) {
    return { side: 'WATCH', shares: 0, price: 0, estAmt: 0, label: '觀望', isHeldSell: false };
  }
  const action = String(s.suggestedAction || 'WATCH').trim().toUpperCase();
  const hasRealHolding = isMeaningfulHolding(s);
  const heldShares = hasRealHolding ? Number(s.shares || 0) : 0;
  const sugShares = Number(s.suggestedShares || 0);

  if (action === 'WATCH') {
    return { side: 'WATCH', shares: 0, price: Number(s.price || 0), estAmt: 0, label: '暫緩觀察・勿追高', isHeldSell: false };
  }

  if (action === 'SELL' || (action === 'HOLD' && hasRealHolding)) {
    if (!hasRealHolding) {
      return { side: 'WATCH', shares: 0, price: Number(s.sellTarget || s.price || 0), estAmt: 0, label: '實質空手・無股可賣', isHeldSell: false };
    }
    const sellQty = (sugShares > 0 && sugShares <= heldShares)
      ? sugShares
      : (action === 'SELL' ? Math.max(1, Math.round(heldShares / 2)) : Number(heldShares.toFixed(5)));
    const sellPx = Number(s.sellTarget || s.price || 0);
    const isLossExit = Number(s.avgCost || 0) > 0 && sellPx < Number(s.avgCost);
    const label = isLossExit
      ? '反彈減虧出場'
      : (action === 'HOLD' ? '持倉續抱・掛停利賣單' : '限價獲利減碼');
    return {
      side: 'SELL',
      shares: sellQty,
      price: sellPx,
      estAmt: sellQty * sellPx,
      label,
      isHeldSell: true
    };
  }

  if (action === 'HOLD' && !hasRealHolding) {
    return { side: 'WATCH', shares: 0, price: Number(s.buyTarget || s.price || 0), estAmt: 0, label: '空手觀望', isHeldSell: false };
  }

  const buyPx = Number(s.buyTarget || s.price || 0);
  const buyAlloc = Number(appState.settings?.defaultBuyAlloc || DEFAULT_SETTINGS.defaultBuyAlloc);
  const buyQty = sugShares > 0 ? sugShares : (buyPx > 0 ? Math.max(1, Math.floor(buyAlloc / buyPx)) : 0);
  return { side: 'BUY', shares: buyQty, price: buyPx, estAmt: buyQty * buyPx, label: '限價買進佈局', isHeldSell: false };
}

function evaluateTacticalMarginHint(stock, shortfall, metrics) {
  const score = calcCompositeScore(stock);
  if (shortfall <= 0 || !metrics || metrics.netWorth <= 0) return null;
  const maxTacticalMargin = metrics.netWorth * (Number(appState.settings?.maxMarginPct ?? 20) / 100);
  const nearBuySweetSpot = stock.buyTarget > 0 && stock.price <= stock.buyTarget * 1.03;
  if (score >= 90 && nearBuySweetSpot && shortfall <= maxTacticalMargin) {
    const levRatio = ((metrics.netWorth + shortfall) / metrics.netWorth).toFixed(2);
    return {
      score,
      shortfall,
      levRatio,
      text: `💡 罕見關鍵機會（彈性小融資提示）：${stock.ticker} 加權評分高達 ${score} 分且已逼近甜蜜買點，若欲把握資產最大化契機，可評估輕度動用融資約 ${fmtUSD(shortfall)}（槓桿約 ${levRatio}x）；請嚴守停損 ${fmtUSD(stock.stopLoss)} 且不抱過財報。`
    };
  }
  return null;
}

function getTopPriorityPlan() {
  const m = computePortfolioMetrics();

  // 1. 最高優先：實質持股跌破防守停損
  const stoppedStock = appState.stocks.find(s => isMeaningfulHolding(s) && s.stopLoss > 0 && s.price <= s.stopLoss);
  if (stoppedStock) {
    const sellQty = Number(stoppedStock.shares.toFixed(5));
    const px = stoppedStock.price;
    return {
      phase: 1,
      phaseLabel: '🚨 緊急風控：持股觸及防守停損線',
      badge: '🚨 緊急停損防守',
      ticker: stoppedStock.ticker,
      name: stoppedStock.name,
      side: 'SELL',
      shares: sellQty,
      price: px,
      estCashChange: sellQty * px,
      title: `檢視停損賣出 ${stoppedStock.ticker} ${fmtShares(sellQty)} 股（現價 ${fmtUSD(px)} ≤ 停損 ${fmtUSD(stoppedStock.stopLoss)}）`,
      reason: `${stoppedStock.ticker} 已跌破設定的防守停損價 ${fmtUSD(stoppedStock.stopLoss)}，請立刻確認基本面與技術破線風險，果斷減碼或出場保護本金。`,
      steps: [
        '立即檢查「最新戰況」確認是否為突發重大利空。',
        `若確認破線轉弱，開啟券商 App → 賣出 ${stoppedStock.ticker} ${fmtShares(sellQty)} 股。`,
        '執行完畢後立即回填持股帳本，回收現金待機。'
      ]
    };
  }

  // 2. 階段一：單股集中度過高且現金不足，先減碼釋出現金
  const heavy = m.topHolding.stock;
  const concLim = Number(appState.settings?.maxSingleStockPct || 55);
  const minCash = Number(appState.settings?.minCashThreshold || 5000);
  if (heavy && isMeaningfulHolding(heavy) && heavy.shares >= 2 && m.topHolding.pct > concLim && m.cash < minCash) {
    const sellQty = Math.min(
      Math.max(1, Math.round(heavy.shares / 2)),
      heavy.suggestedShares > 0 && heavy.suggestedShares < heavy.shares ? heavy.suggestedShares : Math.round(heavy.shares / 2)
    );
    const limitPx = heavy.sellTarget || heavy.price;
    const estProceeds = sellQty * limitPx;
    return {
      phase: 1,
      phaseLabel: `🔴 階段一：先減碼重倉股 ${heavy.ticker} 釋出現金`,
      badge: 'STEP 1 • 必須先執行（解鎖現金）',
      ticker: heavy.ticker,
      name: heavy.name,
      side: 'SELL',
      shares: sellQty,
      price: limitPx,
      estCashChange: estProceeds,
      title: `限價賣出 ${heavy.ticker} ${fmtShares(sellQty)} 股 @ ${fmtUSD(limitPx)}（90天 GTC）`,
      reason: `${heavy.ticker} 單股佔比達 ${m.topHolding.pct.toFixed(1)}%（超過 ${concLim}% 風控線），先減碼回收約 ${fmtUSD(estProceeds)} 真實現金，降低單股風險並解鎖多引擎波段資金。`,
      steps: [
        `打開券商 App → 選擇 ${heavy.ticker}（${heavy.name}）→ 點擊「賣出 (Sell)」。`,
        `委託類別選「限價單 (Limit)」，股數填 ${fmtShares(sellQty)} 股，限價填 ${fmtUSD(limitPx)}。`,
        '有效期限設為「90 天有效 (GTC)」，送出後可點「📌 我已掛單」追蹤。',
        `此筆賣出成交、約 ${fmtUSD(estProceeds)} 現金入帳後，即可在現金上限內同時掛出波段買單！`
      ]
    };
  }

  // 3. 階段二：現金足夠的最高加權分 BUY 標的
  const buyCandidates = appState.stocks
    .map(s => ({ stock: s, intent: resolveStockOrderIntent(s) }))
    .filter(x => x.intent.side === 'BUY' && x.intent.shares > 0)
    .sort((a, b) => calcCompositeScore(b.stock) - calcCompositeScore(a.stock));

  const affordableBuy = buyCandidates.find(x => x.intent.estAmt <= m.freeCashAfterPending + 0.01);
  if (affordableBuy) {
    const { stock: top, intent } = affordableBuy;
    const tpPx = top.sellTarget || Number((intent.price * 1.06).toFixed(2));
    return {
      phase: 2,
      phaseLabel: '🚀 階段二：現金已就緒，可於現金上限內並行掛單',
      badge: '⚡ 現金足夠・優先佈局',
      ticker: top.ticker,
      name: top.name,
      side: 'BUY',
      shares: intent.shares,
      price: intent.price,
      estCashChange: -intent.estAmt,
      title: `限價買進 ${top.ticker} ${fmtShares(intent.shares)} 股 @ ${fmtUSD(intent.price)}（90天 GTC）`,
      reason: `可用現金 ${fmtUSD(m.cash)}（扣除已掛單預留後剩 ${fmtUSD(m.freeCashAfterPending)}），加權評分 ${calcCompositeScore(top)} 分。嚴禁追高，成交後系統將立即跳出階段 2 引導補掛停利 @ ${fmtUSD(tpPx)}。`,
      steps: [
        `打開券商 App → 選擇 ${top.ticker}（${top.name}）→ 點擊「買進 (Buy)」。`,
        `委託類別選「限價單 (Limit)」，股數填 ${fmtShares(intent.shares)} 股，限價填 ${fmtUSD(intent.price)}（需現金 ${fmtUSD(intent.estAmt)}）。`,
        '有效期限設為「90 天有效 (GTC)」，預設維持 100% 現金制。',
        `成交回填帳本後，依階段 2 視窗確認補掛停利賣單 @ ${fmtUSD(tpPx)}，跌破 ${fmtUSD(top.stopLoss)} 防守。`
      ]
    };
  }

  // 4. 既有實質持股的賣單
  const sellCandidates = appState.stocks
    .map(s => ({ stock: s, intent: resolveStockOrderIntent(s) }))
    .filter(x => x.intent.side === 'SELL' && x.intent.shares > 0)
    .sort((a, b) => (b.stock.shares * b.stock.price) - (a.stock.shares * a.stock.price));

  if (sellCandidates.length > 0) {
    const { stock: top, intent } = sellCandidates[0];
    return {
      phase: 2,
      phaseLabel: '💰 持倉監控中・優先掛好賣單回收現金',
      badge: `💰 ${intent.label}（不佔現金）`,
      ticker: top.ticker,
      name: top.name,
      side: 'SELL',
      shares: intent.shares,
      price: intent.price,
      estCashChange: intent.estAmt,
      title: `限價賣出 ${top.ticker} ${fmtShares(intent.shares)} 股 @ ${fmtUSD(intent.price)}（90天 GTC）`,
      reason: `針對手上既有持股設定「${intent.label}」賣單（不佔現金），成交預計回收 ${fmtUSD(intent.estAmt)} 現金。`,
      steps: [
        `打開券商 App → 選擇 ${top.ticker}（${top.name}）→ 點擊「賣出 (Sell)」。`,
        `委託類別選「限價單 (Limit)」，股數填 ${fmtShares(intent.shares)} 股，限價填 ${fmtUSD(intent.price)}。`,
        `有效期限設為「90 天有效 (GTC)」，跌破 ${fmtUSD(top.stopLoss)} 嚴守停損。`
      ]
    };
  }

  const fallback = appState.stocks[0];
  return {
    phase: 2,
    phaseLabel: '🟢 組合待機中・持續監控買賣點',
    badge: '波段監控中',
    ticker: fallback.ticker,
    name: fallback.name,
    side: 'WATCH',
    shares: 0,
    price: fallback.price,
    estCashChange: 0,
    title: `持續監控 ${fallback.ticker} 區間（買 ${fmtUSD(fallback.buyTarget)} / 賣 ${fmtUSD(fallback.sellTarget)}）`,
    reason: fallback.instruction || '目前無需立即動作，可點擊「最新戰況」請 AI 掃描最新機會。',
    steps: [
      `監控 ${fallback.ticker} 現價 ${fmtUSD(fallback.price)} 是否觸及 GTC 買點、賣點或停損點。`,
      '可隨時點擊上方「最新戰況」掃描基本面與新聞並一鍵請 AI 重新評估。'
    ]
  };
}

// =========================================================================
// 4. GitHub Gist v4 雙檔職責分離同步引擎
// =========================================================================
function buildUserStatePayloadForGist() {
  return {
    ...appState,
    schemaVersion: 4,
    updatedAtMs: appState.updatedAtMs || Date.now()
  };
}

function mergeCloudAiResultIntoState(aiRes) {
  if (!aiRes || typeof aiRes !== 'object') return;
  const cloudAiMs = Number(aiRes.aiLastUpdatedMs || aiRes.updatedAtMs || 0);
  const localAiMs = Number(appState.aiLastUpdatedMs || 0);
  const prevMergedCloudMs = Number(appState.lastMergedCloudAiMs || 0);

  if (aiRes.lastAutoRunMeta) appState.lastAutoRunMeta = aiRes.lastAutoRunMeta;
  if (aiRes.sourceHealth) appState.sourceHealth = aiRes.sourceHealth;
  if (aiRes.failureAlertState) appState.failureAlertState = aiRes.failureAlertState;

  if (cloudAiMs > localAiMs) {
    const aiStocks = Array.isArray(aiRes.stocks) ? aiRes.stocks : [];
    if (aiStocks.length > 0) {
      const userMap = {};
      appState.stocks.forEach(s => { userMap[s.ticker] = s; });
      const mergedStocks = [];

      aiStocks.slice(0, 6).forEach(aiItem => {
        const tk = sanitizeTicker(aiItem?.ticker);
        if (!tk) return;
        const u = userMap[tk];
        const px = Number(aiItem.price || u?.price || 100);
        mergedStocks.push({
          ...(u || {}),
          ...aiItem,
          ticker: tk,
          shares: u ? u.shares : 0,
          avgCost: u ? u.avgCost : 0,
          price: u?.isLive && Number(u?.quoteTimestamp || 0) > Number(aiItem?.quoteTimestamp || 0) ? u.price : px
        });
      });

      appState.stocks.forEach(u => {
        if (u.shares > 0 && !mergedStocks.some(ms => ms.ticker === u.ticker)) {
          mergedStocks.unshift(u);
        }
      });
      if (mergedStocks.length > 0) appState.stocks = mergedStocks.slice(0, 6);
    }

    if (aiRes.aiLastSummary) appState.aiLastSummary = String(aiRes.aiLastSummary);
    if (aiRes.aiLastSummaryTime) appState.aiLastSummaryTime = String(aiRes.aiLastSummaryTime);
    appState.aiLastUpdatedMs = cloudAiMs;
    if (aiRes.previousAiSnapshot) appState.previousAiSnapshot = aiRes.previousAiSnapshot;
    if (cloudAiMs > prevMergedCloudMs) {
      appState.dismissedDiffKeys = [];
      appState.lastMergedCloudAiMs = cloudAiMs;
    }
  }

  if (aiRes.latestNotification && aiRes.latestNotification.id && aiRes.latestNotification.id !== appState.dismissedNotificationId) {
    const curTime = appState.latestNotification?.id ? Number(String(appState.latestNotification.id).replace(/\D/g, '')) || 0 : 0;
    const aiTime = Number(String(aiRes.latestNotification.id).replace(/\D/g, '')) || 0;
    if (!appState.latestNotification || aiTime > curTime) {
      appState.latestNotification = aiRes.latestNotification;
    }
  }
}

function scheduleCloudPush() {
  if (cloudPushTimer) clearTimeout(cloudPushTimer);
  cloudPushTimer = setTimeout(() => syncPushToCloud(true), 1200);
}

async function saveAndInitCloudSync() {
  const token = (document.getElementById('syncGithubTokenInput')?.value || '').trim();
  const gistId = (document.getElementById('syncGistIdInput')?.value || '').trim();
  const enabled = Boolean(document.getElementById('syncEnabledCheckbox')?.checked);

  if (!token) {
    safeUiCall('showToast', '請先填入 GitHub Personal Access Token（需勾選 gist 權限）。', 'warning');
    return;
  }

  appSecrets.githubToken = token;
  appSecrets.gistId = gistId;
  appSecrets.cloudSyncEnabled = true;
  const chk = document.getElementById('syncEnabledCheckbox');
  if (chk) chk.checked = true;
  saveSecrets();

  if (!gistId) {
    try {
      const res = await fetch('https://api.github.com/gists', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Accept': 'application/vnd.github+json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          description: 'Gold有錢 v4 - AI美股戰情室 雙檔同步空間',
          public: false,
          files: { [USER_STATE_FILE]: { content: JSON.stringify(buildUserStatePayloadForGist(), null, 2) } }
        })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      appSecrets.gistId = data.id;
      lastKnownCloudUserStateMs = appState.updatedAtMs || Date.now();
      saveSecrets();
      runtimeHealth.gistSync = { ok: true, lastSuccessAt: new Date().toISOString(), error: null };
      safeUiCall('populateSyncAndAiFields');
      safeUiCall('renderSystemHealthUI');
      safeUiCall('showToast', `🎉 已建立私有同步空間！Gist ID：${data.id}`, 'success');
    } catch (err) {
      runtimeHealth.gistSync = { ok: false, lastSuccessAt: runtimeHealth.gistSync.lastSuccessAt, error: err.message };
      safeUiCall('renderSystemHealthUI');
      safeUiCall('showToast', `建立 Gist 失敗：${err.message}，請確認 Token 已勾選 gist 權限。`, 'error');
    }
  } else {
    appSecrets.cloudSyncEnabled = enabled;
    saveSecrets();
    safeUiCall('populateSyncAndAiFields');
    await syncPullFromCloud(false);
  }
}

async function syncPushToCloud(silent = false, forceOverwrite = false) {
  if (!appSecrets.githubToken || !appSecrets.gistId) {
    if (!silent) safeUiCall('showToast', '尚未設定 GitHub Token 或 Gist ID。', 'warning');
    return;
  }
  try {
    if (!forceOverwrite && lastKnownCloudUserStateMs > 0) {
      const checkRes = await fetch(`https://api.github.com/gists/${appSecrets.gistId}?_t=${Date.now()}`, {
        headers: { 'Authorization': `Bearer ${appSecrets.githubToken}`, 'Accept': 'application/vnd.github+json' },
        cache: 'no-store'
      });
      if (checkRes.ok) {
        const checkData = await checkRes.json();
        const remoteRaw = checkData.files?.[USER_STATE_FILE]?.content;
        if (remoteRaw) {
          const remoteObj = JSON.parse(remoteRaw);
          const remoteMs = Number(remoteObj?.updatedAtMs || 0);
          if (remoteMs > lastKnownCloudUserStateMs + 1500) {
            runtimeHealth.gistSync = { ok: false, lastSuccessAt: runtimeHealth.gistSync.lastSuccessAt, error: '偵測到另一台裝置有更新的帳本版本，已阻擋覆蓋，請先下拉重新整理！' };
            safeUiCall('renderSystemHealthUI');
            safeUiCall('showToast', '⚠️ 雲端已有另一台裝置的新帳本，已取消推送避免覆蓋！請先下拉重新整理拉取最新資料。', 'warning');
            return;
          }
        }
      }
    }

    const payload = buildUserStatePayloadForGist();
    const res = await fetch(`https://api.github.com/gists/${appSecrets.gistId}`, {
      method: 'PATCH',
      headers: {
        'Authorization': `Bearer ${appSecrets.githubToken}`,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        files: { [USER_STATE_FILE]: { content: JSON.stringify(payload, null, 2) } }
      })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    lastKnownCloudUserStateMs = payload.updatedAtMs;
    runtimeHealth.gistSync = { ok: true, lastSuccessAt: new Date().toISOString(), error: null };
    safeUiCall('renderSystemHealthUI');
    if (!silent) safeUiCall('showToast', '⬆️ 已安全推送個人帳本至雲端（不影響雲端 AI 結果檔）！', 'success');
  } catch (err) {
    runtimeHealth.gistSync = { ok: false, lastSuccessAt: runtimeHealth.gistSync.lastSuccessAt, error: `推送失敗：${err.message}` };
    safeUiCall('renderSystemHealthUI');
    if (!silent) safeUiCall('showToast', `雲端推送失敗：${err.message}`, 'error');
  }
}

async function syncPullFromCloud(silent = false) {
  if (!appSecrets.githubToken || !appSecrets.gistId) {
    if (!silent) safeUiCall('showToast', '尚未設定 GitHub Token 或 Gist ID。', 'warning');
    return { ok: false, skipped: true };
  }
  // 若本機剛修改完資料正排隊等待 1.2 秒推送，自動拉取先讓位避免把剛改好的內容洗掉
  if (silent && cloudPushTimer) {
    return { ok: false, skipped: true };
  }
  try {
    const localDismissedId = appState.dismissedNotificationId || '';
    const localLatestNotif = appState.latestNotification || null;
    const res = await fetchWithTimeout(`https://api.github.com/gists/${appSecrets.gistId}?_t=${Date.now()}`, {
      headers: {
        'Authorization': `Bearer ${appSecrets.githubToken}`,
        'Accept': 'application/vnd.github+json'
      },
      cache: 'no-store'
    }, 20000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const userFile = data.files?.[USER_STATE_FILE];
    const aiFile = data.files?.[AI_RESULT_FILE];

    if (userFile && userFile.content) {
      const remoteUser = JSON.parse(userFile.content);
      if (remoteUser && Array.isArray(remoteUser.stocks) && remoteUser.stocks.length > 0) {
        appState = sanitizeStateObject(remoteUser);
        lastKnownCloudUserStateMs = Number(remoteUser.updatedAtMs || Date.now());
      }
    }
    if (aiFile && aiFile.content) {
      try {
        const remoteAi = JSON.parse(aiFile.content);
        mergeCloudAiResultIntoState(remoteAi);
      } catch (e) {
        console.warn('解析 gold_ai_result.json 失敗：', e.message);
      }
    }

    if (localDismissedId && !appState.dismissedNotificationId) {
      appState.dismissedNotificationId = localDismissedId;
    }
    if (appState.latestNotification && appState.latestNotification.id === localDismissedId) {
      appState.latestNotification = null;
      appState.dismissedNotificationId = localDismissedId;
    } else if (!appState.latestNotification && localLatestNotif && localLatestNotif.id !== appState.dismissedNotificationId) {
      appState.latestNotification = localLatestNotif;
    }

    recalculatePortfolioFromLedger(appState);
    appState = sanitizeStateObject(appState);
    saveState(true, false);
    lastCloudPullMs = Date.now();
    runtimeHealth.gistSync = { ok: true, lastSuccessAt: new Date().toISOString(), error: null };
    safeUiCall('switchView', appState.activeView || 'radar', true);
    safeUiCall('renderAll');
    if (!document.getElementById('ledgerModal')?.classList.contains('hidden')) safeUiCall('renderLedgerModal');
    if (!silent) safeUiCall('showToast', '⬇️ 已從雲端同步最新帳本與 AI 分析結果！', 'success');
    return { ok: true };
  } catch (err) {
    runtimeHealth.gistSync = { ok: false, lastSuccessAt: runtimeHealth.gistSync.lastSuccessAt, error: `拉取失敗：${err.message}` };
    safeUiCall('renderSystemHealthUI');
    if (!silent) safeUiCall('showToast', `雲端拉取失敗：${err.message}`, 'error');
    return { ok: false, error: err.message };
  }
}

// =========================================================================
// 5. Finnhub 雙軌即時報價 / 基本面 + Twelve Data Wilder 技術指標 + 觸價警報
// =========================================================================
function checkPriceAlertTriggers(stock) {
  if (!stock || !isFinite(stock.price) || stock.price <= 0) return;
  const now = Date.now();
  const lastCd = triggeredAlertCooldown[stock.ticker] || 0;
  if (now - lastCd < 180000) return;

  const hasRealHold = isMeaningfulHolding(stock);
  if (hasRealHold && stock.stopLoss > 0 && stock.price <= stock.stopLoss) {
    triggeredAlertCooldown[stock.ticker] = now;
    const msg = `${stock.ticker} 現價 ${fmtUSD(stock.price)} 已跌破停損 ${fmtUSD(stock.stopLoss)}，請立即檢視出場或減碼！`;
    safeUiCall('openAlertModalForTicker', stock.ticker, `🚨 緊急停損警報！${msg}`, true);
    sendLockScreenNotification(`🚨 緊急停損警報：${stock.ticker}`, msg, { priority: 5, tags: ['rotating_light', 'chart_with_downwards_trend'] });
  } else if (hasRealHold && stock.sellTarget > 0 && stock.price >= stock.sellTarget) {
    triggeredAlertCooldown[stock.ticker] = now;
    const label = (stock.avgCost > 0 && stock.sellTarget < stock.avgCost) ? '減虧賣點' : '停利賣點';
    const msg = `${stock.ticker} 現價 ${fmtUSD(stock.price)} 已觸及${label} ${fmtUSD(stock.sellTarget)}，建議確認掛單成交！`;
    safeUiCall('openAlertModalForTicker', stock.ticker, `🔔 ${msg}`, false);
    sendLockScreenNotification(`💰 觸及${label}：${stock.ticker}`, msg, { priority: 4, tags: ['moneybag', 'chart_with_upwards_trend'] });
  } else if (!hasRealHold && stock.suggestedAction === 'BUY' && stock.buyTarget > 0 && stock.price <= stock.buyTarget) {
    triggeredAlertCooldown[stock.ticker] = now;
    const msg = `${stock.ticker} 現價 ${fmtUSD(stock.price)} 已回踩至買進甜蜜區 ${fmtUSD(stock.buyTarget)}！`;
    safeUiCall('openAlertModalForTicker', stock.ticker, `🔔 ${msg}`, false);
    sendLockScreenNotification(`🎯 觸及買進甜蜜點：${stock.ticker}`, msg, { priority: 4, tags: ['dart', 'green_circle'] });
  }
}

function stopFinnhubEngine() {
  if (wsReconnectTimer) { clearTimeout(wsReconnectTimer); wsReconnectTimer = null; }
  if (finnhubWs) { try { finnhubWs.onclose = null; finnhubWs.close(); } catch (e) {} finnhubWs = null; }
  if (finnhubPollTimer) { clearInterval(finnhubPollTimer); finnhubPollTimer = null; }
}

function connectFinnhubWebSocket(key) {
  if (!key) return;
  if (finnhubWs) { try { finnhubWs.onclose = null; finnhubWs.close(); } catch (e) {} finnhubWs = null; }
  const syncEl = document.getElementById('lastSyncTime');
  try {
    finnhubWs = new WebSocket(`wss://ws.finnhub.io?token=${encodeURIComponent(key)}`);
    finnhubWs.onopen = () => {
      wsReconnectDelay = 3000;
      appState.stocks.forEach(s => {
        try { finnhubWs.send(JSON.stringify({ type: 'subscribe', symbol: s.ticker })); } catch (e) {}
      });
    };
    finnhubWs.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === 'trade' && Array.isArray(msg.data) && msg.data.length > 0) {
          let changed = false;
          const nowSec = Math.floor(Date.now() / 1000);
          msg.data.forEach(trade => {
            const st = appState.stocks.find(x => x.ticker === trade.s);
            const px = Number(trade.p);
            if (st && px > 0 && Math.abs(st.price - px) >= 0.01) {
              const isUp = px > st.price;
              st.price = Number(px.toFixed(2));
              st.isLive = true;
              st.quoteTimestamp = nowSec;
              appendLocalPricePoint(st, st.price);
              changed = true;
              const row = document.getElementById(`row-${st.ticker}`);
              if (row) {
                row.classList.remove('flash-up', 'flash-down');
                void row.offsetWidth;
                row.classList.add(isUp ? 'flash-up' : 'flash-down');
              }
              checkPriceAlertTriggers(st);
            }
          });
          if (changed) {
            runtimeHealth.finnhubQuote = { ok: true, lastSuccessAt: new Date().toISOString(), error: null };
            const nowStr = new Date().toLocaleTimeString('zh-TW', { hour12: false });
            if (syncEl) syncEl.textContent = `Finnhub WS 即時 ${nowStr}`;
            scheduleThrottledWsRender();
            scheduleThrottledSave();
          }
        }
      } catch (e) {
        console.warn('[Finnhub WS] 訊息解析失敗：', e);
      }
    };
    finnhubWs.onerror = () => {
      console.warn('[Finnhub WS] 連線發生錯誤，將由輪詢與重連機制接手');
    };
    finnhubWs.onclose = () => {
      if (!appSecrets.finnhubApiKey) return;
      if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
      wsReconnectTimer = setTimeout(() => {
        wsReconnectDelay = Math.min(30000, wsReconnectDelay * 1.6);
        connectFinnhubWebSocket(appSecrets.finnhubApiKey);
      }, wsReconnectDelay);
    };
  } catch (e) {
    console.warn('[Finnhub WS] 初始化失敗：', e);
  }
}

function startFinnhubEngine() {
  stopFinnhubEngine();
  const key = (appSecrets.finnhubApiKey || '').trim();
  const syncEl = document.getElementById('lastSyncTime');

  if (!key) {
    runtimeHealth.finnhubQuote = { ok: false, lastSuccessAt: null, error: '尚未填寫 Finnhub API Key' };
    if (syncEl) syncEl.textContent = '離線範例模式（請點 ⚙️ 設定填入 Finnhub Key）';
    safeUiCall('renderSystemHealthUI');
    return;
  }

  fetchAllFinnhubQuotes();
  finnhubPollTimer = setInterval(fetchAllFinnhubQuotes, 25000);
  connectFinnhubWebSocket(key);
}

async function fetchAllFinnhubQuotes() {
  const key = (appSecrets.finnhubApiKey || '').trim();
  if (!key) return 0;
  let okCount = 0;
  const errs = [];
  const nowSec = Math.floor(Date.now() / 1000);
  const sched = getMarketScheduleInfo();

  await Promise.all(appState.stocks.map(async s => {
    try {
      const res = await fetch(`https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(s.ticker)}&token=${encodeURIComponent(key)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const q = await res.json();
      if (q && typeof q.c === 'number' && q.c > 0) {
        s.price = Number(q.c.toFixed(2));
        if (typeof q.pc === 'number' && q.pc > 0) s.prevClose = Number(q.pc.toFixed(2));
        const qt = Number(q.t || 0);
        const ageSec = qt > 0 ? Math.max(0, nowSec - qt) : 999999;
        s.quoteTimestamp = qt;
        s.isLive = sched.mode === 'REGULAR_HOURLY' ? ageSec <= 900 : ageSec <= 3600;
        s.quoteStale = sched.mode === 'REGULAR_HOURLY' && ageSec > 1800;
        appendLocalPricePoint(s, s.price);
        okCount++;
        checkPriceAlertTriggers(s);
      } else {
        errs.push(`${s.ticker}: 無有效報價`);
      }
    } catch (e) {
      errs.push(`${s.ticker}: ${e.message}`);
      console.warn(`[Finnhub quote] ${s.ticker}:`, e);
    }
  }));

  runtimeHealth.finnhubQuote = {
    ok: okCount > 0,
    lastSuccessAt: okCount > 0 ? new Date().toISOString() : runtimeHealth.finnhubQuote.lastSuccessAt,
    error: errs.length > 0 ? errs.slice(0, 2).join('; ') : null
  };

  const syncEl = document.getElementById('lastSyncTime');
  const nowStr = new Date().toLocaleTimeString('zh-TW', { hour12: false });
  if (syncEl) syncEl.textContent = `Finnhub ${nowStr} (${okCount}/${appState.stocks.length})`;
  recordEquitySnapshot();
  saveState(true, false);
  safeUiCall('renderAll');
  return okCount;
}

async function fetchAllFinnhubFundamentals() {
  const key = (appSecrets.finnhubApiKey || '').trim();
  if (!key) return;
  const today = new Date().toISOString().slice(0, 10);
  const future90 = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);
  let okCount = 0;
  const errs = [];
  const nowIso = new Date().toISOString();

  await Promise.all(appState.stocks.map(async s => {
    try {
      const [metricRes, calRes, earnRes] = await Promise.all([
        fetch(`https://finnhub.io/api/v1/stock/metric?symbol=${encodeURIComponent(s.ticker)}&metric=all&token=${encodeURIComponent(key)}`),
        fetch(`https://finnhub.io/api/v1/calendar/earnings?from=${today}&to=${future90}&symbol=${encodeURIComponent(s.ticker)}&token=${encodeURIComponent(key)}`),
        fetch(`https://finnhub.io/api/v1/stock/earnings?symbol=${encodeURIComponent(s.ticker)}&limit=1&token=${encodeURIComponent(key)}`)
      ]);

      if (metricRes.ok) {
        const md = await metricRes.json();
        const mObj = md?.metric || {};
        const mt = {
          pe: mObj.peTTM || mObj.peBasicExclExtraTTM || mObj.forwardPE || null,
          grossMargin: mObj.grossMarginTTM || mObj.grossMarginAnnual || null,
          roe: mObj.roeTTM || mObj.roeRfy || null,
          high52: mObj['52WeekHigh'] || null,
          low52: mObj['52WeekLow'] || null,
          beta: mObj.beta || null,
          pfcf: mObj.pfcfShareTTM || null,
          nextEarningsDate: s.metrics?.nextEarningsDate || null,
          lastEpsActual: s.metrics?.lastEpsActual ?? null,
          lastEpsEst: s.metrics?.lastEpsEst ?? null,
          lastSurprisePct: s.metrics?.lastSurprisePct ?? null,
          updatedAt: nowIso,
          stale: false
        };
        if (calRes.ok) {
          const cd = await calRes.json();
          const nextEv = (cd?.earningsCalendar || []).sort((a, b) => String(a.date).localeCompare(String(b.date)))[0];
          if (nextEv && nextEv.date) mt.nextEarningsDate = nextEv.date;
        }
        if (earnRes.ok) {
          const ed = await earnRes.json();
          if (Array.isArray(ed) && ed[0]) {
            mt.lastEpsActual = ed[0].actual;
            mt.lastEpsEst = ed[0].estimate;
            mt.lastSurprisePct = ed[0].surprisePercent;
          }
        }
        s.metrics = mt;
        okCount++;
      } else {
        s.metrics = { ...(s.metrics || {}), stale: true };
        errs.push(`${s.ticker}: HTTP ${metricRes.status}`);
      }
    } catch (e) {
      s.metrics = { ...(s.metrics || {}), stale: true };
      errs.push(`${s.ticker}: ${e.message}`);
      console.warn(`[Finnhub fundamentals] ${s.ticker}:`, e);
    }
  }));

  runtimeHealth.finnhubFundamentals = {
    ok: okCount > 0,
    lastSuccessAt: okCount > 0 ? nowIso : runtimeHealth.finnhubFundamentals.lastSuccessAt,
    error: errs.length > 0 ? errs.slice(0, 2).join('; ') : null
  };
  saveState(true, false);
  safeUiCall('renderAll');
}

async function fetchAllTwelveDataTechnicals(force = false) {
  const tdKey = (appSecrets.twelveDataApiKey || '').trim();
  if (!tdKey) return;
  const allHaveFresh = appState.stocks.every(s => s.technicalsData && !s.technicalsData.stale);
  if (!force && allHaveFresh && (Date.now() - lastTwelveDataFetchMs) < 15 * 60 * 1000) return;

  let okCount = 0;
  const errs = [];
  const nowIso = new Date().toISOString();

  for (const s of appState.stocks) {
    try {
      const res = await fetch(`https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(s.ticker)}&interval=1day&outputsize=100&apikey=${encodeURIComponent(tdKey)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.status === 'error') throw new Error(data.message || 'Twelve Data 限流或錯誤');
      if (!Array.isArray(data.values) || data.values.length < 20) throw new Error('K棒數量不足');

      const bars = [...data.values].reverse().map(v => ({
        close: parseFloat(v.close),
        high: parseFloat(v.high),
        low: parseFloat(v.low),
        volume: parseFloat(v.volume || 0)
      })).filter(b => isFinite(b.close) && isFinite(b.high) && isFinite(b.low));

      const tech = computeWilderTechnicals(bars);
      if (tech) {
        s.history30 = bars.slice(-30).map(b => Number(b.close.toFixed(2)));
        s.historySource = 'twelvedata';
        s.technicalsData = { ...tech, updatedAt: nowIso, stale: false };
        okCount++;
      }
    } catch (e) {
      s.technicalsData = { ...(s.technicalsData || {}), stale: true };
      errs.push(`${s.ticker}: ${e.message}`);
      console.warn(`[Twelve Data] ${s.ticker}:`, e);
    }
    await new Promise(r => setTimeout(r, 350));
  }

  if (okCount > 0) lastTwelveDataFetchMs = Date.now();
  runtimeHealth.twelveData = {
    ok: okCount > 0,
    lastSuccessAt: okCount > 0 ? nowIso : runtimeHealth.twelveData.lastSuccessAt,
    error: errs.length > 0 ? errs.slice(0, 2).join('; ') : null
  };
  saveState(true, false);
  safeUiCall('renderAll');
}

// =========================================================================
// 6. 升級版 Gemini AI 聯網分析引擎（免費主力 4-hydrogen + 純手動 Pro 深度推演）
// =========================================================================
async function callGeminiWithFallback(promptText, allowSearch = true, validator = null, options = {}) {
  const apiKey = (appSecrets.geminiApiKey || '').trim();
  if (!apiKey) throw new Error('尚未設定 Gemini API Key，請點右上角「⚙️ 設定」填入您的金鑰。');

  const isProMode = Boolean(options.isProMode);
  const enableSearch = allowSearch && (appSecrets.enableGoogleSearch !== false);
  const deprecatedSet = new Set(['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash', 'gemini-3.0-flash']);
  const rawPref = options.preferredModel || appSecrets.geminiModel || 'gemini-4-hydrogen';
  const preferred = deprecatedSet.has(rawPref) ? 'gemini-4-hydrogen' : rawPref;
  const isPaidProModel = /^(gemini-4-neon|gemini-3\.1-pro)/i.test(preferred);

  // 純手動 Pro 若選付費旗艦模型（4-neon / 3.1-pro），只跑所選模型不偷降級；一般模式走免費主力自動降級鏈
  const candidates = isProMode
    ? (isPaidProModel
        ? [preferred]
        : [...new Set([preferred, 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash'])])
    : [...new Set([preferred, 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite'])];

  let lastErr = '';
  let hadQuota429 = false;
  let had503 = false;
  const retryQueue = [];
  let searchQuotaBlockedInRun = false;

  const searchTimeout = Number(options.timeoutMs || (isProMode ? 95000 : 65000));
  const plainTimeout = Number(options.plainTimeoutMs || (isProMode ? 75000 : 45000));

  async function tryModelOnce(modelName, useSearchTool) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
    const bodyPayload = {
      contents: [{ parts: [{ text: promptText }] }],
      generationConfig: useSearchTool
        ? { temperature: isProMode ? 0.25 : 0.2 }
        : { temperature: isProMode ? 0.25 : 0.2, responseMimeType: 'application/json' }
    };
    if (useSearchTool) {
      bodyPayload.tools = [{ google_search: {} }];
    }

    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(bodyPayload)
    }, useSearchTool ? searchTimeout : plainTimeout);
    if (!res.ok) {
      const errText = await res.text();
      let detail = errText;
      try { detail = JSON.parse(errText)?.error?.message || errText; } catch (e) {}
      const err = new Error(`[${modelName}] HTTP ${res.status} - ${detail}`);
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const text = parts.map(p => p.text || '').join('').trim();
    if (!text) throw new Error(`[${modelName}] 模型回傳空白內容`);
    const groundingMeta = data?.candidates?.[0]?.groundingMetadata || null;
    const searchQueriesCount = Array.isArray(groundingMeta?.webSearchQueries)
      ? groundingMeta.webSearchQueries.length
      : 0;
    runtimeHealth.gemini = {
      ok: true,
      modelUsed: modelName,
      usedWebSearch: Boolean(useSearchTool),
      searchQueriesCount,
      lastSuccessAt: new Date().toISOString(),
      error: null
    };
    return { text, modelUsed: modelName, usedWebSearch: Boolean(useSearchTool), searchQueriesCount };
  }

  async function tryModel(modelName) {
    if (enableSearch && !searchQuotaBlockedInRun) {
      try {
        const res = await tryModelOnce(modelName, true);
        const testParsed = extractJsonObject(res.text);
        if (typeof validator === 'function' && !validator(testParsed)) {
          throw new Error(`[${modelName}] 聯網回應 JSON 結構不完整`);
        }
        return res;
      } catch (err) {
        // 關鍵修復：Free Tier 對 google_search 常直接回 HTTP 429，遇 400/429/逾時/解析異常時，同模型改以純數據+Finnhub 20 則新聞重試
        if (err.status === 400 || err.status === 429 || !err.status) {
          if (err.status === 429) searchQuotaBlockedInRun = true;
          console.warn(`[Gemini] ${modelName} 聯網模式不可用 (${err.status || 'parse/timeout'})，同模型改以純數據+新聞重試：`, err.message);
          return await tryModelOnce(modelName, false);
        }
        throw err;
      }
    }
    return await tryModelOnce(modelName, false);
  }

  for (const m of candidates) {
    try {
      return await tryModel(m);
    } catch (err) {
      lastErr = err.message;
      if (err.status === 429) hadQuota429 = true;
      if (err.status === 503) had503 = true;
      if (err.status === 503 || err.status === 429) retryQueue.push(m);
      if (err.status && err.status !== 404 && err.status !== 429 && err.status !== 503 && err.status !== 400) {
        runtimeHealth.gemini = { ok: false, lastSuccessAt: runtimeHealth.gemini.lastSuccessAt, error: err.message };
        throw err;
      }
    }
  }

  // 若使用者在手動 Pro 模式指定了付費模型但尚未綁卡，提供明確引導而不混充免費輕量模型
  if (isProMode && isPaidProModel) {
    const proHint = hadQuota429
      ? `旗艦模型「${preferred}」需於 Google AI Studio 綁定信用卡開啟按量計費（Pay-as-you-go）才能呼叫。若尚未綁卡，請先點「⚙️ 設定」將手動 Pro 模型選為免費的 gemini-4-hydrogen！`
      : `手動 Pro 模型「${preferred}」呼叫失敗：${lastErr}（若尚未啟用按量計費，請先在 ⚙️ 設定改選免費的 gemini-4-hydrogen）`;
    runtimeHealth.gemini = { ok: false, lastSuccessAt: runtimeHealth.gemini.lastSuccessAt, error: proHint };
    throw new Error(proHint);
  }

  try {
    const listRes = await fetchWithTimeout('https://generativelanguage.googleapis.com/v1beta/models', {
      headers: { 'x-goog-api-key': apiKey }
    }, 15000);
    if (listRes.ok) {
      const listData = await listRes.json();
      const usable = (listData.models || [])
        .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map(m => m.name.replace(/^models\//, ''))
        .filter(name => /^gemini-[0-9.]+-(hydrogen|flash(-lite)?)$/i.test(name) && !candidates.includes(name) && !deprecatedSet.has(name))
        .sort((a, b) => {
          const aLite = a.includes('-lite') ? 1 : 0;
          const bLite = b.includes('-lite') ? 1 : 0;
          if (aLite !== bLite) return aLite - bLite;
          return b.localeCompare(a);
        });
      for (const discovered of usable.slice(0, 3)) {
        try { return await tryModel(discovered); } catch (e) {
          lastErr = e.message;
          if (e.status === 429) hadQuota429 = true;
          if (e.status === 503) had503 = true;
          if (e.status === 503 || e.status === 429) retryQueue.push(discovered);
        }
      }
    }
  } catch (e) {
    console.warn('[Gemini] 列舉模型失敗：', e);
  }

  if (retryQueue.length > 0) {
    await new Promise(r => setTimeout(r, 4000));
    try { return await tryModel(retryQueue[0]); } catch (e) { lastErr = e.message; }
  }

  const friendlyErr = hadQuota429
    ? 'Google Gemini API 免費版額度已達上限 (HTTP 429)，請稍候再試或至 AI Studio 檢視額度。'
    : had503
      ? 'Google Gemini 伺服器暫時高負載 (HTTP 503)，系統已重試仍繁忙，請 1 分鐘後再試。'
      : (lastErr || '所有 Gemini 模型皆呼叫失敗');
  runtimeHealth.gemini = { ok: false, lastSuccessAt: runtimeHealth.gemini.lastSuccessAt, error: friendlyErr };
  throw new Error(friendlyErr);
}

// 整理送給 AI 的即時市場與持倉上下文（供快速分析與手動 Pro 深度分析共用）
function buildAiMarketContext() {
  const now = new Date();
  const ny = getTzParts(now, 'America/New_York');
  const nyDateStr = `${ny.year}-${ny.month}-${ny.day}`;
  const m = computePortfolioMetrics();
  const newsSummary = lastBattleNews.slice(0, 20).map(n => {
    const dt = n.datetime ? new Date(n.datetime * 1000).toISOString().slice(5, 10) : '';
    return `[${dt}][${n.ticker}] ${n.headline}`;
  }).join('\n');

  const stockFacts = appState.stocks.map(s => {
    const mt = s.metrics || {};
    const td = s.technicalsData || {};
    const hasRealHold = isMeaningfulHolding(s);
    const holdVal = Number(s.shares || 0) * Number(s.price || 0);
    let posStr = '空手0股';
    if (hasRealHold) {
      const pnlPct = s.avgCost > 0 ? (((s.price - s.avgCost) / s.avgCost) * 100).toFixed(2) : '0.00';
      const sellVsAvg = s.avgCost > 0
        ? (s.sellTarget >= s.avgCost ? '賣點高於均價=獲利停利' : '賣點低於均價=反彈減虧出場，嚴禁寫獲利了結')
        : '';
      posStr = `實質持股${fmtShares(s.shares)}股(市值${fmtUSD(holdVal)}, 均價$${s.avgCost}, 帳面${Number(pnlPct) >= 0 ? '+' : ''}${pnlPct}%, ${sellVsAvg})`;
    } else if (Number(s.shares || 0) > 0) {
      posStr = `實質空手（僅餘碎股${fmtShares(s.shares)}股≈${fmtUSD(holdVal)}，請視同0股空手，嚴禁稱微型部位）`;
    }
    const daysToEarn = getDaysUntilEarnings(mt.nextEarningsDate, now);
    const earnWarn = (daysToEarn !== null && daysToEarn >= 0 && daysToEarn <= 3)
      ? ` [⚠️ 財報倒數${daysToEarn}天！謹防財報夜劇烈跳空，空手切勿追高賭財報]`
      : '';
    return `${s.ticker}(${s.name}): 現價$${s.price}, ${posStr}, 舊參考指令:${s.suggestedAction} ${s.suggestedShares}股(買$${s.buyTarget}/賣$${s.sellTarget}/損$${s.stopLoss}) | PE:${mt.pe ? mt.pe.toFixed(1) : 'NA'}, 毛利率:${mt.grossMargin ? mt.grossMargin.toFixed(1) + '%' : 'NA'}, ROE:${mt.roe ? mt.roe.toFixed(1) + '%' : 'NA'}, 52W:$${mt.low52 || 'NA'}-$${mt.high52 || 'NA'}, 下次財報:${mt.nextEarningsDate || 'NA'}, 上季EPS驚喜:${mt.lastSurprisePct ? mt.lastSurprisePct.toFixed(1) + '%' : 'NA'} | MA20:${td.ma20 ? '$' + td.ma20.toFixed(1) : 'NA'}, RSI14:${td.rsi14 ? td.rsi14.toFixed(1) : 'NA'}, ATR14:${td.atr14 ? '$' + td.atr14.toFixed(1) : 'NA'}${earnWarn}`;
  }).join('\n');

  const pendingSummary = (appState.pendingOrders || []).length > 0
    ? appState.pendingOrders.map(o => `${o.side} ${o.ticker} ${fmtShares(o.shares)}股 @ $${o.price}`).join('、')
    : '目前無掛單';

  const prevThesis = String(appState.aiLastSummary || '').trim();
  const thesisContext = prevThesis
    ? `前次策略脈絡參考（僅供銜接，請保持 100% 獨立判斷，若最新盤勢、財報或新聞已有實質轉折請果斷調整方向與價位）：${prevThesis}`
    : '';

  return { nyDateStr, m, newsSummary, stockFacts, pendingSummary, thesisContext };
}

async function runInAppGeminiAnalysis(isAuto = false, scheduleModeLabel = '') {
  const btn = document.getElementById('btnRunGeminiAi');
  const errBox = document.getElementById('battleErrorBox');
  if (errBox) errBox.classList.add('hidden');

  if (!appSecrets.geminiApiKey) {
    if (!isAuto && errBox) {
      errBox.textContent = '⚠️ 尚未設定 Google Gemini API Key，請點右上角「⚙️ 設定」填入並儲存！';
      errBox.classList.remove('hidden');
    }
    return;
  }

  const oldLabel = btn ? btn.innerHTML : '';
  const searchActive = appSecrets.enableGoogleSearch !== false;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = isAuto
      ? '<span>⏳</span> AI 排程自動分析中，正在更新最新 90 天 GTC 指令...'
      : (searchActive
        ? '<span>🌐</span> 正在呼叫免費主力 AI 聯網研判並更新戰情室...'
        : '<span>⏳</span> 正在呼叫免費主力 AI 研判並生成最新 90 天 GTC 指令...');
  }

  try {
    if (lastBattleNews.length === 0 && (appSecrets.finnhubApiKey || '').trim()) {
      await safeUiCall('refreshBattleReport');
    }

    const { nyDateStr, m, newsSummary, stockFacts, pendingSummary, thesisContext } = buildAiMarketContext();

    const searchInstruction = searchActive
      ? `【必做聯網查核】今天美東日期為 ${nyDateStr}。請先使用 Google 搜尋查核目前總經利率（Fed 動向、10年美債殖利率）以及清單內每檔標的（${appState.stocks.map(s => s.ticker).join('、')}）過去 48 小時內的重大突發新聞、分析師／知名投資人加減碼、監管聽證會與未來 3 天財報預期，再做出獨立決策！`
      : '';

    const prompt = [
      '你是「Gold有錢 - AI美股戰情室」的資深美股波段策略官。最高原則：95% 時間嚴守 100% 現金制、2-6 檔高動能美股、善用 90 天 GTC 限價單波段最大化資產。',
      searchInstruction,
      `目前模擬帳戶：總淨值 ${fmtUSD(m.netWorth)}，可用真實現金 ${fmtUSD(m.cash)}。`,
      `目前掛單中（使用者已送出的舊掛單）：${pendingSummary}。`,
      thesisContext,
      '各股真實報價、基本面、財報日與技術指標：',
      stockFacts,
      'Finnhub 近 7 日最新新聞：',
      newsSummary || '無最新新聞',
      '',
      '請「只輸出純 JSON」（嚴禁加 markdown ```json 圍欄、嚴禁附加額外開場白或結語），格式嚴格如下：',
      '{',
      '  "summary": "繁體中文戰略總結、最新總經/個股事件與操作重點（150字內）",',
      '  "stocks": [',
      '    {',
      '      "ticker": "NVDA",',
      '      "name": "輝達",',
      '      "sector": "AI 算力晶片龍頭",',
      '      "price": 122.50,',
      '      "buyTarget": 112,',
      '      "sellTarget": 134,',
      '      "stopLoss": 105,',
      '      "suggestedAction": "SELL",',
      '      "suggestedShares": 110,',
      '      "targetWeight": 20,',
      '      "badgeText": "反彈務實落袋",',
      '      "badgeTone": "amber",',
      '      "catalyst": "核心催化劑與最新風險事件",',
      '      "instruction": "明確 90 天 GTC 掛單指令（嚴格核對均價盈虧用詞）",',
      '      "changeReason": "僅在方向/股數/價位有實質異動時填寫15-35字具體理由；沿用原價位則填空字串",',
      '      "scores": { "fundamentals": 90, "valuation": 86, "moat": 95, "earnings": 84, "technicals": 72, "macro": 70 }',
      '    }',
      '  ]',
      '}',
      '嚴格規則（務必逐條遵守）：',
      '1. 【反錨定獨立評估】舊參考指令與現有掛單僅供對照！若查到重大利空（聽證會、大咖清倉、下修目標價）、重大利多或估值風險，請果斷調整賣點、買點或縮減股數，絕不可偷懶照抄舊掛單；無實質變化才沿用原價。',
      '2. 【盈虧用詞精準】若實質持股的 sellTarget < avgCost（低於均價），代表「反彈減虧出場」，嚴禁寫「獲利了結」或「停利出場」。',
      '3. 【碎股視同空手】凡標記「實質空手（僅餘碎股）」的標的，一律視為 0 股空手評估，嚴禁寫「維持微型部位觀望」。',
      '4. 【財報前控管】距離財報 <= 3 天的空手標的，財報前若已急漲且波動大，優先設 WATCH 觀望等開獎後再切入。',
      '5. 保留目前所有實質持股標的，名單維持 4-6 檔；價位順序嚴格符合 stopLoss < buyTarget < sellTarget。',
      '6. 若有實質持股，stopLoss 絕不可下調低於原本停損價（僅能持平或上移保護獲利）。',
      '7. suggestedAction 只能是 SELL/BUY/HOLD/WATCH；badgeTone 只能是 amber/green/blue/red。',
      `8. 所有 BUY 標的（含替換既有掛單）的 (suggestedShares * buyTarget) 總和必須 <= 帳戶可用真實現金 ${fmtUSD(m.cash)}；單一標的（含既持股）不得超過總淨值 ${Number(appState.settings?.maxBuyPositionPct || 25)}%（約 ${fmtUSD(m.netWorth * (Number(appState.settings?.maxBuyPositionPct || 25) / 100))}），且單筆買進金額須 >= ${fmtUSD(Number(appState.settings?.minBuyOrderAmount || 1000))}（不足請設 WATCH、股數填 0，嚴禁開 1 股零頭單）。`
    ].filter(Boolean).join('\n');

    const { text, modelUsed, usedWebSearch } = await callGeminiWithFallback(
      prompt,
      true,
      obj => Boolean(obj && Array.isArray(obj.stocks) && obj.stocks.length > 0),
      { isProMode: false }
    );
    const parsed = extractJsonObject(text);
    const searchTag = usedWebSearch ? '🌐聯網' : '純數據';
    const tag = isAuto
      ? `排程自動 (${scheduleModeLabel || 'AI'}) • ${modelUsed} (${searchTag})`
      : `主力快速 (${modelUsed} • ${searchTag})`;
    applyAiStrategyPackage(parsed, tag);

    const diffs = computeOrderDiffs();
    if (isAuto) {
      const schedInfo = getMarketScheduleInfo();
      appState.lastAutoRunMeta = {
        time: new Date().toLocaleString('zh-TW', { hour12: false }).slice(0, 16),
        mode: schedInfo.mode,
        modeLabel: scheduleModeLabel || schedInfo.modeLabel,
        modelUsed,
        usedWebSearch,
        diffCount: diffs.length,
        slotKey: schedInfo.slotKey,
        source: 'browser'
      };
      saveState();
      safeUiCall('renderAutoScheduleUI');
    }

    if (diffs.length > 0) {
      const diffLines = diffs.slice(0, 4).map(d => d.pushSummary).join('\n');
      sendLockScreenNotification(
        `⚡ Gold有錢：偵測到 ${diffs.length} 筆掛單差異（可一鍵更新）`,
        `${parsed.summary ? parsed.summary.slice(0, 90) + '\n' : ''}${diffLines}`,
        { priority: 4, tags: ['bell', 'chart_with_upwards_trend'] }
      );
      safeUiCall('showToast', `✨ AI (${modelUsed} ${searchTag}) 完成！發現 ${diffs.length} 筆掛單差異，可一鍵更新！`, 'warning');
    } else if (isAuto) {
      sendLockScreenNotification(
        `📊 Gold有錢 ${scheduleModeLabel || '排程分析'} 完成`,
        `${parsed.summary ? parsed.summary.slice(0, 130) : '目前所有掛單與 AI 指示一致，無需調整。'}`,
        { priority: 3, tags: ['white_check_mark', 'bar_chart'] }
      );
      safeUiCall('showToast', `⏰ 排程 AI (${modelUsed}) 分析完成，目前掛單與指示一致！`, 'success');
    } else {
      safeUiCall('showToast', `✨ AI (${modelUsed} ${searchTag}) 已依據最新盤勢與財報更新戰情室！`, 'success');
    }
  } catch (err) {
    if (!isAuto && errBox) {
      errBox.textContent = `AI 直連分析失敗：${err.message}`;
      errBox.classList.remove('hidden');
    } else {
      safeUiCall('showToast', `排程 AI 分析失敗：${err.message}`, 'error');
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = oldLabel;
    }
  }
}

// =========================================================================
// 6.5 純手動 Pro 深度策略分析（100% 手動觸發，絕不納入自動排程）
// =========================================================================
async function runManualProDeepAnalysis() {
  const btn = document.getElementById('btnRunProDeepAi');
  const errBox = document.getElementById('battleErrorBox');
  if (errBox) errBox.classList.add('hidden');

  if (!appSecrets.geminiApiKey) {
    if (errBox) {
      errBox.textContent = '⚠️ 尚未設定 Google Gemini API Key，請點右上角「⚙️ 設定」填入並儲存！';
      errBox.classList.remove('hidden');
    }
    return;
  }

  const proModel = (appSecrets.proModel || 'gemini-4-hydrogen').trim();
  const oldLabel = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span>🧠</span> 正在以 ${escapeHtml(proModel)} 執行深度多空推演與策略試算（約 15–35 秒）...`;
  }

  try {
    // 確保先拿到最新報價與 20 則 Finnhub 新聞
    if ((appSecrets.finnhubApiKey || '').trim() && (lastBattleNews.length === 0 || Date.now() - (window.lastBattleScanMs || 0) > 120000)) {
      await safeUiCall('refreshBattleReport');
    }

    const { nyDateStr, m, newsSummary, stockFacts, pendingSummary, thesisContext } = buildAiMarketContext();
    const searchActive = appSecrets.enableGoogleSearch !== false;
    const searchInstruction = searchActive
      ? `【深度聯網盡職調查】今天美東日期為 ${nyDateStr}。請務必動用 Google 搜尋深度查核：(1) Fed 最新利率路徑與 10 年美債殖利率水位；(2) 清單各股（${appState.stocks.map(s => s.ticker).join('、')}）過去 72 小時內最新財報共識／耳語預期、選擇權隱含波動、華爾街大行調評、知名投資人加減碼與國會／監管聽證會進展。`
      : '';

    const deepPrompt = [
      '你是「Gold有錢 - AI美股戰情室」的旗艦級首席投資長（CIO）。現在使用者主動按下「手動 Pro 深度策略分析」，請先做完整的多維度深度推演（總經利率→估值安全邊際→財報事件風險→既有持股是否拆單鎖利→現金水位與踏空風險平衡），再輸出最終 90 天 GTC 策略！',
      searchInstruction,
      '最高原則：嚴守 100% 現金制、重視盈虧比與勝率、絕不在財報夜盲賭、不追高超買股，但也要避免買點設太低導致在多頭行情完全踏空。',
      `目前模擬帳戶：總淨值 ${fmtUSD(m.netWorth)}，持倉市值 ${fmtUSD(m.holdingsValue)}（${m.exposurePct.toFixed(1)}%），可用真實現金 ${fmtUSD(m.cash)}（${m.cashPct.toFixed(1)}%）。`,
      `目前使用者已送出掛單：${pendingSummary}。`,
      thesisContext,
      '各股真實報價、基本面、財報日與技術指標：',
      stockFacts,
      'Finnhub 近 7 日最新新聞（最多 20 則）：',
      newsSummary || '無最新新聞',
      '',
      '請「只輸出純 JSON」（嚴禁加 markdown ```json 圍欄、嚴禁附加額外開場白或結語），格式嚴格如下：',
      '{',
      '  "deepReport": "繁體中文深度策略推演報告（350-650字，請用條列分段呈現：1. 總經與美債盤勢定調、2. 既有持股盈虧與拆單/保本檢討、3. 潛在買進標的與財報夜控管、4. 現金配置與未來48小時應變劇本）",',
      '  "summary": "精煉版 150 字戰略總結（供首頁與雲端哨兵銜接最新脈絡）",',
      '  "stocks": [',
      '    {',
      '      "ticker": "NVDA",',
      '      "name": "輝達",',
      '      "sector": "AI 算力晶片龍頭",',
      '      "price": 138.00,',
      '      "buyTarget": 128,',
      '      "sellTarget": 140,',
      '      "stopLoss": 122,',
      '      "suggestedAction": "SELL",',
      '      "suggestedShares": 60,',
      '      "targetWeight": 18,',
      '      "badgeText": "拆單先鎖利",',
      '      "badgeTone": "amber",',
      '      "catalyst": "核心催化劑與最新風險事件",',
      '      "instruction": "明確 90 天 GTC 掛單與拆單/防守指令（嚴格核對均價盈虧用詞）",',
      '      "changeReason": "僅在方向/股數/價位有實質異動時填寫15-35字具體理由；沿用原價位則填空字串",',
      '      "scores": { "fundamentals": 92, "valuation": 86, "moat": 95, "earnings": 85, "technicals": 82, "macro": 78 }',
      '    }',
      '  ]',
      '}',
      '嚴格紀律（務必逐條遵守）：',
      '1. 【反錨定獨立深度決策】舊掛單僅供對照！請以最新現價、財報催化與盈虧比獨立計算最合理價位；若持股急漲逼近目標價，可於 instruction 建議分批拆單鎖利並上移保本停損。',
      '2. 【盈虧用詞精準】若實質持股的 sellTarget < avgCost（低於持有均價），代表「反彈減虧出場」，嚴禁寫成「獲利了結」或「停利出場」。',
      '3. 【碎股視同空手】凡標記「實質空手（僅餘碎股）」的標的，一律視為 0 股空手評估，嚴禁寫「維持微型部位觀望」。',
      '4. 【財報前控管】距離財報 <= 3 天的空手標的，若財報前已急漲且隱含波動大，優先建議 WATCH 觀望等開獎後再切入。',
      '5. 保留目前所有名單內實質持股，名單維持 4-6 檔；價位嚴格符合 stopLoss < buyTarget < sellTarget。',
      '6. 實質持股的 stopLoss 絕不可下調低於原本停損價（僅能持平或上移保護獲利）。',
      '7. suggestedAction 只能是 SELL/BUY/HOLD/WATCH；badgeTone 只能是 amber/green/blue/red。',
      `8. 所有 BUY 標的（含替換既有掛單）的 (suggestedShares * buyTarget) 總和必須 <= 帳戶可用真實現金 ${fmtUSD(m.cash)}；單一標的（含既持股）不得超過總淨值 ${Number(appState.settings?.maxBuyPositionPct || 25)}%（約 ${fmtUSD(m.netWorth * (Number(appState.settings?.maxBuyPositionPct || 25) / 100))}），且單筆買進金額須 >= ${fmtUSD(Number(appState.settings?.minBuyOrderAmount || 1000))}（不足請設 WATCH、股數填 0）。`
    ].filter(Boolean).join('\n');

    const { text, modelUsed, usedWebSearch } = await callGeminiWithFallback(
      deepPrompt,
      true,
      obj => Boolean(obj && Array.isArray(obj.stocks) && obj.stocks.length > 0),
      { preferredModel: proModel, isProMode: true, timeoutMs: 95000, plainTimeoutMs: 75000 }
    );

    const parsed = extractJsonObject(text);
    const searchTag = usedWebSearch ? '🌐聯網' : '純數據';
    const tag = `🧠 手動 Pro 深度 (${modelUsed} • ${searchTag})`;
    applyAiStrategyPackage(parsed, tag);

    const diffs = computeOrderDiffs();
    if (diffs.length > 0) {
      safeUiCall('showToast', `🧠 Pro 深度分析 (${modelUsed} ${searchTag}) 完成！已產生深度推演報告並偵測到 ${diffs.length} 筆掛單差異！`, 'warning');
    } else {
      safeUiCall('showToast', `🧠 Pro 深度分析 (${modelUsed} ${searchTag}) 完成！完整深度推演報告已更新！`, 'success');
    }
  } catch (err) {
    if (errBox) {
      errBox.textContent = `🧠 手動 Pro 深度分析未完成：${err.message}`;
      errBox.classList.remove('hidden');
    } else {
      safeUiCall('showToast', `Pro 深度分析失敗：${err.message}`, 'error');
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = oldLabel;
      safeUiCall('updateProButtonBadge');
    }
  }
}

function applyAiStrategyPackage(pkg, sourceLabel = 'AI 更新') {
  if (!pkg || !Array.isArray(pkg.stocks) || pkg.stocks.length === 0) {
    throw new Error('更新包格式不正確：缺少 stocks 陣列');
  }
  pushUndoSnapshot(`套用 ${sourceLabel} 策略更新`);

  const prevSnap = {};
  appState.stocks.forEach(s => {
    const prevIntent = resolveStockOrderIntent(s);
    prevSnap[s.ticker] = {
      ticker: s.ticker,
      name: s.name,
      side: prevIntent.side,
      shares: prevIntent.shares,
      price: prevIntent.price,
      buyTarget: s.buyTarget,
      sellTarget: s.sellTarget,
      stopLoss: s.stopLoss,
      suggestedAction: s.suggestedAction
    };
  });
  appState.previousAiSnapshot = {
    capturedAt: new Date().toLocaleString('zh-TW', { hour12: false }).slice(0, 16),
    items: prevSnap
  };
  appState.dismissedDiffKeys = [];

  const existingMap = {};
  appState.stocks.forEach(s => { existingMap[s.ticker] = s; });

  const deadbandPct = Number(appState.settings?.deadbandPct || 1.0) / 100;
  const newStocks = [];
  let hasAnyDustPosition = false;
  for (const item of pkg.stocks.slice(0, 6)) {
    const tk = sanitizeTicker(item.ticker);
    if (!tk) continue;
    const old = existingMap[tk];
    const px = Number(old?.price || item.price || 100);
    const atr = Number(old?.technicalsData?.atr14 || 0);
    const hasRealHold = isMeaningfulHolding(old);
    if (!hasRealHold && Number(old?.shares || 0) > 0) hasAnyDustPosition = true;

    let action = ['SELL', 'BUY', 'HOLD', 'WATCH'].includes(item.suggestedAction) ? item.suggestedAction : (old?.suggestedAction || 'WATCH');
    if (!hasRealHold && (action === 'SELL' || action === 'HOLD')) {
      action = 'WATCH';
    }

    let buyT = Number(item.buyTarget || old?.buyTarget || px * 0.96);
    let sellT = Number(item.sellTarget || old?.sellTarget || px * 1.06);
    let stopL = Number(item.stopLoss || old?.stopLoss || buyT * 0.94);
    let sugShares = Math.max(0, Math.round(Number(item.suggestedShares || 0)));
    let reason = String(item.changeReason || '').trim();

    // 實質持股賣單股數上限夾緊（防止 AI 幻覺報出大於實際持股的賣出股數）
    if (hasRealHold && (action === 'SELL' || action === 'HOLD')) {
      const maxSellable = Number(old.shares || 0);
      if (sugShares > maxSellable) {
        sugShares = Number(maxSellable.toFixed(5));
      }
    }

    const maxBuyDrop = atr > 0 ? Math.max(atr * 3.5, px * 0.08) : px * 0.18;
    const maxBuyAbove = atr > 0 ? Math.min(atr * 0.6, px * 0.03) : px * 0.03;
    const maxSellAbove = atr > 0 ? Math.max(atr * 6.0, px * 0.15) : px * 0.40;
    const minStopGap = atr > 0 ? atr * 0.8 : buyT * 0.02;
    const maxStopDrop = atr > 0 ? Math.max(atr * 5.0, px * 0.15) : px * 0.25;

    if (!(buyT > 0) || buyT < px - maxBuyDrop || buyT > px + maxBuyAbove) {
      buyT = old?.buyTarget || Number((px * 0.96).toFixed(2));
    }
    if (!(sellT > buyT) || sellT > px + maxSellAbove) {
      sellT = (old?.sellTarget && old.sellTarget > buyT) ? old.sellTarget : Number((Math.max(px, buyT) * 1.06).toFixed(2));
    }
    if (!(stopL > 0 && stopL < buyT) || (buyT - stopL) < minStopGap * 0.5 || stopL < px - maxStopDrop) {
      const safeStop = Number(Math.max(px - maxStopDrop, buyT - Math.max(minStopGap, buyT * 0.05)).toFixed(2));
      stopL = (old?.stopLoss && old.stopLoss < buyT && old.stopLoss >= px - maxStopDrop) ? old.stopLoss : safeStop;
    }

    // 實質持股停損只准上移
    if (hasRealHold && old.stopLoss > 0 && stopL < old.stopLoss) {
      stopL = old.stopLoss;
    }
    if (!(stopL < buyT)) stopL = Number((buyT * 0.95).toFixed(2));
    if (!(buyT < sellT)) sellT = Number((buyT * 1.05).toFixed(2));

    if (old && action === old.suggestedAction) {
      const minDelta = atr > 0 ? Math.max(atr * 0.35, px * deadbandPct) : px * deadbandPct;
      if (Math.abs(buyT - old.buyTarget) < minDelta &&
          Math.abs(sellT - old.sellTarget) < minDelta &&
          Math.abs(stopL - old.stopLoss) < minDelta &&
          Math.abs(sugShares - Number(old.suggestedShares || 0)) <= 1) {
        buyT = old.buyTarget;
        sellT = old.sellTarget;
        stopL = old.stopLoss;
        sugShares = Number(old.suggestedShares || 0);
        reason = '';
      }
    }

    const sc = item.scores || old?.baseScores || { fundamentals: 80, valuation: 80, moat: 80, earnings: 80, technicals: 80, macro: 80 };
    const cleanInstruction = sanitizeInstructionWording(item.instruction || old?.instruction || '', old, sellT);
    const cleanBadge = sanitizeInstructionWording(item.badgeText || 'AI 評估', old, sellT);

    newStocks.push({
      ticker: tk,
      name: item.name || old?.name || tk,
      sector: item.sector || old?.sector || '美股精選',
      price: px,
      prevClose: old?.prevClose || px,
      shares: old ? old.shares : 0,
      avgCost: old ? old.avgCost : 0,
      buyTarget: Number(buyT.toFixed(2)),
      sellTarget: Number(sellT.toFixed(2)),
      stopLoss: Number(stopL.toFixed(2)),
      suggestedAction: action,
      suggestedShares: action === 'WATCH' ? 0 : sugShares,
      targetWeight: Number(item.targetWeight || 15),
      badgeText: cleanBadge,
      badgeTone: ['amber', 'green', 'blue', 'red'].includes(item.badgeTone) ? item.badgeTone : 'blue',
      isLive: old ? !!old.isLive : false,
      catalyst: item.catalyst || old?.catalyst || '',
      instruction: cleanInstruction,
      changeReason: reason,
      scores: { ...sc },
      baseScores: { ...sc },
      metrics: old?.metrics || null,
      technicalsData: old?.technicalsData || null,
      newsCount7d: typeof old?.newsCount7d === 'number' ? old.newsCount7d : null,
      history30: old?.history30 || [px],
      historySource: old?.historySource || 'local'
    });
  }

  // BUY 資金配置與風控護欄（單股上限 + 評分比例分配 + 最小開單金額）
  const m = computePortfolioMetrics();
  const maxBuyPosPct = Number(appState.settings?.maxBuyPositionPct || 25);
  const minBuyOrderAmt = Number(appState.settings?.minBuyOrderAmount || 1000);
  const totalCashBudget = Math.max(0, Number(m.cash || 0));
  const maxPosVal = Math.max(minBuyOrderAmt, Number(m.netWorth || 0) * (maxBuyPosPct / 100));

  newStocks.forEach(s => {
    if (s.suggestedAction !== 'BUY' || !(s.buyTarget > 0)) return;
    const heldVal = isMeaningfulHolding(s) ? (Number(s.shares || 0) * Number(s.price || s.buyTarget || 0)) : 0;
    const allowedAdd = Math.max(0, maxPosVal - heldVal);
    const maxQtyByCap = Math.floor(allowedAdd / s.buyTarget);
    if (s.suggestedShares > maxQtyByCap) {
      s.suggestedShares = Math.max(0, maxQtyByCap);
    }
  });

  let activeBuys = newStocks.filter(s => s.suggestedAction === 'BUY' && s.suggestedShares > 0 && s.buyTarget > 0);
  if (totalCashBudget < minBuyOrderAmt) {
    activeBuys.forEach(s => {
      s.suggestedShares = 0;
      s.suggestedAction = 'WATCH';
      s.badgeText = '現金待機';
      s.badgeTone = 'blue';
    });
  } else {
    while (activeBuys.length > 0) {
      const kept = [];
      activeBuys.forEach(s => {
        if (s.suggestedShares * s.buyTarget < minBuyOrderAmt) {
          s.suggestedShares = 0;
          s.suggestedAction = 'WATCH';
          s.badgeText = '待機觀望';
          s.badgeTone = 'blue';
        } else {
          kept.push(s);
        }
      });
      activeBuys = kept;
      if (activeBuys.length === 0) break;

      const totalReq = activeBuys.reduce((sum, s) => sum + s.suggestedShares * s.buyTarget, 0);
      if (totalReq <= totalCashBudget + 0.01) break;

      const caps = {};
      const alloc = {};
      activeBuys.forEach(s => {
        caps[s.ticker] = s.suggestedShares * s.buyTarget;
        alloc[s.ticker] = 0;
      });
      let rem = totalCashBudget;
      let pool = [...activeBuys];
      for (let round = 0; round < 8 && rem > 1 && pool.length > 0; round++) {
        const wSum = pool.reduce((sum, s) => sum + Math.max(20, calcCompositeScore(s)), 0);
        if (wSum <= 0) break;
        const nextPool = [];
        let usedRound = 0;
        pool.forEach(s => {
          const share = rem * (Math.max(20, calcCompositeScore(s)) / wSum);
          const room = caps[s.ticker] - alloc[s.ticker];
          if (share >= room - 0.01) {
            alloc[s.ticker] = caps[s.ticker];
            usedRound += room;
          } else {
            alloc[s.ticker] += share;
            usedRound += share;
            nextPool.push(s);
          }
        });
        rem = Math.max(0, rem - usedRound);
        if (nextPool.length === pool.length) break;
        pool = nextPool;
      }

      const belowMin = activeBuys.filter(s => Math.floor(alloc[s.ticker] / s.buyTarget) * s.buyTarget < minBuyOrderAmt);
      if (belowMin.length > 0) {
        belowMin.sort((a, b) => calcCompositeScore(a) - calcCompositeScore(b));
        const victim = belowMin[0];
        victim.suggestedShares = 0;
        victim.suggestedAction = 'WATCH';
        victim.badgeText = '待機觀望';
        victim.badgeTone = 'blue';
        activeBuys = activeBuys.filter(s => s.ticker !== victim.ticker);
        continue;
      }

      activeBuys.forEach(s => {
        s.suggestedShares = Math.max(0, Math.floor(alloc[s.ticker] / s.buyTarget));
      });
      break;
    }

    const curTotalBuy = newStocks.filter(s => s.suggestedAction === 'BUY').reduce((sum, s) => sum + s.suggestedShares * s.buyTarget, 0);
    let spareCash = Math.max(0, totalCashBudget - curTotalBuy);
    newStocks.forEach(s => {
      if (s.suggestedAction !== 'BUY') return;
      const po = (appState.pendingOrders || []).find(o => o.ticker === s.ticker && o.side === 'BUY' && Math.abs(o.price - s.buyTarget) < 0.01);
      if (!po) return;
      const delta = po.shares - s.suggestedShares;
      if (Math.abs(delta) === 1) {
        const heldVal = isMeaningfulHolding(s) ? (Number(s.shares || 0) * Number(s.price || s.buyTarget || 0)) : 0;
        const withinCap = (heldVal + po.shares * s.buyTarget) <= maxPosVal + 0.01;
        const extraCost = delta * s.buyTarget;
        if (withinCap && extraCost <= spareCash + 0.01) {
          s.suggestedShares = po.shares;
          spareCash = Math.max(0, spareCash - extraCost);
        }
      }
    });
  }

  appState.stocks.forEach(old => {
    if (!newStocks.some(ns => ns.ticker === old.ticker)) {
      if (isMeaningfulHolding(old)) newStocks.unshift(old);
      else if (newStocks.length < 6) newStocks.push(old);
    }
  });

  appState.stocks = newStocks.slice(0, 6);
  appState.stocks.forEach(s => {
    if (!appState.baselineHoldings[s.ticker]) {
      appState.baselineHoldings[s.ticker] = { shares: s.shares, avgCost: s.avgCost };
    }
  });
  if (!appState.stocks.some(s => s.ticker === appState.selectedTicker)) {
    appState.selectedTicker = appState.stocks[0].ticker;
  }

  const nowStamp = new Date().toLocaleString('zh-TW', { hour12: false }).slice(0, 16);
  if (pkg.summary) {
    let cleanSummary = String(pkg.summary).trim();
    if (hasAnyDustPosition) {
      cleanSummary = cleanSummary
        .replace(/維持微型部位/g, '維持空手')
        .replace(/微型部位/g, '空手（僅餘碎股）');
    }
    appState.aiLastSummary = cleanSummary;
    appState.aiLastSummaryTime = `${sourceLabel} • ${nowStamp}`;
  }
  if (pkg.deepReport) {
    let cleanDeep = String(pkg.deepReport).trim();
    if (hasAnyDustPosition) {
      cleanDeep = cleanDeep
        .replace(/維持微型部位/g, '維持空手')
        .replace(/微型部位/g, '空手（僅餘碎股）');
    }
    appState.proLastReport = cleanDeep;
    appState.proLastReportTime = `${sourceLabel} • ${nowStamp}`;
  }
  // 永遠推進策略更新時間戳，確保下一輪雲端排程以此為最新起點（不再被舊雲端結果洗回）
  appState.aiLastUpdatedMs = Date.now();

  saveState();
  safeUiCall('renderAll');
  safeUiCall('renderBattleAiSummary');
  safeUiCall('renderBattleProReport');
  safeUiCall('renderBattleGtcAudit');
  startFinnhubEngine();
  fetchAllFinnhubFundamentals();
  fetchAllTwelveDataTechnicals();
}

// =========================================================================
// 7. 新舊掛單指示差異自動比對 + 一鍵更新邏輯
// =========================================================================
function formatDeltaText(oldSide, oldShares, oldPrice, newSide, newShares, newPrice) {
  const parts = [];
  if (oldSide !== newSide) parts.push(`方向 ${oldSide} → ${newSide}`);
  const pxDiff = Number((newPrice - oldPrice).toFixed(2));
  if (Math.abs(pxDiff) >= 0.01) parts.push(`限價 ${pxDiff > 0 ? '+' : '-'}$${Math.abs(pxDiff).toFixed(2)}`);
  const shDiff = Number((newShares - oldShares).toFixed(5));
  if (Math.abs(shDiff) >= 0.001) parts.push(`股數 ${shDiff > 0 ? '+' : ''}${fmtShares(shDiff)}股`);
  return parts.join('・') || '數字異動';
}

function resolveDiffChangeReason(stock, diffType, oldSide, oldShares, oldPrice, newSide, newShares, newPrice) {
  const aiReason = String(stock?.changeReason || '').trim();
  if (aiReason) return aiReason;
  if (diffType === 'CANCEL_PENDING') {
    if (!stock) return 'AI 換股評估後已將此標的移出精選清單，建議撤單釋出現金。';
    const brief = String(stock.instruction || stock.catalyst || '').trim();
    return brief ? (brief.length > 52 ? brief.slice(0, 52) + '…' : brief) : '短線動能轉弱或風險升高，AI 改為暫緩觀望。';
  }
  const notes = [];
  if (oldSide !== newSide) notes.push(`操作方向由 ${oldSide} 調整為 ${newSide}`);
  if (Math.abs(newPrice - oldPrice) >= 0.01) {
    notes.push(newPrice > oldPrice ? '配合最新盤勢與支撐上移，調高限價避免踏空' : '配合最新回檔區間與風控，下修限價爭取更佳安全邊際');
  }
  if (Math.abs(newShares - oldShares) >= 0.001) {
    notes.push(newShares > oldShares ? '依目前可用現金與權重加碼股數' : '依可用現金上限與集中度控管微調股數');
  }
  const fallback = String(stock?.instruction || '').trim();
  if (notes.length > 0) return notes.join('；') + '。';
  return fallback ? (fallback.length > 52 ? fallback.slice(0, 52) + '…' : fallback) : 'AI 依據最新報價與技術面微調掛單區間。';
}

function getPendingOrderDiff(order) {
  if (!order) return null;
  const st = appState.stocks.find(x => x.ticker === order.ticker);
  if (!st) {
    const changeReason = resolveDiffChangeReason(null, 'CANCEL_PENDING', order.side, order.shares, order.price, 'WATCH', 0, 0);
    return {
      type: 'CANCEL_PENDING',
      orderId: order.id,
      ticker: order.ticker,
      name: order.ticker,
      oldSide: order.side,
      oldShares: Number(order.shares || 0),
      oldPrice: Number(order.price || 0),
      newSide: 'WATCH',
      newShares: 0,
      newPrice: 0,
      deltaSummary: '標的已移出名單',
      changeReason,
      pushSummary: `🛑 ${order.ticker} 建議撤單（原 ${order.side} ${fmtShares(order.shares)}股@${fmtUSD(order.price)}）｜原因：${changeReason}`
    };
  }
  const intent = resolveStockOrderIntent(st);
  if (intent.side === 'WATCH' || intent.shares <= 0 || intent.price <= 0) {
    const changeReason = resolveDiffChangeReason(st, 'CANCEL_PENDING', order.side, order.shares, order.price, 'WATCH', 0, 0);
    return {
      type: 'CANCEL_PENDING',
      orderId: order.id,
      ticker: st.ticker,
      name: st.name,
      oldSide: order.side,
      oldShares: Number(order.shares || 0),
      oldPrice: Number(order.price || 0),
      newSide: 'WATCH',
      newShares: 0,
      newPrice: 0,
      deltaSummary: 'AI 已轉為觀望勿進場',
      changeReason,
      pushSummary: `🛑 ${st.ticker} AI轉觀望，建議撤銷 ${order.side} ${fmtShares(order.shares)}股@${fmtUSD(order.price)}｜原因：${changeReason}`
    };
  }
  const sameSide = order.side === intent.side;
  const sameShares = Math.abs(Number(order.shares || 0) - Number(intent.shares || 0)) < 0.001;
  const samePrice = Math.abs(Number(order.price || 0) - Number(intent.price || 0)) < 0.01;
  if (sameSide && sameShares && samePrice) return null;

  const deltaSummary = formatDeltaText(order.side, Number(order.shares || 0), Number(order.price || 0), intent.side, intent.shares, intent.price);
  const changeReason = resolveDiffChangeReason(st, 'UPDATE_PENDING', order.side, Number(order.shares || 0), Number(order.price || 0), intent.side, intent.shares, intent.price);
  return {
    type: 'UPDATE_PENDING',
    orderId: order.id,
    ticker: st.ticker,
    name: st.name,
    oldSide: order.side,
    oldShares: Number(order.shares || 0),
    oldPrice: Number(order.price || 0),
    newSide: intent.side,
    newShares: intent.shares,
    newPrice: intent.price,
    deltaSummary,
    changeReason,
    pushSummary: `⚡ ${st.ticker} 掛單異動：${order.side} ${fmtShares(order.shares)}股@${fmtUSD(order.price)} → ${intent.side} ${fmtShares(intent.shares)}股@${fmtUSD(intent.price)}｜原因：${changeReason}`
  };
}

function computeOrderDiffs() {
  const diffs = [];
  const coveredTickers = new Set();

  (appState.pendingOrders || []).forEach(o => {
    const d = getPendingOrderDiff(o);
    if (d) {
      diffs.push(d);
      coveredTickers.add(o.ticker);
    }
  });

  const snapItems = appState.previousAiSnapshot?.items || {};
  const dismissed = new Set(appState.dismissedDiffKeys || []);
  appState.stocks.forEach(s => {
    if (coveredTickers.has(s.ticker)) return;
    const old = snapItems[s.ticker];
    if (!old) return;
    const intent = resolveStockOrderIntent(s);
    if (old.side === 'WATCH' && intent.side === 'WATCH') return;
    const sameSide = old.side === intent.side;
    const sameShares = Math.abs(Number(old.shares || 0) - Number(intent.shares || 0)) < 0.001;
    const samePrice = Math.abs(Number(old.price || 0) - Number(intent.price || 0)) < 0.01;
    if (sameSide && sameShares && samePrice) return;

    const diffKey = `${s.ticker}_${intent.side}_${intent.shares}_${intent.price}`;
    if (dismissed.has(diffKey)) return;

    const deltaSummary = formatDeltaText(old.side, Number(old.shares || 0), Number(old.price || 0), intent.side, intent.shares, intent.price);
    const changeReason = resolveDiffChangeReason(s, 'AI_INSTRUCTION_CHANGED', old.side, Number(old.shares || 0), Number(old.price || 0), intent.side, intent.shares, intent.price);
    diffs.push({
      type: 'AI_INSTRUCTION_CHANGED',
      diffKey,
      ticker: s.ticker,
      name: s.name,
      oldSide: old.side,
      oldShares: Number(old.shares || 0),
      oldPrice: Number(old.price || 0),
      newSide: intent.side,
      newShares: intent.shares,
      newPrice: intent.price,
      deltaSummary,
      changeReason,
      pushSummary: `✨ ${s.ticker} 新舊指令變更：${old.side} ${fmtShares(old.shares)}股@${fmtUSD(old.price)} → ${intent.side} ${fmtShares(intent.shares)}股@${fmtUSD(intent.price)}｜原因：${changeReason}`
    });
  });

  return diffs;
}

function applySinglePendingDiff(orderId) {
  const order = (appState.pendingOrders || []).find(o => o.id === orderId);
  if (!order) return;
  const diff = getPendingOrderDiff(order);
  if (!diff) {
    safeUiCall('showToast', `${order.ticker} 掛單數字已與最新 AI 一致，無需更新。`, 'info');
    return;
  }
  if (diff.type === 'CANCEL_PENDING') {
    safeUiCall('cancelPendingOrder', orderId);
    return;
  }
  pushUndoSnapshot(`一鍵更新 ${order.ticker} 掛單數字`);
  order.side = diff.newSide;
  order.shares = Number(diff.newShares);
  order.price = Number(diff.newPrice);
  order.updatedAt = new Date().toLocaleTimeString('zh-TW', { hour12: false, hour: '2-digit', minute: '2-digit' });
  saveState();
  safeUiCall('renderAll');
  if (!document.getElementById('ledgerModal')?.classList.contains('hidden')) safeUiCall('renderLedgerModal');
  safeUiCall('showToast', `⚡ 已一鍵更新 ${order.ticker} 掛單為 ${order.side} ${fmtShares(order.shares)} 股 @ ${fmtUSD(order.price)}（請同步改券商單）`, 'success');
}

function applyNewAiOrderAsPending(ticker, diffKey) {
  const st = appState.stocks.find(x => x.ticker === ticker);
  if (!st) return;
  const intent = resolveStockOrderIntent(st);
  if (intent.side !== 'BUY' && intent.side !== 'SELL') return;
  pushUndoSnapshot(`一鍵按最新 AI 登記 ${ticker} 掛單`);
  appState.pendingOrders.push({
    id: 'po_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
    ticker: st.ticker,
    side: intent.side,
    shares: Number(intent.shares),
    price: Number(intent.price),
    createdAt: new Date().toLocaleDateString('zh-TW')
  });
  if (diffKey) {
    if (!Array.isArray(appState.dismissedDiffKeys)) appState.dismissedDiffKeys = [];
    if (!appState.dismissedDiffKeys.includes(diffKey)) appState.dismissedDiffKeys.push(diffKey);
  }
  saveState();
  safeUiCall('renderAll');
  if (!document.getElementById('ledgerModal')?.classList.contains('hidden')) safeUiCall('renderLedgerModal');
  safeUiCall('showToast', `📌 已按最新 AI 數字登記掛單：${intent.side} ${st.ticker} ${fmtShares(intent.shares)} 股 @ ${fmtUSD(intent.price)}`, 'success');
}

function dismissAiDiffItem(diffKey) {
  if (!diffKey) return;
  if (!Array.isArray(appState.dismissedDiffKeys)) appState.dismissedDiffKeys = [];
  if (!appState.dismissedDiffKeys.includes(diffKey)) appState.dismissedDiffKeys.push(diffKey);
  saveState();
  safeUiCall('renderOrderDiffPanels');
}

function applyAllOrderDiffs() {
  const diffs = computeOrderDiffs();
  if (diffs.length === 0) return;
  pushUndoSnapshot(`批次一鍵更新 ${diffs.length} 筆掛單差異`);
  const nowTime = new Date().toLocaleTimeString('zh-TW', { hour12: false, hour: '2-digit', minute: '2-digit' });
  const nowDate = new Date().toLocaleDateString('zh-TW');
  let updatedCount = 0;

  diffs.forEach(d => {
    if (d.type === 'UPDATE_PENDING') {
      const order = (appState.pendingOrders || []).find(o => o.id === d.orderId);
      if (order) {
        order.side = d.newSide;
        order.shares = Number(d.newShares);
        order.price = Number(d.newPrice);
        order.updatedAt = nowTime;
        updatedCount++;
      }
    } else if (d.type === 'CANCEL_PENDING') {
      appState.pendingOrders = (appState.pendingOrders || []).filter(o => o.id !== d.orderId);
      updatedCount++;
    } else if (d.type === 'AI_INSTRUCTION_CHANGED') {
      if ((d.newSide === 'BUY' || d.newSide === 'SELL') && d.newShares > 0) {
        appState.pendingOrders.push({
          id: 'po_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
          ticker: d.ticker,
          side: d.newSide,
          shares: Number(d.newShares),
          price: Number(d.newPrice),
          createdAt: nowDate
        });
        updatedCount++;
      }
      if (!Array.isArray(appState.dismissedDiffKeys)) appState.dismissedDiffKeys = [];
      if (!appState.dismissedDiffKeys.includes(d.diffKey)) appState.dismissedDiffKeys.push(d.diffKey);
    }
  });

  saveState();
  safeUiCall('renderAll');
  if (!document.getElementById('ledgerModal')?.classList.contains('hidden')) safeUiCall('renderLedgerModal');
  safeUiCall('showToast', `⚡ 已一鍵同步更新 ${updatedCount} 筆掛單差異！（可按 ↩️ 上一步還原）`, 'success');
}

// =========================================================================
// 8. 排程時段判定、心跳偵測與手機鎖屏推播引擎（ntfy.sh + 瀏覽器通知）
// =========================================================================
function getTzParts(dateObj, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(dateObj);
  const map = {};
  parts.forEach(p => { map[p.type] = p.value; });
  const hourNum = Number(map.hour) === 24 ? 0 : Number(map.hour);
  return {
    weekday: map.weekday,
    year: map.year,
    month: map.month,
    day: map.day,
    hour: hourNum,
    minute: Number(map.minute)
  };
}

function evaluateScheduleSlot(dateObj) {
  const tpe = getTzParts(dateObj, 'Asia/Taipei');
  const ny = getTzParts(dateObj, 'America/New_York');
  const nyDateStr = `${ny.year}-${ny.month}-${ny.day}`;
  const isHoliday = US_MARKET_HOLIDAYS.has(nyDateStr);
  const isEarlyClose = US_EARLY_CLOSE_DAYS.has(nyDateStr);
  const isNyWeekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(ny.weekday);
  const nyMins = ny.hour * 60 + ny.minute;
  const regularEndMins = isEarlyClose ? (13 * 60 + 35) : (16 * 60 + 35);
  const isUsRegularHours = !isHoliday && isNyWeekday && nyMins >= 570 && nyMins <= regularEndMins;
  const isMonPreMarketClosed = (tpe.weekday === 'Mon' && tpe.hour < 16 && !isUsRegularHours);
  const isSatSunClosed = (['Sat', 'Sun'].includes(tpe.weekday) && !isUsRegularHours);
  const isTpeWeekend = isHoliday || isSatSunClosed || isMonPreMarketClosed;
  const overnightHours = [4, 8, 12, 16, 20, 21, 22];
  const isPreOpenHour = (tpe.hour === 21 || tpe.hour === 22);

  let mode = 'OVERNIGHT_4H';
  let modeLabel = isPreOpenHour
    ? '🌅 美股開盤前熱身（21:00／22:00 盤前分析）'
    : '🌙 夜盤／盤前（04/08/12/16/20點 ＋ 21/22點盤前）';
  let shortPill = isPreOpenHour ? '🌅 盤前熱身' : '🌙 夜盤4H';
  let isRunHour = overnightHours.includes(tpe.hour);

  if (isUsRegularHours) {
    mode = 'REGULAR_HOURLY';
    modeLabel = isEarlyClose ? '🟢 美股提早收盤（每小時整點分析）' : '🟢 美股正規開盤（每小時整點分析）';
    shortPill = '⏰ 正規整點';
    isRunHour = true;
  } else if (isMonPreMarketClosed) {
    mode = 'WEEKEND_SUMMARY';
    modeLabel = '🛌 例假日／週末休市（週一 16:00 啟動盤前）';
    shortPill = '🛌 休市(16:00開)';
    isRunHour = false;
  } else if (isTpeWeekend) {
    mode = 'WEEKEND_SUMMARY';
    modeLabel = isHoliday ? '🛌 美股國定假日休市（23:00 總結一次）' : '🛌 例假日休市（六日 23:00 總結一次）';
    shortPill = '🛌 假日休市';
    isRunHour = (tpe.hour === 23);
  }

  const slotKey = `${tpe.year}-${tpe.month}-${tpe.day}_${String(tpe.hour).padStart(2, '0')}`;
  return { tpe, ny, mode, modeLabel, shortPill, isRunHour, slotKey };
}

function getMarketScheduleInfo(nowDate = new Date()) {
  const cur = evaluateScheduleSlot(nowDate);
  const nextCand = new Date(nowDate.getTime());
  nextCand.setSeconds(0, 0);
  nextCand.setMinutes(0);
  nextCand.setHours(nextCand.getHours() + 1);
  let nextSlot = null;
  for (let i = 0; i < 72; i++) {
    const probe = new Date(nextCand.getTime() + i * 3600000);
    const ev = evaluateScheduleSlot(probe);
    if (ev.isRunHour) {
      nextSlot = { date: probe, eval: ev };
      break;
    }
  }
  let nextTimeText = '計算中';
  if (nextSlot) {
    const diffMins = Math.max(1, Math.round((nextSlot.date.getTime() - nowDate.getTime()) / 60000));
    const h = Math.floor(diffMins / 60);
    const m = diffMins % 60;
    const t = nextSlot.eval.tpe;
    const cd = h > 0 ? `${h}時${m}分` : `${m}分`;
    nextTimeText = `下次排程：${t.month}/${t.day} ${String(t.hour).padStart(2, '0')}:00（倒數 ${cd}）`;
  }
  return { ...cur, nextSlot, nextTimeText };
}

function isActionHeartbeatStale() {
  if (!appSecrets.cloudSyncEnabled || !appSecrets.gistId) return false;
  const meta = appState.lastAutoRunMeta;
  if (!meta || meta.source !== 'github_actions' || !meta.iso) return false;
  const sched = getMarketScheduleInfo();
  if (sched.mode !== 'REGULAR_HOURLY') return false;
  const nyMins = (sched.ny?.hour || 0) * 60 + (sched.ny?.minute || 0);
  if (nyMins >= 570 && nyMins < 620) return false;
  const ageHours = (Date.now() - new Date(meta.iso).getTime()) / 3600000;
  return ageHours > Number(appState.settings?.actionStaleHours || 2);
}

function startAutoAiScheduler() {
  if (autoScheduleTimer) clearInterval(autoScheduleTimer);
  safeUiCall('renderAutoScheduleUI');
  autoScheduleTimer = setInterval(async () => {
    safeUiCall('renderAutoScheduleUI');
    if (appSecrets.autoScheduleEnabled === false) return;
    if (appSecrets.cloudSyncEnabled && appSecrets.gistId && appState.lastAutoRunMeta?.source === 'github_actions') return;
    if (!appSecrets.geminiApiKey) return;

    const info = getMarketScheduleInfo();
    if (!info.isRunHour) return;
    if (info.tpe.minute > 3) return;
    if (appState.lastScheduledSlotKey === info.slotKey) return;
    if (appState.lastAutoRunMeta?.slotKey === info.slotKey) {
      appState.lastScheduledSlotKey = info.slotKey;
      return;
    }

    appState.lastScheduledSlotKey = info.slotKey;
    saveState(true);
    safeUiCall('showToast', `⏰ 排程觸發：${info.modeLabel}，正在同步最新報價並呼叫 AI 分析...`, 'info');
    try {
      await safeUiCall('refreshBattleReport');
    } catch (e) {}
    await runInAppGeminiAnalysis(true, info.shortPill);
  }, 30000);
}

async function sendLockScreenNotification(title, message, options = {}) {
  const priority = options.priority || 4;
  const tags = options.tags || ['bell'];
  const clickUrl = window.location.href.startsWith('http') ? window.location.href : 'https://pikminadvice.github.io/goldmoney/';
  let sentRemote = false;

  try {
    const nowStr = new Date().toLocaleString('zh-TW', { hour12: false }).slice(0, 16);
    appState.latestNotification = {
      id: 'notif_' + Date.now(),
      title: String(title || 'Gold有錢通知'),
      message: String(message || ''),
      time: nowStr,
      priority,
      source: options.source || 'browser'
    };
    saveState();
    safeUiCall('renderLatestNotificationBanner');
  } catch (e) {}

  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(title, {
        body: message,
        icon: 'https://pikminadvice.github.io/USstocks/icon.png'
      });
    }
  } catch (e) {}

  if (appSecrets.pushEnabled !== false && appSecrets.ntfyTopic) {
    const server = (appSecrets.ntfyServer || 'https://ntfy.sh').replace(/\/+$/, '');
    const headers = { 'Content-Type': 'application/json' };
    if (appSecrets.ntfyToken) headers['Authorization'] = `Bearer ${appSecrets.ntfyToken}`;
    try {
      const res = await fetchWithTimeout(server, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          topic: appSecrets.ntfyTopic.trim(),
          title: String(title || 'Gold有錢通知'),
          message: String(message || ''),
          priority,
          tags,
          click: clickUrl
        })
      }, 15000);
      if (res.ok) sentRemote = true;
    } catch (e) {
      console.warn('ntfy 推播失敗：', e);
    }
  }
  return sentRemote;
}

async function sendTestLockScreenNotification() {
  const topicEl = document.getElementById('syncNtfyTopicInput');
  if (topicEl && topicEl.value.trim()) {
    appSecrets.ntfyTopic = topicEl.value.trim();
    appSecrets.ntfyServer = (document.getElementById('syncNtfyServerInput')?.value || 'https://ntfy.sh').trim() || 'https://ntfy.sh';
    appSecrets.ntfyToken = (document.getElementById('syncNtfyTokenInput')?.value || '').trim();
    appSecrets.pushEnabled = true;
    saveSecrets();
  }
  if (!appSecrets.ntfyTopic) {
    safeUiCall('showToast', '請先填寫 ntfy 專屬私有頻道名稱 (Topic) 再測試！', 'warning');
    return;
  }
  const m = computePortfolioMetrics();
  const hideAmt = appState.settings?.pushHideAmounts !== false;
  const testBody = hideAmt
    ? '🔒 已開啟推播金額隱藏保護！開啟網頁時即時監控、關機由雲端整點檢查，發現掛單差異或破停損即推播到此裝置。'
    : `目前總淨值 ${fmtUSD(m.netWorth)}｜可用現金 ${fmtUSD(m.cash)}。開啟網頁即時監控、關機由雲端整點檢查！`;
  const ok = await sendLockScreenNotification(
    '🔔 Gold有錢 v4 鎖屏推播測試成功！',
    testBody,
    { priority: 4, tags: ['tada', 'money_with_wings'] }
  );
  if (ok) {
    safeUiCall('showToast', `✅ 已發送測試推播至頻道「${appSecrets.ntfyTopic}」！請查看手機鎖螢幕。`, 'success');
  } else {
    safeUiCall('showToast', '推播發送未成功，請檢查網路或 ntfy 伺服器網址。', 'error');
  }
}

async function requestBrowserNotificationPermission() {
  if (!('Notification' in window)) {
    safeUiCall('showToast', '此瀏覽器不支援原生通知，建議直接使用上方的 ntfy.sh 鎖屏推播（iPhone 體驗最佳）！', 'warning');
    return;
  }
  const perm = await Notification.requestPermission();
  if (perm === 'granted') {
    new Notification('Gold有錢通知已啟用', { body: '當網頁開啟時，觸價與排程更新都會即時跳出系統通知！' });
    safeUiCall('showToast', '✅ 瀏覽器通知已授權！', 'success');
  } else {
    safeUiCall('showToast', '瀏覽器通知未授權，建議使用 ntfy.sh 接收 iPhone/Android 鎖屏推播。', 'warning');
  }
}