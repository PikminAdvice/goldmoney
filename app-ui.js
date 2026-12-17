// Gold有錢 - AI美股戰情室 v3.261217.1805
// 前端介面與互動模組：app-ui.js
// 職責：雙分頁畫面渲染、TradingView K 線、持股帳本、掛單差異一鍵更新 UI、
//      最新戰況巡檢（新聞 20 則＋報價時間差提醒）、系統設定、健康檢查、手勢互動與啟動流程

// =========================================================================
// 1. Toast 通知橫幅與雙分頁切換
// =========================================================================
let lastTvSymbol = '';
let lastTvInterval = '';
let lastBattleScanMs = 0;
let ptrRefreshing = false;

function showToast(msg, type = 'info') {
  const banner = document.getElementById('toastBanner');
  const content = document.getElementById('toastContent');
  const text = document.getElementById('toastText');
  if (!banner || !content || !text) return;
  text.textContent = msg;
  const styles = {
    success: 'bg-emerald-950/90 text-emerald-200 border-emerald-500/45',
    error: 'bg-rose-950/90 text-rose-200 border-rose-500/45',
    warning: 'bg-amber-950/90 text-amber-200 border-amber-500/45',
    info: 'bg-[#121926] text-slate-200 border-blue-500/40'
  };
  content.className = `rounded-xl px-4 py-2.5 text-xs sm:text-sm font-medium flex items-center justify-between border shadow-lg ${styles[type] || styles.info}`;
  banner.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => hideToast(), 4500);
}

function hideToast() {
  const banner = document.getElementById('toastBanner');
  if (banner) banner.classList.add('hidden');
}

function switchView(viewName, silent = false) {
  const target = viewName === 'detail' ? 'detail' : 'radar';
  appState.activeView = target;

  const radarEl = document.getElementById('viewRadar');
  const detailEl = document.getElementById('viewDetail');
  if (radarEl) radarEl.classList.toggle('hidden', target !== 'radar');
  if (detailEl) detailEl.classList.toggle('hidden', target !== 'detail');

  const btnRadar = document.getElementById('mainTabBtn-radar');
  const btnDetail = document.getElementById('mainTabBtn-detail');
  if (btnRadar) {
    btnRadar.className = target === 'radar'
      ? 'py-2 px-3 rounded-xl text-xs sm:text-sm font-bold transition cursor-pointer bg-purple-600 text-white shadow-sm'
      : 'py-2 px-3 rounded-xl text-xs sm:text-sm font-bold transition cursor-pointer text-slate-400 hover:text-white';
  }
  if (btnDetail) {
    btnDetail.className = target === 'detail'
      ? 'py-2 px-3 rounded-xl text-xs sm:text-sm font-bold transition cursor-pointer bg-blue-600 text-white shadow-sm'
      : 'py-2 px-3 rounded-xl text-xs sm:text-sm font-bold transition cursor-pointer text-slate-400 hover:text-white';
  }

  if (!silent) saveState(true);
  if (target === 'detail') {
    renderDetailView(true);
  } else {
    renderAll();
  }
}

function renderAll() {
  updateUndoButtonsUI();
  updatePendingBadgeUI();
  renderSystemHealthUI();
  renderAutoScheduleUI();
  renderLatestNotificationBanner();
  renderOrderDiffPanels();
  renderRadarView();
  if (appState.activeView === 'detail') renderDetailView(false);
}

