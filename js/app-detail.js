// Gold有錢 - AI美股戰情室 v4.261218.1700
// 前端獨立明細與 K 線模組：app-detail.js
// 職責：分頁 B「📊 完整明細與 K 線」全區渲染（四大 KPI、即時監控表、真實加權六維診斷、
//      TradingView 互動 K 線、配置圓餅圖、綜合評分柱狀圖、真實淨值演進曲線）
// 說明：本模組為相對穩定的檢視與圖表層，日後調整 AI 分析邏輯或主操作介面時無需頻繁更動本檔

let lastTvSymbol = '';
let lastTvInterval = '';

// =========================================================================
// 1. 分頁 B 主渲染入口（四大核心 KPI + 監控表 + 六維診斷 + K 線與圖表）
// =========================================================================
function renderDetailView(forceTv = false) {
  try {
    const m = computePortfolioMetrics();
    const plan = getTopPriorityPlan();

    const setText = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };

    // KPI 1：模擬帳戶總淨值與未實現損益
    setText('kpiNetWorth', fmtUSD(m.netWorth));
    setText('kpiCapitalBaseLabel', `較總投入本金 (${fmtUSD(m.totalInvested)})`);

    const unrEl = document.getElementById('kpiUnrealized');
    if (unrEl) {
      unrEl.textContent = `持倉未實現損益：${fmtSignedUSD(m.unrealizedPnl)} (${fmtPct(m.unrealizedPct)})`;
      unrEl.className = `text-xs font-mono mt-1 ${m.unrealizedPnl >= 0 ? 'text-[#00D084]' : 'text-[#FF4D4F]'}`;
    }

    const vsEl = document.getElementById('kpiVsInitial');
    if (vsEl) {
      vsEl.textContent = `${fmtSignedUSD(m.vsInitial)} (${fmtPct(m.vsInitialPct)})`;
      vsEl.className = `font-mono font-semibold ${m.vsInitial >= 0 ? 'text-[#00D084]' : 'text-[#FF4D4F]'}`;
    }

    // KPI 2：可用真實現金與倉位水位
    setText('kpiCash', fmtUSD(m.cash));
    setText('kpiHoldingsVal', fmtUSD(m.holdingsValue));
    setText('kpiCashRatioText', `${m.exposurePct.toFixed(1)}% / ${m.cashPct.toFixed(1)}%`);
    const expBar = document.getElementById('kpiExposureBar');
    if (expBar) {
      expBar.style.width = `${Math.min(100, Math.max(0, m.exposurePct)).toFixed(1)}%`;
    }

    // KPI 3：單一標的集中度體檢（排除低於 $50 碎股）
    const concLim = Number(appState.settings?.maxSingleStockPct || 55);
    const hasTopReal = Boolean(m.topHolding.stock && isMeaningfulHolding(m.topHolding.stock));
    setText(
      'kpiTopHolding',
      hasTopReal
        ? `${m.topHolding.ticker} ${m.topHolding.pct.toFixed(1)}%（建議 ≤ ${concLim}%）`
        : '無實質持倉 0.0%（現金待機）'
    );

    const concBar = document.getElementById('kpiConcBar');
    const concBadge = document.getElementById('kpiConcBadge');
    const concAdvice = document.getElementById('kpiConcAdvice');
    if (concBar && concBadge && concAdvice) {
      const displayPct = hasTopReal ? m.topHolding.pct : 0;
      concBar.style.width = `${Math.min(100, displayPct).toFixed(1)}%`;
      if (hasTopReal && m.topHolding.pct > concLim) {
        concBar.className = 'h-full bg-[#FF4D4F] rounded-full transition-all duration-300';
        concBadge.textContent = '單股過集中';
        concBadge.className = 'px-2 py-0.5 rounded-full bg-rose-500/20 text-[#FF4D4F] font-semibold text-[11px]';
        concAdvice.textContent = `目前 ${m.topHolding.ticker} 權重過高，建議減碼至 ${concLim}% 以下以降低單邊財報衝擊。`;
      } else {
        concBar.className = 'h-full bg-[#00D084] rounded-full transition-all duration-300';
        concBadge.textContent = '配置健康';
        concBadge.className = 'px-2 py-0.5 rounded-full bg-emerald-500/20 text-[#00D084] font-semibold text-[11px]';
        concAdvice.textContent = hasTopReal
          ? '單一標的風險已有效分散，適合持續執行多檔波段循環。'
          : '目前維持高現金防禦姿態，耐心等待甜蜜買點切入。';
      }
    }

    // KPI 4：AI 最優先行動摘要
    const prioBox = document.getElementById('kpiPriorityBox');
    if (prioBox) {
      prioBox.innerHTML = `
        <div class="text-sm font-bold text-white leading-snug">${escapeHtml(plan.title)}</div>
        <p class="text-xs text-slate-300 mt-1.5 leading-relaxed line-clamp-3">${escapeHtml(plan.reason)}</p>
      `;
    }
    const prioBtn = document.getElementById('kpiPriorityBtn');
    if (prioBtn) {
      prioBtn.onclick = () => safeUiCall('openAlertModalForTicker', plan.ticker);
    }

    renderWatchlist();
    renderDiagnosticPanel();
    renderChartsSection(forceTv);
  } catch (err) {
    console.error('[app-detail] renderDetailView 渲染異常：', err);
  }
}

