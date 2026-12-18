// Gold有錢 - AI美股戰情室 v4.261218.1700
// 獨立雲端排程模組（請放置於專案目錄：scripts/auto_ai.mjs）
// 職責分離：僅讀取 gold_us_stock_state.json（絕不覆寫使用者帳本），所有 AI 結果寫入獨立的 gold_ai_result.json
// v4 升級項目：
// 1. 修復失憶覆蓋 Bug：啟動時自動比對使用者最新策略與前次雲端結果時間戳，以最新策略為起點並維持 100% 獨立判斷力
// 2. 預設免費主力模型升級為 gemini-4-hydrogen，滿額時依序自動降級至 3.8-flash -> 3.6-flash -> 3.5-flash -> 3.5-flash-lite
// 3. 根治免費層 API 帶 google_search 撞 HTTP 429 導致全線罷工問題：聯網遇 429 時立即對同模型無縫退回純數據＋Finnhub 20 則新聞模式
// 4. 保留完整逾時保護、Twelve Data 錯峰防限流、碎股過濾（<$50）與均價虧損用詞防呆

const SCRIPT_VERSION = 'v4.261218.1700';

const GIST_TOKEN = (process.env.GIST_TOKEN || '').trim();
const GIST_ID = (process.env.GIST_ID || '').trim();
const FINNHUB_API_KEY = (process.env.FINNHUB_API_KEY || '').trim();
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const GEMINI_MODEL = (process.env.GEMINI_MODEL || 'gemini-4-hydrogen').trim();
const ENABLE_GOOGLE_SEARCH = (process.env.ENABLE_GOOGLE_SEARCH || 'true').trim().toLowerCase() !== 'false';
const DUST_POSITION_USD = Math.max(0, Number(process.env.DUST_POSITION_USD || 50));
const TWELVEDATA_API_KEY = (process.env.TWELVEDATA_API_KEY || '').trim();
const NTFY_TOPIC = (process.env.NTFY_TOPIC || '').trim();
const NTFY_SERVER = (process.env.NTFY_SERVER || 'https://ntfy.sh').trim().replace(/\/+$/, '');
const NTFY_TOKEN = (process.env.NTFY_TOKEN || '').trim();
const TELEGRAM_BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const TELEGRAM_CHAT_ID = (process.env.TELEGRAM_CHAT_ID || '').trim();
const APP_URL = (process.env.APP_URL || 'https://pikminadvice.github.io/goldmoney/').trim();
const ENV_HIDE_AMOUNTS = (process.env.PUSH_HIDE_AMOUNTS || 'true').trim().toLowerCase() !== 'false';

// workflow_dispatch 時若使用者取消勾選 force_run，確實遵守排程判斷
const IS_MANUAL = (process.env.FORCE_RUN || 'false').trim().toLowerCase() === 'true';

const USER_STATE_FILE = 'gold_us_stock_state.json';
const AI_RESULT_FILE = 'gold_ai_result.json';

// 2026–2027 美股（NYSE / NASDAQ）國定休市日（YYYY-MM-DD，美東日期）
const US_MARKET_HOLIDAYS = new Set([
  // 2026
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25',
  '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  // 2027
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31',
  '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24'
]);

// 2026–2027 美股提早收盤日（美東 13:00 收盤）
const US_EARLY_CLOSE_DAYS = new Set([
  '2026-11-27', '2026-12-24',
  '2027-11-26'
]);

const SCORE_WEIGHTS = {
  fundamentals: 0.20,
  valuation: 0.20,
  technicals: 0.20,
  moat: 0.15,
  earnings: 0.15,
  macro: 0.10
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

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
  for (const p of parts) map[p.type] = p.value;
  const hour = Number(map.hour) === 24 ? 0 : Number(map.hour);
  return {
    weekday: map.weekday,
    year: map.year,
    month: map.month,
    day: map.day,
    dateStr: `${map.year}-${map.month}-${map.day}`,
    hour,
    minute: Number(map.minute)
  };
}

function sanitizeTicker(raw) {
  const cleaned = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9.-]/g, '');
  return /^[A-Z0-9.-]{1,10}$/.test(cleaned) ? cleaned : '';
}

function fmtUSD(num) {
  const n = Number(num || 0);
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtShares(num) {
  const n = Number(num || 0);
  if (Math.abs(n - Math.round(n)) < 0.0001) return Math.round(n).toString();
  return parseFloat(n.toFixed(5)).toString();
}

function clampScore(v) {
  return Math.max(20, Math.min(99, Math.round(Number(v || 75))));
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
  const t1 = Date.parse(`${ny.dateStr}T00:00:00Z`);
  const t2 = Date.parse(`${String(nextDateStr).slice(0, 10)}T00:00:00Z`);
  if (!isFinite(t1) || !isFinite(t2)) return null;
  return Math.round((t2 - t1) / 86400000);
}

// 強健 JSON 抽取器（相容聯網搜尋開啟時可能附帶的外圍說明文字或程式碼圍欄）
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
    throw new Error(`無法解析 AI 回傳為有效 JSON：${cleaned.slice(0, 140)}`);
  }
}

// 修正 AI 偶發的盈虧或碎股用詞失誤（例如均價 $183 賣 $160 卻寫成獲利了結）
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

// 與前端完全統一的綜合評分引擎（結合真實 PE / 52週位階 / EPS驚喜 / MA20 / RSI14 + AI 評估）
function getEffectiveScores(stock) {
  const base = stock.baseScores || stock.scores || {
    fundamentals: 75, valuation: 75, moat: 75, earnings: 75, technicals: 75, macro: 75
  };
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

function resolveStockOrderIntent(s, defaultBuyAlloc = 6000) {
  if (!s) return { side: 'WATCH', shares: 0, price: 0, estAmt: 0 };
  const action = String(s.suggestedAction || 'WATCH').trim().toUpperCase();
  const hasRealHolding = isMeaningfulHolding(s);
  const heldShares = hasRealHolding ? Number(s.shares || 0) : 0;
  const sugShares = Number(s.suggestedShares || 0);

  if (action === 'WATCH') return { side: 'WATCH', shares: 0, price: Number(s.price || 0), estAmt: 0 };
  if (action === 'SELL' || (action === 'HOLD' && hasRealHolding)) {
    if (!hasRealHolding) return { side: 'WATCH', shares: 0, price: Number(s.sellTarget || s.price || 0), estAmt: 0 };
    const sellQty = (sugShares > 0 && sugShares <= heldShares)
      ? sugShares
      : (action === 'SELL' ? Math.max(1, Math.round(heldShares / 2)) : Number(heldShares.toFixed(5)));
    const sellPx = Number(s.sellTarget || s.price || 0);
    return { side: 'SELL', shares: sellQty, price: sellPx, estAmt: sellQty * sellPx };
  }
  if (action === 'HOLD' && !hasRealHolding) {
    return { side: 'WATCH', shares: 0, price: Number(s.buyTarget || s.price || 0), estAmt: 0 };
  }
  const buyPx = Number(s.buyTarget || s.price || 0);
  const buyQty = sugShares > 0 ? sugShares : (buyPx > 0 ? Math.max(1, Math.floor(defaultBuyAlloc / buyPx)) : 0);
  return { side: 'BUY', shares: buyQty, price: buyPx, estAmt: buyQty * buyPx };
}

// 標準 Wilder 平滑（RMA）計算 RSI14 與 ATR14（100 根 K 棒與 TradingView 高度一致）
function computeWilderTechnicals(bars) {
  if (!Array.isArray(bars) || bars.length < 20) return null;
  const closes = bars.map(b => b.close);
  const ma20Slice = closes.slice(-20);
  const ma20 = ma20Slice.reduce((a, b) => a + b, 0) / ma20Slice.length;

  const period = 14;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const chg = closes[i] - closes[i - 1];
    if (chg > 0) avgGain += chg;
    else avgLoss += Math.abs(chg);
  }
  avgGain /= period;
  avgLoss /= period;
  for (let i = period + 1; i < closes.length; i++) {
    const chg = closes[i] - closes[i - 1];
    const gain = chg > 0 ? chg : 0;
    const loss = chg < 0 ? Math.abs(chg) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  const rsi14 = avgLoss === 0 ? 100 : 100 - (100 / (1 + avgGain / avgLoss));

  const trs = [];
  for (let i = 1; i < bars.length; i++) {
    const pc = bars[i - 1].close;
    trs.push(Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - pc),
      Math.abs(bars[i].low - pc)
    ));
  }
  let atr14 = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr14 = (atr14 * (period - 1) + trs[i]) / period;
  }

  const vols = bars.map(b => Number(b.volume || 0)).filter(v => v > 0);
  let avgVol20 = null;
  let latestVol = null;
  let volRatio = null;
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