function updatePendingBadgeUI() {
  const count = (appState.pendingOrders || []).length;
  const badge = document.getElementById('pendingNavBadge');
  if (!badge) return;
  if (count > 0) {
    badge.textContent = count;
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

function buildSparklineSvg(stock, isUp) {
  const arr = Array.isArray(stock.history30) ? stock.history30.filter(v => isFinite(v) && v > 0) : [];
  if (arr.length < 3) {
    return `<div class="px-2 py-1 rounded-lg bg-slate-800/80 border border-[#1E293B] text-[11px] text-slate-400 text-right shrink-0">真實軌跡累積中 (${arr.length}點)<br/><span class="text-blue-300 cursor-pointer underline" data-action="goto-kline" data-ticker="${escapeHtml(stock.ticker)}">看 TradingView K線</span></div>`;
  }
  const min = Math.min(...arr);
  const max = Math.max(...arr);
  const span = Math.max(0.01, max - min);
  const w = 110, h = 34;
  const pts = arr.map((v, i) => {
    const x = (i / (arr.length - 1)) * w;
    const y = h - 4 - ((v - min) / span) * (h - 8);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  const color = isUp ? '#00D084' : '#FF4D4F';
  const srcTag = stock.historySource === 'twelvedata' ? '30日真實日線' : `本機追蹤 ${arr.length}點`;
  return `
    <div class="flex flex-col items-end shrink-0">
      <svg viewBox="0 0 ${w} ${h}" class="w-28 h-9"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      <span class="text-[10px] text-slate-500 font-mono">${srcTag}</span>
    </div>
  `;
}

// =========================================================================
// 2. 分頁 A：決策雷達渲染（優先行動、雷達卡片、90 天 GTC 佇列）
// =========================================================================
function renderRadarView() {
  const m = computePortfolioMetrics();
  const plan = getTopPriorityPlan();

  const setText = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  setText('radarNetWorth', fmtUSD(m.netWorth));
  const diffEl = document.getElementById('radarDiff');
  if (diffEl) {
    diffEl.textContent = `${fmtSignedUSD(m.vsInitial)} (${fmtPct(m.vsInitialPct)})`;
    diffEl.className = `text-xs font-mono ml-1.5 ${m.vsInitial >= 0 ? 'text-[#00D084]' : 'text-[#FF4D4F]'}`;
  }
  setText('radarCash', fmtUSD(m.cash));

  const concLimit = Number(appState.settings?.maxSingleStockPct || 55);
  const offlineBanner = document.getElementById('offlineDemoBanner');
  if (offlineBanner) offlineBanner.classList.toggle('hidden', Boolean((appSecrets.finnhubApiKey || '').trim()));

  const concBanner = document.getElementById('concentrationHeroAlert');
  if (concBanner) {
    if (m.topHolding.stock && isMeaningfulHolding(m.topHolding.stock) && m.topHolding.pct > concLimit) {
      document.getElementById('concAlertTitle').textContent = `單股集中度過高：${m.topHolding.ticker} 佔總淨值 ${m.topHolding.pct.toFixed(1)}%（超過 ${concLimit}% 風控線）`;
      document.getElementById('concAlertDesc').textContent = `目前 ${m.topHolding.ticker} 市值約 ${fmtUSD(m.topHolding.value)}，單邊財報或突發消息將大幅衝擊整體帳戶。建議優先執行分批減碼、將單股權重降至 ${concLimit}% 以下。`;
      const actBtn = document.getElementById('concAlertActionBtn');
      if (actBtn) actBtn.onclick = () => openAlertModalForTicker(m.topHolding.ticker);
      concBanner.classList.remove('hidden');
    } else {
      concBanner.classList.add('hidden');
    }
  }

  const riskEl = document.getElementById('radarRiskBadge');
  if (riskEl) {
    if (m.topHolding.stock && isMeaningfulHolding(m.topHolding.stock) && m.topHolding.pct > concLimit) {
      riskEl.textContent = `⚠️ ${m.topHolding.ticker} 佔比 ${m.topHolding.pct.toFixed(1)}% (過集中)`;
      riskEl.className = 'px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-500/15 text-[#FF4D4F] border border-rose-500/30';
    } else if (m.topHolding.pct < 0.5 || !m.topHolding.stock || !isMeaningfulHolding(m.topHolding.stock)) {
      riskEl.textContent = '✅ 風險平衡（現金待機）';
      riskEl.className = 'px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-500/15 text-[#00D084] border border-emerald-500/30';
    } else {
      riskEl.textContent = `✅ 風險平衡 (${m.topHolding.ticker} ${m.topHolding.pct.toFixed(1)}%)`;
      riskEl.className = 'px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-500/15 text-[#00D084] border border-emerald-500/30';
    }
  }

  // 最優先操作卡片
  const hero = document.getElementById('radarHeroCard');
  if (hero) {
    const isBuy = plan.side === 'BUY';
    const isSell = plan.side === 'SELL';
    const isWatch = plan.side === 'WATCH';
    hero.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="px-3 py-1 rounded-full text-xs font-extrabold ${isBuy ? 'bg-[#00D084] text-slate-950' : isSell ? 'bg-amber-400 text-slate-950' : 'bg-slate-700 text-slate-200'}">${escapeHtml(plan.badge)}</span>
        <span class="text-xs font-mono text-slate-400">90 天 GTC 限價單指令</span>
      </div>
      <div>
        <h2 class="text-lg sm:text-xl font-extrabold text-white leading-snug">${escapeHtml(plan.title)}</h2>
        <p class="text-xs sm:text-sm text-slate-300 mt-1.5 leading-relaxed">${escapeHtml(plan.reason)}</p>
      </div>
      <div class="grid grid-cols-3 gap-2 font-mono text-xs">
        <div class="bg-[#0B0F17]/90 border border-[#1E293B] rounded-xl p-2.5">
          <div class="text-[11px] text-slate-400 font-sans">方向 / 股數</div>
          <div class="font-bold mt-0.5 ${isBuy ? 'text-[#00D084]' : isSell ? 'text-amber-300' : 'text-slate-400'}">${isWatch ? 'WATCH' : `${plan.side} ${fmtShares(plan.shares)}股`}</div>
        </div>
        <div class="bg-[#0B0F17]/90 border border-[#1E293B] rounded-xl p-2.5">
          <div class="text-[11px] text-slate-400 font-sans">建議限價</div>
          <div class="font-bold text-amber-300 mt-0.5">${fmtUSD(plan.price)}</div>
        </div>
        <div class="bg-[#0B0F17]/90 border border-[#1E293B] rounded-xl p-2.5">
          <div class="text-[11px] text-slate-400 font-sans">預估資金變動</div>
          <div class="font-bold mt-0.5 ${plan.estCashChange >= 0 ? 'text-[#00D084]' : 'text-slate-200'}">${isWatch ? '$0.00' : fmtSignedUSD(plan.estCashChange)}</div>
        </div>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <button data-action="open-alert" data-ticker="${escapeHtml(plan.ticker)}" class="py-2.5 px-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs transition cursor-pointer">
          📋 查看完整下單步驟
        </button>
        ${isWatch ? '' : `
        <button data-action="quick-pending" data-ticker="${escapeHtml(plan.ticker)}" data-side="${plan.side}" data-shares="${plan.shares}" data-price="${plan.price}" class="py-2.5 px-3 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/50 font-bold text-xs transition cursor-pointer">
          📌 我已掛單 (等待中)
        </button>
        <button data-action="prefill-ledger" data-ticker="${escapeHtml(plan.ticker)}" data-side="${plan.side}" data-shares="${plan.shares}" data-price="${plan.price}" class="py-2.5 px-3 rounded-xl bg-[#00D084] hover:bg-emerald-400 text-slate-950 font-bold text-xs transition cursor-pointer">
          ✅ 已成交 (填實價)
        </button>`}
      </div>
    `;
  }

  // 全方位波段雷達卡片
  const grid = document.getElementById('radarCardsGrid');
  if (grid) {
    grid.innerHTML = appState.stocks.map(s => {
      const chgPct = s.prevClose > 0 ? ((s.price - s.prevClose) / s.prevClose) * 100 : 0;
      const score = calcCompositeScore(s);
      const hasRealHold = isMeaningfulHolding(s);
      const isDust = !hasRealHold && Number(s.shares || 0) > 0;
      const pnl = hasRealHold ? (s.price - s.avgCost) * s.shares : 0;
      const pnlPct = (hasRealHold && s.avgCost > 0) ? ((s.price - s.avgCost) / s.avgCost) * 100 : 0;
      const isStopped = hasRealHold && s.stopLoss > 0 && s.price <= s.stopLoss;

      const lowBound = Math.min(s.stopLoss, s.buyTarget, s.price) * 0.96;
      const highBound = Math.max(s.sellTarget, s.price) * 1.04;
      const span = Math.max(1, highBound - lowBound);
      const pctOf = v => Math.min(98, Math.max(2, ((v - lowBound) / span) * 100));
      const stopPos = pctOf(s.stopLoss);
      const buyPos = pctOf(s.buyTarget);
      const sellPos = pctOf(s.sellTarget);
      const curPos = pctOf(s.price);
      const isPending = (appState.pendingOrders || []).some(o => o.ticker === s.ticker);

      const daysToEarn = getDaysUntilEarnings(s.metrics?.nextEarningsDate);
      const earnSoon = daysToEarn !== null && daysToEarn >= 0 && daysToEarn <= 3;
      const nextEarn = s.metrics?.nextEarningsDate ? `📅 財報 ${s.metrics.nextEarningsDate}` : '';
      const cool = evaluateCoolingStatus(s);

      return `
        <div class="bg-[#121926] border ${isStopped ? 'border-rose-500 shadow-lg shadow-rose-950/30' : 'border-[#1E293B]'} rounded-2xl p-4 space-y-3 flex flex-col justify-between">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-lg font-extrabold font-mono text-white">${escapeHtml(s.ticker)}</span>
                <span class="px-2 py-0.5 rounded-full text-[11px] font-bold border ${getBadgeClasses(s.badgeTone)}">${escapeHtml(s.badgeText)}</span>
                <span class="px-1.5 py-0.5 rounded-full text-[11px] font-mono font-bold bg-slate-800 text-emerald-300">${score}分</span>
                ${isPending ? '<span class="px-1.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-300">📌掛單中</span>' : ''}
                ${isStopped ? '<span class="px-1.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-600 text-white">🚨破停損</span>' : ''}
                ${earnSoon ? `<span class="px-1.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/25 text-amber-200 border border-amber-400/50">⚠️ 財報倒數${daysToEarn}天</span>` : ''}
                ${isDust ? '<span class="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-800 text-slate-400 border border-slate-700">碎股(視同空手)</span>' : ''}
                ${cool.isCooling ? '<span class="px-1.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-700 text-slate-200 border border-slate-500/60" title="' + escapeHtml(cool.reasons.join('・') || '長期觀望無催化') + '">💤 熱度偏低</span>' : ''}
              </div>
              <p class="text-xs text-slate-400 mt-0.5 truncate">${escapeHtml(s.name)} • ${escapeHtml(s.sector)}</p>
            </div>
            <div class="text-right shrink-0">
              <div class="text-xl font-extrabold font-mono text-white">${fmtUSD(s.price)}</div>
              <div class="text-xs font-mono font-semibold ${chgPct >= 0 ? 'text-[#00D084]' : 'text-[#FF4D4F]'}">${fmtPct(chgPct)}</div>
            </div>
          </div>

          <div class="bg-[#0B0F17] border border-[#1E293B] rounded-xl p-3 space-y-2.5">
            <div class="flex items-center justify-between gap-2">
              <div class="text-xs font-mono space-y-1">
                <div class="text-slate-400 font-sans flex items-center gap-2">
                  <span>90天 GTC 雷達</span>
                  ${nextEarn ? `<span class="text-[11px] ${earnSoon ? 'text-amber-300 font-bold' : 'text-amber-300/80'}">${escapeHtml(nextEarn)}</span>` : ''}
                </div>
                <div class="flex flex-wrap gap-2">
                  <span class="text-[#FF4D4F]">損 ${fmtUSD(s.stopLoss)}</span>
                  <span class="text-[#00D084]">買 ${fmtUSD(s.buyTarget)}</span>
                  <span class="text-amber-300">賣 ${fmtUSD(s.sellTarget)}</span>
                </div>
              </div>
              ${buildSparklineSvg(s, chgPct >= 0)}
            </div>

            <div class="relative h-2.5 rounded-full bg-slate-800 overflow-visible">
              <div class="absolute inset-y-0 left-0 rounded-l-full bg-rose-500/45" style="width:${stopPos}%"></div>
              <div class="absolute inset-y-0 bg-emerald-500/45" style="left:${stopPos}%; width:${Math.max(2, sellPos - stopPos)}%"></div>
              <div class="absolute inset-y-0 right-0 rounded-r-full bg-amber-500/45" style="left:${sellPos}%"></div>
              <div class="absolute -top-1 w-0.5 h-4 bg-rose-400" style="left:${stopPos}%"></div>
              <div class="absolute -top-1 w-0.5 h-4 bg-emerald-400" style="left:${buyPos}%"></div>
              <div class="absolute -top-1 w-0.5 h-4 bg-amber-300" style="left:${sellPos}%"></div>
              <div class="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-white border-2 border-blue-500 shadow-[0_0_10px_#60A5FA]" style="left:${curPos}%"></div>
            </div>
          </div>

          ${hasRealHold ? `
            <div class="flex items-center justify-between px-3 py-2 rounded-xl bg-[#0B0F17] border border-[#1E293B] text-xs font-mono">
              <span class="text-slate-300">持有 <strong class="text-white">${fmtShares(s.shares)}</strong> 股 (均價 ${fmtUSD(s.avgCost)})</span>
              <span class="${pnl >= 0 ? 'text-[#00D084]' : 'text-[#FF4D4F]'} font-bold">${fmtSignedUSD(pnl)} (${fmtPct(pnlPct)})</span>
            </div>
          ` : ''}

          ${cool.isCooling && appState.stocks.length > 2 ? `
            <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-800/75 border border-slate-600/60 text-[11px] text-slate-200">
              <span class="truncate">💤 <strong>冷卻提醒：</strong>${escapeHtml(cool.reasons.join('・') || '目前無明顯催化與動能')}，可評估移出騰出名額</span>
              <button type="button" data-action="remove-stock" data-ticker="${escapeHtml(s.ticker)}" class="px-2 py-1 rounded-lg bg-rose-500/25 hover:bg-rose-500/40 text-rose-200 font-bold cursor-pointer shrink-0">🗑️ 移出</button>
            </div>` : ''}
          <p class="text-xs text-slate-300 leading-relaxed">${escapeHtml(s.instruction)}</p>

          <div class="flex gap-2">
            <button data-action="open-alert" data-ticker="${escapeHtml(s.ticker)}" class="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs transition cursor-pointer">
              📋 查看下單指令
            </button>
            <button data-action="toggle-radar-detail" data-ticker="${escapeHtml(s.ticker)}" class="px-3 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-[#1E293B] text-xs font-semibold cursor-pointer">
              詳情/改價 ▼
            </button>
          </div>

          <div id="radarDetail-${escapeHtml(s.ticker)}" class="hidden pt-2.5 border-t border-[#1E293B] space-y-2.5 text-xs">
            <div class="flex items-center gap-2">
              <label class="text-slate-400 shrink-0">手動對齊現價 ($)：</label>
              <input type="number" step="0.01" value="${Number(s.price).toFixed(2)}" data-inline-price="${escapeHtml(s.ticker)}" class="flex-1 bg-[#0B0F17] border border-[#1E293B] rounded-lg px-2.5 py-1.5 font-mono text-white" />
              <button data-action="edit-instr" data-ticker="${escapeHtml(s.ticker)}" class="px-2.5 py-1.5 rounded-lg bg-amber-500/20 text-amber-300 border border-amber-500/35 font-bold cursor-pointer">✏️ 改指令</button>
            </div>
            <div class="text-xs text-slate-300 bg-[#0B0F17] rounded-lg p-2.5 border border-[#1E293B] space-y-1">
              <div><strong class="text-amber-300">催化劑：</strong>${escapeHtml(s.catalyst)}</div>
              ${s.metrics ? `<div class="font-mono text-[11px] text-slate-400 pt-1 border-t border-[#1E293B]">PE: ${s.metrics.pe ? s.metrics.pe.toFixed(1) : '—'} ｜ 毛利率: ${s.metrics.grossMargin ? s.metrics.grossMargin.toFixed(1) + '%' : '—'} ｜ 52W: ${s.metrics.low52 ? fmtUSD(s.metrics.low52) : '—'}~${s.metrics.high52 ? fmtUSD(s.metrics.high52) : '—'}</div>` : ''}
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  // 行動佇列
  const pillEl = document.getElementById('radarPhasePill');
  if (pillEl) {
    pillEl.textContent = plan.phaseLabel;
    pillEl.className = plan.phase === 1
      ? 'px-2.5 py-1 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/40 text-xs font-bold'
      : 'px-2.5 py-1 rounded-full bg-emerald-500/20 text-[#00D084] border border-emerald-500/40 text-xs font-bold';
  }

  const queueEl = document.getElementById('radarQueueList');
  if (queueEl) {
    const others = appState.stocks.filter(s => s.ticker !== plan.ticker);
    const heroPending = (appState.pendingOrders || []).some(o => o.ticker === plan.ticker && o.side === 'BUY');
    let runningCashLeft = m.freeCashAfterPending;
    if (plan.side === 'BUY' && !heroPending) {
      runningCashLeft = Math.max(0, runningCashLeft - Math.abs(plan.estCashChange || 0));
    }

    queueEl.innerHTML = others.map((s, idx) => {
      const intent = resolveStockOrderIntent(s);
      const isPending = (appState.pendingOrders || []).some(o => o.ticker === s.ticker);
      let actionTag = '';
      let marginHintHtml = '';
      let sidePill = '';

      if (intent.side === 'WATCH') {
        sidePill = '<span class="px-1.5 py-0.5 rounded text-[11px] font-mono font-bold bg-rose-500/20 text-[#FF4D4F]">WATCH 觀望</span>';
        actionTag = '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-500/20 text-[#FF4D4F] border border-rose-500/35">⛔ 暫緩觀察・勿接刀</span>';
      } else if (intent.side === 'SELL') {
        sidePill = `<span class="px-1.5 py-0.5 rounded text-[11px] font-mono font-bold bg-amber-500/20 text-amber-300">SELL 賣出 ${fmtShares(intent.shares)}股 @ ${fmtUSD(intent.price)}</span>`;
        actionTag = `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/40">💰 ${escapeHtml(intent.label)}（不佔現金）</span>`;
      } else {
        sidePill = `<span class="px-1.5 py-0.5 rounded text-[11px] font-mono font-bold bg-emerald-500/20 text-[#00D084]">BUY 買進 ${fmtShares(intent.shares)}股 @ ${fmtUSD(intent.price)} (${fmtUSD(intent.estAmt)})</span>`;
        if (plan.phase === 1) {
          actionTag = '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-800 text-slate-300 border border-slate-700">🔒 排隊等待・需等 STEP 1 賣出解鎖現金</span>';
        } else if (isPending) {
          actionTag = '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">📌 已計入預留現金・等待成交中</span>';
        } else if (intent.estAmt <= runningCashLeft + 0.01) {
          runningCashLeft = Math.max(0, runningCashLeft - intent.estAmt);
          actionTag = `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/20 text-[#00D084] border border-emerald-500/40">⚡ 現金足夠・可同時掛出（掛後剩 ${fmtUSD(runningCashLeft)}）</span>`;
        } else {
          const shortfall = Math.max(0, intent.estAmt - runningCashLeft);
          actionTag = `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/40">🔒 現金不足（缺 ${fmtUSD(shortfall)}）・預設不開融資</span>`;
          const mHint = evaluateTacticalMarginHint(s, shortfall, m);
          if (mHint) {
            marginHintHtml = `<div class="mt-1.5 px-2.5 py-1.5 rounded-lg bg-purple-500/15 border border-purple-500/35 text-xs text-purple-200 leading-relaxed">${escapeHtml(mHint.text)}</div>`;
          }
        }
      }

      return `
        <div class="bg-[#0B0F17] border border-[#1E293B] rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="space-y-1.5 flex-1 min-w-0">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="font-mono font-bold text-white text-sm">STEP ${idx + 2} • ${escapeHtml(s.ticker)} (${escapeHtml(s.name)})</span>
              ${sidePill}
              ${actionTag}
            </div>
            <p class="text-xs text-slate-300 leading-relaxed">${escapeHtml(s.instruction)}</p>
            <div class="text-xs font-mono text-slate-400">
              現價 ${fmtUSD(s.price)} ｜ 買點 <span class="text-[#00D084]">${fmtUSD(s.buyTarget)}</span> ｜ 賣點 <span class="text-amber-300">${fmtUSD(s.sellTarget)}</span> ｜ 停損 <span class="text-[#FF4D4F]">${fmtUSD(s.stopLoss)}</span>
            </div>
            ${marginHintHtml}
          </div>
          <div class="flex sm:flex-col gap-1.5 shrink-0">
            <button data-action="open-alert" data-ticker="${escapeHtml(s.ticker)}" class="flex-1 px-3 py-2 rounded-lg bg-blue-600/25 hover:bg-blue-600/40 text-blue-200 border border-blue-500/35 text-xs font-bold cursor-pointer whitespace-nowrap">
              下單步驟
            </button>
            <button data-action="edit-instr" data-ticker="${escapeHtml(s.ticker)}" class="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs cursor-pointer whitespace-nowrap">
              ✏️ 改指令
            </button>
          </div>
        </div>
      `;
    }).join('');
  }
}

// =========================================================================
// 3. 分頁 B：完整明細、六維診斷、TradingView K 線與視覺化圖表
// =========================================================================
function renderDetailView(forceTv = false) {
  const m = computePortfolioMetrics();
  const plan = getTopPriorityPlan();

  const setText = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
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

  setText('kpiCash', fmtUSD(m.cash));
  setText('kpiHoldingsVal', fmtUSD(m.holdingsValue));
  setText('kpiCashRatioText', `${m.exposurePct.toFixed(1)}% / ${m.cashPct.toFixed(1)}%`);
  const expBar = document.getElementById('kpiExposureBar');
  if (expBar) expBar.style.width = `${Math.min(100, Math.max(0, m.exposurePct)).toFixed(1)}%`;

  setText('kpiTopHolding', `${m.topHolding.ticker} ${m.topHolding.pct.toFixed(1)}%（建議 ≤ 50%）`);
  const concBar = document.getElementById('kpiConcBar');
  const concBadge = document.getElementById('kpiConcBadge');
  const concAdvice = document.getElementById('kpiConcAdvice');
  if (concBar && concBadge && concAdvice) {
    const concLim = Number(appState.settings?.maxSingleStockPct || 55);
    concBar.style.width = `${Math.min(100, m.topHolding.pct).toFixed(1)}%`;
    if (m.topHolding.pct > concLim) {
      concBar.className = 'h-full bg-[#FF4D4F] rounded-full transition-all duration-300';
      concBadge.textContent = '單股過集中';
      concBadge.className = 'px-2 py-0.5 rounded-full bg-rose-500/20 text-[#FF4D4F] font-semibold text-[11px]';
      concAdvice.textContent = `目前 ${m.topHolding.ticker} 權重過高，建議減碼至 ${concLim}% 以下以降低單邊財報衝擊。`;
    } else {
      concBar.className = 'h-full bg-[#00D084] rounded-full transition-all duration-300';
      concBadge.textContent = '配置健康';
      concBadge.className = 'px-2 py-0.5 rounded-full bg-emerald-500/20 text-[#00D084] font-semibold text-[11px]';
      concAdvice.textContent = '單一標的風險已有效分散，適合持續執行多檔波段循環。';
    }
  }

  const prioBox = document.getElementById('kpiPriorityBox');
  if (prioBox) {
    prioBox.innerHTML = `
      <div class="text-sm font-bold text-white leading-snug">${escapeHtml(plan.title)}</div>
      <p class="text-xs text-slate-300 mt-1.5 leading-relaxed line-clamp-3">${escapeHtml(plan.reason)}</p>
    `;
  }
  const prioBtn = document.getElementById('kpiPriorityBtn');
  if (prioBtn) prioBtn.onclick = () => openAlertModalForTicker(plan.ticker);

  renderWatchlist();
  renderDiagnosticPanel();
  renderChartsSection(forceTv);
}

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

    return `
      <tr id="row-${escapeHtml(s.ticker)}" data-action="select-stock" data-ticker="${escapeHtml(s.ticker)}" class="cursor-pointer transition ${isSel ? 'bg-blue-500/10' : 'hover:bg-slate-800/40'}">
        <td class="py-3 px-3.5">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="font-mono font-bold text-white text-sm">${escapeHtml(s.ticker)}</span>
            <span class="px-1.5 py-0.5 rounded-md text-[11px] font-bold border ${getBadgeClasses(s.badgeTone)}">${escapeHtml(s.badgeText)}</span>
            ${s.isLive ? '<span class="px-1 py-0.2 rounded text-[10px] font-mono font-bold bg-emerald-500/20 text-[#00D084]">LIVE</span>' : ''}
            ${pendingForStock.length > 0 ? '<span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300">📌掛單中</span>' : ''}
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

function renderDiagnosticPanel() {
  const panel = document.getElementById('diagnosticPanel');
  if (!panel) return;
  const s = appState.stocks.find(x => x.ticker === appState.selectedTicker) || appState.stocks[0];
  if (!s) return;

  const eff = getEffectiveScores(s);
  const score = calcCompositeScore(s);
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
        <div class="text-amber-300 font-bold mt-0.5">${mt.nextEarningsDate || '查詢中'}</div>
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

  const m = computePortfolioMetrics();
  const currentSlices = [];
  appState.stocks.forEach((st, idx) => {
    const v = st.shares * st.price;
    if (v > 0) currentSlices.push({ label: st.ticker, value: v, color: CHART_COLORS[idx % CHART_COLORS.length] });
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

function handleInlinePriceChange(ticker, rawVal) {
  const val = parseFloat(rawVal);
  if (isNaN(val) || val <= 0) return;
  const s = appState.stocks.find(x => x.ticker === ticker);
  if (!s || Math.abs(s.price - val) < 0.0001) return;
  pushUndoSnapshot(`修改 ${ticker} 現價為 ${fmtUSD(val)}`);
  s.price = Number(val.toFixed(2));
  appendLocalPricePoint(s, s.price);
  recordEquitySnapshot();
  saveState();
  renderAll();
  checkPriceAlertTriggers(s);
  showToast(`已更新 ${ticker} 現價至 ${fmtUSD(s.price)}（估值與技術分已動態重算）`, 'success');
}

// =========================================================================
// 4. 掛單差異自動比對渲染（單筆與批次一鍵更新）
// =========================================================================
function buildOrderDiffCardInnerHtml(diffs, compact = false) {
  const pendingDiffCount = diffs.filter(d => d.type === 'UPDATE_PENDING' || d.type === 'CANCEL_PENDING').length;
  const snapTime = appState.previousAiSnapshot?.capturedAt ? `對照基準：${appState.previousAiSnapshot.capturedAt}` : '即時對照現有掛單';
  return `
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 pb-2.5">
      <div>
        <h3 class="${compact ? 'text-xs sm:text-sm' : 'text-sm sm:text-base'} font-extrabold text-amber-300 flex items-center gap-1.5">
          <span>🔍</span> 新舊掛單指示差異自動比對（發現 ${diffs.length} 筆差異）
        </h3>
        <p class="text-[11px] text-slate-400 mt-0.5">${escapeHtml(snapTime)} • 點擊右側按鈕即可自動更新掛單數字，免手動修改</p>
      </div>
      ${diffs.length >= 2 || pendingDiffCount >= 1 ? `
        <button type="button" data-action="sync-all-order-diffs" class="px-3 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold text-xs cursor-pointer shadow transition active:scale-95">
          ⚡ 全部差異一鍵更新
        </button>` : ''}
    </div>
    <div class="space-y-2.5">
      ${diffs.map(d => {
        const isUpdate = d.type === 'UPDATE_PENDING';
        const isCancel = d.type === 'CANCEL_PENDING';
        const tagHtml = isUpdate
          ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-500/25 text-amber-300 border border-amber-400/50">⚠️ 已掛單數字不同</span>'
          : isCancel
            ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-500/25 text-rose-300 border border-rose-400/50">🛑 AI 建議撤單</span>'
            : '<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-blue-500/25 text-blue-300 border border-blue-400/50">✨ 新舊 AI 指示異動</span>';

        const oldText = d.oldSide === 'WATCH'
          ? 'WATCH 觀望'
          : `${d.oldSide} ${fmtShares(d.oldShares)} 股 @ ${fmtUSD(d.oldPrice)}`;
        const newText = d.newSide === 'WATCH'
          ? 'WATCH 暫緩觀察（勿掛單）'
          : `${d.newSide} ${fmtShares(d.newShares)} 股 @ ${fmtUSD(d.newPrice)}`;

        let actionBtnHtml = '';
        if (isUpdate) {
          actionBtnHtml = `
            <button type="button" data-action="sync-pending-diff" data-order-id="${escapeHtml(d.orderId)}" class="px-3 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold text-xs cursor-pointer shadow-md transition active:scale-95 whitespace-nowrap">
              ⚡ 一鍵更新此掛單數字
            </button>`;
        } else if (isCancel) {
          actionBtnHtml = `
            <button type="button" data-action="cancel-pending-diff" data-order-id="${escapeHtml(d.orderId)}" class="px-3 py-2 rounded-xl bg-rose-500 hover:bg-rose-400 text-white font-extrabold text-xs cursor-pointer shadow-md transition active:scale-95 whitespace-nowrap">
              🗑️ 一鍵撤銷此掛單
            </button>`;
        } else {
          actionBtnHtml = `
            <div class="flex items-center gap-1.5 flex-wrap">
              ${(d.newSide === 'BUY' || d.newSide === 'SELL') && d.newShares > 0 ? `
                <button type="button" data-action="apply-new-ai-pending" data-ticker="${escapeHtml(d.ticker)}" data-diff-key="${escapeHtml(d.diffKey)}" class="px-3 py-2 rounded-xl bg-[#00D084] hover:bg-emerald-400 text-slate-950 font-extrabold text-xs cursor-pointer shadow transition active:scale-95 whitespace-nowrap">
                  📌 一鍵按新數字登記掛單
                </button>` : ''}
              <button type="button" data-action="dismiss-ai-diff" data-diff-key="${escapeHtml(d.diffKey)}" class="px-2.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold cursor-pointer whitespace-nowrap">
                ✓ 已知悉
              </button>
            </div>`;
        }

        return `
          <div class="bg-[#0B0F17] border border-[#1E293B] rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div class="space-y-1.5 min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="font-mono font-extrabold text-white text-sm">${escapeHtml(d.ticker)}</span>
                <span class="text-xs text-slate-400">${escapeHtml(d.name)}</span>
                ${tagHtml}
                <span class="px-1.5 py-0.5 rounded bg-slate-800 text-amber-200 font-mono text-[10px]">${escapeHtml(d.deltaSummary)}</span>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5 font-mono text-xs">
                <div class="px-2.5 py-1.5 rounded-lg bg-slate-900/90 border border-slate-800 text-slate-400">
                  <span class="text-[10px] font-sans text-slate-500 block">${d.type === 'AI_INSTRUCTION_CHANGED' ? '舊 AI 指示' : '舊掛單（目前等待中）'}</span>
                  <span class="line-through decoration-rose-400/70">${escapeHtml(oldText)}</span>
                </div>
                <div class="px-2.5 py-1.5 rounded-lg bg-emerald-950/35 border border-emerald-500/35 text-emerald-200 font-bold">
                  <span class="text-[10px] font-sans text-emerald-400/80 block">最新 AI 指示</span>
                  <span>${escapeHtml(newText)}</span>
                </div>
              </div>
              <div class="px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-100 leading-relaxed">
                <span class="font-bold text-amber-300">💡 調整原因：</span>${escapeHtml(d.changeReason || 'AI 依據最新盤勢調整掛單區間')}
              </div>
            </div>
            <div class="shrink-0 flex items-center justify-end">
              ${actionBtnHtml}
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function renderOrderDiffPanels() {
  const diffs = computeOrderDiffs();
  const radarCard = document.getElementById('orderDiffRadarCard');
  const battleBox = document.getElementById('battleOrderDiffBox');

  if (diffs.length === 0) {
    if (radarCard) radarCard.classList.add('hidden');
    if (battleBox) battleBox.classList.add('hidden');
    return;
  }
  if (radarCard) {
    radarCard.innerHTML = buildOrderDiffCardInnerHtml(diffs, false);
    radarCard.classList.remove('hidden');
  }
  if (battleBox) {
    battleBox.innerHTML = buildOrderDiffCardInnerHtml(diffs, true);
    battleBox.classList.remove('hidden');
  }
}

// =========================================================================
// 5. 買賣點彈窗、新增觀察股、修改單檔 GTC 指令
// =========================================================================
function openAlertModalForTicker(ticker, customTitle = null, isStopLossAlert = false) {
  const s = appState.stocks.find(x => x.ticker === ticker);
  if (!s) return;

  const m = computePortfolioMetrics();
  const intent = isStopLossAlert
    ? { side: 'SELL', shares: Number(s.shares.toFixed(5)), price: s.price, estAmt: s.shares * s.price, label: '緊急停損出場', isHeldSell: true }
    : resolveStockOrderIntent(s);

  const isSell = intent.side === 'SELL';
  const isBuy = intent.side === 'BUY';
  const isWatch = intent.side === 'WATCH';

  currentAlertContext = isWatch ? null : {
    ticker: s.ticker,
    side: intent.side,
    shares: intent.shares,
    price: intent.price
  };

  const tagEl = document.getElementById('alertTag');
  const titleEl = document.getElementById('alertTitle');
  const guardBox = document.getElementById('alertCashGuardBox');
  const btnPending = document.getElementById('alertBtnPending');
  const btnFilled = document.getElementById('alertBtnFilled');

  if (isStopLossAlert) {
    tagEl.textContent = '🚨 緊急風控・已觸及防守停損線';
    tagEl.className = 'text-xs font-bold uppercase tracking-wider text-[#FF4D4F]';
    titleEl.textContent = customTitle || `🚨 ${s.ticker} 跌破停損價 ${fmtUSD(s.stopLoss)}！`;
  } else if (isWatch) {
    tagEl.textContent = '90天 GTC 觀望狀態（暫不建議下單）';
    tagEl.className = 'text-xs font-bold uppercase tracking-wider text-slate-400';
    titleEl.textContent = customTitle || `${s.ticker}（${s.name}）目前暫緩觀察`;
  } else if (isSell) {
    tagEl.textContent = `90天 GTC ${intent.label}（不佔現金）`;
    tagEl.className = 'text-xs font-bold uppercase tracking-wider text-amber-400';
    titleEl.textContent = customTitle || `限價賣出 ${s.ticker} ${fmtShares(intent.shares)} 股 @ ${fmtUSD(intent.price)}`;
  } else {
    tagEl.textContent = '90天 GTC 關鍵買進佈局訊號';
    tagEl.className = 'text-xs font-bold uppercase tracking-wider text-[#00D084]';
    titleEl.textContent = customTitle || `限價買進 ${s.ticker} ${fmtShares(intent.shares)} 股 @ ${fmtUSD(intent.price)}`;
  }

  document.getElementById('alertSummaryCard').innerHTML = `
    <div class="flex justify-between"><span class="text-slate-400">標的 / 現價</span><span class="font-mono text-white font-bold">${escapeHtml(s.ticker)} (${escapeHtml(s.name)}) • ${fmtUSD(s.price)}</span></div>
    <div class="flex justify-between"><span class="text-slate-400">判定方向 / 狀態</span><span class="font-mono font-bold ${isStopLossAlert ? 'text-[#FF4D4F]' : isSell ? 'text-amber-300' : isBuy ? 'text-[#00D084]' : 'text-rose-300'}">${isSell ? 'SELL 賣出' : isBuy ? 'BUY 買進' : 'WATCH 觀望'}（${escapeHtml(intent.label)}）</span></div>
    ${isWatch ? '' : `<div class="flex justify-between"><span class="text-slate-400">建議限價 / 股數</span><span class="font-mono text-amber-300 font-bold">${fmtUSD(intent.price)} × ${fmtShares(intent.shares)} 股（${fmtUSD(intent.estAmt)}）</span></div>`}
    <div class="flex justify-between"><span class="text-slate-400">防守停損 / 目標賣點</span><span class="font-mono"><span class="text-[#FF4D4F]">${fmtUSD(s.stopLoss)}</span> / <span class="text-[#00D084]">${fmtUSD(s.sellTarget)}</span></span></div>
    <p class="pt-2 border-t border-[#1E293B] text-slate-300 leading-relaxed">${escapeHtml(s.instruction)}</p>
  `;

  guardBox.classList.add('hidden');
  if (isStopLossAlert) {
    guardBox.className = 'rounded-xl p-3 text-xs leading-relaxed border bg-rose-950/70 border-rose-500 text-rose-200';
    guardBox.textContent = `🚨 停損風控優先：現價 ${fmtUSD(s.price)} 已低於或等於防守停損 ${fmtUSD(s.stopLoss)}，請優先確認是否減碼或全數出場保護帳戶淨值。`;
    guardBox.classList.remove('hidden');
  } else if (isBuy && intent.estAmt > m.freeCashAfterPending + 0.01) {
    const shortfall = intent.estAmt - m.freeCashAfterPending;
    const mHint = evaluateTacticalMarginHint(s, shortfall, m);
    guardBox.className = 'rounded-xl p-3 text-xs leading-relaxed border bg-rose-950/50 border-rose-500/45 text-rose-200 space-y-1.5';
    guardBox.innerHTML = `
      <div>⚠️ <strong>預設 100% 現金制提醒：</strong>此筆買單需 ${fmtUSD(intent.estAmt)}，但目前扣除已掛單預留後僅剩現金 ${fmtUSD(m.freeCashAfterPending)}（短缺 ${fmtUSD(shortfall)}）。建議先等待賣單回收現金或調降買進股數。</div>
      ${mHint ? `<div class="pt-1.5 border-t border-rose-500/30 text-purple-200">${escapeHtml(mHint.text)}</div>` : ''}
    `;
    guardBox.classList.remove('hidden');
  } else if (isSell) {
    guardBox.className = 'rounded-xl p-3 text-xs leading-relaxed border bg-amber-500/10 border-amber-500/35 text-amber-200';
    guardBox.textContent = `💰 這是針對你現有持股（${fmtShares(s.shares)} 股）的賣出掛單，不會消耗任何現金，成交後預計回收約 ${fmtUSD(intent.estAmt)} 現金。`;
    guardBox.classList.remove('hidden');
  }

  const steps = isWatch
    ? [
        `目前策略將 ${s.ticker} 列為「暫緩觀察」，不建議進場買進。`,
        `請持續關注關鍵價位：防守支撐 ${fmtUSD(s.buyTarget)} / 轉強觀察 ${fmtUSD(s.sellTarget)}。`,
        `可隨時點擊上方「最新戰況」重新掃描基本面、新聞與 AI 評估。`
      ]
    : isSell
      ? [
          `確認你目前持有 ${s.ticker} ${fmtShares(s.shares)} 股（賣單不佔現金）。`,
          `開啟券商模擬帳戶 → 選擇 ${s.ticker} → 點選「賣出 (Sell)」。`,
          `委託類別選「限價單 (Limit)」，股數填 ${fmtShares(intent.shares)} 股，委託價填 ${fmtUSD(intent.price)}。`,
          `有效期限選「90 天有效 (GTC)」，送出後點「📌 我已掛單」追蹤；成交後點「✅ 已成交」輸入真實賣價。`
        ]
      : [
          `確認帳戶剩餘可用真實現金足夠 ${fmtUSD(intent.estAmt)}（目前剩餘 ${fmtUSD(m.freeCashAfterPending)}，預設 100% 現金制）。`,
          `開啟券商模擬帳戶 → 選擇 ${s.ticker} → 點選「買進 (Buy)」。`,
          `委託類別選「限價單 (Limit)」，股數填 ${fmtShares(intent.shares)} 股，限價填 ${fmtUSD(intent.price)}，效期選「90 天 GTC」。`,
          `買進成交並回填帳本後，系統將立刻跳出階段 2 指示視窗，協助確認最新停利賣單 @ ${fmtUSD(s.sellTarget)}（跌破 ${fmtUSD(s.stopLoss)} 防守）。`
        ];

  document.getElementById('alertStepsList').innerHTML = steps.map(st => `<li>${escapeHtml(st)}</li>`).join('');
  if (btnPending) btnPending.classList.toggle('hidden', isWatch);
  if (btnFilled) btnFilled.classList.toggle('hidden', isWatch);
  document.getElementById('tradeAlertModal').classList.remove('hidden');
}

function closeAlertModal() {
  document.getElementById('tradeAlertModal').classList.add('hidden');
}

function markAlertAsPending() {
  if (!currentAlertContext) return;
  const { ticker, side, shares, price } = currentAlertContext;
  quickMarkPending(ticker, side, shares, price);
  closeAlertModal();
}

function applyAlertToSimulator() {
  if (!currentAlertContext) return;
  const { ticker, side, shares, price } = currentAlertContext;
  closeAlertModal();
  openLedgerWithPrefill(ticker, side, shares, price);
}

function toggleAddStockModal(show) {
  const modal = document.getElementById('addStockModal');
  if (modal) modal.classList.toggle('hidden', !show);
  if (show) {
    const resBox = document.getElementById('newStockScreenResult');
    if (resBox) { resBox.innerHTML = ''; resBox.classList.add('hidden'); }
  }
}

async function runNewStockHealthCheck() {
  const ticker = sanitizeTicker(document.getElementById('newTicker')?.value);
  const resBox = document.getElementById('newStockScreenResult');
  const btn = document.getElementById('btnScreenNewStock');
  if (!ticker) {
    showToast('請先輸入正確的美股代號（如 TSM、AMD）。', 'warning');
    return;
  }
  const fk = (appSecrets.finnhubApiKey || '').trim();
  if (!fk) {
    showToast('請先在「⚙️ 設定」填入 Finnhub API Key 才能抓真實報價健檢。', 'warning');
    return;
  }

  const oldTxt = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳ 健檢中...'; }
  if (resBox) {
    resBox.classList.remove('hidden');
    resBox.innerHTML = `<div class="text-slate-300">正在抓取 ${escapeHtml(ticker)} 即時報價、財報、近 7 日熱度新聞與 AI 評估...</div>`;
  }

  try {
    const today = new Date().toISOString().slice(0, 10);
    const from7 = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const [qRes, profRes, metRes, newsRes] = await Promise.all([
      fetch(`https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(ticker)}&token=${encodeURIComponent(fk)}`).then(r => r.ok ? r.json() : null).catch(() => null),
      fetch(`https://finnhub.io/api/v1/stock/profile2?symbol=${encodeURIComponent(ticker)}&token=${encodeURIComponent(fk)}`).then(r => r.ok ? r.json() : null).catch(() => null),
      fetch(`https://finnhub.io/api/v1/stock/metric?symbol=${encodeURIComponent(ticker)}&metric=all&token=${encodeURIComponent(fk)}`).then(r => r.ok ? r.json() : null).catch(() => null),
      fetch(`https://finnhub.io/api/v1/company-news?symbol=${encodeURIComponent(ticker)}&from=${from7}&to=${today}&token=${encodeURIComponent(fk)}`).then(r => r.ok ? r.json() : null).catch(() => null)
    ]);

    const px = Number(qRes?.c || 0);
    if (!(px > 0)) throw new Error(`找不到 ${ticker} 的有效美股報價，請確認代號是否正確。`);
    const compName = profRes?.name || ticker;
    const mObj = metRes?.metric || {};
    const pe = mObj.peTTM || mObj.forwardPE || null;
    const gm = mObj.grossMarginTTM || null;
    const high52 = mObj['52WeekHigh'] || null;
    const low52 = mObj['52WeekLow'] || null;
    const newsList = Array.isArray(newsRes) ? [...newsRes].sort((a, b) => (b.datetime || 0) - (a.datetime || 0)) : [];
    const newsCnt = newsList.length;

    document.getElementById('newTicker').value = ticker;
    document.getElementById('newName').value = compName;
    document.getElementById('newPrice').value = px.toFixed(2);
    document.getElementById('newBuy').value = (px * 0.96).toFixed(2);
    document.getElementById('newSell').value = (px * 1.07).toFixed(2);
    const stopInp = document.getElementById('newStop');
    if (stopInp) stopInp.value = (px * 0.90).toFixed(2);

    let aiHtml = '';
    if ((appSecrets.geminiApiKey || '').trim()) {
      const headlines = newsList.slice(0, 5).map(n => n.headline).join('；') || '近7日無重大新聞';
      const screenPrompt = `你是美股波段顧問，請評估「${ticker} (${compName})」是否值得納入波段觀察名單（只做有流動性、有討論熱度與波段空間的標的）。
數據：現價 $${px.toFixed(2)}，P/E: ${pe ? pe.toFixed(1) : 'NA'}，毛利率: ${gm ? gm.toFixed(1) + '%' : 'NA'}，52週區間: $${low52 || 'NA'}-$${high52 || 'NA'}，近7日新聞數: ${newsCnt}則，重點新聞: ${headlines}。
請只輸出純 JSON（不加 markdown 圍欄）：
{"verdict":"推薦加入 或 暫緩觀望","score":82,"buyTarget":${(px * 0.96).toFixed(2)},"sellTarget":${(px * 1.07).toFixed(2)},"stopLoss":${(px * 0.90).toFixed(2)},"catalyst":"25字內核心催化劑","reason":"50字內白話評估熱度、風險與是否值得操作"}`;
      try {
        const { text, modelUsed } = await callGeminiWithFallback(screenPrompt, true);
        const ev = extractJsonObject(text);
        if (ev.buyTarget > 0 && ev.sellTarget > ev.buyTarget) {
          document.getElementById('newBuy').value = Number(ev.buyTarget).toFixed(2);
          document.getElementById('newSell').value = Number(ev.sellTarget).toFixed(2);
          if (stopInp && ev.stopLoss > 0 && ev.stopLoss < ev.buyTarget) stopInp.value = Number(ev.stopLoss).toFixed(2);
        }
        if (ev.catalyst) document.getElementById('newCatalyst').value = ev.catalyst;
        const okRec = String(ev.verdict || '').includes('推薦');
        aiHtml = `
          <div class="pt-1.5 border-t border-[#1E293B] space-y-1">
            <div class="flex items-center justify-between">
              <span class="px-2 py-0.5 rounded-full font-extrabold text-[11px] ${okRec ? 'bg-emerald-500/20 text-[#00D084]' : 'bg-amber-500/20 text-amber-300'}">${escapeHtml(ev.verdict || 'AI 評估')} (${Number(ev.score || 75)}分)</span>
              <span class="text-[10px] text-slate-500 font-mono">${escapeHtml(modelUsed)}</span>
            </div>
            <p class="text-slate-200 leading-relaxed">${escapeHtml(ev.reason || '')}</p>
          </div>`;
      } catch (aiErr) {
        aiHtml = `<div class="pt-1 text-amber-300">⚠️ AI 健檢暫時無法連線（已先幫你填好即時市價與預設區間）：${escapeHtml(aiErr.message.slice(0, 90))}</div>`;
      }
    } else {
      aiHtml = `<div class="pt-1 text-slate-400">未設 Gemini Key，已自動填入即時市價與預設區間。</div>`;
    }

    const heatTag = newsCnt <= 1
      ? '<span class="text-rose-300 font-bold">⚠️ 熱度偏低（7日僅 ' + newsCnt + ' 則新聞）</span>'
      : '<span class="text-[#00D084] font-bold">🔥 有討論熱度（7日 ' + newsCnt + ' 則新聞）</span>';

    if (resBox) {
      resBox.innerHTML = `
        <div class="flex items-center justify-between font-mono">
          <span class="font-bold text-white">${escapeHtml(ticker)} • ${fmtUSD(px)}</span>
          <span>${heatTag}</span>
        </div>
        <div class="text-[11px] font-mono text-slate-400">
          P/E: ${pe ? pe.toFixed(1) + 'x' : '—'} ｜ 毛利率: ${gm ? gm.toFixed(1) + '%' : '—'} ｜ 52W: ${low52 ? '$' + low52.toFixed(0) : '—'}~${high52 ? '$' + high52.toFixed(0) : '—'}
        </div>
        ${aiHtml}
      `;
    }
  } catch (err) {
    if (resBox) resBox.innerHTML = `<div class="text-rose-300">❌ 健檢失敗：${escapeHtml(err.message)}</div>`;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = oldTxt; }
  }
}

function handleAddStock(e) {
  e.preventDefault();
  if (appState.stocks.length >= 6) {
    showToast('觀察名單上限為 6 檔，請先移出一檔空手標的再新增。', 'warning');
    return;
  }
  const ticker = sanitizeTicker(document.getElementById('newTicker').value);
  const name = document.getElementById('newName').value.trim();
  const price = parseFloat(document.getElementById('newPrice').value);
  const buy = parseFloat(document.getElementById('newBuy').value);
  const sell = parseFloat(document.getElementById('newSell').value);
  const catalyst = document.getElementById('newCatalyst').value.trim() || '自選觀察標的';

  if (!ticker || isNaN(price) || price <= 0) {
    showToast('請輸入合法的美股代號（英數字）與大於 0 的市價。', 'warning');
    return;
  }
  if (appState.stocks.some(s => s.ticker === ticker)) {
    showToast(`${ticker} 已在監控清單中！`, 'warning');
    return;
  }

  const safeBuy = isNaN(buy) ? Number((price * 0.96).toFixed(2)) : buy;
  const safeSell = isNaN(sell) || sell <= safeBuy ? Number((safeBuy * 1.06).toFixed(2)) : sell;
  const rawStop = parseFloat(document.getElementById('newStop')?.value);
  const safeStop = (!isNaN(rawStop) && rawStop > 0 && rawStop < safeBuy) ? rawStop : Number((safeBuy * 0.94).toFixed(2));
  const initScores = { fundamentals: 80, valuation: 78, moat: 80, earnings: 78, technicals: 80, macro: 80 };

  pushUndoSnapshot(`新增觀察股 ${ticker}`);
  appState.stocks.push({
    ticker,
    name: name || ticker,
    sector: '自選波段觀察',
    price,
    prevClose: price,
    shares: 0,
    avgCost: 0,
    buyTarget: safeBuy,
    sellTarget: safeSell,
    stopLoss: safeStop,
    suggestedAction: 'BUY',
    suggestedShares: Math.max(1, Math.floor(Number(appState.settings?.defaultBuyAlloc || DEFAULT_SETTINGS.defaultBuyAlloc) / safeBuy)),
    targetWeight: 10,
    badgeText: '新納入觀察',
    badgeTone: 'blue',
    isLive: false,
    catalyst,
    instruction: `設定 90 天 GTC 限價買進 @ ${fmtUSD(safeBuy)}，成交後補掛停利 @ ${fmtUSD(safeSell)}，防守停損 ${fmtUSD(safeStop)}。`,
    scores: { ...initScores },
    baseScores: { ...initScores },
    metrics: null,
    technicalsData: null,
    history30: [price],
    historySource: 'local'
  });
  appState.baselineHoldings[ticker] = { shares: 0, avgCost: 0 };
  appState.selectedTicker = ticker;
  saveState();
  toggleAddStockModal(false);
  e.target.reset();
  renderAll();
  startFinnhubEngine();
  fetchAllFinnhubFundamentals();
  fetchAllTwelveDataTechnicals();
  showToast(`已新增 ${ticker} 至監控清單（真實數據同步中）`, 'success');
}

function removeWatchStock(ticker) {
  const s = appState.stocks.find(x => x.ticker === ticker);
  if (!s) return;
  if (isMeaningfulHolding(s)) {
    showToast(`尚持有 ${ticker} 實質股數，無法直接移出名單。`, 'warning');
    return;
  }
  pushUndoSnapshot(`移出觀察股 ${ticker}`);
  appState.stocks = appState.stocks.filter(x => x.ticker !== ticker);
  if (appState.selectedTicker === ticker && appState.stocks.length > 0) {
    appState.selectedTicker = appState.stocks[0].ticker;
  }
  saveState();
  renderAll();
  showToast(`已將 ${ticker} 移出監控名單`, 'info');
}

function openEditInstructionModal(ticker) {
  const s = appState.stocks.find(x => x.ticker === ticker);
  if (!s) return;
  document.getElementById('editInstrTicker').value = s.ticker;
  document.getElementById('editInstrTitle').textContent = `✏️ 修改 ${s.ticker}（${s.name}）90 天 GTC 指令`;
  document.getElementById('editInstrAction').value = s.suggestedAction || 'BUY';
  document.getElementById('editInstrBadge').value = s.badgeText || '';
  document.getElementById('editInstrShares').value = s.suggestedShares || 0;
  document.getElementById('editInstrBuy').value = s.buyTarget || 0;
  document.getElementById('editInstrSell').value = s.sellTarget || 0;
  document.getElementById('editInstrStop').value = s.stopLoss || 0;
  document.getElementById('editInstrNote').value = s.instruction || '';
  document.getElementById('editInstructionModal').classList.remove('hidden');
}

function closeEditInstructionModal() {
  document.getElementById('editInstructionModal').classList.add('hidden');
}

function saveEditedInstruction(e) {
  e.preventDefault();
  const ticker = sanitizeTicker(document.getElementById('editInstrTicker').value);
  const s = appState.stocks.find(x => x.ticker === ticker);
  if (!s) return;
  const buyVal = parseFloat(document.getElementById('editInstrBuy').value) || s.buyTarget;
  const sellVal = parseFloat(document.getElementById('editInstrSell').value) || s.sellTarget;
  const stopVal = parseFloat(document.getElementById('editInstrStop').value) || s.stopLoss;
  if (!(stopVal < buyVal && buyVal < sellVal)) {
    showToast('價位邏輯錯誤：必須符合「停損價 < 買進價 < 賣出價」。', 'error');
    return;
  }
  pushUndoSnapshot(`修改 ${ticker} GTC 指令`);
  s.suggestedAction = document.getElementById('editInstrAction').value;
  s.badgeText = document.getElementById('editInstrBadge').value.trim() || s.badgeText;
  s.suggestedShares = parseInt(document.getElementById('editInstrShares').value, 10) || 0;
  s.buyTarget = buyVal;
  s.sellTarget = sellVal;
  s.stopLoss = stopVal;
  s.instruction = document.getElementById('editInstrNote').value.trim() || s.instruction;
  s.changeReason = '手動調整 90 天 GTC 策略指令';
  s.badgeTone = s.suggestedAction === 'SELL' ? 'amber' : s.suggestedAction === 'BUY' ? 'green' : s.suggestedAction === 'WATCH' ? 'red' : 'blue';
  saveState();
  closeEditInstructionModal();
  renderAll();
  if (!document.getElementById('battleReportModal').classList.contains('hidden')) renderBattleGtcAudit();
  showToast(`已更新 ${ticker} 的 90 天 GTC 策略指令`, 'success');
}

// =========================================================================
// 6. 持股帳本 Modal（持股與出入金 / 交易紀錄與掛單 / 階段 2 補掛停利）
// =========================================================================
function openLedgerModal(tab = 'portfolio') {
  document.getElementById('ledgerModal').classList.remove('hidden');
  switchLedgerTab(tab);
  renderLedgerModal();
}

function closeLedgerModal() {
  document.getElementById('ledgerModal').classList.add('hidden');
}

function switchLedgerTab(tab) {
  if (tab === 'sync') {
    closeLedgerModal();
    openSettingsModal();
    return;
  }
  activeLedgerTab = tab === 'history' ? 'history' : 'portfolio';
  ['portfolio', 'history'].forEach(t => {
    const pane = document.getElementById(`ledgerPane-${t}`);
    const btn = document.getElementById(`ledgerTabBtn-${t}`);
    if (pane) pane.classList.toggle('hidden', t !== activeLedgerTab);
    if (btn) {
      btn.className = t === activeLedgerTab
        ? 'py-2 rounded-xl font-bold border transition cursor-pointer bg-emerald-600 text-white border-emerald-400'
        : 'py-2 rounded-xl font-bold border transition cursor-pointer bg-[#0B0F17] text-slate-300 border-[#1E293B] hover:border-slate-500';
    }
  });
  if (activeLedgerTab === 'portfolio') renderPortfolioBalanceTab();
  if (activeLedgerTab === 'history') renderTradeHistoryTab();
}

function renderLedgerModal() {
  const m = computePortfolioMetrics();
  document.getElementById('ledgerKpiCash').textContent = `${fmtUSD(m.netWorth)} / ${fmtUSD(m.cash)}`;
  document.getElementById('ledgerKpiPending').textContent = `${(appState.pendingOrders || []).length} 筆`;
  const rlEl = document.getElementById('ledgerKpiRealized');
  rlEl.textContent = fmtSignedUSD(appState.realizedPnl || 0);
  rlEl.className = `text-xs sm:text-sm font-bold mt-0.5 ${(appState.realizedPnl || 0) >= 0 ? 'text-[#00D084]' : 'text-[#FF4D4F]'}`;
  updateUndoButtonsUI();

  if (activeLedgerTab === 'portfolio') renderPortfolioBalanceTab();
  if (activeLedgerTab === 'history') renderTradeHistoryTab();
}

function renderPortfolioBalanceTab() {
  const m = computePortfolioMetrics();
  document.getElementById('pfBalanceSummaryBadge').textContent = `持倉 ${m.exposurePct.toFixed(1)}% ｜ 現金 ${m.cashPct.toFixed(1)}%`;
  document.getElementById('pfCalibratedMeta').textContent = appState.calibratedAt ? `上次校準：${appState.calibratedAt}` : '';
  document.getElementById('pfCashInput').value = Number(m.cash).toFixed(2);
  document.getElementById('pfCashAdjustInput').value = Number(appState.netWorthAdjust || 0).toFixed(2);
  document.getElementById('pfLivePreviewNet').textContent = `試算淨值：${fmtUSD(m.netWorth)}`;

  const slices = [];
  appState.stocks.forEach((s, i) => {
    const v = s.shares * s.price;
    if (v > 0) slices.push({ label: s.ticker, value: v, color: CHART_COLORS[i % CHART_COLORS.length] });
  });
  if (m.cash > 0) slices.push({ label: '現金', value: m.cash, color: '#64748B' });
  document.getElementById('pfAssetDonutSvg').innerHTML = buildDonutSvg(slices);

  const barsBox = document.getElementById('pfAssetBarsBox');
  const held = appState.stocks.filter(s => s.shares > 0);
  if (held.length === 0) {
    barsBox.innerHTML = `<div class="text-slate-400 text-xs">目前無持倉（100% 現金待機中）。</div>`;
  } else {
    barsBox.innerHTML = held.map((s, idx) => {
      const val = s.shares * s.price;
      const cost = s.shares * s.avgCost;
      const pnl = val - cost;
      const pnlPct = cost > 0 ? (pnl / cost) * 100 : 0;
      const weight = m.netWorth > 0 ? (val / m.netWorth) * 100 : 0;
      return `
        <div class="space-y-1">
          <div class="flex items-center justify-between text-[11px] font-mono">
            <span class="text-white font-bold">${escapeHtml(s.ticker)} <span class="text-slate-400 font-normal">(${weight.toFixed(1)}%)</span></span>
            <span class="${pnl >= 0 ? 'text-[#00D084]' : 'text-[#FF4D4F]'} font-bold">${fmtUSD(val)} ｜ ${fmtSignedUSD(pnl)} (${fmtPct(pnlPct)})</span>
          </div>
          <div class="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
            <div class="h-full rounded-full" style="width:${Math.min(100, weight).toFixed(1)}%; background:${CHART_COLORS[idx % CHART_COLORS.length]}"></div>
          </div>
        </div>
      `;
    }).join('');
  }

  const invBadge = document.getElementById('pfTotalInvestedBadge');
  if (invBadge) invBadge.textContent = `累計投入本金：${fmtUSD(m.totalInvested)}`;
  const cfListEl = document.getElementById('pfCashFlowList');
  if (cfListEl) {
    const cfs = [...(appState.cashFlows || [])].reverse();
    if (cfs.length === 0) {
      cfListEl.innerHTML = `<div class="text-slate-500 text-[11px]">尚無額外入金／出金紀錄。</div>`;
    } else {
      cfListEl.innerHTML = cfs.map(cf => `
        <div class="flex items-center justify-between bg-[#121926] border border-[#1E293B] rounded-lg px-2.5 py-1.5 font-mono text-[11px]">
          <div class="flex items-center gap-2 truncate">
            <span class="${cf.type === 'DEPOSIT' ? 'text-[#00D084]' : 'text-rose-400'} font-bold">${cf.type === 'DEPOSIT' ? '＋入金' : '－出金'}</span>
            <span class="text-white font-bold">${fmtUSD(cf.amount)}</span>
            <span class="text-slate-400 font-sans truncate">${escapeHtml(cf.note || cf.time || '')}</span>
          </div>
          <button type="button" data-action="delete-cashflow" data-cf-id="${escapeHtml(cf.id)}" class="text-slate-400 hover:text-rose-400 px-1.5 cursor-pointer">✕</button>
        </div>
      `).join('');
    }
  }

  const listEl = document.getElementById('pfHoldingsEditList');
  listEl.innerHTML = appState.stocks.map(s => `
    <div class="bg-[#121926] border border-[#1E293B] rounded-xl p-2.5 grid grid-cols-12 gap-2 items-center">
      <div class="col-span-12 sm:col-span-3">
        <div class="font-mono font-bold text-white">${escapeHtml(s.ticker)}</div>
        <div class="text-[10px] text-slate-400 truncate">${escapeHtml(s.name)}</div>
      </div>
      <div class="col-span-4 sm:col-span-3">
        <label class="block text-[10px] text-slate-400 mb-0.5">股數</label>
        <input type="number" step="0.00001" min="0" data-pf-ticker="${s.ticker}" data-pf-field="shares" value="${Number(s.shares || 0)}" oninput="previewPortfolioEdits()" class="w-full bg-[#0B0F17] border border-[#1E293B] rounded-lg px-2 py-1 font-mono text-white text-xs" />
      </div>
      <div class="col-span-4 sm:col-span-3">
        <label class="block text-[10px] text-slate-400 mb-0.5">持有均價 ($)</label>
        <input type="number" step="0.01" min="0" data-pf-ticker="${s.ticker}" data-pf-field="avgCost" value="${Number(s.avgCost || 0).toFixed(2)}" oninput="previewPortfolioEdits()" class="w-full bg-[#0B0F17] border border-[#1E293B] rounded-lg px-2 py-1 font-mono text-amber-200 text-xs" />
      </div>
      <div class="col-span-4 sm:col-span-3">
        <label class="block text-[10px] text-slate-400 mb-0.5">參考現價 ($)</label>
        <input type="number" step="0.01" min="0.01" data-pf-ticker="${s.ticker}" data-pf-field="price" value="${Number(s.price || 0).toFixed(2)}" oninput="previewPortfolioEdits()" class="w-full bg-[#0B0F17] border border-[#1E293B] rounded-lg px-2 py-1 font-mono text-[#00D084] text-xs" />
      </div>
    </div>
  `).join('');
}

function previewPortfolioEdits() {
  const cashVal = parseFloat(document.getElementById('pfCashInput').value) || 0;
  const adjVal = parseFloat(document.getElementById('pfCashAdjustInput').value) || 0;
  let holdVal = 0;
  appState.stocks.forEach(s => {
    const shEl = document.querySelector(`input[data-pf-ticker="${s.ticker}"][data-pf-field="shares"]`);
    const pxEl = document.querySelector(`input[data-pf-ticker="${s.ticker}"][data-pf-field="price"]`);
    const sh = parseFloat(shEl?.value) || 0;
    const px = parseFloat(pxEl?.value) || 0;
    holdVal += sh * px;
  });
  const net = holdVal + cashVal + adjVal;
  document.getElementById('pfLivePreviewNet').textContent = `試算淨值：${fmtUSD(net)}`;
  return { holdVal, cashVal, adjVal, net };
}

function quickAlignBrokerNetWorth() {
  const target = parseFloat(document.getElementById('pfTargetBrokerNetInput').value);
  if (isNaN(target) || target <= 0) {
    showToast('請先輸入券商 App 顯示的帳戶總值。', 'warning');
    return;
  }
  const { holdVal, cashVal } = previewPortfolioEdits();
  const diff = Number((target - (holdVal + cashVal)).toFixed(2));
  document.getElementById('pfCashAdjustInput').value = diff.toFixed(2);
  previewPortfolioEdits();
  showToast(`已自動計算差額 ${fmtSignedUSD(diff)}，請按下方「儲存」生效！`, 'info');
}

function savePortfolioInlineChanges() {
  pushUndoSnapshot('更新個人持股與現金結餘');
  const newCash = parseFloat(document.getElementById('pfCashInput').value) || 0;
  const newAdj = parseFloat(document.getElementById('pfCashAdjustInput').value) || 0;

  appState.netWorthAdjust = Number(newAdj.toFixed(2));
  appState.calibratedAt = new Date().toLocaleString('zh-TW', { hour12: false }).slice(0, 16);

  const currentCashDiff = newCash - Number(appState.cash || 0);
  appState.baselineCash = Number((Number(appState.baselineCash || 0) + currentCashDiff).toFixed(2));

  const targetSharesMap = {};
  appState.stocks.forEach(s => {
    const shEl = document.querySelector(`input[data-pf-ticker="${s.ticker}"][data-pf-field="shares"]`);
    const avgEl = document.querySelector(`input[data-pf-ticker="${s.ticker}"][data-pf-field="avgCost"]`);
    const pxEl = document.querySelector(`input[data-pf-ticker="${s.ticker}"][data-pf-field="price"]`);
    const targetSh = Math.max(0, parseFloat(shEl?.value) || 0);
    const targetAvg = Math.max(0, parseFloat(avgEl?.value) || 0);
    const targetPx = Math.max(0.01, parseFloat(pxEl?.value) || s.price);
    targetSharesMap[s.ticker] = targetSh;

    const shareDiff = targetSh - Number(s.shares || 0);
    if (!appState.baselineHoldings[s.ticker]) {
      appState.baselineHoldings[s.ticker] = { shares: 0, avgCost: 0 };
    }
    appState.baselineHoldings[s.ticker].shares = Math.max(0, Number((appState.baselineHoldings[s.ticker].shares + shareDiff).toFixed(5)));
    appState.baselineHoldings[s.ticker].avgCost = targetAvg;
    s.price = Number(targetPx.toFixed(2));
  });

  recalculatePortfolioFromLedger(appState);
  const conflictTickers = [];
  appState.stocks.forEach(s => {
    const avgEl = document.querySelector(`input[data-pf-ticker="${s.ticker}"][data-pf-field="avgCost"]`);
    if (avgEl) s.avgCost = Math.max(0, parseFloat(avgEl.value) || 0);
    if (Math.abs(Number(s.shares || 0) - Number(targetSharesMap[s.ticker] || 0)) > 0.001) {
      conflictTickers.push(s.ticker);
    }
  });

  recordEquitySnapshot(null, true);
  saveState();
  renderAll();
  renderLedgerModal();
  if (conflictTickers.length > 0) {
    showToast(`⚠️ ${conflictTickers.join('、')} 受歷史交易紀錄影響未降至目標股數，請至「🧾 交易紀錄」編輯或刪除對應紀錄！`, 'warning');
  } else {
    showToast('💾 已儲存個人持股、現價與現金結餘！', 'success');
  }
}

function handleAddCashFlow() {
  const type = document.getElementById('cfTypeSelect')?.value === 'WITHDRAW' ? 'WITHDRAW' : 'DEPOSIT';
  const amount = parseFloat(document.getElementById('cfAmountInput')?.value);
  const note = (document.getElementById('cfNoteInput')?.value || '').trim();
  if (isNaN(amount) || amount <= 0) {
    showToast('請輸入大於 0 的入金或出金金額。', 'warning');
    return;
  }
  if (type === 'WITHDRAW' && amount > Number(appState.cash || 0) + 0.01) {
    showToast(`出金金額不可大於目前可用現金 ${fmtUSD(appState.cash)}。`, 'error');
    return;
  }
  pushUndoSnapshot(`${type === 'DEPOSIT' ? '入金' : '出金'} ${fmtUSD(amount)}`);
  if (!Array.isArray(appState.cashFlows)) appState.cashFlows = [];
  appState.cashFlows.push({
    id: 'cf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
    type,
    amount: Number(amount.toFixed(2)),
    time: new Date().toLocaleDateString('zh-TW'),
    note
  });
  recalculatePortfolioFromLedger(appState);
  recordEquitySnapshot(null, true);
  saveState();
  if (document.getElementById('cfAmountInput')) document.getElementById('cfAmountInput').value = '';
  if (document.getElementById('cfNoteInput')) document.getElementById('cfNoteInput').value = '';
  renderAll();
  renderLedgerModal();
  showToast(`💵 已登錄${type === 'DEPOSIT' ? '入金' : '出金'} ${fmtUSD(amount)}，現金與投報基準已自動更新！`, 'success');
}

function deleteCashFlow(id) {
  const cf = (appState.cashFlows || []).find(x => x.id === id);
  if (!cf) return;
  pushUndoSnapshot(`刪除出入金紀錄 ${fmtUSD(cf.amount)}`);
  appState.cashFlows = appState.cashFlows.filter(x => x.id !== id);
  recalculatePortfolioFromLedger(appState);
  recordEquitySnapshot(null, true);
  saveState();
  renderAll();
  renderLedgerModal();
  showToast('🗑️ 已刪除出入金紀錄並重新計算帳本', 'info');
}

function renderTradeHistoryTab() {
  const m = computePortfolioMetrics();
  document.getElementById('ledgerPendingReservedNote').textContent = `預留現金 ${fmtUSD(m.reservedCash)} ｜ 剩餘可掛 ${fmtUSD(m.freeCashAfterPending)}`;

  const sel = document.getElementById('ledgerTicker');
  const prevTk = sel.value;
  sel.innerHTML = appState.stocks.map(s => `<option value="${s.ticker}">${s.ticker} - ${escapeHtml(s.name)}</option>`).join('');
  if (prevTk && appState.stocks.some(s => s.ticker === prevTk)) sel.value = prevTk;

  const timeInput = document.getElementById('ledgerTime');
  if (!timeInput.value) {
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    timeInput.value = now.toISOString().slice(0, 16);
  }

  const pendEl = document.getElementById('ledgerPendingList');
  const pends = appState.pendingOrders || [];
  if (pends.length === 0) {
    pendEl.innerHTML = `<div class="text-slate-500 text-[11px] py-1">目前沒有登記中的 90 天 GTC 掛單。</div>`;
  } else {
    pendEl.innerHTML = pends.map(o => {
      const st = appState.stocks.find(x => x.ticker === o.ticker);
      const curPx = st ? st.price : 0;
      const touched = st && ((o.side === 'BUY' && curPx <= o.price) || (o.side === 'SELL' && curPx >= o.price));
      const diffInfo = getPendingOrderDiff(o);
      const borderCls = diffInfo ? 'border-amber-400/80' : touched ? 'border-emerald-400/70' : 'border-[#1E293B]';
      let diffHtml = '';
      let diffBtnHtml = '';
      if (diffInfo && diffInfo.type === 'UPDATE_PENDING') {
        diffHtml = `<div class="text-[11px] text-amber-300 font-bold mt-1">⚠️ 與最新 AI 指示不同：建議改為 ${diffInfo.newSide} ${fmtShares(diffInfo.newShares)} 股 @ ${fmtUSD(diffInfo.newPrice)}（${escapeHtml(diffInfo.deltaSummary)}）</div><div class="text-[11px] text-amber-100/90 mt-0.5">💡 調整原因：${escapeHtml(diffInfo.changeReason)}</div>`;
        diffBtnHtml = `<button type="button" data-action="sync-pending-diff" data-order-id="${escapeHtml(o.id)}" class="px-2.5 py-1 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-[11px] cursor-pointer shadow">⚡ 一鍵更新數字</button>`;
      } else if (diffInfo && diffInfo.type === 'CANCEL_PENDING') {
        diffHtml = `<div class="text-[11px] text-rose-300 font-bold mt-1">🛑 最新 AI 已轉為觀望／移出名單，建議撤銷此掛單</div><div class="text-[11px] text-rose-100/90 mt-0.5">💡 調整原因：${escapeHtml(diffInfo.changeReason)}</div>`;
        diffBtnHtml = `<button type="button" data-action="cancel-pending" data-order-id="${escapeHtml(o.id)}" class="px-2.5 py-1 rounded-lg bg-rose-500 hover:bg-rose-400 text-white font-bold text-[11px] cursor-pointer">🗑️ 一鍵撤單</button>`;
      }
      return `
        <div class="bg-[#121926] border ${borderCls} rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-2">
          <div class="space-y-0.5 flex-1 min-w-0">
            <div class="flex items-center gap-1.5 font-mono flex-wrap">
              <span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${o.side === 'BUY' ? 'bg-emerald-500/20 text-[#00D084]' : 'bg-amber-500/20 text-amber-300'}">${o.side}</span>
              <span class="font-bold text-white">${escapeHtml(o.ticker)}</span>
              <span class="text-slate-300">${fmtShares(o.shares)} 股 @ ${fmtUSD(o.price)}</span>
              ${o.updatedAt ? `<span class="text-[10px] text-amber-300/80">(已更新 ${escapeHtml(o.updatedAt)})</span>` : ''}
            </div>
            ${touched ? `<div class="text-[10px] text-[#00D084] font-bold">🔔 現價 (${fmtUSD(curPx)}) 已觸及掛單價！請確認是否成交</div>` : `<div class="text-[10px] text-slate-400 font-mono">現價 ${fmtUSD(curPx)} • 掛單日 ${escapeHtml(o.createdAt || '')}</div>`}
            ${diffHtml}
          </div>
          <div class="flex items-center gap-1.5 flex-wrap">
            ${diffBtnHtml}
            <button type="button" data-action="convert-pending" data-order-id="${escapeHtml(o.id)}" class="px-2.5 py-1 rounded-lg bg-[#00D084] hover:bg-emerald-400 text-slate-950 font-bold text-[11px] cursor-pointer">✅ 轉成交</button>
            <button type="button" data-action="cancel-pending" data-order-id="${escapeHtml(o.id)}" class="px-2 py-1 rounded-lg bg-slate-800 hover:bg-rose-500/25 text-slate-300 hover:text-rose-300 text-[11px] cursor-pointer">撤單</button>
          </div>
        </div>
      `;
    }).join('');
  }

  const trades = [...(appState.trades || [])].sort((a, b) => new Date(b.time || 0) - new Date(a.time || 0));
  document.getElementById('ledgerHistoryCount').textContent = `${trades.length} 筆`;
  const histEl = document.getElementById('ledgerHistoryCards');
  if (trades.length === 0) {
    histEl.innerHTML = `<div class="text-slate-500 text-center py-4 bg-[#0B0F17] rounded-xl border border-[#1E293B]">尚無手動登錄的歷史交易紀錄（可在上方表單新增）。</div>`;
  } else {
    histEl.innerHTML = trades.map(t => `
      <div class="bg-[#0B0F17] border border-[#1E293B] rounded-xl p-3 flex flex-wrap items-center justify-between gap-2">
        <div class="space-y-0.5">
          <div class="flex items-center gap-2 font-mono">
            <span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${t.side === 'BUY' ? 'bg-emerald-500/20 text-[#00D084]' : 'bg-amber-500/20 text-amber-300'}">${t.side}</span>
            <span class="font-bold text-white">${escapeHtml(t.ticker)}</span>
            <span class="text-slate-200">${fmtShares(t.shares)} 股 @ ${fmtUSD(t.price)}</span>
            <span class="text-slate-400">(${fmtUSD(t.shares * t.price)})</span>
          </div>
          <div class="text-[10px] text-slate-400 font-mono">${escapeHtml((t.time || '').replace('T', ' '))} ${t.note ? `• ${escapeHtml(t.note)}` : ''}</div>
        </div>
        <div class="flex items-center gap-1.5">
          <button type="button" data-action="edit-trade" data-trade-id="${escapeHtml(t.id)}" class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-blue-600/30 text-blue-300 text-[11px] font-bold cursor-pointer">✏️ 編輯</button>
          <button type="button" data-action="delete-trade" data-trade-id="${escapeHtml(t.id)}" class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-rose-600/30 text-rose-300 text-[11px] font-bold cursor-pointer">🗑️ 刪除</button>
        </div>
      </div>
    `).join('');
  }
  updateLedgerFormPreview();
}

function onLedgerTickerChange() {
  const tk = document.getElementById('ledgerTicker').value;
  const s = appState.stocks.find(x => x.ticker === tk);
  if (s && !document.getElementById('ledgerEditTradeId').value) {
    document.getElementById('ledgerPrice').value = Number(s.price).toFixed(2);
  }
  updateLedgerFormPreview();
}

function updateLedgerFormPreview() {
  const side = document.getElementById('ledgerSide')?.value || 'BUY';
  const sh = parseFloat(document.getElementById('ledgerShares')?.value) || 0;
  const px = parseFloat(document.getElementById('ledgerPrice')?.value) || 0;
  const total = sh * px;
  const el = document.getElementById('ledgerFormPreview');
  if (el) {
    el.textContent = `${side === 'BUY' ? '預估支出現金' : '預估回收現金'}：${fmtUSD(total)}`;
  }
}

function openLedgerWithPrefill(ticker, side, shares, price) {
  openLedgerModal('history');
  document.getElementById('ledgerEditTradeId').value = '';
  document.getElementById('ledgerPendingRefId').value = '';
  document.getElementById('ledgerTicker').value = ticker;
  document.getElementById('ledgerSide').value = side;
  document.getElementById('ledgerShares').value = shares;
  document.getElementById('ledgerPrice').value = Number(price).toFixed(2);
  document.getElementById('ledgerNote').value = '90天 GTC 限價成交';
  document.getElementById('ledgerFormTitle').textContent = `✍️ 確認 ${ticker} 實際成交價與股數`;
  document.getElementById('ledgerSubmitBtn').textContent = '✅ 確認實際成交並精算帳本';
  document.getElementById('ledgerCancelEditBtn').classList.add('hidden');
  updateLedgerFormPreview();
}

function resetLedgerForm() {
  document.getElementById('ledgerEditTradeId').value = '';
  document.getElementById('ledgerPendingRefId').value = '';
  document.getElementById('ledgerShares').value = '';
  document.getElementById('ledgerNote').value = '';
  document.getElementById('ledgerFormTitle').textContent = '✍️ 登錄實際成交（支援任意價格與零股）';
  document.getElementById('ledgerSubmitBtn').textContent = '✅ 確認實際成交並精算帳本';
  document.getElementById('ledgerCancelEditBtn').classList.add('hidden');
  updateLedgerFormPreview();
}

function handleLedgerTradeSubmit(e) {
  e.preventDefault();
  const editId = document.getElementById('ledgerEditTradeId').value;
  const pendRefId = document.getElementById('ledgerPendingRefId').value;
  const ticker = sanitizeTicker(document.getElementById('ledgerTicker').value);
  const side = document.getElementById('ledgerSide').value;
  const shares = parseFloat(document.getElementById('ledgerShares').value);
  const price = parseFloat(document.getElementById('ledgerPrice').value);
  const time = document.getElementById('ledgerTime').value || new Date().toISOString().slice(0, 16);
  const note = (document.getElementById('ledgerNote').value || '').trim();

  if (!ticker || isNaN(shares) || shares <= 0 || isNaN(price) || price <= 0) {
    showToast('請輸入大於 0 的股數與實際成交價格。', 'warning');
    return;
  }

  if (side === 'SELL') {
    const stObj = appState.stocks.find(x => x.ticker === ticker);
    let availableShares = stObj ? Number(stObj.shares || 0) : 0;
    if (editId) {
      const oldTr = (appState.trades || []).find(x => x.id === editId);
      if (oldTr && oldTr.ticker === ticker && oldTr.side === 'SELL') {
        availableShares += Number(oldTr.shares || 0);
      }
    }
    if (shares > availableShares + 0.0001) {
      showToast(`⛔ 賣出股數 (${fmtShares(shares)}) 不可超過目前持股 (${fmtShares(availableShares)} 股)！`, 'error');
      return;
    }
  }

  if (!editId && side === 'BUY' && (shares * price) > (appState.cash + 0.01)) {
    const shortfall = (shares * price) - appState.cash;
    const m = computePortfolioMetrics();
    const maxMarginPct = Number(appState.settings?.maxMarginPct ?? 20) / 100;
    const maxMargin = m.netWorth * maxMarginPct;
    if (shortfall > maxMargin) {
      showToast(`超出安全現金與彈性融資上限 (${(maxMarginPct * 100).toFixed(0)}%)！需要 ${fmtUSD(shares * price)}，目前現金僅 ${fmtUSD(appState.cash)}。`, 'error');
      return;
    }
    showToast(`⚠️ 已以小額彈性融資登錄（差額 ${fmtUSD(shortfall)}），請嚴守停損！`, 'warning');
  }

  pushUndoSnapshot(editId ? `編輯 ${ticker} 交易紀錄` : `登錄 ${side} ${ticker} ${shares}股 @ ${fmtUSD(price)}`);

  if (editId) {
    const idx = appState.trades.findIndex(t => t.id === editId);
    if (idx >= 0) appState.trades[idx] = { id: editId, ticker, side, shares, price, time, note };
  } else {
    appState.trades.push({
      id: 'tr_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      ticker, side, shares, price, time, note
    });
  }

  if (pendRefId) {
    appState.pendingOrders = appState.pendingOrders.filter(o => o.id !== pendRefId);
  }

  recalculatePortfolioFromLedger(appState);
  recordEquitySnapshot(null, true);
  saveState();
  resetLedgerForm();
  renderAll();
  renderLedgerModal();
  showToast(editId ? '已修改交易紀錄並自動重算帳本！' : `✅ 已登錄 ${side} ${ticker} ${fmtShares(shares)} 股 @ ${fmtUSD(price)}`, 'success');

  if (!editId && side === 'BUY') {
    openStage2ProfitModal(ticker, shares, price);
  }
}

function openStage2ProfitModal(ticker, boughtShares, boughtPrice) {
  const s = appState.stocks.find(x => x.ticker === ticker);
  if (!s) return;

  const sellTarget = Number(s.sellTarget || (boughtPrice * 1.06).toFixed(2));
  const stopLoss = Number(s.stopLoss || (boughtPrice * 0.94).toFixed(2));
  const expectedPct = boughtPrice > 0 ? ((sellTarget - boughtPrice) / boughtPrice) * 100 : 0;

  stage2Context = { ticker, boughtShares, boughtPrice, sellTarget, stopLoss };
  document.getElementById('stage2Title').textContent = `${ticker} 買進已成交！是否立即補掛停利賣單？`;

  const staleBox = document.getElementById('stage2StaleWarn');
  const daysSinceAi = appState.aiLastUpdatedMs ? (Date.now() - appState.aiLastUpdatedMs) / 86400000 : 999;
  if (daysSinceAi >= 3) {
    const dayText = appState.aiLastUpdatedMs ? `${Math.floor(daysSinceAi)} 天前` : '基準初始設定';
    staleBox.textContent = `⚠️ 注意：目前停利目標價（${fmtUSD(sellTarget)}）為 ${dayText} 評估，這段期間盤勢可能已變動，建議可點下方「✨ 先呼叫 AI 重新評估最新停利點」確認後再掛單！`;
    staleBox.classList.remove('hidden');
  } else {
    staleBox.classList.add('hidden');
  }

  document.getElementById('stage2SummaryBox').innerHTML = `
    <div class="flex justify-between"><span class="text-slate-400">剛完成買進</span><span class="font-mono text-[#00D084] font-bold">BUY ${escapeHtml(ticker)} ${fmtShares(boughtShares)} 股 @ ${fmtUSD(boughtPrice)}</span></div>
    <div class="flex justify-between"><span class="text-slate-400">目前 AI 停利目標價</span><span class="font-mono text-amber-300 font-bold">${fmtUSD(sellTarget)}（預估 ${fmtPct(expectedPct)}）</span></div>
    <div class="flex justify-between"><span class="text-slate-400">防守停損參考價</span><span class="font-mono text-[#FF4D4F] font-bold">${fmtUSD(stopLoss)}</span></div>
    <p class="pt-2 border-t border-[#1E293B] text-slate-300 leading-relaxed">${escapeHtml(s.instruction || '')}</p>
  `;

  document.getElementById('stage2BtnConfirm').textContent = `📌 照目前目標價補掛停利賣單（${fmtShares(boughtShares)} 股 @ ${fmtUSD(sellTarget)}）`;
  document.getElementById('stage2ProfitModal').classList.remove('hidden');
}

function closeStage2ProfitModal() {
  document.getElementById('stage2ProfitModal').classList.add('hidden');
  stage2Context = null;
}

function confirmStage2TakeProfit() {
  if (!stage2Context) return;
  const { ticker, boughtShares, sellTarget } = stage2Context;
  quickMarkPending(ticker, 'SELL', boughtShares, sellTarget);
  closeStage2ProfitModal();
}

function triggerStage2AiReeval() {
  closeStage2ProfitModal();
  closeLedgerModal();
  openBattleReportModal();
  runInAppGeminiAnalysis();
}

function editTradeRecord(id) {
  const t = (appState.trades || []).find(x => x.id === id);
  if (!t) return;
  document.getElementById('ledgerEditTradeId').value = t.id;
  document.getElementById('ledgerTicker').value = t.ticker;
  document.getElementById('ledgerSide').value = t.side;
  document.getElementById('ledgerShares').value = t.shares;
  document.getElementById('ledgerPrice').value = t.price;
  document.getElementById('ledgerTime').value = t.time || '';
  document.getElementById('ledgerNote').value = t.note || '';
  document.getElementById('ledgerFormTitle').textContent = `✏️ 正在編輯 ${t.ticker} 歷史交易紀錄`;
  document.getElementById('ledgerSubmitBtn').textContent = '💾 儲存修改並自動重算';
  document.getElementById('ledgerCancelEditBtn').classList.remove('hidden');
  updateLedgerFormPreview();
}

function deleteTradeRecord(id) {
  const t = (appState.trades || []).find(x => x.id === id);
  if (!t) return;
  pushUndoSnapshot(`刪除 ${t.ticker} 交易紀錄`);
  appState.trades = appState.trades.filter(x => x.id !== id);
  recalculatePortfolioFromLedger(appState);
  recordEquitySnapshot(null, true);
  saveState();
  renderAll();
  renderLedgerModal();
  showToast(`🗑️ 已刪除 ${t.ticker} 交易紀錄並自動重算帳本`, 'info');
}

function quickMarkPending(ticker, side, shares, price) {
  pushUndoSnapshot(`登記掛單 ${side} ${ticker} ${shares}股`);
  appState.pendingOrders.push({
    id: 'po_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
    ticker,
    side,
    shares: Number(shares),
    price: Number(price),
    createdAt: new Date().toLocaleDateString('zh-TW')
  });
  saveState();
  renderAll();
  if (!document.getElementById('ledgerModal').classList.contains('hidden')) renderLedgerModal();
  showToast(`📌 已登記「掛單中」：${side} ${ticker} ${shares} 股 @ ${fmtUSD(price)}`, 'success');
}

function handleLedgerAddPending() {
  const ticker = sanitizeTicker(document.getElementById('ledgerTicker').value);
  const side = document.getElementById('ledgerSide').value;
  const shares = parseFloat(document.getElementById('ledgerShares').value);
  const price = parseFloat(document.getElementById('ledgerPrice').value);
  if (!ticker || isNaN(shares) || shares <= 0 || isNaN(price) || price <= 0) {
    showToast('請先填入正確的股數與掛單價格。', 'warning');
    return;
  }
  quickMarkPending(ticker, side, shares, price);
}

function convertPendingToForm(id) {
  const o = (appState.pendingOrders || []).find(x => x.id === id);
  if (!o) return;
  openLedgerWithPrefill(o.ticker, o.side, o.shares, o.price);
  document.getElementById('ledgerPendingRefId').value = o.id;
  document.getElementById('ledgerFormTitle').textContent = `✅ 將 ${o.ticker} 掛單轉為實際成交（可微調真實成交價）`;
}

function cancelPendingOrder(id) {
  const o = (appState.pendingOrders || []).find(x => x.id === id);
  if (!o) return;
  pushUndoSnapshot(`撤銷 ${o.ticker} 掛單`);
  appState.pendingOrders = appState.pendingOrders.filter(x => x.id !== id);
  saveState();
  renderAll();
  if (!document.getElementById('ledgerModal').classList.contains('hidden')) renderLedgerModal();
  showToast(`已撤銷 ${o.ticker} 掛單紀錄`, 'info');
}

// =========================================================================
// 7. 最新戰況彈窗（含報價 vs AI 時間差提醒 & 20 則新聞）
// =========================================================================
function openBattleReportModal() {
  document.getElementById('battleReportModal').classList.remove('hidden');
  document.getElementById('battleErrorBox').classList.add('hidden');
  renderBattleAiSummary();
  renderOrderDiffPanels();
  renderBattleGtcAudit();
  refreshBattleReport();
}

function closeBattleReportModal() {
  document.getElementById('battleReportModal').classList.add('hidden');
}

function renderBattleAiSummary() {
  const box = document.getElementById('battleAiSummaryBox');
  const staleNote = document.getElementById('battleAiStaleNote');
  if (!box) return;
  if (appState.aiLastSummary) {
    box.classList.remove('hidden');
    document.getElementById('battleAiSummaryText').textContent = appState.aiLastSummary;
    document.getElementById('battleAiSummaryTime').textContent = appState.aiLastSummaryTime || '';

    // 報價與 AI 分析時間差提醒（若剛重抓報價且比上次 AI 超過 5 分鐘新，明確提示重跑 AI）
    if (staleNote) {
      const aiMs = Number(appState.aiLastUpdatedMs || 0);
      const quoteMs = lastBattleScanMs || (runtimeHealth.finnhubQuote.lastSuccessAt ? Date.parse(runtimeHealth.finnhubQuote.lastSuccessAt) : 0);
      if (aiMs > 0 && quoteMs > aiMs + 5 * 60 * 1000) {
        const diffMin = Math.round((quoteMs - aiMs) / 60000);
        const timeDesc = diffMin >= 60 ? `${Math.floor(diffMin / 60)} 小時 ${diffMin % 60} 分` : `${diffMin} 分鐘`;
        staleNote.textContent = `⏱️ 注意：最新即時報價與新聞已比上次 AI 分析新 ${timeDesc}（重抓報價不會自動重算 AI），建議點擊上方黃色按鈕重跑 AI 取得最新研判。`;
        staleNote.classList.remove('hidden');
      } else {
        staleNote.classList.add('hidden');
      }
    }
  } else {
    box.classList.add('hidden');
  }
}

function renderBattleGtcAudit() {
  const m = computePortfolioMetrics();
  document.getElementById('battleNetWorthPill').textContent = `淨值 ${fmtUSD(m.netWorth)} ｜ 現金 ${fmtUSD(m.cash)}`;
  const list = document.getElementById('battleGtcAuditList');
  list.innerHTML = appState.stocks.map(s => {
    const chgPct = s.prevClose > 0 ? ((s.price - s.prevClose) / s.prevClose) * 100 : 0;
    const hasRealHold = isMeaningfulHolding(s);
    const isDust = !hasRealHold && Number(s.shares || 0) > 0;
    const intent = resolveStockOrderIntent(s);
    const daysToEarn = getDaysUntilEarnings(s.metrics?.nextEarningsDate);
    const earnSoon = daysToEarn !== null && daysToEarn >= 0 && daysToEarn <= 3;

    let statusTag = '區間等待';
    let statusCls = 'bg-slate-800 text-slate-300';
    if (hasRealHold && s.stopLoss > 0 && s.price <= s.stopLoss) {
      statusTag = '🚨 跌破停損';
      statusCls = 'bg-rose-600 text-white';
    } else if (intent.side === 'WATCH') {
      statusTag = '觀望勿追高';
      statusCls = 'bg-rose-500/20 text-[#FF4D4F]';
    } else if (intent.side === 'SELL' && s.price >= s.sellTarget) {
      statusTag = '🔔 觸及賣點';
      statusCls = 'bg-amber-500/25 text-amber-300';
    } else if (intent.side === 'SELL') {
      statusTag = `持倉賣單 @ ${fmtUSD(intent.price)}`;
      statusCls = 'bg-amber-500/15 text-amber-300';
    } else if (intent.side === 'BUY' && s.price <= s.buyTarget) {
      statusTag = '🔔 觸及買點';
      statusCls = 'bg-emerald-500/25 text-[#00D084]';
    } else if (intent.side === 'BUY') {
      statusTag = `買進 @ ${fmtUSD(intent.price)}`;
      statusCls = 'bg-emerald-500/15 text-[#00D084]';
    }
    return `
      <div class="bg-[#121926] border border-[#1E293B] rounded-xl p-3 space-y-1.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2 font-mono flex-wrap">
            <span class="font-bold text-white text-sm">${escapeHtml(s.ticker)}</span>
            <span class="text-slate-200">${fmtUSD(s.price)}</span>
            <span class="${chgPct >= 0 ? 'text-[#00D084]' : 'text-[#FF4D4F]'} text-[11px]">(${fmtPct(chgPct)})</span>
            <span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${statusCls}">${statusTag}</span>
            ${earnSoon ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-500/25 text-amber-200">⚠️ 財報倒數${daysToEarn}天</span>` : ''}
          </div>
          <div class="flex items-center gap-1.5">
            ${hasRealHold
              ? `<span class="text-[11px] font-mono text-slate-400">持倉 ${fmtShares(s.shares)} 股</span>`
              : (isDust ? '<span class="text-[10px] font-mono text-slate-500">碎股(空手)</span>' : '')}
            <button data-action="edit-instr" data-ticker="${escapeHtml(s.ticker)}" class="px-2 py-0.5 rounded bg-slate-800 hover:bg-amber-500/20 text-amber-300 text-[10px] font-bold cursor-pointer">✏️ 改指令</button>
          </div>
        </div>
        <p class="text-slate-300 leading-relaxed">${escapeHtml(s.instruction)}</p>
      </div>
    `;
  }).join('');
}

async function refreshBattleReport() {
  const meta = document.getElementById('battleScanMeta');
  const newsStatus = document.getElementById('battleNewsStatus');
  const newsFeed = document.getElementById('battleNewsFeed');
  const key = (appSecrets.finnhubApiKey || '').trim();

  if (!key) {
    if (meta) meta.textContent = '未設定 Finnhub Key，僅顯示目前帳本基準資料（請點右上角 ⚙️ 設定）。';
    if (newsStatus) newsStatus.textContent = '未連線';
    if (newsFeed) newsFeed.innerHTML = `<div class="text-slate-400 py-2">填入免費 Finnhub API Key 後即可自動抓取 7 日美股真實新聞與財報基本面。</div>`;
    renderBattleGtcAudit();
    return;
  }

  if (meta) meta.textContent = '正在連線 Finnhub 同步即時報價、真實基本面與過去 7 日財經新聞...';
  if (newsStatus) newsStatus.textContent = '抓取中...';

  const [okCount] = await Promise.all([
    fetchAllFinnhubQuotes(),
    fetchAllFinnhubFundamentals(),
    fetchAllTwelveDataTechnicals()
  ]);
  lastBattleScanMs = Date.now();
  renderBattleGtcAudit();
  renderBattleAiSummary();

  const today = new Date();
  const fromDate = new Date(today.getTime() - 7 * 86400000);
  const toStr = today.toISOString().slice(0, 10);
  const fromStr = fromDate.toISOString().slice(0, 10);

  const allNews = [];
  await Promise.all(appState.stocks.map(async s => {
    try {
      const res = await fetch(`https://finnhub.io/api/v1/company-news?symbol=${encodeURIComponent(s.ticker)}&from=${fromStr}&to=${toStr}&token=${encodeURIComponent(key)}`);
      if (!res.ok) return;
      const items = await res.json();
      if (Array.isArray(items)) {
        s.newsCount7d = items.length;
        const sorted = [...items].sort((a, b) => (b.datetime || 0) - (a.datetime || 0));
        // 與雲端腳本一致：每檔取最新 5 則，總上限 20 則
        sorted.slice(0, 5).forEach(n => allNews.push({ ...n, ticker: s.ticker }));
      }
    } catch (e) {}
  }));

  allNews.sort((a, b) => (b.datetime || 0) - (a.datetime || 0));
  lastBattleNews = allNews.slice(0, 20);
  const timeStr = new Date().toLocaleTimeString('zh-TW', { hour12: false });
  if (meta) meta.textContent = `✅ 完成掃描 (${timeStr}) • Finnhub 成功同步 ${okCount}/${appState.stocks.length} 檔報價與 ${lastBattleNews.length} 則新聞`;
  if (newsStatus) newsStatus.textContent = `${lastBattleNews.length} 則最新`;

  if (newsFeed) {
    if (lastBattleNews.length === 0) {
      newsFeed.innerHTML = `<div class="text-slate-400 py-2">近 7 日暫無回傳新聞。</div>`;
    } else {
      newsFeed.innerHTML = lastBattleNews.map(n => {
        const dt = n.datetime ? new Date(n.datetime * 1000).toLocaleDateString('zh-TW') : '';
        return `
          <a href="${escapeHtml(n.url || '#')}" target="_blank" rel="noopener noreferrer" class="block bg-[#121926] hover:bg-slate-800/80 border border-[#1E293B] rounded-lg p-2.5 transition">
            <div class="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-400 mb-1">
              <span class="px-1.5 py-0.2 rounded bg-blue-500/20 text-blue-300 font-bold">${escapeHtml(n.ticker)}</span>
              <span>${escapeHtml(n.source || '')} • ${dt}</span>
            </div>
            <div class="text-slate-200 font-medium leading-snug">${escapeHtml(n.headline || '')}</div>
          </a>
        `;
      }).join('');
    }
  }
}

