// Gold有錢 - AI美股戰情室 v3.261215.2352
// 獨立雲端排程模組：scripts/auto_ai.mjs
// 職責分離：僅讀取 gold_us_stock_state.json（絕不覆寫使用者帳本），所有 AI 結果寫入獨立的 gold_ai_result.json

const SCRIPT_VERSION = 'v3.261215.2352';

const GIST_TOKEN = (process.env.GIST_TOKEN || '').trim();
const GIST_ID = (process.env.GIST_ID || '').trim();
const FINNHUB_API_KEY = (process.env.FINNHUB_API_KEY || '').trim();
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const GEMINI_MODEL = (process.env.GEMINI_MODEL || 'gemini-3.8-flash').trim();
const TWELVEDATA_API_KEY = (process.env.TWELVEDATA_API_KEY || '').trim();
const NTFY_TOPIC = (process.env.NTFY_TOPIC || '').trim();
const NTFY_SERVER = (process.env.NTFY_SERVER || 'https://ntfy.sh').trim().replace(/\/+$/, '');
const NTFY_TOKEN = (process.env.NTFY_TOKEN || '').trim();
const TELEGRAM_BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const TELEGRAM_CHAT_ID = (process.env.TELEGRAM_CHAT_ID || '').trim();
const APP_URL = (process.env.APP_URL || 'https://pikminadvice.github.io/goldmoney/').trim();
const ENV_HIDE_AMOUNTS = (process.env.PUSH_HIDE_AMOUNTS || 'true').trim().toLowerCase() !== 'false';
// 修正：workflow_dispatch 時若使用者填 false，確實遵守排程判斷
const IS_MANUAL = process.env.EVENT_NAME === 'workflow_dispatch'
  ? (process.env.FORCE_RUN || 'false').trim().toLowerCase() === 'true'
  : (process.env.FORCE_RUN || 'false').trim().toLowerCase() === 'true';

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
  const heldShares = Number(s.shares || 0);
  const sugShares = Number(s.suggestedShares || 0);
  if (action === 'WATCH') return { side: 'WATCH', shares: 0, price: Number(s.price || 0), estAmt: 0 };
  if (action === 'SELL' || (action === 'HOLD' && heldShares > 0)) {
    if (heldShares <= 0) return { side: 'WATCH', shares: 0, price: Number(s.sellTarget || s.price || 0), estAmt: 0 };
    const sellQty = (sugShares > 0 && sugShares <= heldShares)
      ? sugShares
      : (action === 'SELL' ? Math.max(1, Math.round(heldShares / 2)) : Number(heldShares.toFixed(5)));
    const sellPx = Number(s.sellTarget || s.price || 0);
    return { side: 'SELL', shares: sellQty, price: sellPx, estAmt: sellQty * sellPx };
  }
  if (action === 'HOLD' && heldShares <= 0) return { side: 'WATCH', shares: 0, price: Number(s.buyTarget || s.price || 0), estAmt: 0 };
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
  // Wilder RSI14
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

  // Wilder ATR14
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

async function fetchJson(url, opts = {}) {
  const res = await fetch(url, opts);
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
    const data = await fetchJson(`https://finnhub.io/api/v1/stock/market-status?exchange=US&token=${encodeURIComponent(FINNHUB_API_KEY)}`);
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
  const prev = evaluateSingleSlot(new Date(nowDate.getTime() - 3600000), null);
  if (IS_MANUAL) {
    return { ...cur, prevSlot: prev, mode: 'MANUAL_RUN', modeLabel: '手動立即分析', shouldRun: true, isCatchUp: false };
  }
  return { ...cur, prevSlot: prev, isCatchUp: false };
}

// Gemini 呼叫（金鑰改用 x-goog-api-key HTTP Header，不放在 URL；溫度降為 0.15 降低雜訊漂移）
const sleep = ms => new Promise(r => setTimeout(r, ms));
const DEPRECATED_GEMINI_MODELS = new Set(['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash', 'gemini-3.0-flash']);