// 內建逾時保護的 JSON 請求工具（Node 24 原生 AbortSignal.timeout）
async function fetchJson(url, opts = {}, timeoutMs = 25000) {
  const signal = opts.signal || AbortSignal.timeout(timeoutMs);
  const res = await fetch(url, { ...opts, signal });
  if (!res.ok) {
    const txt = await res.text();
    const err = new Error(`HTTP ${res.status} - ${txt.slice(0, 220)}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function checkMarketStatusFromFinnhub() {
  if (!FINNHUB_API_KEY) return null;
  try {
    const data = await fetchJson(
      `https://finnhub.io/api/v1/stock/market-status?exchange=US&token=${encodeURIComponent(FINNHUB_API_KEY)}`,
      {},
      15000
    );
    return {
      isOpen: !!data?.isOpen,
      holiday: data?.holiday || null,
      session: data?.session || null
    };
  } catch (err) {
    console.warn('[Finnhub market-status] 查詢略過，改採內建美股假日表：', err.message);
    return null;
  }
}

function evaluateSingleSlot(dateObj, marketStatus = null) {
  const tpe = getTzParts(dateObj, 'Asia/Taipei');
  const ny = getTzParts(dateObj, 'America/New_York');
  const isNyWeekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(ny.weekday);
  const isHoliday = US_MARKET_HOLIDAYS.has(ny.dateStr) || Boolean(marketStatus?.holiday);
  const isEarlyClose = US_EARLY_CLOSE_DAYS.has(ny.dateStr);
  const nyMins = ny.hour * 60 + ny.minute;

  // 容忍 GitHub Actions 排程延遲（最晚到收盤後 35 分鐘仍視為正規盤收盤檢查）
  const regularEndMins = isEarlyClose ? (13 * 60 + 35) : (16 * 60 + 35);
  const isUsRegularHours = !isHoliday && (
    Boolean(marketStatus?.isOpen) ||
    (isNyWeekday && nyMins >= 570 && nyMins <= regularEndMins)
  );
  // 週六收盤後、週日全天、以及「週一 16:00 前」一律視為休市（避免美股週日休市期間誤標夜盤）
  const isMonPreMarketClosed = (tpe.weekday === 'Mon' && tpe.hour < 16 && !isUsRegularHours);
  const isSatSunClosed = (['Sat', 'Sun'].includes(tpe.weekday) && !isUsRegularHours);
  const isWeekendOrHoliday = isHoliday || isSatSunClosed || isMonPreMarketClosed;
  const overnightHours = [4, 8, 12, 16, 20, 21, 22];
  const isPreOpenHour = (tpe.hour === 21 || tpe.hour === 22);

  let mode = 'OVERNIGHT_4H';
  let modeLabel = isPreOpenHour ? '開盤前熱身分析' : '夜盤4H分析';
  let shouldRun = overnightHours.includes(tpe.hour);

  if (isUsRegularHours) {
    mode = 'REGULAR_HOURLY';
    modeLabel = isEarlyClose ? '正規提早收盤整點分析' : '正規開盤整點分析';
    shouldRun = true;
  } else if (isMonPreMarketClosed) {
    mode = 'WEEKEND_SUMMARY';
    modeLabel = '週末休市（週一16:00前不執行）';
    shouldRun = false;
  } else if (isWeekendOrHoliday) {
    mode = 'WEEKEND_SUMMARY';
    modeLabel = isHoliday ? `美股假日休市總結 (${marketStatus?.holiday || ny.dateStr})` : '假日休市總結';
    shouldRun = (tpe.hour === 23);
  }

  const slotKey = `${tpe.dateStr}_${String(tpe.hour).padStart(2, '0')}`;
  const slotStartMs = dateObj.getTime() - (tpe.minute * 60000) - (dateObj.getSeconds() * 1000) - dateObj.getMilliseconds();
  const timeStr = `${tpe.year}/${tpe.month}/${tpe.day} ${String(tpe.hour).padStart(2, '0')}:${String(tpe.minute).padStart(2, '0')}`;
  return { shouldRun, mode, modeLabel, slotKey, slotStartMs, timeStr, tpe, ny, isHoliday, isEarlyClose };
}

function checkScheduleGate(nowDate, marketStatus = null) {
  const cur = evaluateSingleSlot(nowDate, marketStatus);
  const prevDate = new Date(nowDate.getTime() - 3600000);
  const prevNy = getTzParts(prevDate, 'America/New_York');
  // 若前一小時屬同一個美東交易日，同步傳遞 Finnhub 動態假日資訊，避免臨時休市日誤判需補跑
  const prevMarketHint = (marketStatus?.holiday && prevNy.dateStr === cur.ny.dateStr)
    ? { isOpen: false, holiday: marketStatus.holiday }
    : null;
  const prev = evaluateSingleSlot(prevDate, prevMarketHint);
  if (IS_MANUAL) {
    return { ...cur, prevSlot: prev, mode: 'MANUAL_RUN', modeLabel: '手動立即分析', shouldRun: true, isCatchUp: false };
  }
  return { ...cur, prevSlot: prev, isCatchUp: false };
}

// Gemini 呼叫引擎：
// 1. 新世代免費主力模型 gemini-4-hydrogen 優先，滿額依序無縫降級至 3.8-flash -> 3.6-flash -> 3.5-flash -> 3.5-flash-lite
// 2. 支援 Google Search Grounding（即時聯網查突發利空、聽證會與財報預期）
// 3. 免費層聯網遇 HTTP 429（搜尋配額為 0）、HTTP 400、逾時或 JSON 異常時，立即對同模型無縫退回純 JSON（搭配 Finnhub 20 則新聞）模式
const DEPRECATED_GEMINI_MODELS = new Set(['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash', 'gemini-3.0-flash']);