function toggleJsonImportBox(forceState) {
  const box = document.getElementById('jsonImportBox');
  if (!box) return;
  if (typeof forceState === 'boolean') box.classList.toggle('hidden', !forceState);
  else box.classList.toggle('hidden');
}

function handleManualJsonApply() {
  const raw = document.getElementById('jsonImportInput').value.trim();
  if (!raw) {
    showToast('請先貼上 JSON 策略更新包。', 'warning');
    return;
  }
  try {
    const pkg = extractJsonObject(raw);
    applyAiStrategyPackage(pkg, '手動 JSON');
    document.getElementById('jsonImportInput').value = '';
    toggleJsonImportBox(false);
    showToast('⚡ 已成功套用 JSON 策略更新！', 'success');
  } catch (err) {
    showToast(`JSON 解析失敗：${err.message}`, 'error');
  }
}

async function copyBattleReportForAI() {
  const m = computePortfolioMetrics();
  const lines = [
    `【Gold有錢 - AI美股戰情室 最新戰況複評請求】`,
    `總淨值：${fmtUSD(m.netWorth)} ｜ 可用真實現金：${fmtUSD(m.cash)}（嚴守100%現金制）`,
    `掛單中：${(appState.pendingOrders || []).map(o => `${o.side} ${o.ticker} ${o.shares}股@$${o.price}`).join('、') || '無'}`,
    `目前監控清單與持股：`,
    ...appState.stocks.map(s => {
      const holdNote = isMeaningfulHolding(s)
        ? `持股${fmtShares(s.shares)}股(均價$${s.avgCost})`
        : (Number(s.shares || 0) > 0 ? `空手(僅餘碎股${fmtShares(s.shares)}股)` : '持股0股');
      return `- ${s.ticker}(${s.name}): 現價$${s.price}, ${holdNote}, GTC 買$${s.buyTarget}/賣$${s.sellTarget}/損$${s.stopLoss}`;
    }),
    `請幫我根據最新美股盤勢、財報與新聞重新評估是否換股，並提供最新 90 天 GTC 指令與可直接貼上的 JSON 更新包！`
  ].join('\n');

  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(lines);
      showToast('📋 已複製最新戰況！可直接貼到聊天室請 AI 換股複評。', 'success');
      return;
    } catch (e) {}
  }

  const ta = document.createElement('textarea');
  ta.value = lines;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    showToast('📋 已複製最新戰況！可直接貼到聊天室請 AI 換股複評。', 'success');
  } catch (e) {
    showToast('複製失敗，請手動選取複製。', 'error');
  }
  document.body.removeChild(ta);
}