async function callGeminiWithFallback(promptText) {
  const normalizedPref = DEPRECATED_GEMINI_MODELS.has(GEMINI_MODEL) ? 'gemini-3.8-flash' : GEMINI_MODEL;
  const candidates = [...new Set([normalizedPref, 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.6-flash'])];
  let lastErr = '';
  const transientRetryList = [];

  async function tryModel(modelName) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
    const data = await fetchJson(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': GEMINI_API_KEY
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: promptText }] }],
        generationConfig: { temperature: 0.15, responseMimeType: 'application/json' }
      })
    });
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!text) throw new Error(`[${modelName}] 回傳空白內容`);
    return { text, modelUsed: modelName };
  }

  // 第一輪：依序嘗試現役主力模型（遇到 503 尖峰先記起來，立刻切換至 3.5-flash-lite 等備援）
  for (const m of candidates) {
    try {
      return await tryModel(m);
    } catch (err) {
      lastErr = err.message;
      console.warn(`[Gemini] 模型 ${m} 失敗：`, err.message);
      if (err.status !== 404 && err.status !== 429 && err.status !== 503) throw err;
      if (err.status === 503 || err.status === 429) {
        transientRetryList.push(m);
        await sleep(3000);
      }
    }
  }

  // 動態探索目前帳號最新可用的標準文字 flash 模型（排除已停用與 omni/image/audio）
  try {
    const listData = await fetchJson('https://generativelanguage.googleapis.com/v1beta/models', {
      headers: { 'x-goog-api-key': GEMINI_API_KEY }
    });
    const usable = (listData.models || [])
      .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => m.name.replace(/^models\//, ''))
      .filter(name => /^gemini-[0-9.]+-flash(-lite)?$/i.test(name) && !candidates.includes(name) && !DEPRECATED_GEMINI_MODELS.has(name))
      .sort()
      .reverse();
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

  // 第二輪寬限重試：若現役模型只是遇到短暫 503 高負載，靜待 12 秒後重試一次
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
  if (NTFY_TOPIC) {
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (NTFY_TOKEN) headers['Authorization'] = `Bearer ${NTFY_TOKEN}`;
      const res = await fetch(NTFY_SERVER, {
        method: 'POST',
        headers,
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
      console.log('ntfy push status:', res.status);
    } catch (err) {
      results.error = `ntfy: ${err.message}`;
      console.warn('ntfy push error:', err.message);
    }
  }
  if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID) {
    try {
      const tgRes = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: TELEGRAM_CHAT_ID,
          text: `${title}\n\n${message}\n\n🔗 開啟戰情室：${APP_URL}`
        })
      });
      results.telegramOk = tgRes.ok;
      console.log('telegram push status:', tgRes.status);
    } catch (err) {
      console.warn('telegram push error:', err.message);
    }
  }
  return results;
}

async function patchAiResultToGist(aiPayload) {
  // 職責分離：僅 PATCH 獨立的 gold_ai_result.json，絕不動用使用者的 gold_us_stock_state.json
  await fetchJson(`https://api.github.com/gists/${GIST_ID}`, {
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
  });
}