async function callGeminiWithFallback(promptText) {
  const normalizedPref = DEPRECATED_GEMINI_MODELS.has(GEMINI_MODEL) ? 'gemini-4-hydrogen' : GEMINI_MODEL;
  const candidates = [...new Set([normalizedPref, 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite'])];
  let lastErr = '';
  const transientRetryList = [];
  let searchQuotaBlockedInRun = false;

  async function tryModelOnce(modelName, useSearchTool) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
    const bodyPayload = {
      contents: [{ parts: [{ text: promptText }] }],
      generationConfig: useSearchTool
        ? { temperature: 0.2 }
        : { temperature: 0.2, responseMimeType: 'application/json' }
    };
    if (useSearchTool) {
      bodyPayload.tools = [{ google_search: {} }];
    }

    const data = await fetchJson(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': GEMINI_API_KEY
        },
        body: JSON.stringify(bodyPayload)
      },
      useSearchTool ? 65000 : 45000
    );

    const parts = data?.candidates?.[0]?.content?.parts || [];
    const text = parts.map(p => p.text || '').join('').trim();
    if (!text) throw new Error(`[${modelName}] 回傳空白內容`);

    const groundingMeta = data?.candidates?.[0]?.groundingMetadata || null;
    const searchQueriesCount = Array.isArray(groundingMeta?.webSearchQueries)
      ? groundingMeta.webSearchQueries.length
      : 0;

    return {
      text,
      modelUsed: modelName,
      usedWebSearch: Boolean(useSearchTool),
      searchQueriesCount
    };
  }

  async function tryModel(modelName) {
    if (ENABLE_GOOGLE_SEARCH && !searchQuotaBlockedInRun) {
      try {
        const res = await tryModelOnce(modelName, true);
        const testParsed = extractJsonObject(res.text);
        if (!testParsed || !Array.isArray(testParsed.stocks) || testParsed.stocks.length === 0) {
          throw new Error(`[${modelName}] 聯網回應缺少 stocks 陣列`);
        }
        return res;
      } catch (err) {
        // 關鍵修復：Free Tier 對 google_search 常直接回 HTTP 429，遇 400 / 429 / 逾時 / JSON 異常時立即對「同模型」改用純 JSON＋20 則新聞重試
        if (err.status === 400 || err.status === 429 || !err.status) {
          if (err.status === 429) searchQuotaBlockedInRun = true;
          console.warn(`[Gemini] ${modelName} 聯網模式不可用 (${err.status || 'parse/timeout'})，同模型改以純數據+20則新聞重試：`, err.message);
          return await tryModelOnce(modelName, false);
        }
        throw err;
      }
    }
    return await tryModelOnce(modelName, false);
  }

  // 第一輪：依序嘗試現役免費主力模型（4-hydrogen 優先，flash-lite 殿後）
  for (const m of candidates) {
    try {
      return await tryModel(m);
    } catch (err) {
      lastErr = err.message;
      console.warn(`[Gemini] 模型 ${m} 失敗：`, err.message);
      if (err.status && err.status !== 404 && err.status !== 429 && err.status !== 503 && err.status !== 400) throw err;
      if (err.status === 503 || err.status === 429) {
        transientRetryList.push(m);
        await sleep(3000);
      }
    }
  }

  // 動態探索目前帳號最新可用的標準免費文字模型（hydrogen / 完整 flash 優先於 -lite）
  try {
    const listData = await fetchJson(
      'https://generativelanguage.googleapis.com/v1beta/models',
      { headers: { 'x-goog-api-key': GEMINI_API_KEY } },
      15000
    );
    const usable = (listData.models || [])
      .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => m.name.replace(/^models\//, ''))
      .filter(name => /^gemini-[0-9.]+-(hydrogen|flash(-lite)?)$/i.test(name) && !candidates.includes(name) && !DEPRECATED_GEMINI_MODELS.has(name))
      .sort((a, b) => {
        const aLite = a.includes('-lite') ? 1 : 0;
        const bLite = b.includes('-lite') ? 1 : 0;
        if (aLite !== bLite) return aLite - bLite;
        return b.localeCompare(a);
      });

    for (const d of usable.slice(0, 3)) {
      try {
        return await tryModel(d);
      } catch (e) {
        lastErr = e.message;
        if (e.status === 503 || e.status === 429) {
          transientRetryList.push(d);
          await sleep(3000);
        }
      }
    }
  } catch (e) {
    console.warn('[Gemini] 無法列舉可用模型：', e.message);
  }

  // 第二輪寬限重試：若主力模型只是遇到短暫 503/429 高負載，靜待 12 秒後重試一次
  if (transientRetryList.length > 0) {
    console.log(`[Gemini] 偵測到暫時性高負載 (503/429)，等待 12 秒後進行第二輪重試：${transientRetryList.join(', ')}`);
    await sleep(12000);
    for (const m of [...new Set(transientRetryList)].slice(0, 2)) {
      try {
        return await tryModel(m);
      } catch (err) {
        lastErr = err.message;
        console.warn(`[Gemini] 第二輪重試 ${m} 失敗：`, err.message);
        await sleep(5000);
      }
    }
  }

  throw new Error(lastErr || '所有 Gemini 模型皆呼叫失敗');
}

async function sendPush(title, message, priority = 4, tags = ['chart_with_upwards_trend']) {
  const results = { ntfyOk: false, telegramOk: false, error: null };
  if (!NTFY_TOPIC && !(TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID)) {
    console.warn('[Push] 尚未設定 NTFY_TOPIC 或 Telegram Secrets，略過手機鎖屏推播。');
    return results;
  }

  if (NTFY_TOPIC) {
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (NTFY_TOKEN) headers['Authorization'] = `Bearer ${NTFY_TOKEN}`;
      const res = await fetch(NTFY_SERVER, {
        method: 'POST',
        headers,
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({
          topic: NTFY_TOPIC,
          title,
          message,
          priority,
          tags,
          click: APP_URL
        })
      });
      results.ntfyOk = res.ok;
      if (!res.ok) results.error = `ntfy HTTP ${res.status}`;
      console.log('[Push] ntfy status:', res.status);
    } catch (err) {
      results.error = `ntfy: ${err.message}`;
      console.warn('[Push] ntfy error:', err.message);
    }
  }

  if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID) {
    try {
      const tgRes = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({
          chat_id: TELEGRAM_CHAT_ID,
          text: `${title}\n\n${message}\n\n🔗 開啟戰情室：${APP_URL}`
        })
      });
      results.telegramOk = tgRes.ok;
      console.log('[Push] telegram status:', tgRes.status);
    } catch (err) {
      console.warn('[Push] telegram error:', err.message);
    }
  }
  return results;
}

async function patchAiResultToGist(aiPayload) {
  // 職責分離：僅 PATCH 獨立的 gold_ai_result.json，絕不動用使用者的 gold_us_stock_state.json
  await fetchJson(
    `https://api.github.com/gists/${GIST_ID}`,
    {
      method: 'PATCH',
      headers: {
        'Authorization': `Bearer ${GIST_TOKEN}`,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        files: {
          [AI_RESULT_FILE]: { content: JSON.stringify(aiPayload, null, 2) }
        }
      })
    },
    25000
  );
}