// =========================================================================
// 8. 系統設定、健康檢查、排程狀態列 UI
// =========================================================================
function openSettingsModal() {
  document.getElementById('settingsModal').classList.remove('hidden');
  populateSyncAndAiFields();
}

function closeSettingsModal() {
  document.getElementById('settingsModal').classList.add('hidden');
}

function openHealthModal() {
  renderHealthModalBody();
  document.getElementById('healthModal').classList.remove('hidden');
}

function closeHealthModal() {
  document.getElementById('healthModal').classList.add('hidden');
}

function renderSystemHealthUI() {
  const dot = document.getElementById('healthDot');
  const txt = document.getElementById('healthPillText');
  const pill = document.getElementById('systemHealthPill');
  const staleBanner = document.getElementById('actionStaleBanner');

  const hasKey = Boolean((appSecrets.finnhubApiKey || '').trim());
  const actionStale = isActionHeartbeatStale();
  const cloudErr = runtimeHealth.gistSync.error || appState.sourceHealth?.gemini?.error;
  const tdErr = runtimeHealth.twelveData.error || appState.sourceHealth?.twelveData?.error;

  if (staleBanner) staleBanner.classList.toggle('hidden', !actionStale);
  if (!dot || !txt || !pill) return;

  if (!hasKey) {
    dot.textContent = '🟡';
    txt.textContent = '離線範例';
    pill.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/40 hover:brightness-110 transition cursor-pointer shrink-0 flex items-center gap-1';
  } else if (actionStale || cloudErr) {
    dot.textContent = '🔴';
    txt.textContent = actionStale ? '雲端逾時' : '部分異常';
    pill.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-500/20 text-rose-200 border border-rose-500/50 hover:brightness-110 transition cursor-pointer shrink-0 flex items-center gap-1';
  } else if (tdErr) {
    dot.textContent = '🟡';
    txt.textContent = '指標受限';
    pill.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-200 border border-amber-500/40 hover:brightness-110 transition cursor-pointer shrink-0 flex items-center gap-1';
  } else {
    dot.textContent = '🟢';
    const hasCloud = appSecrets.cloudSyncEnabled && appSecrets.gistId;
    txt.textContent = hasCloud ? '雲端正常' : '行情正常';
    pill.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-[#00D084] border border-emerald-500/40 hover:brightness-110 transition cursor-pointer shrink-0 flex items-center gap-1';
  }
}

function renderHealthModalBody() {
  const box = document.getElementById('healthModalBody');
  if (!box) return;
  const cloudH = appState.sourceHealth || {};
  const meta = appState.lastAutoRunMeta;
  const failState = appState.failureAlertState || {};
  const gemModel = runtimeHealth.gemini.modelUsed || cloudH.gemini?.modelUsed || meta?.modelUsed || appSecrets.geminiModel || 'gemini-3.8-flash';
  const webSearchOn = runtimeHealth.gemini.usedWebSearch ?? cloudH.gemini?.usedWebSearch ?? (appSecrets.enableGoogleSearch !== false);
  const queryCnt = runtimeHealth.gemini.searchQueriesCount ?? cloudH.gemini?.searchQueriesCount ?? meta?.searchQueriesCount ?? 0;
  const webSearchLabel = webSearchOn ? `🌐 聯網開${queryCnt > 0 ? ` (${queryCnt}次查核)` : ''}` : '純數據模式';
  const rows = [
    {
      name: '📡 Finnhub 即時報價',
      ok: runtimeHealth.finnhubQuote.ok || cloudH.finnhubQuote?.ok,
      time: runtimeHealth.finnhubQuote.lastSuccessAt || cloudH.finnhubQuote?.lastSuccessAt,
      err: runtimeHealth.finnhubQuote.error || cloudH.finnhubQuote?.error || (!appSecrets.finnhubApiKey ? '尚未填寫 Finnhub API Key（目前為離線範例資料）' : null)
    },
    {
      name: '📑 Finnhub 財報與基本面',
      ok: runtimeHealth.finnhubFundamentals.ok || cloudH.finnhubFundamentals?.ok,
      time: runtimeHealth.finnhubFundamentals.lastSuccessAt || cloudH.finnhubFundamentals?.lastSuccessAt,
      err: runtimeHealth.finnhubFundamentals.error || cloudH.finnhubFundamentals?.error
    },
    {
      name: '📈 Twelve Data 技術指標 (100日 Wilder)',
      ok: runtimeHealth.twelveData.ok || cloudH.twelveData?.ok,
      time: runtimeHealth.twelveData.lastSuccessAt || cloudH.twelveData?.lastSuccessAt,
      err: runtimeHealth.twelveData.error || cloudH.twelveData?.error || (!appSecrets.twelveDataApiKey && !cloudH.twelveData?.enabled ? '未填 Key（選填項目，不影響核心功能）' : null)
    },
    {
      name: '☁️ GitHub Gist 雙檔同步',
      ok: runtimeHealth.gistSync.ok,
      time: runtimeHealth.gistSync.lastSuccessAt,
      err: runtimeHealth.gistSync.error || (!appSecrets.cloudSyncEnabled ? '尚未啟用雲端同步' : null)
    },
    {
      name: '🤖 GitHub Actions 24H 雲端心跳',
      ok: Boolean(meta && meta.source === 'github_actions' && !isActionHeartbeatStale() && !failState.isFailing),
      time: meta?.iso || meta?.time || null,
      err: failState.isFailing
        ? `上次雲端執行失敗 (${formatIsoShort(failState.failedAt)})：${failState.lastError || '未知錯誤'}`
        : isActionHeartbeatStale()
          ? '盤中已逾 2 小時未回傳，請檢查 GitHub Actions 紀錄'
          : (!meta || meta.source !== 'github_actions' ? '尚未收到雲端排程執行紀錄' : null)
    },
    {
      name: `✨ Gemini AI（${gemModel}・${webSearchLabel}）`,
      ok: runtimeHealth.gemini.ok || cloudH.gemini?.ok || Boolean(appState.aiLastSummary),
      time: runtimeHealth.gemini.lastSuccessAt || cloudH.gemini?.lastSuccessAt || appState.aiLastSummaryTime,
      err: runtimeHealth.gemini.error || cloudH.gemini?.error
    }
  ];

  const versionBanner = `
    <div class="bg-[#0B0F17] border border-amber-500/35 rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
      <span class="text-slate-300">前端版本：<strong class="text-amber-300">${escapeHtml(APP_VERSION)}</strong></span>
      <span class="text-slate-400">雲端排程：${escapeHtml(meta?.time ? '已連線' : '待首次執行')}</span>
    </div>
  `;

  box.innerHTML = versionBanner + rows.map(r => `
    <div class="bg-[#0B0F17] border border-[#1E293B] rounded-xl p-3 space-y-1">
      <div class="flex items-center justify-between gap-2">
        <span class="font-bold text-white">${r.name}</span>
        <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${r.ok ? 'bg-emerald-500/20 text-[#00D084]' : r.err ? 'bg-amber-500/20 text-amber-300' : 'bg-slate-800 text-slate-400'}">${r.ok ? '✅ 正常' : '⚠️ 需留意'}</span>
      </div>
      <div class="font-mono text-[11px] text-slate-400">最後成功：${escapeHtml(r.time ? formatIsoShort(r.time) : '尚無紀錄')}</div>
      ${r.err ? `<div class="text-[11px] text-rose-300 leading-snug">${escapeHtml(r.err)}</div>` : ''}
    </div>
  `).join('');
}

function generateRandomNtfyTopic() {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let rand = '';
  if (window.crypto && window.crypto.getRandomValues) {
    const arr = new Uint8Array(24);
    window.crypto.getRandomValues(arr);
    arr.forEach(b => { rand += chars[b % chars.length]; });
  } else {
    for (let i = 0; i < 24; i++) rand += chars[Math.floor(Math.random() * chars.length)];
  }
  const topic = `goldus-${rand}`;
  const el = document.getElementById('syncNtfyTopicInput');
  if (el) el.value = topic;
  showToast('🎲 已產生 31 碼高強度隨機頻道名，請按「儲存」並同步更新手機 ntfy 與 GitHub Secret！', 'info');
}

function populateSyncAndAiFields() {
  const setV = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  const setC = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };

  setV('syncGithubTokenInput', appSecrets.githubToken || '');
  setV('syncGistIdInput', appSecrets.gistId || '');
  setC('syncEnabledCheckbox', appSecrets.cloudSyncEnabled);
  setV('syncGeminiKeyInput', appSecrets.geminiApiKey || '');
  const activeModels = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite'];
  const safeModel = activeModels.includes(appSecrets.geminiModel) ? appSecrets.geminiModel : 'gemini-3.8-flash';
  setV('syncGeminiModelSelect', safeModel);
  setV('syncFinnhubKeyInput', appSecrets.finnhubApiKey || '');
  setV('syncTwelveDataKeyInput', appSecrets.twelveDataApiKey || '');
  setC('syncEnableGoogleSearchCheckbox', appSecrets.enableGoogleSearch !== false);

  const syncStatusEl = document.getElementById('syncStatusText');
  if (syncStatusEl) {
    syncStatusEl.textContent = (appSecrets.cloudSyncEnabled && appSecrets.gistId)
      ? `已連結 Gist (${appSecrets.gistId.slice(0, 8)}...)`
      : '尚未啟用';
  }
  const gemBadge = document.getElementById('geminiKeyStatusBadge');
  if (gemBadge) gemBadge.textContent = appSecrets.geminiApiKey ? '✅ 已設定本機金鑰' : '尚未設定';

  setV('syncNtfyTopicInput', appSecrets.ntfyTopic || '');
  setV('syncNtfyServerInput', appSecrets.ntfyServer || 'https://ntfy.sh');
  setV('syncNtfyTokenInput', appSecrets.ntfyToken || '');
  setC('syncPushEnabledCheckbox', appSecrets.pushEnabled !== false);
  setC('syncAutoScheduleCheckbox', appSecrets.autoScheduleEnabled !== false);
  setC('syncHideAmountsCheckbox', appState.settings?.pushHideAmounts !== false);

  const pushBadge = document.getElementById('pushStatusBadge');
  if (pushBadge) {
    pushBadge.textContent = appSecrets.ntfyTopic
      ? `✅ 已綁定 (${appSecrets.ntfyTopic.slice(0, 12)}...)`
      : '尚未設定 ntfy 頻道';
  }

  const st = appState.settings || DEFAULT_SETTINGS;
  setV('cfgMaxBuyPosPct', st.maxBuyPositionPct ?? 25);
  setV('cfgMinBuyOrderAmt', st.minBuyOrderAmount ?? 1000);
  setV('cfgMaxSinglePct', st.maxSingleStockPct ?? 55);
  setV('cfgMaxMarginPct', st.maxMarginPct ?? 20);
  setV('cfgDeadbandPct', st.deadbandPct ?? 1.0);
  setV('cfgDefaultBuyAlloc', st.defaultBuyAlloc ?? 6000);
  renderAutoScheduleUI();
}