async function main() {
  const now = new Date();
  const nowIso = now.toISOString();
  const marketStatus = await checkMarketStatusFromFinnhub();
  let gate = checkScheduleGate(now, marketStatus);
  console.log(`[${SCRIPT_VERSION}] 台北: ${gate.timeStr} (${gate.tpe.weekday}) | 美東: ${gate.ny.dateStr} ${gate.ny.weekday} ${gate.ny.hour}:${String(gate.ny.minute).padStart(2, '0')} | 模式: ${gate.mode} | 本小時排程: ${gate.shouldRun} | 前一小時排程: ${gate.prevSlot?.shouldRun}`);

  // 若本小時與前一小時皆非預定時段（且非手動強制），直接略過不讀 Gist 節省時間
  if (!IS_MANUAL && !gate.shouldRun && !gate.prevSlot?.shouldRun) {
    console.log('非預定分析時段，本次略過以節省 API 額度。');
    return;
  }

  if (!GIST_TOKEN || !GIST_ID || !FINNHUB_API_KEY || !GEMINI_API_KEY) {
    throw new Error('缺少必要 Secrets：請至 GitHub Settings → Secrets and variables → Actions 檢查 GIST_TOKEN、GIST_ID、FINNHUB_API_KEY、GEMINI_API_KEY。');
  }

  // 1. 讀取 Gist：分別讀取「使用者帳本檔」與「上次雲端 AI 結果檔」
  const gist = await fetchJson(`https://api.github.com/gists/${GIST_ID}`, {
    headers: {
      'Authorization': `Bearer ${GIST_TOKEN}`,
      'Accept': 'application/vnd.github+json'
    }
  });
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

  // 防延遲補跑與冪等檢查：若 GitHub 上一小時排程塞車延遲超過整點，自動補跑一次且絕不重複執行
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

  // 合併最新已知的 AI 價格與策略基準（以 userState 的持股／現金／掛單為唯一真相）
  const prevAiStocksMap = {};
  if (Array.isArray(prevAi.stocks)) {
    prevAi.stocks.forEach(s => { if (s?.ticker) prevAiStocksMap[s.ticker] = s; });
  }
  const workingStocks = userState.stocks.map(us => {
    const aiPrev = prevAiStocksMap[us.ticker];
    return {
      ...us,
      // 持股、均價完全以 userState 為準；策略目標若 AI 較新則銜接上次 AI 結果
      buyTarget: Number(aiPrev?.buyTarget || us.buyTarget || us.price * 0.96),
      sellTarget: Number(aiPrev?.sellTarget || us.sellTarget || us.price * 1.06),
      stopLoss: Number(aiPrev?.stopLoss || us.stopLoss || us.price * 0.90),
      suggestedAction: aiPrev?.suggestedAction || us.suggestedAction || 'WATCH',
      suggestedShares: Number(aiPrev?.suggestedShares ?? us.suggestedShares ?? 0),
      targetWeight: Number(aiPrev?.targetWeight ?? us.targetWeight ?? 15),
      badgeText: aiPrev?.badgeText || us.badgeText || '觀察中',
      badgeTone: aiPrev?.badgeTone || us.badgeTone || 'blue',
      catalyst: aiPrev?.catalyst || us.catalyst || '',
      instruction: aiPrev?.instruction || us.instruction || '',
      scores: aiPrev?.scores || us.scores,
      baseScores: aiPrev?.baseScores || us.baseScores || us.scores,
      metrics: aiPrev?.metrics || us.metrics || null,
      technicalsData: aiPrev?.technicalsData || us.technicalsData || null,
      history30: aiPrev?.history30 || us.history30 || [Number(us.price || 0)],
      historySource: aiPrev?.historySource || us.historySource || 'local'
    };
  });

  // 2. 抓取即時報價、基本面、新聞（先排序再取前 3 則！）與 Twelve Data 100 根 Wilder 指標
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
    gemini: { ok: false, modelUsed: null, lastSuccessAt: null, error: null }
  };

  const quoteErrs = [];
  const fundErrs = [];
  const tdErrs = [];

  await Promise.all(workingStocks.map(async s => {
    // 2a. Finnhub 即時報價（驗證 q.t 時間戳）
    try {
      const q = await fetchJson(`https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(s.ticker)}&token=${encodeURIComponent(FINNHUB_API_KEY)}`);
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

    // 2b. Finnhub 基本面、財報日與近 7 日新聞（修正：先排序再取最新 3 則）
    try {
      const [md, cd, earnRes, news] = await Promise.all([
        fetchJson(`https://finnhub.io/api/v1/stock/metric?symbol=${encodeURIComponent(s.ticker)}&metric=all&token=${encodeURIComponent(FINNHUB_API_KEY)}`).catch(e => { fundErrs.push(`${s.ticker} metric: ${e.message}`); return null; }),
        fetchJson(`https://finnhub.io/api/v1/calendar/earnings?from=${today}&to=${future90}&symbol=${encodeURIComponent(s.ticker)}&token=${encodeURIComponent(FINNHUB_API_KEY)}`).catch(() => null),
        fetchJson(`https://finnhub.io/api/v1/stock/earnings?symbol=${encodeURIComponent(s.ticker)}&limit=1&token=${encodeURIComponent(FINNHUB_API_KEY)}`).catch(() => null),
        fetchJson(`https://finnhub.io/api/v1/company-news?symbol=${encodeURIComponent(s.ticker)}&from=${from7}&to=${today}&token=${encodeURIComponent(FINNHUB_API_KEY)}`).catch(() => null)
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
        sortedNews.slice(0, 3).forEach(n => allNews.push({ ...n, ticker: s.ticker }));
      } else {
        s.newsCount7d = Number(s.newsCount7d ?? 0);
      }
    } catch (e) {
      s.metrics = { ...(s.metrics || {}), stale: true };
      fundErrs.push(`${s.ticker}: ${e.message}`);
      console.warn(`[Finnhub fundamentals] ${s.ticker} 失敗：`, e.message);
    }

    // 2c. Twelve Data 100 根日線 + Wilder 平滑 RSI14 / ATR14（免費限每分鐘 8 次，錯誤明確記錄）
    if (TWELVEDATA_API_KEY) {
      try {
        const td = await fetchJson(`https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(s.ticker)}&interval=1day&outputsize=100&apikey=${encodeURIComponent(TWELVEDATA_API_KEY)}`);
        if (td.status === 'error') {
          throw new Error(td.message || 'Twelve Data API error');
        }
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
    }
  }));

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

  // 3. 計算淨值、預留現金與即時停損／觸價警報
  const settings = userState.settings || {};
  const defaultBuyAlloc = Number(settings.defaultBuyAlloc || 6000);
  const maxBuyPositionPct = Number(settings.maxBuyPositionPct || 25);
  const minBuyOrderAmount = Number(settings.minBuyOrderAmount || 1000);
  const deadbandPct = Number(settings.deadbandPct || 1.0) / 100;
  const hideAmounts = settings.pushHideAmounts !== undefined ? Boolean(settings.pushHideAmounts) : ENV_HIDE_AMOUNTS;

  let holdingsValue = 0;
  const urgentAlerts = [];
  for (const s of workingStocks) {
    holdingsValue += Number(s.shares || 0) * Number(s.price || 0);
    if (s.shares > 0 && s.stopLoss > 0 && s.price <= s.stopLoss) {
      urgentAlerts.push(`🚨 停損警報：${s.ticker} 現價 ${fmtUSD(s.price)} ≤ 停損 ${fmtUSD(s.stopLoss)}`);
    } else if (s.shares > 0 && s.sellTarget > 0 && s.price >= s.sellTarget) {
      urgentAlerts.push(`💰 觸及停利：${s.ticker} 現價 ${fmtUSD(s.price)} ≥ 賣點 ${fmtUSD(s.sellTarget)}`);
    } else if (s.shares <= 0 && s.suggestedAction === 'BUY' && s.buyTarget > 0 && s.price <= s.buyTarget) {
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

  // 5. 呼叫 Gemini AI（與網頁端完全一致的完整資料欄位 + 資料新鮮度標記 + 防過度調價指示）
  const newsSummary = allNews.slice(0, 10).map(n => `[${n.ticker}] ${n.headline}`).join('\n');
  const stockFacts = workingStocks.map(s => {
    const mt = s.metrics || {};
    const td = s.technicalsData || {};
    const staleTags = [];
    if (s.quoteStale) staleTags.push('報價非盤中即時');
    if (mt.stale) staleTags.push('基本面非最新');
    if (td.stale) staleTags.push('技術指標過期');
    const staleStr = staleTags.length ? ` [注意:${staleTags.join('/')}]` : '';
    const volStr = td.volRatio ? `, 量比(今/20日均):${td.volRatio}x` : '';
    const newsStr = typeof s.newsCount7d === 'number' ? `, 7日新聞數:${s.newsCount7d}` : '';
    return `${s.ticker}(${s.name}): 現價$${s.price}, 持股${s.shares}股, 均價$${s.avgCost}, 現行指令:${s.suggestedAction} ${s.suggestedShares}股, 買$${s.buyTarget}/賣$${s.sellTarget}/損$${s.stopLoss} | PE:${mt.pe ? mt.pe.toFixed(1) : 'NA'}, 毛利率:${mt.grossMargin ? mt.grossMargin.toFixed(1) + '%' : 'NA'}, ROE:${mt.roe ? mt.roe.toFixed(1) + '%' : 'NA'}, 52W:$${mt.low52 || 'NA'}-$${mt.high52 || 'NA'}, 下次財報:${mt.nextEarningsDate || 'NA'}, 上季EPS驚喜:${mt.lastSurprisePct ? mt.lastSurprisePct.toFixed(1) + '%' : 'NA'} | MA20:${td.ma20 ? '$' + td.ma20.toFixed(1) : 'NA'}, RSI14(Wilder):${td.rsi14 ? td.rsi14.toFixed(1) : 'NA'}, ATR14(Wilder):${td.atr14 ? '$' + td.atr14.toFixed(1) : 'NA'}${volStr}${newsStr}${staleStr}`;
  }).join('\n');

  const modeInstruction = gate.mode === 'WEEKEND_SUMMARY'
    ? '目前為假日休市每日總結，請聚焦本週重點回顧與下週開盤 90 天 GTC 掛單佈局。'
    : gate.mode === 'REGULAR_HOURLY'
      ? '目前為美股正規開盤整點檢查，請專注盤中實質動能、破線風控與關鍵限價點。'
      : '目前為夜盤／盤後時段，請結合最新消息檢視 90 天 GTC 掛單是否需實質調整。';

  const pendingSummary = (userState.pendingOrders || []).length > 0
    ? userState.pendingOrders.map(o => `${o.side} ${o.ticker} ${fmtShares(o.shares)}股 @ $${o.price}`).join('、')
    : '目前無掛單';

  const prompt = [
    `你是「Gold有錢 - AI美股戰情室」的專業美股波段投資顧問。${modeInstruction}`,
    '最高原則：嚴守紀律（95%時間維持100%現金制，不追高、不頻繁微調）、2-6 檔精選美股、90 天 GTC 限價單波段操作。',
    `目前模擬帳戶：總淨值 ${fmtUSD(netWorth)}，可用真實現金 ${fmtUSD(cash)}（既有待成交買單共佔 ${fmtUSD(reservedBuyCash)}；若你對同標的提出新 BUY 股數將直接替換舊掛單，請以全部可用現金 ${fmtUSD(cash)} 統籌分配，切勿重複扣款！）。`,
    `目前使用者已送出掛單：${pendingSummary}。`,
    '各股最新數據與指標：',
    stockFacts,
    '最新新聞（已依時間降序排列）：',
    newsSummary || '無最新新聞',
    '',
    '請輸出純 JSON（不要加 markdown 圍欄），格式嚴格如下：',
    '{',
    '  "summary": "繁體中文戰略總結與操作重點（140字內）",',
    '  "stocks": [',
    '    {',
    '      "ticker": "MU",',
    '      "name": "美光科技",',
    '      "sector": "AI 記憶體",',
    '      "price": 759.41,',
    '      "buyTarget": 712,',
    '      "sellTarget": 759,',
    '      "stopLoss": 698,',
    '      "suggestedAction": "SELL",',
    '      "suggestedShares": 33,',
    '      "targetWeight": 40,',
    '      "badgeText": "優先減碼",',
    '      "badgeTone": "amber",',
    '      "catalyst": "核心催化劑",',
    '      "instruction": "明確 90 天 GTC 掛單指令",',
    '      "changeReason": "僅在方向/股數/價位有實質異動時填寫15-30字具體理由；沿用原價位則填空字串",',
    '      "scores": { "fundamentals": 90, "valuation": 88, "moat": 85, "earnings": 88, "technicals": 84, "macro": 86 }',
    '    }',
    '  ]',
    '}',
    '嚴格紀律（務必遵守）：',
    '1. 保留目前所有名單內標的（不擅自換股）；若某檔空手標的近7日新聞<=1則且量比<0.55x（熱度退潮、交投冷清），可在 summary 末尾註記建議使用者評估刪減。',
    '2. 價位嚴格符合 stopLoss < buyTarget < sellTarget，且須落在現價合理 ATR 波幅內。',
    '3. 若有持股，stopLoss 絕不可下調低於原本停損價（僅能持平或上移保護獲利）。',
    '4. 避免過度交易：若無重大新聞或趨勢突破，請直接沿用原本的 buyTarget / sellTarget / stopLoss / suggestedShares，不要做 1% 以內的無意義微調。',
    '5. suggestedAction 只能是 SELL/BUY/HOLD/WATCH；badgeTone 只能是 amber/green/blue/red。',
    `6. 所有 BUY 標的（含替換既有掛單）的 (suggestedShares * buyTarget) 總和必須 <= 帳戶可用真實現金 ${fmtUSD(cash)}；單一標的（含既持股）不得超過總淨值 ${maxBuyPositionPct}%（約 ${fmtUSD(netWorth * (maxBuyPositionPct / 100))}），且單筆買進金額須 >= ${fmtUSD(minBuyOrderAmount)}（不足請設 WATCH、股數填 0，嚴禁開 1 股零頭單）。`
  ].join('\n');

  let parsed;
  let modelUsed = GEMINI_MODEL;
  try {
    const res = await callGeminiWithFallback(prompt);
    modelUsed = res.modelUsed;
    const cleaned = res.text.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim();
    parsed = JSON.parse(cleaned);
    if (!parsed || !Array.isArray(parsed.stocks) || parsed.stocks.length === 0) {
      throw new Error('Gemini 回傳 JSON 缺少 stocks 陣列');
    }
    sourceHealth.gemini.ok = true;
    sourceHealth.gemini.modelUsed = modelUsed;
    sourceHealth.gemini.lastSuccessAt = nowIso;
  } catch (err) {
    sourceHealth.gemini.error = err.message;
    throw err;
  }

  // 6. 硬性風控校驗：停損只准上移 + ATR14 合理性檢查 + 最小變動死區 + BUY 現金上限修正
  const guardrailNotes = [];
  const newStocks = [];

  for (const item of parsed.stocks.slice(0, 6)) {
    const tk = sanitizeTicker(item.ticker);
    if (!tk) continue;
    const old = existingMap[tk];
    const px = Number(old?.price || item.price || 100);
    const atr = Number(old?.technicalsData?.atr14 || 0);

    let action = ['SELL', 'BUY', 'HOLD', 'WATCH'].includes(item.suggestedAction) ? item.suggestedAction : (old?.suggestedAction || 'WATCH');
    let buyT = Number(item.buyTarget || old?.buyTarget || px * 0.96);
    let sellT = Number(item.sellTarget || old?.sellTarget || px * 1.06);
    let stopL = Number(item.stopLoss || old?.stopLoss || buyT * 0.94);
    let sugShares = Math.max(0, Math.round(Number(item.suggestedShares || 0)));
    let reason = String(item.changeReason || '').trim();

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

    // 6b. 停損只准上移（防止 AI 在無人值守時悄悄下調停損＝停損蠕變）
    if (old && old.shares > 0 && old.stopLoss > 0 && stopL < old.stopLoss) {
      stopL = old.stopLoss;
      guardrailNotes.push(`🛡️ ${tk} 鎖住原停損 ${fmtUSD(old.stopLoss)}（禁止 AI 自動下調）`);
    }

    // 保證最終順序嚴格正確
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
      suggestedShares: sugShares,
      targetWeight: Number(item.targetWeight || 15),
      badgeText: item.badgeText || 'AI 評估',
      badgeTone: ['amber', 'green', 'blue', 'red'].includes(item.badgeTone) ? item.badgeTone : 'blue',
      isLive: old ? !!old.isLive : false,
      quoteTimestamp: old?.quoteTimestamp || 0,
      quoteStale: Boolean(old?.quoteStale),
      catalyst: item.catalyst || old?.catalyst || '',
      instruction: item.instruction || old?.instruction || '',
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

  // 6d. BUY 資金配置與風控護欄（修正重複扣款 Bug + 單股上限 + 評分比例分配 + 最小開單金額防零頭）
  const totalCashBudget = Math.max(0, cash);
  const maxPosVal = Math.max(minBuyOrderAmount, netWorth * (maxBuyPositionPct / 100));

  // 單股買進上限（含既持股不得超過總淨值 maxBuyPositionPct%）
  for (const s of newStocks) {
    if (s.suggestedAction !== 'BUY' || !(s.buyTarget > 0)) continue;
    const heldVal = Number(s.shares || 0) * Number(s.price || s.buyTarget || 0);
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

      // 依綜合評分比例分配（Water-filling），避免高分全吃光、其餘標的被砍成 1 股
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

    // 抑制 ±1 股微小抖動：若同價位已有掛單且只差 1 股（且維持原股數仍符合上限與總現金），沿用原掛單股數
    const curTotalBuy = newStocks.filter(s => s.suggestedAction === 'BUY').reduce((sum, s) => sum + s.suggestedShares * s.buyTarget, 0);
    let spareCash = Math.max(0, totalCashBudget - curTotalBuy);
    for (const s of newStocks) {
      if (s.suggestedAction !== 'BUY') continue;
      const po = (userState.pendingOrders || []).find(o => o.ticker === s.ticker && o.side === 'BUY' && Math.abs(o.price - s.buyTarget) < 0.01);
      if (!po) continue;
      const delta = po.shares - s.suggestedShares;
      if (Math.abs(delta) === 1) {
        const heldVal = Number(s.shares || 0) * Number(s.price || s.buyTarget || 0);
        const withinCap = (heldVal + po.shares * s.buyTarget) <= maxPosVal + 0.01;
        const extraCost = delta * s.buyTarget;
        if (withinCap && extraCost <= spareCash + 0.01) {
          s.suggestedShares = po.shares;
          spareCash = Math.max(0, spareCash - extraCost);
        }
      }
    }
  }

  // 保留有持股但 AI 未列出的標的
  for (const old of workingStocks) {
    if (old.shares > 0 && !newStocks.some(ns => ns.ticker === old.ticker)) {
      newStocks.unshift(old);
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

  // 網頁置頂全文（保留在私有 Gist 內）
  const webBodyParts = [
    `💰 總淨值 ${fmtUSD(netWorth)}｜可用現金 ${fmtUSD(cash)}（預留後剩 ${fmtUSD(freeCash)}）`,
    parsed.summary ? `🤖 ${parsed.summary}` : ''
  ];
  if (urgentAlerts.length > 0) webBodyParts.push(urgentAlerts.join('\n'));
  if (diffLines.length > 0) webBodyParts.push('【掛單差異（可點下方一鍵更新）】\n' + diffLines.slice(0, 6).join('\n'));
  if (guardrailNotes.length > 0) webBodyParts.push('【風控護欄提醒】\n' + guardrailNotes.join('\n'));
  const webFullMessage = webBodyParts.filter(Boolean).join('\n\n');

  // 鎖屏推播文字（預設隱藏精確資產金額以保護公開 ntfy 隱私）
  const pushBodyParts = [];
  if (!hideAmounts) {
    pushBodyParts.push(`💰 總淨值 ${fmtUSD(netWorth)}｜現金 ${fmtUSD(cash)}`);
  }
  if (parsed.summary) pushBodyParts.push(`🤖 ${parsed.summary}`);
  if (urgentAlerts.length > 0) pushBodyParts.push(urgentAlerts.join('\n'));
  if (diffLines.length > 0) pushBodyParts.push('【掛單差異（點開網頁可一鍵更新）】\n' + diffLines.slice(0, 4).join('\n'));
  if (hideAmounts && pushBodyParts.length <= 1) {
    pushBodyParts.push('🔒 已開啟推播金額隱藏，請點此開啟戰情室查看完整淨值與操作指令。');
  }
  const pushMessage = pushBodyParts.filter(Boolean).join('\n\n');

  // 若前次有失敗紀錄，補上恢復通知
  const wasFailing = Boolean(prevAi?.failureAlertState?.isFailing);

  const aiResultPayload = {
    schemaVersion: 3,
    scriptVersion: SCRIPT_VERSION,
    updatedAtMs: Date.now(),
    updatedAtIso: nowIso,
    aiLastSummary: parsed.summary || '',
    aiLastSummaryTime: `☁️ 雲端24H (${gate.modeLabel}) • ${modelUsed} • ${gate.timeStr}`,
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
  await sendPush(
    finalPushTitle,
    pushMessage,
    priority,
    hasStopLoss ? ['rotating_light'] : ['bell', 'chart_with_upwards_trend']
  );
  console.log('v3 雲端分析流程全部完成！');
}

main().catch(async err => {
  const errMsg = String(err?.message || err).slice(0, 260);
  console.error('執行失敗：', err);

  // 失敗推播去重：僅在「首次失敗」時推播，避免連續幾小時轟炸
  let shouldNotifyFail = true;
  let prevAi = {};
  if (GIST_TOKEN && GIST_ID) {
    try {
      const gist = await fetchJson(`https://api.github.com/gists/${GIST_ID}`, {
        headers: { 'Authorization': `Bearer ${GIST_TOKEN}`, 'Accept': 'application/vnd.github+json' }
      });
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