async function main() {
  const now = new Date();
  const nowIso = now.toISOString();
  const marketStatus = await checkMarketStatusFromFinnhub();
  let gate = checkScheduleGate(now, marketStatus);
  console.log(`[${SCRIPT_VERSION}] 台北: ${gate.timeStr} (${gate.tpe.weekday}) | 美東: ${gate.ny.dateStr} ${gate.ny.weekday} ${gate.ny.hour}:${String(gate.ny.minute).padStart(2, '0')} | 模式: ${gate.mode} | 聯網搜尋: ${ENABLE_GOOGLE_SEARCH} | 本小時排程: ${gate.shouldRun} | 前一小時排程: ${gate.prevSlot?.shouldRun}`);

  if (!IS_MANUAL && !gate.shouldRun && !gate.prevSlot?.shouldRun) {
    console.log('非預定分析時段，本次略過以節省 API 額度。');
    return;
  }

  if (!GIST_TOKEN || !GIST_ID || !FINNHUB_API_KEY || !GEMINI_API_KEY) {
    throw new Error('缺少必要 Secrets：請至 GitHub Settings → Secrets and variables → Actions 檢查 GIST_TOKEN、GIST_ID、FINNHUB_API_KEY、GEMINI_API_KEY。');
  }

  // 1. 讀取 Gist：分別讀取「使用者帳本檔」與「上次雲端 AI 結果檔」
  const gist = await fetchJson(
    `https://api.github.com/gists/${GIST_ID}`,
    {
      headers: {
        'Authorization': `Bearer ${GIST_TOKEN}`,
        'Accept': 'application/vnd.github+json'
      }
    },
    25000
  );
  const rawUserState = gist?.files?.[USER_STATE_FILE]?.content;
  if (!rawUserState) {
    throw new Error(`Gist 中找不到 ${USER_STATE_FILE}，請先在網頁版「⚙️ 設定 → 雲端同步」建立並推送一次！`);
  }
  const userState = JSON.parse(rawUserState);
  if (!Array.isArray(userState.stocks) || userState.stocks.length === 0) {
    throw new Error('使用者帳本中的 stocks 資料為空');
  }

  let prevAi = {};
  try {
    const rawPrevAi = gist?.files?.[AI_RESULT_FILE]?.content;
    if (rawPrevAi) prevAi = JSON.parse(rawPrevAi);
  } catch (e) {
    console.warn('讀取前次 gold_ai_result.json 失敗，將建立新檔：', e.message);
  }

  // 防延遲補跑與冪等檢查
  const lastSlot = prevAi?.lastAutoRunMeta?.slotKey || userState?.lastAutoRunMeta?.slotKey || '';
  const lastRunMs = Number(prevAi?.updatedAtMs || (prevAi?.lastAutoRunMeta?.iso ? new Date(prevAi.lastAutoRunMeta.iso).getTime() : 0) || 0);

  if (!IS_MANUAL) {
    if (gate.shouldRun) {
      if (lastSlot === gate.slotKey) {
        console.log(`本時段 (${gate.slotKey}) 已執行過分析，略過重複呼叫。`);
        return;
      }
    } else if (gate.prevSlot?.shouldRun && lastSlot !== gate.prevSlot.slotKey && lastRunMs < gate.prevSlot.slotStartMs) {
      console.log(`偵測到上一排程時段 (${gate.prevSlot.slotKey}) 因排程延遲漏跑，立即啟動補跑！`);
      gate = {
        ...gate,
        shouldRun: true,
        isCatchUp: true,
        mode: gate.prevSlot.mode,
        modeLabel: `${gate.prevSlot.modeLabel} (延遲補跑)`,
        slotKey: gate.prevSlot.slotKey
      };
    } else {
      console.log('非預定分析時段（前一排程已完成或無需補跑），本次略過。');
      return;
    }
  }

  // 合併最新已知的策略基準（治好失憶 Bug：比對時間戳，以最新策略為起點；持股／現金／掛單一律以 userState 為唯一真相）
  const prevAiStocksMap = {};
  if (Array.isArray(prevAi.stocks)) {
    prevAi.stocks.forEach(s => { if (s?.ticker) prevAiStocksMap[s.ticker] = s; });
  }
  const userAiMs = Number(userState.aiLastUpdatedMs || 0);
  const prevAiMs = Number(prevAi.aiLastUpdatedMs || prevAi.updatedAtMs || 0);
  const useUserAsBaseline = userAiMs > prevAiMs;
  const prevThesisSummary = String(
    useUserAsBaseline
      ? (userState.aiLastSummary || prevAi.aiLastSummary || '')
      : (prevAi.aiLastSummary || userState.aiLastSummary || '')
  ).trim();
  console.log(`[Baseline] 策略基準來源：${useUserAsBaseline ? '使用者最新策略 (網頁手動Pro/貼上/改指令)' : '前次雲端排程結果'} (userAiMs=${userAiMs}, prevAiMs=${prevAiMs})`);

  const workingStocks = userState.stocks.map(us => {
    const aiPrev = prevAiStocksMap[us.ticker];
    const primary = useUserAsBaseline ? us : (aiPrev || us);
    const fallback = useUserAsBaseline ? (aiPrev || us) : us;
    const usMetricsMs = us.metrics?.updatedAt ? Date.parse(us.metrics.updatedAt) || 0 : 0;
    const aiMetricsMs = aiPrev?.metrics?.updatedAt ? Date.parse(aiPrev.metrics.updatedAt) || 0 : 0;
    const usTechMs = us.technicalsData?.updatedAt ? Date.parse(us.technicalsData.updatedAt) || 0 : 0;
    const aiTechMs = aiPrev?.technicalsData?.updatedAt ? Date.parse(aiPrev.technicalsData.updatedAt) || 0 : 0;

    return {
      ...us,
      buyTarget: Number(primary?.buyTarget || fallback?.buyTarget || us.price * 0.96),
      sellTarget: Number(primary?.sellTarget || fallback?.sellTarget || us.price * 1.06),
      stopLoss: Number(primary?.stopLoss || fallback?.stopLoss || us.price * 0.90),
      suggestedAction: primary?.suggestedAction || fallback?.suggestedAction || 'WATCH',
      suggestedShares: Number(primary?.suggestedShares ?? fallback?.suggestedShares ?? 0),
      targetWeight: Number(primary?.targetWeight ?? fallback?.targetWeight ?? 15),
      badgeText: primary?.badgeText || fallback?.badgeText || '觀察中',
      badgeTone: primary?.badgeTone || fallback?.badgeTone || 'blue',
      catalyst: primary?.catalyst || fallback?.catalyst || '',
      instruction: primary?.instruction || fallback?.instruction || '',
      scores: primary?.scores || fallback?.scores || us.scores,
      baseScores: primary?.baseScores || fallback?.baseScores || us.baseScores || us.scores,
      metrics: usMetricsMs >= aiMetricsMs ? (us.metrics || aiPrev?.metrics || null) : (aiPrev?.metrics || us.metrics || null),
      technicalsData: usTechMs >= aiTechMs ? (us.technicalsData || aiPrev?.technicalsData || null) : (aiPrev?.technicalsData || us.technicalsData || null),
      history30: (usTechMs >= aiTechMs ? us.history30 : aiPrev?.history30) || aiPrev?.history30 || us.history30 || [Number(us.price || 0)],
      historySource: (usTechMs >= aiTechMs ? us.historySource : aiPrev?.historySource) || aiPrev?.historySource || us.historySource || 'local'
    };
  });

  // 2. 抓取 Finnhub 即時報價、基本面與近 7 日新聞（單股最新 5 則）
  const today = now.toISOString().slice(0, 10);
  const from7 = new Date(now.getTime() - 7 * 86400000).toISOString().slice(0, 10);
  const future90 = new Date(now.getTime() + 90 * 86400000).toISOString().slice(0, 10);
  const nowSec = Math.floor(now.getTime() / 1000);
  const allNews = [];

  const sourceHealth = {
    finnhubQuote: { ok: false, successCount: 0, total: workingStocks.length, lastSuccessAt: null, error: null },
    finnhubFundamentals: { ok: false, successCount: 0, total: workingStocks.length, lastSuccessAt: null, error: null },
    finnhubNews: { ok: false, count: 0, lastSuccessAt: null, error: null },
    twelveData: { ok: false, enabled: Boolean(TWELVEDATA_API_KEY), successCount: 0, total: workingStocks.length, lastSuccessAt: null, error: null },
    gemini: { ok: false, modelUsed: null, usedWebSearch: false, searchQueriesCount: 0, lastSuccessAt: null, error: null }
  };

  const quoteErrs = [];
  const fundErrs = [];
  const tdErrs = [];

  await Promise.all(workingStocks.map(async s => {
    // 2a. Finnhub 即時報價
    try {
      const q = await fetchJson(
        `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(s.ticker)}&token=${encodeURIComponent(FINNHUB_API_KEY)}`,
        {},
        15000
      );
      if (q && typeof q.c === 'number' && q.c > 0) {
        s.price = Number(q.c.toFixed(2));
        if (typeof q.pc === 'number' && q.pc > 0) s.prevClose = Number(q.pc.toFixed(2));
        const quoteTs = Number(q.t || 0);
        const ageSec = quoteTs > 0 ? Math.max(0, nowSec - quoteTs) : 999999;
        s.isLive = gate.mode === 'REGULAR_HOURLY' ? ageSec <= 900 : ageSec <= 3600;
        s.quoteTimestamp = quoteTs;
        s.quoteStale = ageSec > 1800 && gate.mode === 'REGULAR_HOURLY';
        sourceHealth.finnhubQuote.successCount++;
      } else {
        s.quoteStale = true;
        quoteErrs.push(`${s.ticker}: 無報價`);
      }
    } catch (e) {
      s.quoteStale = true;
      quoteErrs.push(`${s.ticker}: ${e.message}`);
      console.warn(`[Finnhub quote] ${s.ticker} 失敗：`, e.message);
    }

    // 2b. Finnhub 基本面、財報日與近 7 日新聞（每檔取最新 5 則）
    try {
      const [md, cd, earnRes, news] = await Promise.all([
        fetchJson(`https://finnhub.io/api/v1/stock/metric?symbol=${encodeURIComponent(s.ticker)}&metric=all&token=${encodeURIComponent(FINNHUB_API_KEY)}`, {}, 15000)
          .catch(e => { fundErrs.push(`${s.ticker} metric: ${e.message}`); return null; }),
        fetchJson(`https://finnhub.io/api/v1/calendar/earnings?from=${today}&to=${future90}&symbol=${encodeURIComponent(s.ticker)}&token=${encodeURIComponent(FINNHUB_API_KEY)}`, {}, 15000)
          .catch(() => null),
        fetchJson(`https://finnhub.io/api/v1/stock/earnings?symbol=${encodeURIComponent(s.ticker)}&limit=1&token=${encodeURIComponent(FINNHUB_API_KEY)}`, {}, 15000)
          .catch(() => null),
        fetchJson(`https://finnhub.io/api/v1/company-news?symbol=${encodeURIComponent(s.ticker)}&from=${from7}&to=${today}&token=${encodeURIComponent(FINNHUB_API_KEY)}`, {}, 15000)
          .catch(() => null)
      ]);

      if (md?.metric) {
        const mObj = md.metric;
        const nextEv = (cd?.earningsCalendar || []).sort((a, b) => String(a.date).localeCompare(String(b.date)))[0];
        const eps0 = Array.isArray(earnRes) && earnRes[0] ? earnRes[0] : null;
        s.metrics = {
          pe: mObj.peTTM || mObj.peBasicExclExtraTTM || mObj.forwardPE || null,
          grossMargin: mObj.grossMarginTTM || mObj.grossMarginAnnual || null,
          roe: mObj.roeTTM || mObj.roeRfy || null,
          high52: mObj['52WeekHigh'] || null,
          low52: mObj['52WeekLow'] || null,
          beta: mObj.beta || null,
          nextEarningsDate: nextEv?.date || s.metrics?.nextEarningsDate || null,
          lastEpsActual: eps0?.actual ?? s.metrics?.lastEpsActual ?? null,
          lastEpsEst: eps0?.estimate ?? s.metrics?.lastEpsEst ?? null,
          lastSurprisePct: eps0?.surprisePercent ?? s.metrics?.lastSurprisePct ?? null,
          updatedAt: nowIso,
          stale: false
        };
        sourceHealth.finnhubFundamentals.successCount++;
      } else {
        s.metrics = { ...(s.metrics || {}), stale: true };
      }

      if (Array.isArray(news)) {
        s.newsCount7d = news.length;
        const sortedNews = [...news].sort((a, b) => (b.datetime || 0) - (a.datetime || 0));
        sortedNews.slice(0, 5).forEach(n => allNews.push({ ...n, ticker: s.ticker }));
      } else {
        s.newsCount7d = Number(s.newsCount7d ?? 0);
      }
    } catch (e) {
      s.metrics = { ...(s.metrics || {}), stale: true };
      fundErrs.push(`${s.ticker}: ${e.message}`);
      console.warn(`[Finnhub fundamentals] ${s.ticker} 失敗：`, e.message);
    }
  }));

  // 2c. Twelve Data 100 根日線 + Wilder 平滑 RSI14 / ATR14（依序錯開 450ms 避免免費版瞬間併發限流）
  if (TWELVEDATA_API_KEY) {
    for (const s of workingStocks) {
      try {
        const td = await fetchJson(
          `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(s.ticker)}&interval=1day&outputsize=100&apikey=${encodeURIComponent(TWELVEDATA_API_KEY)}`,
          {},
          20000
        );
        if (td.status === 'error') throw new Error(td.message || 'Twelve Data API error');
        if (Array.isArray(td.values) && td.values.length >= 20) {
          const bars = [...td.values].reverse().map(v => ({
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
            sourceHealth.twelveData.successCount++;
          }
        } else {
          s.technicalsData = { ...(s.technicalsData || {}), stale: true };
          tdErrs.push(`${s.ticker}: K棒不足`);
        }
      } catch (e) {
        s.technicalsData = { ...(s.technicalsData || {}), stale: true };
        tdErrs.push(`${s.ticker}: ${e.message}`);
        console.warn(`[Twelve Data] ${s.ticker} 失敗：`, e.message);
      }
      await sleep(450);
    }
  }

  sourceHealth.finnhubQuote.ok = sourceHealth.finnhubQuote.successCount > 0;
  sourceHealth.finnhubQuote.lastSuccessAt = sourceHealth.finnhubQuote.ok ? nowIso : (prevAi?.sourceHealth?.finnhubQuote?.lastSuccessAt || null);
  sourceHealth.finnhubQuote.error = quoteErrs.length ? quoteErrs.slice(0, 2).join('; ') : null;

  sourceHealth.finnhubFundamentals.ok = sourceHealth.finnhubFundamentals.successCount > 0;
  sourceHealth.finnhubFundamentals.lastSuccessAt = sourceHealth.finnhubFundamentals.ok ? nowIso : (prevAi?.sourceHealth?.finnhubFundamentals?.lastSuccessAt || null);
  sourceHealth.finnhubFundamentals.error = fundErrs.length ? fundErrs.slice(0, 2).join('; ') : null;

  allNews.sort((a, b) => (b.datetime || 0) - (a.datetime || 0));
  sourceHealth.finnhubNews.ok = allNews.length > 0;
  sourceHealth.finnhubNews.count = allNews.length;
  sourceHealth.finnhubNews.lastSuccessAt = allNews.length > 0 ? nowIso : (prevAi?.sourceHealth?.finnhubNews?.lastSuccessAt || null);

  if (TWELVEDATA_API_KEY) {
    sourceHealth.twelveData.ok = sourceHealth.twelveData.successCount > 0;
    sourceHealth.twelveData.lastSuccessAt = sourceHealth.twelveData.ok ? nowIso : (prevAi?.sourceHealth?.twelveData?.lastSuccessAt || null);
    sourceHealth.twelveData.error = tdErrs.length ? tdErrs.slice(0, 2).join('; ') : null;
  }

  // 3. 計算淨值、預留現金與即時停損／觸價警報（僅針對「實質持倉」觸發停損/停利警報）
  const settings = userState.settings || {};
  const defaultBuyAlloc = Number(settings.defaultBuyAlloc || 6000);
  const maxBuyPositionPct = Number(settings.maxBuyPositionPct || 25);
  const minBuyOrderAmount = Number(settings.minBuyOrderAmount || 1000);
  const deadbandPct = Number(settings.deadbandPct || 1.0) / 100;
  const hideAmounts = settings.pushHideAmounts !== undefined ? Boolean(settings.pushHideAmounts) : ENV_HIDE_AMOUNTS;

  let holdingsValue = 0;
  const urgentAlerts = [];
  let hasAnyDustPosition = false;

  for (const s of workingStocks) {
    holdingsValue += Number(s.shares || 0) * Number(s.price || 0);
    const hasRealHold = isMeaningfulHolding(s);
    if (!hasRealHold && Number(s.shares || 0) > 0) hasAnyDustPosition = true;

    if (hasRealHold && s.stopLoss > 0 && s.price <= s.stopLoss) {
      urgentAlerts.push(`🚨 停損警報：${s.ticker} 現價 ${fmtUSD(s.price)} ≤ 停損 ${fmtUSD(s.stopLoss)}`);
    } else if (hasRealHold && s.sellTarget > 0 && s.price >= s.sellTarget) {
      const label = (s.avgCost > 0 && s.sellTarget < s.avgCost) ? '觸及減虧賣點' : '觸及停利賣點';
      urgentAlerts.push(`💰 ${label}：${s.ticker} 現價 ${fmtUSD(s.price)} ≥ 賣點 ${fmtUSD(s.sellTarget)}`);
    } else if (!hasRealHold && s.suggestedAction === 'BUY' && s.buyTarget > 0 && s.price <= s.buyTarget) {
      urgentAlerts.push(`🎯 觸及買點：${s.ticker} 現價 ${fmtUSD(s.price)} ≤ 買點 ${fmtUSD(s.buyTarget)}`);
    }
  }
  const cash = Number(userState.cash || 0);
  const reservedBuyCash = (userState.pendingOrders || [])
    .filter(o => o.side === 'BUY')
    .reduce((sum, o) => sum + Number(o.shares || 0) * Number(o.price || 0), 0);
  const freeCash = Math.max(0, cash - reservedBuyCash);
  const netWorth = holdingsValue + cash + Number(userState.netWorthAdjust || 0);

  // 4. 儲存上一版 AI 掛單指示快照（供網頁端差異比對與一鍵更新）
  const prevSnapItems = {};
  const existingMap = {};
  for (const s of workingStocks) {
    existingMap[s.ticker] = s;
    const prevIntent = resolveStockOrderIntent(s, defaultBuyAlloc);
    prevSnapItems[s.ticker] = {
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
  }

  // 5. 組合高精準度、反錨定且支援 Google 即時聯網搜尋的 Prompt
  const newsSummary = allNews.slice(0, 20).map(n => {
    const dt = n.datetime ? new Date(n.datetime * 1000).toISOString().slice(5, 10) : '';
    return `[${dt}][${n.ticker}] ${n.headline}`;
  }).join('\n');

  const stockFacts = workingStocks.map(s => {
    const mt = s.metrics || {};
    const td = s.technicalsData || {};
    const hasRealHold = isMeaningfulHolding(s);
    const holdVal = Number(s.shares || 0) * Number(s.price || 0);
    const staleTags = [];
    if (s.quoteStale) staleTags.push('報價非盤中即時');
    if (mt.stale) staleTags.push('基本面非最新');
    if (td.stale) staleTags.push('技術指標過期');
    const staleStr = staleTags.length ? ` [注意:${staleTags.join('/')}]` : '';
    const volStr = td.volRatio ? `, 量比(今/20日均):${td.volRatio}x` : '';
    const newsStr = typeof s.newsCount7d === 'number' ? `, 7日新聞數:${s.newsCount7d}` : '';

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

    return `${s.ticker}(${s.name}): 現價$${s.price}, ${posStr}, 舊參考指令:${s.suggestedAction} ${s.suggestedShares}股(買$${s.buyTarget}/賣$${s.sellTarget}/損$${s.stopLoss}) | PE:${mt.pe ? mt.pe.toFixed(1) : 'NA'}, 毛利率:${mt.grossMargin ? mt.grossMargin.toFixed(1) + '%' : 'NA'}, ROE:${mt.roe ? mt.roe.toFixed(1) + '%' : 'NA'}, 52W:$${mt.low52 || 'NA'}-$${mt.high52 || 'NA'}, 下次財報:${mt.nextEarningsDate || 'NA'}, 上季EPS驚喜:${mt.lastSurprisePct ? mt.lastSurprisePct.toFixed(1) + '%' : 'NA'} | MA20:${td.ma20 ? '$' + td.ma20.toFixed(1) : 'NA'}, RSI14(Wilder):${td.rsi14 ? td.rsi14.toFixed(1) : 'NA'}, ATR14(Wilder):${td.atr14 ? '$' + td.atr14.toFixed(1) : 'NA'}${volStr}${newsStr}${earnWarn}${staleStr}`;
  }).join('\n');

  const modeInstruction = gate.mode === 'WEEKEND_SUMMARY'
    ? '目前為假日休市每日總結，請聚焦本週重點回顧與下週開盤 90 天 GTC 掛單佈局。'
    : gate.mode === 'REGULAR_HOURLY'
      ? '目前為美股正規開盤整點檢查，請專注盤中實質動能、突發利空消息、破線風控與關鍵限價點。'
      : '目前為夜盤／盤後時段，請結合最新突發新聞、總經與財報動態檢視 90 天 GTC 掛單是否需實質調整。';

  const searchInstruction = ENABLE_GOOGLE_SEARCH
    ? `【必做聯網查核】今天美東日期為 ${gate.ny.dateStr}。請先使用 Google 搜尋查核目前總經利率（Fed 動向、10年美債殖利率）以及清單內每檔標的（${workingStocks.map(s => s.ticker).join('、')}）過去 48 小時內的重大突發新聞、分析師／知名投資人加減碼、監管聽證會與未來 3 天財報預期，再做出獨立決策！`
    : '';

  const pendingSummary = (userState.pendingOrders || []).length > 0
    ? userState.pendingOrders.map(o => `${o.side} ${o.ticker} ${fmtShares(o.shares)}股 @ $${o.price}`).join('、')
    : '目前無掛單';

  const thesisContext = prevThesisSummary
    ? `前次策略脈絡參考（僅供銜接，請保持 100% 獨立判斷，若最新盤勢、財報或新聞已有實質轉折請果斷調整方向與價位）：${prevThesisSummary}`
    : '';

  const prompt = [
    `你是「Gold有錢 - AI美股戰情室」的資深美股波段策略官。${modeInstruction}`,
    searchInstruction,
    '最高原則：嚴守紀律（95%時間維持100%現金制，不追高、注重盈虧比與勝率）、2-6 檔精選美股、90 天 GTC 限價單波段操作。',
    `目前模擬帳戶：總淨值 ${fmtUSD(netWorth)}，可用真實現金 ${fmtUSD(cash)}（既有待成交買單共佔 ${fmtUSD(reservedBuyCash)}；若你對同標的提出新 BUY 股數將直接替換舊掛單，請以全部可用現金 ${fmtUSD(cash)} 統籌分配，切勿重複扣款！）。`,
    `目前使用者已送出掛單：${pendingSummary}。`,
    thesisContext,
    '各股最新數據與指標：',
    stockFacts,
    'Finnhub 近 7 日最新新聞（已依時間降序排列）：',
    newsSummary || '無最新新聞',
    '',
    '請「只輸出純 JSON」（嚴禁加 markdown ```json 圍欄、嚴禁附加額外開場白或結語），格式嚴格如下：',
    '{',
    '  "summary": "繁體中文戰略總結與操作重點（150字內，須點出最新關鍵總經/個股事件）",',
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
    '嚴格紀律（務必逐條遵守）：',
    '1. 【反錨定獨立評估】舊參考指令與使用者現有掛單僅供對照！若聯網查到重大利空（如監管聽證會、大咖清倉、目標價下修）、重大利多（如財報上修）或估值過高風險，請果斷調整賣點、買點或縮減股數，絕不可偷懶照抄舊掛單；反之若盤勢與基本面無實質變化，則沿用原價位（避免 1% 以內無意義微調）。',
    '2. 【盈虧用詞精準】若某實質持股的 sellTarget < avgCost（低於持有均價），代表「反彈減虧出場」，嚴禁寫成「獲利了結」或「停利出場」！',
    '3. 【碎股視同空手】凡標記「實質空手（僅餘碎股）」的標的，請一律視為 0 股空手評估，嚴禁寫成「維持微型部位觀望」。',
    '4. 【財報前控管】距離財報 <= 3 天的空手標的，若財報前已急漲且隱含波動大，優先建議 WATCH 觀望等財報開獎後再切入，不盲賭財報夜跳空。',
    '5. 保留目前所有名單內標的（不擅自刪股）；價位嚴格符合 stopLoss < buyTarget < sellTarget，且落在合理 ATR 波幅內。',
    '6. 若有實質持股，stopLoss 絕不可下調低於原本停損價（僅能持平或上移保護獲利）。',
    '7. suggestedAction 只能是 SELL/BUY/HOLD/WATCH；badgeTone 只能是 amber/green/blue/red。',
    `8. 所有 BUY 標的（含替換既有掛單）的 (suggestedShares * buyTarget) 總和必須 <= 帳戶可用真實現金 ${fmtUSD(cash)}；單一標的（含既持股）不得超過總淨值 ${maxBuyPositionPct}%（約 ${fmtUSD(netWorth * (maxBuyPositionPct / 100))}），且單筆買進金額須 >= ${fmtUSD(minBuyOrderAmount)}（不足請設 WATCH、股數填 0，嚴禁開 1 股零頭單）。`
  ].filter(Boolean).join('\n');

  let parsed;
  let modelUsed = GEMINI_MODEL;
  let usedWebSearch = false;
  let searchQueriesCount = 0;

  try {
    const res = await callGeminiWithFallback(prompt);
    modelUsed = res.modelUsed;
    usedWebSearch = Boolean(res.usedWebSearch);
    searchQueriesCount = Number(res.searchQueriesCount || 0);
    parsed = extractJsonObject(res.text);
    if (!parsed || !Array.isArray(parsed.stocks) || parsed.stocks.length === 0) {
      throw new Error('Gemini 回傳 JSON 缺少 stocks 陣列');
    }
    sourceHealth.gemini.ok = true;
    sourceHealth.gemini.modelUsed = modelUsed;
    sourceHealth.gemini.usedWebSearch = usedWebSearch;
    sourceHealth.gemini.searchQueriesCount = searchQueriesCount;
    sourceHealth.gemini.lastSuccessAt = nowIso;
    console.log(`[Gemini] 成功使用模型 ${modelUsed}（Google聯網搜尋: ${usedWebSearch ? `開, ${searchQueriesCount} 次查詢` : '關'}）`);
  } catch (err) {
    sourceHealth.gemini.error = err.message;
    throw err;
  }

  // 6. 硬性風控校驗：停損只准上移 + ATR14 合理性檢查 + 最小變動死區 + 超賣上限夾緊 + BUY 現金護欄
  const guardrailNotes = [];
  const newStocks = [];

  for (const item of parsed.stocks.slice(0, 6)) {
    const tk = sanitizeTicker(item.ticker);
    if (!tk) continue;
    const old = existingMap[tk];
    const px = Number(old?.price || item.price || 100);
    const atr = Number(old?.technicalsData?.atr14 || 0);
    const hasRealHold = isMeaningfulHolding(old);

    let action = ['SELL', 'BUY', 'HOLD', 'WATCH'].includes(item.suggestedAction) ? item.suggestedAction : (old?.suggestedAction || 'WATCH');
    if (!hasRealHold && (action === 'SELL' || action === 'HOLD')) {
      action = 'WATCH';
    }

    let buyT = Number(item.buyTarget || old?.buyTarget || px * 0.96);
    let sellT = Number(item.sellTarget || old?.sellTarget || px * 1.06);
    let stopL = Number(item.stopLoss || old?.stopLoss || buyT * 0.94);
    let sugShares = Math.max(0, Math.round(Number(item.suggestedShares || 0)));
    let reason = String(item.changeReason || '').trim();

    // 若為 SELL/HOLD，股數嚴格不得超過實際持股（防 AI 幻覺報出大於持倉的賣出股數）
    if (hasRealHold && (action === 'SELL' || action === 'HOLD')) {
      const maxSellable = Number(old.shares || 0);
      if (sugShares > maxSellable) {
        sugShares = Number(maxSellable.toFixed(5));
        guardrailNotes.push(`🛡️ ${tk} 賣單股數已校正至實際持股上限 ${fmtShares(sugShares)} 股`);
      }
    }

    // 6a. ATR14 / 百分比價位合理性驗證
    const maxBuyDrop = atr > 0 ? Math.max(atr * 3.5, px * 0.08) : px * 0.18;
    const maxBuyAbove = atr > 0 ? Math.min(atr * 0.6, px * 0.03) : px * 0.03;
    const maxSellAbove = atr > 0 ? Math.max(atr * 6.0, px * 0.15) : px * 0.40;
    const minStopGap = atr > 0 ? atr * 0.8 : buyT * 0.02;
    const maxStopDrop = atr > 0 ? Math.max(atr * 5.0, px * 0.15) : px * 0.25;

    let clamped = false;
    if (!(buyT > 0) || buyT < px - maxBuyDrop || buyT > px + maxBuyAbove) {
      buyT = old?.buyTarget || Number((px * 0.96).toFixed(2));
      clamped = true;
    }
    if (!(sellT > buyT) || sellT > px + maxSellAbove) {
      sellT = old?.sellTarget && old.sellTarget > buyT ? old.sellTarget : Number((Math.max(px, buyT) * 1.06).toFixed(2));
      clamped = true;
    }
    if (!(stopL > 0 && stopL < buyT) || (buyT - stopL) < minStopGap * 0.5 || stopL < px - maxStopDrop) {
      const safeStop = Number(Math.max(px - maxStopDrop, buyT - Math.max(minStopGap, buyT * 0.05)).toFixed(2));
      stopL = (old?.stopLoss && old.stopLoss < buyT && old.stopLoss >= px - maxStopDrop) ? old.stopLoss : safeStop;
      clamped = true;
    }

    // 6b. 實質持股停損只准上移（防止停損蠕變）
    if (hasRealHold && old.stopLoss > 0 && stopL < old.stopLoss) {
      stopL = old.stopLoss;
      guardrailNotes.push(`🛡️ ${tk} 鎖住原停損 ${fmtUSD(old.stopLoss)}（禁止 AI 自動下調）`);
    }

    if (!(stopL < buyT)) stopL = Number((buyT * 0.95).toFixed(2));
    if (!(buyT < sellT)) sellT = Number((buyT * 1.05).toFixed(2));

    // 6c. 最小變動死區（Deadband）：抑制每小時小幅雜訊漂移
    if (old && action === old.suggestedAction) {
      const minDelta = atr > 0 ? Math.max(atr * 0.35, px * deadbandPct) : px * deadbandPct;
      const buyDiff = Math.abs(buyT - old.buyTarget);
      const sellDiff = Math.abs(sellT - old.sellTarget);
      const stopDiff = Math.abs(stopL - old.stopLoss);
      const shareDiff = Math.abs(sugShares - Number(old.suggestedShares || 0));
      if (buyDiff < minDelta && sellDiff < minDelta && stopDiff < minDelta && shareDiff <= 1) {
        buyT = old.buyTarget;
        sellT = old.sellTarget;
        stopL = old.stopLoss;
        sugShares = Number(old.suggestedShares || 0);
        reason = '';
      }
    }

    if (clamped) {
      guardrailNotes.push(`⚖️ ${tk} 價位超出合理波幅，已自動校正`);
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
      quoteTimestamp: old?.quoteTimestamp || 0,
      quoteStale: Boolean(old?.quoteStale),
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

  // 6d. BUY 資金配置與風控護欄（單股上限 + 評分比例分配 + 最小開單金額防零頭）
  const totalCashBudget = Math.max(0, cash);
  const maxPosVal = Math.max(minBuyOrderAmount, netWorth * (maxBuyPositionPct / 100));

  for (const s of newStocks) {
    if (s.suggestedAction !== 'BUY' || !(s.buyTarget > 0)) continue;
    const heldVal = isMeaningfulHolding(s) ? (Number(s.shares || 0) * Number(s.price || s.buyTarget || 0)) : 0;
    const allowedAdd = Math.max(0, maxPosVal - heldVal);
    const maxQtyByCap = Math.floor(allowedAdd / s.buyTarget);
    if (s.suggestedShares > maxQtyByCap) {
      s.suggestedShares = Math.max(0, maxQtyByCap);
      guardrailNotes.push(`⚖️ ${s.ticker} 買單受單股 ${maxBuyPositionPct}% 上限控管，上限 ${maxQtyByCap} 股`);
    }
  }

  let activeBuys = newStocks.filter(s => s.suggestedAction === 'BUY' && s.suggestedShares > 0 && s.buyTarget > 0);
  if (totalCashBudget < minBuyOrderAmount) {
    for (const s of activeBuys) {
      s.suggestedShares = 0;
      s.suggestedAction = 'WATCH';
      s.badgeText = '現金待機';
      s.badgeTone = 'blue';
      guardrailNotes.push(`🛡️ 可用現金低於 ${fmtUSD(minBuyOrderAmount)}，${s.ticker} 暫轉觀望待機`);
    }
  } else {
    while (activeBuys.length > 0) {
      const kept = [];
      for (const s of activeBuys) {
        if (s.suggestedShares * s.buyTarget < minBuyOrderAmount) {
          s.suggestedShares = 0;
          s.suggestedAction = 'WATCH';
          s.badgeText = '待機觀望';
          s.badgeTone = 'blue';
          guardrailNotes.push(`🛡️ ${s.ticker} 買進金額低於 ${fmtUSD(minBuyOrderAmount)}，轉為觀望（避免買零頭股）`);
        } else {
          kept.push(s);
        }
      }
      activeBuys = kept;
      if (activeBuys.length === 0) break;

      const totalReq = activeBuys.reduce((sum, s) => sum + s.suggestedShares * s.buyTarget, 0);
      if (totalReq <= totalCashBudget + 0.01) break;

      const caps = {};
      const alloc = {};
      for (const s of activeBuys) {
        caps[s.ticker] = s.suggestedShares * s.buyTarget;
        alloc[s.ticker] = 0;
      }
      let rem = totalCashBudget;
      let pool = [...activeBuys];
      for (let round = 0; round < 8 && rem > 1 && pool.length > 0; round++) {
        const wSum = pool.reduce((sum, s) => sum + Math.max(20, calcCompositeScore(s)), 0);
        if (wSum <= 0) break;
        const nextPool = [];
        let usedRound = 0;
        for (const s of pool) {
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
        }
        rem = Math.max(0, rem - usedRound);
        if (nextPool.length === pool.length) break;
        pool = nextPool;
      }

      const belowMin = activeBuys.filter(s => Math.floor(alloc[s.ticker] / s.buyTarget) * s.buyTarget < minBuyOrderAmount);
      if (belowMin.length > 0) {
        belowMin.sort((a, b) => calcCompositeScore(a) - calcCompositeScore(b));
        const victim = belowMin[0];
        victim.suggestedShares = 0;
        victim.suggestedAction = 'WATCH';
        victim.badgeText = '待機觀望';
        victim.badgeTone = 'blue';
        guardrailNotes.push(`🛡️ ${victim.ticker} 現金比例分配後低於 ${fmtUSD(minBuyOrderAmount)}，轉觀望保留現金`);
        activeBuys = activeBuys.filter(s => s.ticker !== victim.ticker);
        continue;
      }

      for (const s of activeBuys) {
        s.suggestedShares = Math.max(0, Math.floor(alloc[s.ticker] / s.buyTarget));
      }
      break;
    }

    // 抑制 ±1 股微小抖動
    const curTotalBuy = newStocks.filter(s => s.suggestedAction === 'BUY').reduce((sum, s) => sum + s.suggestedShares * s.buyTarget, 0);
    let spareCash = Math.max(0, totalCashBudget - curTotalBuy);
    for (const s of newStocks) {
      if (s.suggestedAction !== 'BUY') continue;
      const po = (userState.pendingOrders || []).find(o => o.ticker === s.ticker && o.side === 'BUY' && Math.abs(o.price - s.buyTarget) < 0.01);
      if (!po) continue;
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
    }
  }

  // 保留所有原監控清單內標的（特別是實質持股）不被遺漏
  for (const old of workingStocks) {
    if (!newStocks.some(ns => ns.ticker === old.ticker)) {
      if (isMeaningfulHolding(old)) newStocks.unshift(old);
      else if (newStocks.length < 6) newStocks.push(old);
    }
  }

  const finalStocks = newStocks.slice(0, 6);

  // 7. 比對「已掛單」與「新舊 AI 指示」差異（附調整原因）
  const diffLines = [];
  const covered = new Set();
  for (const o of (userState.pendingOrders || [])) {
    const st = finalStocks.find(x => x.ticker === o.ticker);
    const intent = resolveStockOrderIntent(st, defaultBuyAlloc);
    const why = String(st?.changeReason || '').trim() || (st ? '盤勢與風控重新評估' : '已換股移出名單');
    if (!st || intent.side === 'WATCH' || intent.shares <= 0) {
      diffLines.push(`🛑 ${o.ticker} 建議撤單（原 ${o.side} ${fmtShares(o.shares)}股@${fmtUSD(o.price)}）｜原因：${why}`);
      covered.add(o.ticker);
    } else if (o.side !== intent.side || Math.abs(o.shares - intent.shares) >= 0.001 || Math.abs(o.price - intent.price) >= 0.01) {
      diffLines.push(`⚡ ${o.ticker} 掛單異動：${o.side} ${fmtShares(o.shares)}股@${fmtUSD(o.price)} → ${intent.side} ${fmtShares(intent.shares)}股@${fmtUSD(intent.price)}｜原因：${why}`);
      covered.add(o.ticker);
    }
  }
  for (const s of finalStocks) {
    if (covered.has(s.ticker)) continue;
    const old = prevSnapItems[s.ticker];
    if (!old) continue;
    const intent = resolveStockOrderIntent(s, defaultBuyAlloc);
    if (old.side === 'WATCH' && intent.side === 'WATCH') continue;
    if (old.side !== intent.side || Math.abs(old.shares - intent.shares) >= 0.001 || Math.abs(old.price - intent.price) >= 0.01) {
      const why = String(s.changeReason || '').trim() || '依最新趨勢與技術面調整';
      diffLines.push(`✨ ${s.ticker} 指令更新：${intent.side} ${fmtShares(intent.shares)}股@${fmtUSD(intent.price)}｜原因：${why}`);
    }
  }

  // 8. 組合推播通知（分開「網頁全文版」與「隱私安全推播版」）
  const hasStopLoss = urgentAlerts.some(a => a.includes('停損'));
  const priority = hasStopLoss ? 5 : 4;
  const title = hasStopLoss
    ? `🚨 Gold有錢 緊急停損警報 (${gate.modeLabel})`
    : diffLines.length > 0
      ? `⚡ Gold有錢：${diffLines.length} 筆掛單差異可一鍵更新`
      : `📊 Gold有錢 ${gate.modeLabel} 完成`;

  let cleanSummary = String(parsed.summary || '').trim();
  if (hasAnyDustPosition) {
    cleanSummary = cleanSummary
      .replace(/維持微型部位/g, '維持空手')
      .replace(/微型部位/g, '空手（僅餘碎股）');
  }

  const webBodyParts = [
    `💰 總淨值 ${fmtUSD(netWorth)}｜可用現金 ${fmtUSD(cash)}（預留後剩 ${fmtUSD(freeCash)}）`,
    cleanSummary ? `🤖 ${cleanSummary}` : ''
  ];
  if (urgentAlerts.length > 0) webBodyParts.push(urgentAlerts.join('\n'));
  if (diffLines.length > 0) webBodyParts.push('【掛單差異（可點下方一鍵更新）】\n' + diffLines.slice(0, 6).join('\n'));
  if (guardrailNotes.length > 0) webBodyParts.push('【風控護欄提醒】\n' + guardrailNotes.join('\n'));
  const webFullMessage = webBodyParts.filter(Boolean).join('\n\n');

  const pushBodyParts = [];
  if (!hideAmounts) {
    pushBodyParts.push(`💰 總淨值 ${fmtUSD(netWorth)}｜現金 ${fmtUSD(cash)}`);
  }
  if (cleanSummary) pushBodyParts.push(`🤖 ${cleanSummary}`);
  if (urgentAlerts.length > 0) pushBodyParts.push(urgentAlerts.join('\n'));
  if (diffLines.length > 0) pushBodyParts.push('【掛單差異（點開網頁可一鍵更新）】\n' + diffLines.slice(0, 4).join('\n'));
  if (hideAmounts && pushBodyParts.length <= 1) {
    pushBodyParts.push('🔒 已開啟推播金額隱藏，請點此開啟戰情室查看完整淨值與操作指令。');
  }
  const pushMessage = pushBodyParts.filter(Boolean).join('\n\n');

  const wasFailing = Boolean(prevAi?.failureAlertState?.isFailing);
  const searchTag = usedWebSearch ? '🌐聯網' : '純數據';

  const aiResultPayload = {
    schemaVersion: 4,
    scriptVersion: SCRIPT_VERSION,
    updatedAtMs: Date.now(),
    updatedAtIso: nowIso,
    aiLastSummary: cleanSummary,
    aiLastSummaryTime: `☁️ 雲端24H (${gate.modeLabel}) • ${modelUsed} (${searchTag}) • ${gate.timeStr}`,
    aiLastUpdatedMs: Date.now(),
    previousAiSnapshot: { capturedAt: gate.timeStr, items: prevSnapItems },
    stocks: finalStocks,
    latestNotification: {
      id: `cloud_${Date.now()}`,
      title,
      message: webFullMessage,
      time: gate.timeStr,
      priority,
      source: 'github_actions'
    },
    lastAutoRunMeta: {
      time: gate.timeStr,
      iso: nowIso,
      mode: gate.mode,
      modeLabel: gate.modeLabel,
      modelUsed,
      usedWebSearch,
      searchQueriesCount,
      baselineSource: useUserAsBaseline ? 'user_state' : 'prev_cloud_ai',
      diffCount: diffLines.length,
      guardrailNotes,
      slotKey: gate.slotKey,
      source: 'github_actions',
      ok: true
    },
    sourceHealth,
    failureAlertState: { isFailing: false, lastError: null, failedAt: null }
  };

  // 9. 寫入獨立的 gold_ai_result.json（絕不覆蓋 gold_us_stock_state.json！）
  await patchAiResultToGist(aiResultPayload);
  console.log(`已安全寫入獨立檔 ${AI_RESULT_FILE}（未改動使用者帳本 ${USER_STATE_FILE}）！`);

  // 10. 推播至手機鎖屏
  const finalPushTitle = wasFailing ? `✅ 已恢復｜${title}` : title;
  const pushRes = await sendPush(
    finalPushTitle,
    pushMessage,
    priority,
    hasStopLoss ? ['rotating_light'] : ['bell', 'chart_with_upwards_trend']
  );
  console.log(`v4 雲端分析流程全部完成！（ntfy: ${pushRes.ntfyOk}, telegram: ${pushRes.telegramOk}）`);
}

main().catch(async err => {
  const errMsg = String(err?.message || err).slice(0, 260);
  console.error('執行失敗：', err);

  // 失敗推播去重：僅在「首次失敗」時推播，避免連續幾小時轟炸
  let shouldNotifyFail = true;
  let prevAi = {};
  if (GIST_TOKEN && GIST_ID) {
    try {
      const gist = await fetchJson(
        `https://api.github.com/gists/${GIST_ID}`,
        {
          headers: { 'Authorization': `Bearer ${GIST_TOKEN}`, 'Accept': 'application/vnd.github+json' }
        },
        20000
      );
      const raw = gist?.files?.[AI_RESULT_FILE]?.content;
      if (raw) prevAi = JSON.parse(raw);
      if (prevAi?.failureAlertState?.isFailing) {
        shouldNotifyFail = false;
      }
      prevAi.failureAlertState = {
        isFailing: true,
        lastError: errMsg,
        failedAt: new Date().toISOString()
      };
      await patchAiResultToGist(prevAi);
    } catch (e) {
      console.warn('寫入失敗狀態至 Gist 時出錯：', e.message);
    }
  }

  if (shouldNotifyFail) {
    try {
      await sendPush('⚠️ Gold有錢 雲端自動分析異常（首次通知）', `${errMsg}\n（後續連續失敗將靜音，恢復正常時會再通知）`, 3, ['warning']);
    } catch (e) {}
  } else {
    console.log('前次已推播過異常，本次靜音避免通知疲勞。');
  }
  process.exit(1);
});