function saveSyncAiSettings() {
  appSecrets.geminiApiKey = (document.getElementById('syncGeminiKeyInput')?.value || '').trim();
  appSecrets.geminiModel = document.getElementById('syncGeminiModelSelect')?.value || 'gemini-3.8-flash';
  appSecrets.finnhubApiKey = (document.getElementById('syncFinnhubKeyInput')?.value || '').trim();
  appSecrets.twelveDataApiKey = (document.getElementById('syncTwelveDataKeyInput')?.value || '').trim();
  const searchChk = document.getElementById('syncEnableGoogleSearchCheckbox');
  appSecrets.enableGoogleSearch = searchChk ? searchChk.checked : true;
  saveSecrets();
  populateSyncAndAiFields();
  startFinnhubEngine();
  fetchAllFinnhubFundamentals();
  fetchAllTwelveDataTechnicals();
  showToast('💾 已儲存 API 與聯網搜尋設定並開始同步最新行情！', 'success');
}

function savePushAndScheduleSettings() {
  const topicEl = document.getElementById('syncNtfyTopicInput');
  const serverEl = document.getElementById('syncNtfyServerInput');
  const tokenEl = document.getElementById('syncNtfyTokenInput');
  const pushChk = document.getElementById('syncPushEnabledCheckbox');
  const schedChk = document.getElementById('syncAutoScheduleCheckbox');
  const hideAmtChk = document.getElementById('syncHideAmountsCheckbox');
  if (hideAmtChk) {
    if (!appState.settings) appState.settings = { ...DEFAULT_SETTINGS };
    appState.settings.pushHideAmounts = hideAmtChk.checked;
    saveState();
  }

  appSecrets.ntfyTopic = (topicEl?.value || '').trim();
  appSecrets.ntfyServer = (serverEl?.value || 'https://ntfy.sh').trim() || 'https://ntfy.sh';
  appSecrets.ntfyToken = (tokenEl?.value || '').trim();
  appSecrets.pushEnabled = pushChk ? pushChk.checked : true;
  appSecrets.autoScheduleEnabled = schedChk ? schedChk.checked : true;
  saveSecrets();
  populateSyncAndAiFields();
  showToast('💾 已儲存鎖屏推播與 AI 自動排程設定（僅存本機）', 'success');
}