// =========================================================================
// 2. 即時報價與 90 天 GTC 監控清單表格
// =========================================================================
function renderWatchlist() {
  const tbody = document.getElementById('watchlistTableBody');
  const countBadge = document.getElementById('watchlistCountBadge');
  if (countBadge) countBadge.textContent = `${appState.stocks.length} / 6 檔`;
  if (!tbody) return;

  tbody.innerHTML = appState.stocks.map(s => {
    const chgPct = s.prevClose > 0 ? ((s.price - s.prevClose) / s.prevClose) * 100 : 0;
    const hasRealHold = isMeaningfulHolding(s);
    const isDust = !hasRealHold && Number(s.shares || 0) > 0;
    const pnl = hasRealHold ? (s.price - s.avgCost) * s.shares : 0;
    const isSel = appState.selectedTicker === s.ticker;
    const pendingForStock = (appState.pendingOrders || []).filter(o => o.ticker === s.ticker);
    const daysToEarn = getDaysUntilEarnings(s.metrics?.nextEarningsDate);
    const earnSoon = daysToEarn !== null && daysToEarn >= 0 && daysToEarn <= 3;

    return `
      <tr id="row-${escapeHtml(s.ticker)}" data-action="select-stock" data-ticker="${escapeHtml(s.ticker)}" class="cursor-pointer transition ${isSel ? 'bg-blue-500/10' : 'hover:bg-slate-800/40'}">
        <td class="py-3 px-3.5">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="font-mono font-bold text-white text-sm">${escapeHtml(s.ticker)}</span>
            <span class="px-1.5 py-0.5 rounded-md text-[11px] font-bold border ${getBadgeClasses(s.badgeTone)}">${escapeHtml(s.badgeText)}</span>
            ${s.isLive ? '<span class="px-1 py-0.2 rounded text-[10px] font-mono font-bold bg-emerald-500/20 text-[#00D084]">LIVE</span>' : ''}
            ${pendingForStock.length > 0 ? '<span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300">📌掛單中</span>' : ''}
            ${earnSoon ? `<span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-amber-500/25 text-amber-200">⚠️財報${daysToEarn}天</span>` : ''}
          </div>
          <div class="text-xs text-slate-400 mt-0.5 truncate max-w-[175px]">${escapeHtml(s.name)} • ${escapeHtml(s.sector)}</div>
        </td>
        <td class="py-3 px-2.5 text-right" onclick="event.stopPropagation()">
          <input
            type="number"
            step="0.01"
            value="${Number(s.price).toFixed(2)}"
            data-inline-price="${escapeHtml(s.ticker)}"
            class="w-24 text-right bg-[#0B0F17] border border-[#1E293B] hover:border-blue-500/60 focus:border-blue-400 rounded-lg px-2 py-1 font-mono font-bold text-white text-xs focus:outline-none"
          />
          <div class="font-mono text-xs mt-0.5 ${chgPct >= 0 ? 'text-[#00D084]' : 'text-[#FF4D4F]'}">${fmtPct(chgPct)}</div>
        </td>
        <td class="py-3 px-2.5 text-right font-mono">
          ${hasRealHold
            ? `<div class="text-white font-semibold">${fmtShares(s.shares)} 股</div>
               <div class="text-xs ${pnl >= 0 ? 'text-[#00D084]' : 'text-[#FF4D4F]'}">${fmtSignedUSD(pnl)}</div>`
            : `<div class="text-slate-500">${isDust ? '碎股(視同空手)' : '空手觀察'}</div>
               <div class="text-[11px] text-slate-500">目標 ${s.targetWeight || 0}%</div>`}
        </td>
        <td class="py-3 px-2.5 text-center font-mono text-xs">
          <div class="text-[#00D084]">買 ${fmtUSD(s.buyTarget)}</div>
          <div class="text-amber-300">賣 ${fmtUSD(s.sellTarget)}</div>
        </td>
        <td class="py-3 px-3 text-right" onclick="event.stopPropagation()">
          <button data-action="open-alert" data-ticker="${escapeHtml(s.ticker)}" class="px-2.5 py-1.5 rounded-lg bg-blue-600/25 hover:bg-blue-600/40 text-blue-200 border border-blue-500/35 text-xs font-bold transition cursor-pointer">
            指令
          </button>
        </td>
      </tr>
    `;
  }).join('');
}

// =========================================================================
// 3. 右側真實加權六維度 AI 診斷面板
// =========================================================================
function renderDiagnosticPanel() {
  const panel = document.getElementById('diagnosticPanel');
  if (!panel) return;
  const s = appState.stocks.find(x => x.ticker === appState.selectedTicker) || appState.stocks[0];
  if (!s) return;

  const eff = getEffectiveScores(s);
  const score = calcCompositeScore(s);
  const daysToEarn = getDaysUntilEarnings(s.metrics?.nextEarningsDate);
  const earnSoon = daysToEarn !== null && daysToEarn >= 0 && daysToEarn <= 3;

  const dims = [
    { label: '基本面 (20%・含真實毛利/ROE)', val: eff.fundamentals },
    { label: '估值 (20%・含真實 P/E 與 52W)', val: eff.valuation },
    { label: '技術面 (20%・含 MA20/Wilder RSI)', val: eff.technicals },
    { label: '經濟護城河 (15%・AI質化評估)', val: eff.moat },
    { label: '財報動能 (15%・含上季 EPS 驚喜)', val: eff.earnings },
    { label: '總經催化劑 (10%・AI質化評估)', val: eff.macro }
  ];

  const mt = s.metrics || {};
  const td = s.technicalsData || {};

  panel.innerHTML = `
    <div class="flex items-start justify-between gap-3 border-b border-[#1E293B] pb-3">
      <div>
        <div class="flex items-center gap-2 flex-wrap">
          <span class="text-xl font-extrabold font-mono text-white">${escapeHtml(s.ticker)}</span>
          <span class="text-sm text-slate-300 font-semibold">${escapeHtml(s.name)}</span>
          <span class="px-2 py-0.5 rounded-full text-[11px] font-bold border ${getBadgeClasses(s.badgeTone)}">${escapeHtml(s.badgeText)}</span>
          ${earnSoon ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/25 text-amber-200 border border-amber-400/50">⚠️ 財報倒數 ${daysToEarn} 天</span>` : ''}
        </div>
        <p class="text-xs text-slate-400 mt-1">${escapeHtml(s.sector)}</p>
      </div>
      <div class="text-right shrink-0">
        <div class="text-[11px] text-slate-400">AI 綜合評分</div>
        <div class="text-2xl font-extrabold font-mono ${score >= 85 ? 'text-[#00D084]' : score >= 75 ? 'text-amber-300' : 'text-[#FF4D4F]'}">${score}<span class="text-xs text-slate-500">/100</span></div>
      </div>
    </div>

    <div class="grid grid-cols-3 gap-2 font-mono text-xs bg-[#0B0F17] border border-[#1E293B] rounded-xl p-2.5">
      <div>
        <div class="text-[11px] text-slate-400 font-sans">本益比 P/E</div>
        <div class="text-white font-bold mt-0.5">${mt.pe ? mt.pe.toFixed(1) + 'x' : '—'}</div>
      </div>
      <div>
        <div class="text-[11px] text-slate-400 font-sans">毛利率 / ROE</div>
        <div class="text-emerald-300 font-bold mt-0.5">${mt.grossMargin ? mt.grossMargin.toFixed(0) + '%' : '—'} / ${mt.roe ? mt.roe.toFixed(0) + '%' : '—'}</div>
      </div>
      <div>
        <div class="text-[11px] text-slate-400 font-sans">下次財報日</div>
        <div class="text-amber-300 font-bold mt-0.5">${escapeHtml(mt.nextEarningsDate || '查詢中')}</div>
      </div>
      <div>
        <div class="text-[11px] text-slate-400 font-sans">52週區間</div>
        <div class="text-slate-200 text-[11px] mt-0.5">${mt.low52 && mt.high52 ? `$${mt.low52.toFixed(0)}-$${mt.high52.toFixed(0)}` : '—'}</div>
      </div>
      <div>
        <div class="text-[11px] text-slate-400 font-sans">MA20 / RSI14</div>
        <div class="text-blue-300 text-[11px] mt-0.5">${td.ma20 ? `$${td.ma20.toFixed(1)}` : '—'} / ${td.rsi14 ? td.rsi14.toFixed(0) : '—'}</div>
      </div>
      <div>
        <div class="text-[11px] text-slate-400 font-sans">ATR14 / Beta</div>
        <div class="text-slate-200 text-[11px] mt-0.5">${td.atr14 ? `$${td.atr14.toFixed(1)}` : '—'} / ${mt.beta ? mt.beta.toFixed(2) : '—'}</div>
      </div>
    </div>

    <div class="space-y-2">
      ${dims.map(d => `
        <div>
          <div class="flex justify-between text-xs mb-1">
            <span class="text-slate-300">${d.label}</span>
            <span class="font-mono font-bold ${d.val >= 85 ? 'text-[#00D084]' : d.val >= 70 ? 'text-amber-300' : 'text-[#FF4D4F]'}">${d.val}</span>
          </div>
          <div class="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
            <div class="h-full rounded-full ${d.val >= 85 ? 'bg-[#00D084]' : d.val >= 70 ? 'bg-amber-400' : 'bg-[#FF4D4F]'}" style="width:${d.val}%"></div>
          </div>
        </div>
      `).join('')}
    </div>

    <div class="bg-[#0B0F17] border border-[#1E293B] rounded-xl p-3 space-y-2 text-xs">
      <div class="text-amber-300 font-bold">🔥 核心催化劑</div>
      <p class="text-slate-300 leading-relaxed">${escapeHtml(s.catalyst)}</p>
      <div class="pt-2 border-t border-[#1E293B] text-blue-300 font-bold flex items-center justify-between">
        <span>📌 90 天 GTC 操作策略</span>
        <button data-action="edit-instr" data-ticker="${escapeHtml(s.ticker)}" class="text-xs text-slate-400 hover:text-amber-300 underline cursor-pointer">✏️ 改指令</button>
      </div>
      <p class="text-slate-200 leading-relaxed">${escapeHtml(s.instruction)}</p>
    </div>

    <div class="grid grid-cols-3 gap-2 font-mono text-center text-xs">
      <div class="bg-[#0B0F17] border border-rose-500/30 rounded-xl p-2">
        <div class="text-[11px] text-slate-400 font-sans">防守停損</div>
        <div class="text-[#FF4D4F] font-bold mt-0.5">${fmtUSD(s.stopLoss)}</div>
      </div>
      <div class="bg-[#0B0F17] border border-emerald-500/30 rounded-xl p-2">
        <div class="text-[11px] text-slate-400 font-sans">GTC 買進</div>
        <div class="text-[#00D084] font-bold mt-0.5">${fmtUSD(s.buyTarget)}</div>
      </div>
      <div class="bg-[#0B0F17] border border-amber-500/30 rounded-xl p-2">
        <div class="text-[11px] text-slate-400 font-sans">GTC 賣出</div>
        <div class="text-amber-300 font-bold mt-0.5">${fmtUSD(s.sellTarget)}</div>
      </div>
    </div>

    <div class="flex gap-2">
      <button data-action="open-alert" data-ticker="${escapeHtml(s.ticker)}" class="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs transition cursor-pointer">
        📋 查看下單步驟與同步帳本
      </button>
      ${appState.stocks.length > 2 && !isMeaningfulHolding(s) ? `
        <button data-action="remove-stock" data-ticker="${escapeHtml(s.ticker)}" class="px-3 py-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-[#FF4D4F] border border-rose-500/30 text-xs font-bold cursor-pointer" title="移出觀察清單">
          🗑️
        </button>` : ''}
    </div>
  `;
}

// =========================================================================
// 4. TradingView 真實互動 K 線 + 圓餅圖 + 評分條 + 真實淨值曲線
// =========================================================================
function changeTvInterval(val) {
  appState.tvInterval = val;
  saveState(true);
  renderChartsSection(true);
}

function renderTradingViewWidget(ticker, interval, forceReload = false) {
  const container = document.getElementById('tradingview_chart_container');
  if (!container) return;
  if (!forceReload && lastTvSymbol === ticker && lastTvInterval === interval && container.children.length > 0) return;
  lastTvSymbol = ticker;
  lastTvInterval = interval;
  container.innerHTML = '';

  if (typeof TradingView === 'undefined' || !TradingView.widget) {
    container.innerHTML = `<div class="w-full h-full flex items-center justify-center text-xs text-slate-400 p-4">正在載入 TradingView K 線圖元件 (${escapeHtml(ticker)})...</div>`;
    return;
  }

  try {
    new TradingView.widget({
      autosize: true,
      symbol: ticker,
      interval: interval || 'D',
      timezone: 'Asia/Taipei',
      theme: 'dark',
      style: '1',
      locale: 'zh_TW',
      toolbar_bg: '#0B0F17',
      enable_publishing: false,
      hide_side_toolbar: false,
      allow_symbol_change: true,
      container_id: 'tradingview_chart_container'
    });
  } catch (e) {
    container.innerHTML = `<div class="w-full h-full flex items-center justify-center text-xs text-rose-300 p-4">TradingView 載入受限，請參考上方 GTC 防線價位。</div>`;
  }
}

// 共用圓餅圖 SVG 生成器（同時供明細分頁與持股帳本彈窗使用）
function buildDonutSvg(slices) {
  const total = slices.reduce((sum, x) => sum + Math.max(0, x.value), 0);
  if (total <= 0) {
    return `<svg viewBox="0 0 120 120" class="w-full h-full"><circle cx="60" cy="60" r="44" fill="none" stroke="#1E293B" stroke-width="18"/></svg>`;
  }
  const r = 44;
  const circ = 2 * Math.PI * r;
  let offset = 0;
  const paths = slices.filter(x => x.value > 0).map(s => {
    const frac = s.value / total;
    const dash = frac * circ;
    const el = `<circle cx="60" cy="60" r="${r}" fill="none" stroke="${s.color}" stroke-width="18" stroke-dasharray="${dash.toFixed(2)} ${(circ - dash).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 60 60)"/>`;
    offset += dash;
    return el;
  }).join('');
  return `<svg viewBox="0 0 120 120" class="w-full h-full"><circle cx="60" cy="60" r="${r}" fill="none" stroke="#1E293B" stroke-width="18"/>${paths}</svg>`;
}

function renderChartsSection(forceTv = false) {
  const s = appState.stocks.find(x => x.ticker === appState.selectedTicker) || appState.stocks[0];
  if (!s) return;

  const tabsEl = document.getElementById('l3StockTabs');
  if (tabsEl) {
    tabsEl.innerHTML = appState.stocks.map(st => `
      <button data-action="select-l3" data-ticker="${escapeHtml(st.ticker)}" class="px-2.5 py-1 rounded-lg text-xs font-mono font-bold border transition cursor-pointer ${st.ticker === s.ticker ? 'bg-blue-600 text-white border-blue-400' : 'bg-[#0B0F17] text-slate-300 border-[#1E293B] hover:border-slate-500'}">
        ${escapeHtml(st.ticker)}
      </button>
    `).join('');
  }

  const ivSel = document.getElementById('tvIntervalSelect');
  if (ivSel) ivSel.value = appState.tvInterval || 'D';

  const legEl = document.getElementById('l3ChartLegend');
  if (legEl) {
    legEl.innerHTML = `
      <span class="text-white font-bold">${escapeHtml(s.ticker)} 現價 ${fmtUSD(s.price)}</span>
      <span class="text-[#FF4D4F]">● 停損 ${fmtUSD(s.stopLoss)}</span>
      <span class="text-[#00D084]">● GTC 買點 ${fmtUSD(s.buyTarget)}</span>
      <span class="text-amber-300">● GTC 賣點 ${fmtUSD(s.sellTarget)}</span>
      <span class="text-slate-400 ml-auto">加權評分 ${calcCompositeScore(s)} 分</span>
    `;
  }

  renderTradingViewWidget(s.ticker, appState.tvInterval || 'D', forceTv);

  // 目前實際配置圓餅圖
  const m = computePortfolioMetrics();
  const currentSlices = [];
  appState.stocks.forEach((st, idx) => {
    const v = st.shares * st.price;
    if (v > 0 && isMeaningfulHolding(st)) {
      currentSlices.push({ label: st.ticker, value: v, color: CHART_COLORS[idx % CHART_COLORS.length] });
    }
  });
  if (m.cash > 0) currentSlices.push({ label: '現金', value: m.cash, color: '#64748B' });

  const curPie = document.getElementById('l3CurrentPieSvg');
  const curLeg = document.getElementById('l3CurrentPieLegend');
  if (curPie) curPie.innerHTML = buildDonutSvg(currentSlices);
  if (curLeg) {
    const tot = currentSlices.reduce((a, b) => a + b.value, 0) || 1;
    curLeg.innerHTML = currentSlices.map(sl => `
      <div class="flex items-center justify-between">
        <span class="flex items-center gap-1.5 text-slate-300"><span class="w-2 h-2 rounded-full" style="background:${sl.color}"></span>${escapeHtml(sl.label)}</span>
        <span class="text-white">${((sl.value / tot) * 100).toFixed(1)}%</span>
      </div>
    `).join('');
  }

  // AI 目標配置圓餅圖
  const targetSlices = [];
  let sumW = 0;
  appState.stocks.forEach((st, idx) => {
    const w = Number(st.targetWeight || 0);
    if (w > 0) {
      sumW += w;
      targetSlices.push({ label: st.ticker, value: w, color: CHART_COLORS[idx % CHART_COLORS.length] });
    }
  });
  if (sumW < 100) targetSlices.push({ label: '現金緩衝', value: 100 - sumW, color: '#64748B' });

  const tgtPie = document.getElementById('l3TargetPieSvg');
  const tgtLeg = document.getElementById('l3TargetPieLegend');
  if (tgtPie) tgtPie.innerHTML = buildDonutSvg(targetSlices);
  if (tgtLeg) {
    const tot = targetSlices.reduce((a, b) => a + b.value, 0) || 1;
    tgtLeg.innerHTML = targetSlices.map(sl => `
      <div class="flex items-center justify-between">
        <span class="flex items-center gap-1.5 text-slate-300"><span class="w-2 h-2 rounded-full" style="background:${sl.color}"></span>${escapeHtml(sl.label)}</span>
        <span class="text-amber-200">${((sl.value / tot) * 100).toFixed(0)}%</span>
      </div>
    `).join('');
  }

  // AI 綜合評分與波段空間柱狀圖
  const barBox = document.getElementById('l3BarChartContainer');
  if (barBox) {
    barBox.innerHTML = appState.stocks.map((st, idx) => {
      const score = calcCompositeScore(st);
      const upside = st.buyTarget > 0 ? ((st.sellTarget - st.buyTarget) / st.buyTarget) * 100 : 0;
      return `
        <div class="space-y-1">
          <div class="flex items-center justify-between text-xs font-mono">
            <span class="font-bold text-white">${escapeHtml(st.ticker)} <span class="text-slate-400 font-sans font-normal">${escapeHtml(st.name)}</span></span>
            <span class="text-slate-300">加權 <strong class="text-[#00D084]">${score}</strong> ｜ 空間 <strong class="text-amber-300">+${upside.toFixed(1)}%</strong></span>
          </div>
          <div class="w-full h-2.5 bg-slate-800 rounded-full overflow-hidden">
            <div class="h-full rounded-full" style="width:${score}%; background:${CHART_COLORS[idx % CHART_COLORS.length]}"></div>
          </div>
        </div>
      `;
    }).join('');
  }

  // 模擬帳戶真實淨值演進軌跡
  const eqBadge = document.getElementById('l3EquityBadge');
  if (eqBadge) {
    eqBadge.textContent = `${fmtSignedUSD(m.vsInitial)} (${fmtPct(m.vsInitialPct)})`;
    eqBadge.className = `font-mono text-xs px-2.5 py-1 rounded-full font-bold ${m.vsInitial >= 0 ? 'bg-emerald-500/15 text-[#00D084]' : 'bg-rose-500/15 text-[#FF4D4F]'}`;
  }
  const eqSvgBox = document.getElementById('l3EquityCurveSvg');
  if (eqSvgBox) {
    const pts = [...(appState.equityHistory || [])];
    const todayKey = new Date().toISOString().slice(0, 10);
    if (pts.length === 0 || pts[pts.length - 1].dateKey !== todayKey) {
      pts.push({ label: '目前即時', value: m.netWorth });
    } else {
      pts[pts.length - 1] = { ...pts[pts.length - 1], value: m.netWorth };
    }
    const vals = pts.map(p => p.value);
    const minV = Math.min(...vals) * 0.995;
    const maxV = Math.max(...vals) * 1.005;
    const span = Math.max(1, maxV - minV);
    const w = 600, h = 140, padX = 34, padY = 20;
    const coords = pts.map((p, i) => {
      const x = padX + (i / Math.max(1, pts.length - 1)) * (w - padX * 2);
      const y = h - padY - ((p.value - minV) / span) * (h - padY * 2);
      return { x, y, ...p };
    });
    const poly = coords.map(c => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
    const area = `${coords[0].x.toFixed(1)},${h - padY} ${poly} ${coords[coords.length - 1].x.toFixed(1)},${h - padY}`;
    eqSvgBox.innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" class="w-full h-full">
        <defs>
          <linearGradient id="eqGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#00D084" stop-opacity="0.35"/>
            <stop offset="100%" stop-color="#00D084" stop-opacity="0"/>
          </linearGradient>
        </defs>
        <polygon points="${area}" fill="url(#eqGrad)"/>
        <polyline points="${poly}" fill="none" stroke="#00D084" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
        ${coords.map((c, idx) => (coords.length <= 7 || idx === 0 || idx === coords.length - 1 || idx % Math.ceil(coords.length / 5) === 0) ? `
          <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="3.5" fill="#0B0F17" stroke="#00D084" stroke-width="2"/>
          <text x="${c.x.toFixed(1)}" y="${(c.y - 8).toFixed(1)}" text-anchor="middle" fill="#CBD5E1" font-size="9" font-family="JetBrains Mono">${fmtUSD(c.value)}</text>
          <text x="${c.x.toFixed(1)}" y="${h - 4}" text-anchor="middle" fill="#64748B" font-size="9">${escapeHtml(c.label)}</text>
        ` : `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="2.5" fill="#00D084"/>`).join('')}
      </svg>
    `;
  }
}