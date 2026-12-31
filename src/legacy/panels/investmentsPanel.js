import {
  DEFAULT_INVESTMENT_TYPES,
  computeInvestmentGrowthSeries,
  computeInvestmentTypeGoalsProgress,
  normalizeInvestmentTypeKey,
  removeInvestmentTypeGoal,
  upsertInvestmentTypeGoal
} from "../../lib/investmentAnalytics";

export {
  DEFAULT_INVESTMENT_TYPES,
  computeInvestmentGrowthSeries,
  computeInvestmentTypeGoalsProgress,
  normalizeInvestmentTypeKey,
  removeInvestmentTypeGoal,
  upsertInvestmentTypeGoal
};

export function renderInvestmentsPanel(ctx) {
  const {
    data,
    investmentTypeGoals,
    esc,
    icon,
    money,
    dateText,
    monthText,
    shortMonthText,
    formatAxisMoney,
    toCents,
    fromCents,
    validISODate,
    localToday,
    sumMoney,
    bankKey,
    bankName,
    balanceTotal,
    investmentValue,
    investmentTotal,
    investmentChartMarkup,
    stackedRatioBarMarkup,
    chartNiceMaxCents,
    chartLineGeom
  } = ctx;

  function renderInvestmentExtraCharts(liquid, nonCash) {
    const liqCents = Math.max(0, toCents(liquid || 0));
    const nonCashCents = Math.max(0, toCents(nonCash || 0));
    const mixSegs = [
      { key: "liquid", label: "Liquidez (contas e carteira)", valueCents: liqCents, color: "#5d8fc4" },
      { key: "assets", label: "Ativos fora dos saldos", valueCents: nonCashCents, color: "#8e7cc3" }
    ];
    const hasMix = liqCents > 0 || nonCashCents > 0;
    const sortedMov = [...(data.investmentHistory || [])]
      .filter((entry) => validISODate(entry.date))
      .sort((a, b) => a.date.localeCompare(b.date));
    const byDate = new Map();
    const entriesByDate = new Map();
    for (const entry of sortedMov) {
      byDate.set(entry.date, (byDate.get(entry.date) || 0) + Number(entry.amountCents || 0));
      const list = entriesByDate.get(entry.date) || [];
      list.push(entry);
      entriesByDate.set(entry.date, list);
    }
    const dates = [...byDate.keys()];
    const rawDeltas = dates.map((d) => byDate.get(d));
    const cumSeries = rawDeltas.reduce((arr, v, idx) => { arr.push(Math.max(0, (arr[idx - 1] || 0) + v)); return arr; }, []);
    const hasEvolution = dates.length >= 2 && cumSeries.some((v) => v > 0);
    const totalDeltaCents = hasEvolution ? (cumSeries.at(-1) || 0) - (cumSeries[0] || 0) : 0;
    const totalDeltaSign = totalDeltaCents === 0 ? "" : totalDeltaCents > 0 ? "+" : "−";
    const totalDeltaClass = totalDeltaCents > 0 ? "is-pos" : totalDeltaCents < 0 ? "is-neg" : "";
    const evoSummaryHtml = hasEvolution
      ? `<div class="inv-evo-summary">
          <span class="inv-evo-stat">Atual <strong>${money(fromCents(cumSeries.at(-1) || 0))}</strong></span>
          <span class="inv-evo-stat-sep" aria-hidden="true">·</span>
          <span class="inv-evo-stat">No período <strong class="inv-evo-delta ${totalDeltaClass}">${totalDeltaSign}${money(fromCents(Math.abs(totalDeltaCents)))}</strong></span>
        </div>`
      : "";
    let evolutionMarkup = `<div class="empty-inline">Registre ao menos 2 movimentações em datas diferentes para acompanhar a evolução.</div>`;
    if (hasEvolution) {
      const W = 460;
      const H = 156;
      const padX = 12;
      const padY = 16;
      const axisMax = chartNiceMaxCents(Math.max(...cumSeries));
      const geom = chartLineGeom(cumSeries, W, H, axisMax, padX, padY);
      const lastIdx = dates.length - 1;
      const firstLabel = dateText(dates[0]);
      const midLabel = dates.length >= 3 ? dateText(dates[Math.floor(lastIdx / 2)]) : "";
      const lastLabel = dateText(dates[lastIdx]);
      const pointData = dates.map((date, idx) => {
        const dayEntries = entriesByDate.get(date) || [];
        const dayDeltaCents = rawDeltas[idx] || 0;
        const assetNames = [...new Set(dayEntries.map((e) => e.assetName).filter(Boolean))];
        const detail = dayEntries.length === 1
          ? [dayEntries[0].assetName, dayEntries[0].type, dayEntries[0].description].filter(Boolean).join(" · ")
          : `${dayEntries.length} movimentações${assetNames.length ? ` · ${assetNames.slice(0, 2).join(", ")}${assetNames.length > 2 ? ` +${assetNames.length - 2}` : ""}` : ""}`;
        return {
          idx,
          date,
          cumCents: cumSeries[idx] || 0,
          dayDeltaCents,
          detail,
          xPct: (geom.points[idx].x / W) * 100,
          yPct: (geom.points[idx].y / H) * 100
        };
      });
      const readoutHtml = (p) => {
        const sign = p.dayDeltaCents === 0 ? "" : p.dayDeltaCents > 0 ? "+" : "−";
        const deltaClass = p.dayDeltaCents > 0 ? "is-pos" : p.dayDeltaCents < 0 ? "is-neg" : "";
        return `<strong>${esc(dateText(p.date))}</strong> · Acumulado <b>${money(fromCents(p.cumCents))}</b> · Dia <span class="trend-readout-delta ${deltaClass}">${sign}${money(fromCents(Math.abs(p.dayDeltaCents)))}</span>${p.detail ? ` · <span class="inv-evo-detail">${esc(p.detail)}</span>` : ""}`;
      };
      const hitWidth = Math.min(28, Math.max(8, 100 / Math.max(1, dates.length)));
      const hitsMarkup = pointData.map((p) => {
        const isSelected = p.idx === lastIdx;
        const posEdge = p.idx === 0 ? "is-first" : p.idx === lastIdx ? "is-last" : "";
        const valText = formatAxisMoney(fromCents(p.cumCents));
        const sign = p.dayDeltaCents === 0 ? "" : p.dayDeltaCents > 0 ? "+" : "−";
        const aria = `${dateText(p.date)}: acumulado ${money(fromCents(p.cumCents))}, movimentação ${sign}${money(fromCents(Math.abs(p.dayDeltaCents)))}${p.detail ? `, ${p.detail}` : ""}`;
        return `<button type="button" class="inv-evo-hit ${isSelected ? "is-selected" : ""} ${posEdge}" style="left:${p.xPct.toFixed(2)}%;width:${hitWidth.toFixed(2)}%" data-inv-evo-hit="${p.idx}" data-inv-evo-readout-html="${esc(readoutHtml(p))}" aria-label="${esc(aria)}" aria-pressed="${isSelected ? "true" : "false"}">
          <span class="inv-evo-guide" aria-hidden="true"></span>
          <span class="inv-evo-dot" style="top:${p.yPct.toFixed(2)}%" aria-hidden="true"></span>
          <em class="inv-evo-val" style="top:${p.yPct.toFixed(2)}%" aria-hidden="true">${esc(valText)}</em>
        </button>`;
      }).join("");
      const defPt = pointData[lastIdx];
      evolutionMarkup = `<div class="line-chart-wrap inv-evo-wrap" role="group" aria-label="Evolução acumulada das movimentações de investimentos">
        <div class="axis-bar-y line-y"><span>${esc(formatAxisMoney(fromCents(axisMax)))}</span><span>${esc(formatAxisMoney(fromCents(axisMax / 2)))}</span><span>R$ 0</span></div>
        <div class="line-chart-stage inv-evo-stage">
          <div class="inv-evo-plot">
            <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="line-chart-svg">
              <defs>
                <linearGradient id="inv-evo-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" class="inv-evo-stop-top" />
                  <stop offset="100%" class="inv-evo-stop-bottom" />
                </linearGradient>
              </defs>
              <line x1="0" y1="${padY}" x2="${W}" y2="${padY}" class="svg-gridline" />
              <line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" class="svg-gridline" />
              <line x1="0" y1="${H - padY}" x2="${W}" y2="${H - padY}" class="svg-gridline" />
              <path d="${geom.areaPath}" class="svg-area-invest inv-evo-area" />
              <path d="${geom.linePath}" class="svg-line-invest" />
            </svg>
            <div class="inv-evo-overlay">${hitsMarkup}</div>
          </div>
          <div class="line-chart-xaxis"><span>${esc(firstLabel)}</span>${midLabel ? `<span>${esc(midLabel)}</span>` : ""}<span>${esc(lastLabel)}</span></div>
        </div>
      </div>
      <div class="trend-readout inv-evo-readout" data-inv-evo-readout aria-live="polite">${readoutHtml(defPt)}</div>`;
    }
    if (!hasMix && !hasEvolution) return "";
    return `<div class="grid analytics-grid section-gap">
      <section class="card">
        <div class="card-header"><div><h3 class="card-title">Liquidez vs. Ativos</h3><p class="card-subtitle">Equilíbrio entre dinheiro em conta e ativos separados.</p></div></div>
        ${hasMix ? stackedRatioBarMarkup(mixSegs, "Proporção entre liquidez e ativos fora dos saldos") : `<div class="empty-inline">Sem saldos ou ativos cadastrados.</div>`}
      </section>
      <section class="card" data-inv-evo-card>
        <div class="card-header inv-evo-header"><div><h3 class="card-title">Evolução das movimentações</h3><p class="card-subtitle">Saldo acumulado com base no histórico lançado. Passe o mouse ou toque para detalhar.</p></div>${evoSummaryHtml}</div>
        ${evolutionMarkup}
      </section>
    </div>`;
  }

  function renderInvestmentGrowthLineChart() {
    const currentTotalCents = Math.max(0, toCents(investmentTotal()));
    const movements = data.investmentHistory || [];
    if (currentTotalCents <= 0 && !movements.length) {
      return `<section class="card section-gap inv-growth-card" data-inv-growth-card>
        <div class="card-header">
          <div>
            <h3 class="card-title">Patrimônio acumulado por mês</h3>
            <p class="card-subtitle">Acompanhe a evolução mensal do seu patrimônio investido.</p>
          </div>
        </div>
        <div class="empty-inline">Adicione um ativo e registre movimentações para visualizar a curva de crescimento mensal.</div>
      </section>`;
    }
    const series = computeInvestmentGrowthSeries({
      currentTotalCents,
      movements,
      todayIso: localToday(),
      maxMonths: 24
    });
    const points = series.points || [];
    if (!points.length) return "";
    const lastIdx = points.length - 1;
    const growthSign = series.totalGrowthCents === 0 ? "" : series.totalGrowthCents > 0 ? "+" : "−";
    const growthClass = series.totalGrowthCents > 0 ? "is-pos" : series.totalGrowthCents < 0 ? "is-neg" : "";
    const growthPctLabel = series.totalGrowthPct != null
      ? ` (${growthSign}${Math.abs(series.totalGrowthPct).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%)`
      : "";
    const W = 680;
    const H = 192;
    const padX = points.length === 1 ? W / 2 : 18;
    const padY = 20;
    const axisMax = chartNiceMaxCents(Math.max(100, series.maxBalanceCents));
    const vals = points.map((p) => p.balanceCents);
    const geom = points.length >= 2
      ? chartLineGeom(vals, W, H, axisMax, padX, padY)
      : {
          points: [{ x: W / 2, y: H - padY - ((vals[0] / Math.max(1, axisMax)) * (H - padY * 2)) }],
          linePath: "",
          areaPath: ""
        };
    const monthReadoutHtml = (p) => {
      const sign = p.deltaCents === 0 ? "" : p.deltaCents > 0 ? "+" : "−";
      const dClass = p.deltaCents > 0 ? "is-pos" : p.deltaCents < 0 ? "is-neg" : "";
      const momText = p.momPct != null
        ? ` (${sign}${Math.abs(p.momPct).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%)`
        : "";
      const movText = p.movementCount === 0
        ? "Sem movimentações no mês"
        : `${p.movementCount} ${p.movementCount === 1 ? "movimentação" : "movimentações"}`;
      return `<strong>${esc(monthText(p.period, true))}</strong> · Saldo acumulado <b>${money(fromCents(p.balanceCents))}</b> · No mês <span class="trend-readout-delta ${dClass}">${sign}${money(fromCents(Math.abs(p.deltaCents)))}${esc(momText)}</span> · <span class="inv-growth-mov-count">${esc(movText)}</span>`;
    };
    const hitWidth = points.length === 1 ? 26 : Math.min(20, Math.max(5.5, 100 / Math.max(1, points.length)));
    const hitsMarkup = points.map((p, idx) => {
      const gp = geom.points[idx];
      const xPct = (gp.x / W) * 100;
      const yPct = (gp.y / H) * 100;
      const isSelected = idx === lastIdx;
      const posEdge = points.length > 1 ? (idx === 0 ? "is-first" : idx === lastIdx ? "is-last" : "") : "";
      const sign = p.deltaCents === 0 ? "" : p.deltaCents > 0 ? "+" : "−";
      const aria = `${monthText(p.period, true)}: patrimônio acumulado ${money(fromCents(p.balanceCents))}, variação mensal ${sign}${money(fromCents(Math.abs(p.deltaCents)))}`;
      return `<button type="button" class="inv-growth-hit ${isSelected ? "is-selected" : ""} ${posEdge}" style="left:${xPct.toFixed(2)}%;width:${hitWidth.toFixed(2)}%" data-inv-growth-hit="${idx}" data-inv-growth-readout-html="${esc(monthReadoutHtml(p))}" aria-label="${esc(aria)}" aria-pressed="${isSelected ? "true" : "false"}">
        <span class="inv-growth-guide" aria-hidden="true"></span>
        <span class="inv-growth-dot" style="top:${yPct.toFixed(2)}%" aria-hidden="true"></span>
        <em class="inv-growth-val" style="top:${yPct.toFixed(2)}%" aria-hidden="true">${esc(formatAxisMoney(fromCents(p.balanceCents)))}</em>
      </button>`;
    }).join("");
    const maxLabels = 7;
    const step = points.length <= maxLabels ? 1 : Math.ceil((points.length - 1) / (maxLabels - 1));
    const labelIndices = new Set([0, lastIdx]);
    for (let i = 0; i < points.length; i += step) labelIndices.add(i);
    const xLabels = points.map((p, idx) => {
      if (!labelIndices.has(idx)) return "";
      const xPct = (geom.points[idx].x / W) * 100;
      const alignClass = points.length > 1 ? (idx === 0 ? "is-start" : idx === lastIdx ? "is-end" : "") : "";
      return `<span class="inv-growth-x-tick ${alignClass}" style="left:${xPct.toFixed(2)}%">${esc(shortMonthText(p.period, points.length > 10 || p.period.slice(0, 4) !== points[lastIdx].period.slice(0, 4)))}</span>`;
    }).join("");
    const defPt = points[lastIdx];
    const singleNote = !series.hasMultipleMonths
      ? `<p class="inv-growth-note">${icon("info")}<span>Até o momento há registros apenas em ${esc(monthText(defPt.period, true))}. Conforme você lançar aportes ou ajustes em outros meses, a linha de crescimento histórico será preenchida automaticamente.</span></p>`
      : "";
    return `<section class="card section-gap inv-growth-card" data-inv-growth-card>
      <div class="card-header inv-growth-header">
        <div>
          <h3 class="card-title">Patrimônio acumulado por mês</h3>
          <p class="card-subtitle">Evolução consolidada dos seus investimentos ao final de cada mês. Toque ou passe o mouse nos pontos.</p>
        </div>
        <div class="inv-growth-summary">
          <div class="inv-growth-kpi">
            <span>Atual</span>
            <strong>${money(fromCents(series.currentTotalCents))}</strong>
          </div>
          ${series.hasMultipleMonths ? `<div class="inv-growth-kpi">
            <span>No período</span>
            <strong class="inv-growth-delta ${growthClass}">${growthSign}${money(fromCents(Math.abs(series.totalGrowthCents)))}${esc(growthPctLabel)}</strong>
          </div>` : ""}
        </div>
      </div>
      <div class="line-chart-wrap inv-growth-wrap" role="group" aria-label="Gráfico interativo do patrimônio acumulado por mês">
        <div class="axis-bar-y line-y">
          <span>${esc(formatAxisMoney(fromCents(axisMax)))}</span>
          <span>${esc(formatAxisMoney(fromCents(axisMax / 2)))}</span>
          <span>R$ 0</span>
        </div>
        <div class="inv-growth-stage">
          <div class="inv-growth-plot">
            <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="line-chart-svg">
              <defs>
                <linearGradient id="inv-growth-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" class="inv-growth-stop-top" />
                  <stop offset="100%" class="inv-growth-stop-bottom" />
                </linearGradient>
              </defs>
              <line x1="0" y1="${padY}" x2="${W}" y2="${padY}" class="svg-gridline" />
              <line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" class="svg-gridline" />
              <line x1="0" y1="${H - padY}" x2="${W}" y2="${H - padY}" class="svg-gridline" />
              ${geom.areaPath ? `<path d="${geom.areaPath}" class="inv-growth-area" />` : ""}
              ${geom.linePath ? `<path d="${geom.linePath}" class="inv-growth-line" />` : ""}
            </svg>
            <div class="inv-growth-overlay">${hitsMarkup}</div>
          </div>
          <div class="inv-growth-xaxis" aria-hidden="true">${xLabels}</div>
        </div>
      </div>
      <div class="trend-readout inv-growth-readout" data-inv-growth-readout aria-live="polite">${monthReadoutHtml(defPt)}</div>
      ${singleNote}
    </section>`;
  }

  function renderInvestmentTypeGoalsSection(values) {
    const progressList = computeInvestmentTypeGoalsProgress({
      assets: values.map((item) => ({ id: item.id, name: item.name, type: item.type, value: item.value })),
      goals: investmentTypeGoals,
      todayIso: localToday()
    });
    const statusLabel = (s) => s === "reached" ? "Meta atingida" : s === "overdue" ? "Prazo vencido" : s === "on-track" ? "Em andamento" : "Sem prazo";
    const cardsMarkup = progressList.map((g) => {
      const pctText = g.percent.toLocaleString("pt-BR", { minimumFractionDigits: g.percent % 1 === 0 ? 0 : 1, maximumFractionDigits: 1 });
      const dueLabel = g.dueDate ? `Prazo: ${dateText(g.dueDate)}` : "Sem prazo definido";
      const paceText = g.status === "reached"
        ? "Objetivo concluído com o saldo atual."
        : g.status === "overdue"
          ? `Faltam ${money(fromCents(g.remainingCents))} · prazo encerrado.`
          : g.requiredMonthlyCents != null
            ? `Faltam ${money(fromCents(g.remainingCents))} · ritmo sugerido de ${money(fromCents(g.requiredMonthlyCents))}/mês (${g.monthsRemaining} ${g.monthsRemaining === 1 ? "mês" : "meses"}).`
            : `Faltam ${money(fromCents(g.remainingCents))} para atingir o alvo.`;
      return `<article class="inv-goal-card is-${esc(g.status)}">
        <div class="inv-goal-top">
          <div class="inv-goal-heading">
            <div class="inv-goal-title-row">
              <h4>${esc(g.type)}</h4>
              <span class="inv-goal-status is-${esc(g.status)}">${esc(statusLabel(g.status))}</span>
            </div>
            <span class="inv-goal-sub">${g.assetCount} ${g.assetCount === 1 ? "ativo" : "ativos"} · ${esc(dueLabel)}</span>
          </div>
          <div class="inv-goal-actions">
            <button type="button" class="small-action" data-action="edit-investment-type-goal" data-id="${esc(g.typeKey)}" aria-label="Editar meta de ${esc(g.type)}">${icon("edit")}</button>
            <button type="button" class="small-action danger" data-action="delete-investment-type-goal" data-id="${esc(g.typeKey)}" aria-label="Excluir meta de ${esc(g.type)}">${icon("trash")}</button>
          </div>
        </div>
        <div class="inv-goal-values">
          <strong>${money(fromCents(g.currentCents))}</strong>
          <span>de ${money(fromCents(g.targetCents))}</span>
          <em class="inv-goal-pct is-${esc(g.status)}">${esc(pctText)}%</em>
        </div>
        <div class="inv-goal-track" role="progressbar" aria-label="Progresso da meta de ${esc(g.type)}" aria-valuenow="${Math.round(g.barPercent)}" aria-valuemin="0" aria-valuemax="100">
          <span class="inv-goal-fill is-${esc(g.status)}" style="width:${g.barPercent.toFixed(1)}%"></span>
        </div>
        <p class="inv-goal-pace">${esc(paceText)}</p>
        ${g.note ? `<p class="inv-goal-note">${esc(g.note)}</p>` : ""}
      </article>`;
    }).join("");

    const usedTypes = [...new Set(values.map((item) => String(item.type || "Investimento").trim()).filter(Boolean))];
    const quickSuggestions = (usedTypes.length ? usedTypes : ["Reserva", "Renda fixa", "Poupança"]).slice(0, 3);
    const emptyMarkup = `<div class="inv-goals-empty">
      <div class="inv-goals-empty-copy">
        <strong>Defina metas e prazos por tipo de ativo</strong>
        <p>Acompanhe barras de progresso dedicadas para Reserva, Renda fixa, Ações ou outros tipos e veja quanto falta por mês.</p>
      </div>
      <div class="inv-goals-quick">
        ${quickSuggestions.map((t) => `<button type="button" class="button button-light" data-action="add-investment-type-goal" data-id="${esc(t)}">${icon("plus")} ${esc(t)}</button>`).join("")}
      </div>
    </div>`;

    return `<section class="card section-gap inv-goals-section">
      <div class="card-header inv-goals-header">
        <div>
          <h3 class="card-title">Metas e prazos por tipo</h3>
          <p class="card-subtitle">Barras de progresso dedicadas comparando o saldo atual de cada tipo com o valor alvo e prazo desejado.</p>
        </div>
        <button type="button" class="button button-primary" data-action="add-investment-type-goal">${icon("plus")} Definir meta</button>
      </div>
      ${progressList.length ? `<div class="inv-goals-grid">${cardsMarkup}</div>` : emptyMarkup}
    </section>`;
  }

  const assets = data.investmentAccounts;
  const movements = [...(data.investmentHistory || [])].reverse().sort((a, b) => b.date.localeCompare(a.date));
  const historyRows = movements.map(entry => `<tr><td>${esc(dateText(entry.date))}</td><td>${esc(entry.assetName)}</td><td>${esc(entry.type)}</td><td>${esc(entry.description)}</td><td class="amount-cell">${money(fromCents(entry.amountCents))}</td></tr>`).join("");
  const values = assets.map((item) => ({ ...item, value: investmentValue(item) }));
  const groups = [...new Set(values.map((item) => item.institutionId || data.banks.find((bank) => bankKey(bank.name) === bankKey(item.institution))?.id || "sem-banco"))].map((bankId) => {
    const groupItems = values.filter((item) => (item.institutionId || data.banks.find((bank) => bankKey(bank.name) === bankKey(item.institution))?.id || "sem-banco") === bankId);
    const label = bankId === "sem-banco" ? "Sem banco vinculado" : bankName(bankId);
    const total = sumMoney(groupItems, (item) => item.value);
    const rows = groupItems.map((item) => `<article class="investment-card"><div class="investment-top"><span class="metric-icon blue">${icon("trend")}</span><div class="investment-actions"><button class="small-action" data-action="edit-investment" data-id="${esc(item.id)}" aria-label="Editar ${esc(item.name)}">${icon("edit")}</button>${item.linkedBalanceId ? "" : `<button class="small-action danger" data-action="delete-investment" data-id="${esc(item.id)}" aria-label="Excluir ${esc(item.name)}">${icon("trash")}</button>`}</div></div><span class="investment-kind">${esc(item.type || "Investimento")}</span><h3>${esc(item.name)}</h3><div class="investment-value">${money(item.value)}</div><div class="investment-meta">${esc(bankId === "sem-banco" ? "Escolha um banco cadastrado" : label)}</div>${item.returnRate != null && item.returnRate !== "" ? `<div class="investment-meta">Taxa informada: ${Number(item.returnRate).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}% ao ano</div>` : "<div class='investment-meta'>Rendimento não informado</div>"}${item.note ? `<p class="soft-note">${esc(item.note)}</p>` : ""}</article>`).join("");
    return `<section class="investment-bank-group"><div class="investment-bank-heading"><div><span class="investment-kind">INSTITUIÇÃO</span><h3>${esc(label)}</h3></div><strong>${money(total)}</strong></div><div class="investment-grid">${rows}</div></section>`;
  }).join("");
  const liquid = balanceTotal();
  const nonCash = sumMoney(assets.filter((item) => !item.linkedBalanceId), investmentValue);
  return `<section class="page-intro"><div><h2>Investimentos e reservas</h2><p>Acompanhe o valor que você informar, metas por tipo e evolução mensal do patrimônio.</p></div><div class="page-intro-actions"><button class="button button-primary" data-action="add-investment">${icon("plus")} Adicionar ativo</button></div></section>
    <div class="grid metric-grid"><article class="metric-card"><div class="metric-top"><span class="metric-label">Total acompanhado</span><span class="metric-icon">${icon("trend")}</span></div><div class="metric-value">${money(investmentTotal())}</div><div class="metric-foot"><span>${assets.length} ativo(s) ou reserva(s)</span></div></article><article class="metric-card"><div class="metric-top"><span class="metric-label">Dinheiro em contas e carteira</span><span class="metric-icon blue">${icon("wallet")}</span></div><div class="metric-value">${money(liquid)}</div><div class="metric-foot"><span>Conforme os saldos registrados</span></div></article><article class="metric-card"><div class="metric-top"><span class="metric-label">Ativos fora dos saldos</span><span class="metric-icon warm">${icon("coins")}</span></div><div class="metric-value">${money(nonCash)}</div><div class="metric-foot"><span>Não inclui a reserva já vinculada</span></div></article><article class="metric-card"><div class="metric-top"><span class="metric-label">Reserva de emergência</span><span class="metric-icon pink">${icon("spark")}</span></div><div class="metric-value">${money(data.balances.find((item) => item.id === "cofrinho")?.amount || 0)}</div><div class="metric-foot"><span>Valor atual do cofrinho</span></div></article></div>
    ${renderInvestmentGrowthLineChart()}
    ${renderInvestmentTypeGoalsSection(values)}
    ${investmentChartMarkup(values)}
    <section class="card section-gap"><div class="card-header"><div><h3 class="card-title">Carteira por instituição</h3><p class="card-subtitle">Selecione um banco cadastrado em cada ativo. O mesmo banco pode concentrar vários investimentos.</p></div></div>${values.length ? `<div class="investment-bank-list">${groups}</div>` : `<div class="empty-state"><span class="empty-art">${icon("trend")}</span><h3>Nenhum ativo cadastrado</h3><p>Adicione o ativo e escolha a instituição que já cadastrou. O valor é sempre informado por você.</p><button class="button button-primary" data-action="add-investment">${icon("plus")} Adicionar ativo</button></div>`}</section>
    <details class="card ov-more-details section-gap">
      <summary class="ov-more-summary">
        <div>
          <strong>Análises complementares e histórico</strong>
          <span>Liquidez vs. investimentos · Histórico de movimentações · Notas</span>
        </div>
        <span class="ov-more-chevron" aria-hidden="true">${icon("chevron-down")}</span>
      </summary>
      <div class="ov-more-body">
        ${renderInvestmentExtraCharts(liquid, nonCash)}
        <section class="card table-card"><div class="table-heading"><h3>Histórico de investimentos</h3>${assets.length ? '<button class="button button-primary" data-action="investment-movement">Registrar movimentação</button>' : ""}</div>${historyRows ? `<div class="table-wrap movement-scroll" tabindex="0" aria-label="Histórico de investimentos"><table><thead><tr><th>Data</th><th>Ativo</th><th>Tipo</th><th>Descrição</th><th>Valor</th></tr></thead><tbody>${historyRows}</tbody></table></div>` : '<div class="empty-inline">Nenhuma movimentação registrada.</div>'}</section>
        <div class="note-inline">${icon("info")}<span>Os valores dos ativos são informados por você. O app não estima rentabilidade e não soma investimentos vinculados a saldos novamente ao patrimônio.</span></div>
      </div>
    </details>`;
}