function saveRiskSettings() {
  pushUndoSnapshot('更新風控與 AI 防漂移參數');
  appState.settings = {
    ...DEFAULT_SETTINGS,
    ...(appState.settings || {}),
    maxBuyPositionPct: Math.max(10, Math.min(50, Number(document.getElementById('cfgMaxBuyPosPct')?.value || 25))),
    minBuyOrderAmount: Math.max(200, Math.min(10000, Number(document.getElementById('cfgMinBuyOrderAmt')?.value || 1000))),
    maxSingleStockPct: Math.max(20, Math.min(90, Number(document.getElementById('cfgMaxSinglePct')?.value || 55))),
    maxMarginPct: Math.max(0, Math.min(50, Number(document.getElementById('cfgMaxMarginPct')?.value || 20))),
    deadbandPct: Math.max(0.2, Math.min(5, Number(document.getElementById('cfgDeadbandPct')?.value || 1.0))),
    defaultBuyAlloc: Math.max(500, Number(document.getElementById('cfgDefaultBuyAlloc')?.value || 6000))
  };
  saveState();
  renderAll();
  showToast('💾 已儲存風控門檻與 AI 防漂移參數！', 'success');
}

function renderAutoScheduleUI() {
  const info = getMarketScheduleInfo();
  const badge = document.getElementById('schedModeBadge');
  if (badge) {
    badge.textContent = info.modeLabel;
    badge.className = info.mode === 'REGULAR_HOURLY'
      ? 'px-2.5 py-1 rounded-full font-bold bg-emerald-500/15 text-[#00D084] border border-emerald-500/35'
      : info.mode === 'WEEKEND_SUMMARY'
        ? 'px-2.5 py-1 rounded-full font-bold bg-purple-500/15 text-purple-300 border border-purple-500/35'
        : 'px-2.5 py-1 rounded-full font-bold bg-blue-500/15 text-blue-300 border border-blue-500/35';
  }
  const nextEl = document.getElementById('schedNextText');
  if (nextEl) nextEl.textContent = info.nextTimeText;

  const cloudMetaEl = document.getElementById('schedCloudMetaText');
  if (cloudMetaEl) {
    if (appState.lastAutoRunMeta && appState.lastAutoRunMeta.time) {
      const srcIcon = appState.lastAutoRunMeta.source === 'github_actions' ? '☁️ 雲端24H' : '🖥️ 前景排程';
      const searchBadge = appState.lastAutoRunMeta.usedWebSearch ? ' 🌐' : '';
      cloudMetaEl.textContent = `${srcIcon}${searchBadge} 最後執行：${appState.lastAutoRunMeta.time}`;
      cloudMetaEl.classList.remove('hidden');
    } else {
      cloudMetaEl.classList.add('hidden');
    }
  }

  const toggleBtn = document.getElementById('schedToggleBtn');
  if (toggleBtn) {
    const on = appSecrets.autoScheduleEnabled !== false;
    toggleBtn.textContent = on ? '⏱️ 前景排程：開' : '⏸️ 前景排程：關';
    toggleBtn.className = on
      ? 'px-2.5 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-[#00D084] border border-emerald-500/35 text-[11px] font-bold cursor-pointer transition'
      : 'px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-400 border border-[#1E293B] text-[11px] font-bold cursor-pointer transition';
  }

  const syncInfo = document.getElementById('syncScheduleLiveInfo');
  if (syncInfo) {
    const cloudTxt = appState.lastAutoRunMeta?.time
      ? `｜最後自動執行：${appState.lastAutoRunMeta.time} (${appState.lastAutoRunMeta.source === 'github_actions' ? 'GitHub雲端' : '前景'})`
      : '｜尚未收到 GitHub Actions 雲端執行紀錄';
    syncInfo.textContent = `目前狀態：${info.shortPill}｜${info.nextTimeText}${cloudTxt}`;
  }
}

function toggleFrontendAutoSchedule() {
  appSecrets.autoScheduleEnabled = !(appSecrets.autoScheduleEnabled !== false);
  saveSecrets();
  renderAutoScheduleUI();
  showToast(appSecrets.autoScheduleEnabled ? '✅ 已開啟前景自動排程分析' : '⏸️ 已暫停前景自動排程（不影響 GitHub 雲端排程）', 'info');
}

// =========================================================================
// 9. 置頂最新通知卡（左滑刪除）＋ IG 風格橡皮筋下拉重新整理 ＋ 全站事件委派
// =========================================================================
function renderLatestNotificationBanner() {
  const wrap = document.getElementById('latestNotificationBannerWrap');
  if (!wrap) return;
  const notif = appState.latestNotification;
  if (!notif || !notif.id || notif.id === appState.dismissedNotificationId) {
    wrap.innerHTML = '';
    wrap.classList.add('hidden');
    return;
  }

  const isUrgent = Number(notif.priority || 3) >= 5 || String(notif.title || '').includes('停損');
  const isHighlight = Number(notif.priority || 3) >= 4 || String(notif.title || '').includes('差異');
  const borderCls = isUrgent
    ? 'border-rose-500/80 bg-gradient-to-br from-[#2B1218] via-[#1C121B] to-[#121926]'
    : isHighlight
      ? 'border-amber-400/75 bg-gradient-to-br from-[#241D12] via-[#171A25] to-[#121926]'
      : 'border-blue-500/60 bg-gradient-to-br from-[#132036] via-[#121A2B] to-[#121926]';
  const badgeCls = isUrgent
    ? 'bg-rose-500/25 text-rose-200 border-rose-400/50'
    : isHighlight
      ? 'bg-amber-500/20 text-amber-200 border-amber-400/45'
      : 'bg-blue-500/20 text-blue-200 border-blue-400/45';
  const srcLabel = notif.source === 'github_actions' ? '☁️ 雲端24H推播' : '🔔 最新系統通知';

  wrap.innerHTML = `
    <div id="latestNotifSwipeContainer" class="relative overflow-hidden rounded-2xl shadow-xl">
      <div class="absolute inset-0 bg-gradient-to-l from-rose-600 via-rose-600/90 to-rose-900/80 flex items-center justify-end pr-5 rounded-2xl pointer-events-none">
        <span id="latestNotifDeleteHint" class="text-white font-extrabold text-xs sm:text-sm flex items-center gap-1.5">
          <span>🗑️</span> <span>繼續左滑刪除</span>
        </span>
      </div>

      <div id="latestNotifSwipeCard" class="notif-swipe-card relative z-10 border-2 ${borderCls} rounded-2xl p-4 space-y-2 transition-transform duration-200">
        <div class="flex items-start justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5 min-w-0">
            <span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${badgeCls}">${srcLabel}</span>
            ${notif.time ? `<span class="text-[11px] font-mono text-slate-400">${escapeHtml(notif.time)}</span>` : ''}
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <span class="text-[10px] text-slate-400 font-medium hidden sm:inline">← 可左滑刪除</span>
            <span class="text-[10px] text-amber-300/80 font-medium sm:hidden">← 左滑刪除</span>
            <button type="button" onclick="dismissLatestNotification()" title="刪除此置頂通知" class="w-6 h-6 rounded-lg bg-slate-800/80 hover:bg-rose-500/30 text-slate-300 hover:text-rose-200 text-xs font-bold flex items-center justify-center cursor-pointer transition">✕</button>
          </div>
        </div>
        <div class="text-sm sm:text-base font-extrabold text-white leading-snug break-words">${escapeHtml(notif.title || '最新通知')}</div>
        <div class="text-xs sm:text-[13px] text-slate-200 leading-relaxed whitespace-pre-line break-words bg-[#0B0F17]/75 border border-white/10 rounded-xl p-3">${escapeHtml(notif.message || '')}</div>
      </div>
    </div>
  `;
  wrap.classList.remove('hidden');
  bindLatestNotifSwipeGesture();
}

function dismissLatestNotification() {
  const notif = appState.latestNotification;
  if (notif && notif.id) appState.dismissedNotificationId = notif.id;
  appState.latestNotification = null;
  saveState();
  renderLatestNotificationBanner();
  showToast('🗑️ 已移除置頂通知', 'info');
}

function bindLatestNotifSwipeGesture() {
  const card = document.getElementById('latestNotifSwipeCard');
  const hint = document.getElementById('latestNotifDeleteHint');
  if (!card) return;

  let startX = 0, startY = 0, currentDx = 0, tracking = false, horizontalLocked = false;

  function onStart(x, y) {
    startX = x; startY = y; currentDx = 0; tracking = true; horizontalLocked = false;
    card.style.transition = 'none';
  }

  function onMove(x, y, evt) {
    if (!tracking) return;
    const dx = x - startX;
    const dy = y - startY;
    if (!horizontalLocked) {
      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 8) {
        tracking = false;
        card.style.transition = 'transform 0.2s ease, opacity 0.2s ease';
        return;
      }
      if (dx < -10 && Math.abs(dx) > Math.abs(dy)) horizontalLocked = true;
      else return;
    }
    if (dx < 0) {
      if (evt && evt.cancelable) evt.preventDefault();
      currentDx = dx;
      card.style.transform = `translateX(${dx}px)`;
      const ratio = Math.min(1, Math.abs(dx) / Math.max(120, card.offsetWidth * 0.45));
      card.style.opacity = String(Math.max(0.35, 1 - ratio * 0.55));
      if (hint) {
        hint.innerHTML = Math.abs(dx) >= 88
          ? '<span>🗑️</span> <span>放開立即刪除！</span>'
          : '<span>🗑️</span> <span>繼續左滑刪除</span>';
      }
    }
  }

  function onEnd() {
    if (!tracking && !horizontalLocked) return;
    tracking = false;
    const threshold = Math.min(110, Math.max(82, card.offsetWidth * 0.28));
    if (horizontalLocked && currentDx <= -threshold) {
      card.style.transition = 'transform 0.22s ease-out, opacity 0.22s ease-out';
      card.style.transform = 'translateX(-115%)';
      card.style.opacity = '0';
      setTimeout(() => dismissLatestNotification(), 210);
    } else {
      card.style.transition = 'transform 0.22s ease-out, opacity 0.22s ease-out';
      card.style.transform = 'translateX(0px)';
      card.style.opacity = '1';
    }
    horizontalLocked = false;
  }

  card.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || e.target.closest('button')) return;
    onStart(e.touches[0].clientX, e.touches[0].clientY);
  }, { passive: true });
  card.addEventListener('touchmove', (e) => {
    if (!tracking || e.touches.length !== 1) return;
    onMove(e.touches[0].clientX, e.touches[0].clientY, e);
  }, { passive: false });
  card.addEventListener('touchend', onEnd, { passive: true });
  card.addEventListener('touchcancel', onEnd, { passive: true });

  if (window._goldNotifSwipeCleanup) {
    try { window._goldNotifSwipeCleanup(); } catch (e) {}
  }
  const onWinMouseMove = (e) => { if (tracking) onMove(e.clientX, e.clientY, e); };
  const onWinMouseUp = () => { if (tracking || horizontalLocked) onEnd(); };
  card.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.target.closest('button')) return;
    onStart(e.clientX, e.clientY);
  });
  window.addEventListener('mousemove', onWinMouseMove);
  window.addEventListener('mouseup', onWinMouseUp);
  window._goldNotifSwipeCleanup = () => {
    window.removeEventListener('mousemove', onWinMouseMove);
    window.removeEventListener('mouseup', onWinMouseUp);
  };
}

function isAnyModalOpen() {
  const ids = ['tradeAlertModal', 'addStockModal', 'battleReportModal', 'ledgerModal', 'editInstructionModal', 'stage2ProfitModal', 'settingsModal', 'healthModal'];
  return ids.some(id => {
    const el = document.getElementById(id);
    return el && !el.classList.contains('hidden');
  });
}

function calcRubberBandPull(dy) {
  if (dy <= 0) return 0;
  const k = 0.72, tension = 200;
  return (dy * k * tension) / (dy * k + tension);
}

function updateIgFlowerProgress(pullDist, triggerPx) {
  const wrap = document.getElementById('ptrFlowerWrap');
  const svg = document.getElementById('igFlowerSvg');
  if (!wrap || !svg) return;
  const progress = Math.min(1, pullDist / triggerPx);
  const scale = 0.72 + progress * 0.30;
  const extraSpin = pullDist > triggerPx ? (pullDist - triggerPx) * 2.2 : 0;
  const yOffset = Math.max(8, pullDist * 0.5 - 15);
  wrap.style.opacity = String(Math.min(1, progress * 1.15));
  wrap.style.transform = `translate(-50%, ${yOffset.toFixed(1)}px) scale(${scale.toFixed(3)}) rotate(${extraSpin.toFixed(1)}deg)`;

  const litCount = Math.ceil(progress * 12);
  svg.querySelectorAll('.ig-petal').forEach((p, idx) => {
    p.setAttribute('opacity', idx < litCount ? (0.38 + (idx / 12) * 0.62).toFixed(2) : '0.12');
  });
}

function initPullToRefresh() {
  const mainEl = document.getElementById('mainContentArea');
  const wrap = document.getElementById('ptrFlowerWrap');
  const svg = document.getElementById('igFlowerSvg');
  if (!mainEl || !wrap || !svg) return;

  let startY = 0, startX = 0, pulling = false, engaged = false, pullDist = 0, triggeredHaptic = false;
  const TRIGGER_PX = 62, HOLD_PX = 54;

  document.addEventListener('touchstart', (e) => {
    if (ptrRefreshing || e.touches.length !== 1 || isAnyModalOpen()) return;
    if ((window.scrollY || document.documentElement.scrollTop || 0) > 2) return;
    startY = e.touches[0].clientY;
    startX = e.touches[0].clientX;
    pulling = true; engaged = false; pullDist = 0; triggeredHaptic = false;
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!pulling || ptrRefreshing || e.touches.length !== 1) return;
    if ((window.scrollY || document.documentElement.scrollTop || 0) > 2 && !engaged) {
      pulling = false; return;
    }
    const dy = e.touches[0].clientY - startY;
    const dx = Math.abs(e.touches[0].clientX - startX);
    if (!engaged) {
      if (dy > 8 && dy > dx * 1.15) {
        engaged = true;
        mainEl.style.transition = 'none';
        wrap.classList.add('ptr-dragging');
        svg.classList.remove('ig-flower-spinning');
      } else if (dx > 10 || dy < -6) {
        pulling = false; return;
      } else return;
    }
    if (dy > 0) {
      if (e.cancelable) e.preventDefault();
      pullDist = calcRubberBandPull(dy);
      mainEl.style.transform = `translate3d(0, ${pullDist.toFixed(1)}px, 0)`;
      updateIgFlowerProgress(pullDist, TRIGGER_PX);
      if (pullDist >= TRIGGER_PX && !triggeredHaptic) {
        triggeredHaptic = true;
        if (navigator.vibrate) { try { navigator.vibrate(10); } catch (err) {} }
      }
    } else {
      pullDist = 0;
      mainEl.style.transform = 'translate3d(0, 0, 0)';
      wrap.style.opacity = '0';
    }
  }, { passive: false });

  async function finishPull() {
    if (!pulling) return;
    pulling = false;
    if (!engaged) return;
    engaged = false;
    wrap.classList.remove('ptr-dragging');

    if (pullDist >= TRIGGER_PX && !ptrRefreshing) {
      mainEl.style.transition = 'transform 0.34s cubic-bezier(0.22, 1.12, 0.36, 1)';
      mainEl.style.transform = `translate3d(0, ${HOLD_PX}px, 0)`;
      wrap.style.opacity = '1';
      wrap.style.transform = `translate(-50%, ${(HOLD_PX * 0.5 - 15).toFixed(1)}px) scale(1) rotate(0deg)`;
      svg.classList.add('ig-flower-spinning');
      await runPullToRefreshSync();
    } else {
      mainEl.style.transition = 'transform 0.36s cubic-bezier(0.22, 1.16, 0.36, 1)';
      mainEl.style.transform = 'translate3d(0, 0, 0)';
      wrap.style.opacity = '0';
      wrap.style.transform = 'translate(-50%, 0px) scale(0.72)';
      setTimeout(() => {
        if (!ptrRefreshing) { mainEl.style.transition = ''; mainEl.style.transform = ''; }
      }, 370);
    }
    pullDist = 0;
  }

  document.addEventListener('touchend', finishPull, { passive: true });
  document.addEventListener('touchcancel', finishPull, { passive: true });
}

async function runPullToRefreshSync() {
  const mainEl = document.getElementById('mainContentArea');
  const wrap = document.getElementById('ptrFlowerWrap');
  const svg = document.getElementById('igFlowerSvg');
  if (ptrRefreshing) return;
  ptrRefreshing = true;
  const startTime = Date.now();

  try {
    if (appSecrets.githubToken && appSecrets.gistId) await syncPullFromCloud(true);
    if (appSecrets.finnhubApiKey) await fetchAllFinnhubQuotes();
    renderAll();
  } catch (err) {
    console.warn('下拉重新整理失敗：', err);
  } finally {
    const remain = Math.max(0, 480 - (Date.now() - startTime));
    setTimeout(() => {
      if (svg) svg.classList.remove('ig-flower-spinning');
      if (wrap) {
        wrap.style.opacity = '0';
        wrap.style.transform = 'translate(-50%, 0px) scale(0.72)';
      }
      if (mainEl) {
        mainEl.style.transition = 'transform 0.32s cubic-bezier(0.22, 1, 0.36, 1)';
        mainEl.style.transform = 'translate3d(0, 0, 0)';
        setTimeout(() => {
          mainEl.style.transition = '';
          mainEl.style.transform = '';
          ptrRefreshing = false;
        }, 340);
      } else {
        ptrRefreshing = false;
      }
    }, remain);
  }
}

// 全站安全事件委派
document.addEventListener('click', function (e) {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.getAttribute('data-action');
  const tk = sanitizeTicker(btn.getAttribute('data-ticker'));
  if (action === 'open-alert' && tk) {
    openAlertModalForTicker(tk);
  } else if (action === 'edit-instr' && tk) {
    openEditInstructionModal(tk);
  } else if (action === 'toggle-radar-detail' && tk) {
    const el = document.getElementById(`radarDetail-${tk}`);
    if (el) el.classList.toggle('hidden');
  } else if (action === 'select-stock' && tk) {
    appState.selectedTicker = tk;
    renderWatchlist();
    renderDiagnosticPanel();
  } else if (action === 'select-l3' && tk) {
    appState.selectedTicker = tk;
    renderChartsSection(true);
  } else if (action === 'goto-kline' && tk) {
    appState.selectedTicker = tk;
    switchView('detail');
  } else if (action === 'remove-stock' && tk) {
    removeWatchStock(tk);
  } else if (action === 'quick-pending' && tk) {
    quickMarkPending(tk, btn.getAttribute('data-side'), Number(btn.getAttribute('data-shares')), Number(btn.getAttribute('data-price')));
  } else if (action === 'prefill-ledger' && tk) {
    openLedgerWithPrefill(tk, btn.getAttribute('data-side'), Number(btn.getAttribute('data-shares')), Number(btn.getAttribute('data-price')));
  } else if (action === 'sync-pending-diff') {
    const oid = btn.getAttribute('data-order-id');
    if (oid) applySinglePendingDiff(oid);
  } else if (action === 'cancel-pending-diff') {
    const oid = btn.getAttribute('data-order-id');
    if (oid) cancelPendingOrder(oid);
  } else if (action === 'apply-new-ai-pending' && tk) {
    applyNewAiOrderAsPending(tk, btn.getAttribute('data-diff-key'));
  } else if (action === 'dismiss-ai-diff') {
    const dKey = btn.getAttribute('data-diff-key');
    if (dKey) dismissAiDiffItem(dKey);
  } else if (action === 'sync-all-order-diffs') {
    applyAllOrderDiffs();
  } else if (action === 'convert-pending') {
    const oid = btn.getAttribute('data-order-id');
    if (oid) convertPendingToForm(oid);
  } else if (action === 'cancel-pending') {
    const oid = btn.getAttribute('data-order-id');
    if (oid) cancelPendingOrder(oid);
  } else if (action === 'edit-trade') {
    const tid = btn.getAttribute('data-trade-id');
    if (tid) editTradeRecord(tid);
  } else if (action === 'delete-trade') {
    const tid = btn.getAttribute('data-trade-id');
    if (tid) deleteTradeRecord(tid);
  } else if (action === 'delete-cashflow') {
    const cid = btn.getAttribute('data-cf-id');
    if (cid) deleteCashFlow(cid);
  }
});

document.addEventListener('change', function (e) {
  const inp = e.target.closest('[data-inline-price]');
  if (!inp) return;
  const tk = sanitizeTicker(inp.getAttribute('data-inline-price'));
  if (tk) handleInlinePriceChange(tk, inp.value);
});

// =========================================================================
// 10. 啟動初始化
// =========================================================================
window.onload = function () {
  const verEl = document.getElementById('appVersionBadge');
  if (verEl) verEl.textContent = APP_VERSION;

  recalculatePortfolioFromLedger(appState);
  recordEquitySnapshot();
  switchView(appState.activeView || 'radar', true);
  renderAll();
  startFinnhubEngine();
  fetchAllFinnhubFundamentals();
  fetchAllTwelveDataTechnicals();
  startAutoAiScheduler();
  initPullToRefresh();

  if (appSecrets.cloudSyncEnabled && appSecrets.githubToken && appSecrets.gistId) {
    syncPullFromCloud(true);
  }

  // 切回 App 前景時自動拉取最新雲端帳本與 AI 分析結果
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && appSecrets.cloudSyncEnabled && appSecrets.githubToken && appSecrets.gistId) {
      if (Date.now() - lastCloudPullMs > 20000) {
        syncPullFromCloud(true);
      }
    }
  });
};