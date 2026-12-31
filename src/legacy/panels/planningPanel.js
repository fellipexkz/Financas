import {
  addMonthlyDeposit,
  computeMonthlySavingsHistory,
  computeMonthlySavingsProgress,
  computeMonthlySavingsTargetLinePct
} from "../../lib/savingsGoal";

export {
  addMonthlyDeposit,
  computeMonthlySavingsHistory,
  computeMonthlySavingsProgress,
  computeMonthlySavingsTargetLinePct
};

export function renderPlanningPanel(ctx) {
  const {
    data,
    view,
    budgetAlertSettings,
    esc,
    icon,
    money,
    dateText,
    monthText,
    shortMonthText,
    formatAxisMoney,
    toCents,
    fromCents,
    localToday,
    addMonths,
    periodOf,
    periodsAvailable,
    periodRange,
    summaryFor,
    categoryById,
    categorySpendFor,
    budgetTotalFor,
    budgetSpend,
    budgetAlertsFor,
    renderBudgetAlertBanner,
    monthlySavingsGoal,
    emergencyCurrent,
    installmentMonthlyTotal,
    forecastFor,
    planningChartCards,
    monthlyCeilingFor,
    budgetCategorySumFor,
    monthNavigationMarkup,
    collapsibleTableCard,
    statusPill,
    purchaseSimulationMarkup,
    fallbackGoalProgressSeries,
    computeGoalProgressSeries,
    chartNiceMaxCents
  } = ctx;

  function renderGoalProgressChart(goal, current) {
    const input = {
      currentCents: toCents(current),
      targetCents: toCents(goal.target || 0),
      monthlyContributionCents: toCents(goal.monthlyContribution || 0),
      dueDate: goal.dueDate || "",
      todayIso: localToday(),
      history: Array.isArray(goal.history) ? goal.history : [],
      maxProjectedMonths: 24
    };
    const series = computeGoalProgressSeries
      ? computeGoalProgressSeries(input)
      : fallbackGoalProgressSeries(input);
    const pts = series.points;
    if (!pts.length) return "";

    const axisMaxCents = chartNiceMaxCents(Math.max(10000, series.maxCents));
    const W = 480;
    const H = 112;
    const padX = 12;
    const padY = 12;
    const innerW = W - padX * 2;
    const innerH = H - padY * 2;
    const baseY = padY + innerH;
    const xOf = (idx) => (pts.length > 1 ? padX + (innerW / (pts.length - 1)) * idx : padX + innerW / 2);
    const yOf = (cents) => baseY - Math.min(1, Math.max(0, cents) / axisMaxCents) * innerH;

    const actualCount = series.actualPoints.length;
    const lastActualIdx = Math.max(0, actualCount - 1);
    const targetY = series.targetCents > 0 ? yOf(series.targetCents) : null;

    let actualLinePath = "";
    let actualAreaPath = "";
    if (actualCount >= 2) {
      actualLinePath = series.actualPoints
        .map((p, idx) => `${idx === 0 ? "M" : "L"} ${xOf(idx).toFixed(1)} ${yOf(p.amountCents).toFixed(1)}`)
        .join(" ");
      actualAreaPath = `${actualLinePath} L ${xOf(lastActualIdx).toFixed(1)} ${baseY.toFixed(1)} L ${xOf(0).toFixed(1)} ${baseY.toFixed(1)} Z`;
    }

    let projLinePath = "";
    if (series.projectedPoints.length > 0) {
      const startPt = series.actualPoints[lastActualIdx];
      const segs = [`M ${xOf(lastActualIdx).toFixed(1)} ${yOf(startPt.amountCents).toFixed(1)}`];
      series.projectedPoints.forEach((p, idx) => {
        segs.push(`L ${xOf(actualCount + idx).toFixed(1)} ${yOf(p.amountCents).toFixed(1)}`);
      });
      projLinePath = segs.join(" ");
    }

    const readoutHtml = (p, idx) => {
      const valText = money(fromCents(p.amountCents));
      const pct = series.targetCents > 0 ? Math.min(999, Math.round((p.amountCents / series.targetCents) * 100)) : 0;
      const dateLbl = p.isProjected ? shortMonthText(p.period, true) : dateText(p.date);
      const status = p.isProjected
        ? "Projeção sem rendimento"
        : idx === lastActualIdx
          ? "Saldo atual"
          : "Registrado";
      return `<strong>${esc(dateLbl)}</strong> · <b>${esc(valText)}</b> (${pct}%) · <span>${esc(status)}</span>`;
    };

    const hitWidth = pts.length > 1 ? Math.max(4, Math.min(22, 100 / pts.length)) : 100;
    const hits = pts.map((p, idx) => {
      const xPct = (xOf(idx) / W) * 100;
      const yPct = (yOf(p.amountCents) / H) * 100;
      const isCurrent = idx === lastActualIdx;
      const isFirstOrLast = idx === 0 || idx === pts.length - 1;
      const isMinor = p.isProjected && series.projectedPoints.length > 6 && !isFirstOrLast && ((idx - lastActualIdx) % 3 !== 0);
      const aria = `${p.isProjected ? shortMonthText(p.period, true) : dateText(p.date)}: ${money(fromCents(p.amountCents))} (${p.isProjected ? "projeção" : "realizado"})`;
      return `<button type="button" class="goal-hit ${isCurrent ? "is-selected" : ""}" style="left:${xPct.toFixed(2)}%;width:${hitWidth.toFixed(2)}%" data-goal-hit="${idx}" data-goal-readout-html="${esc(readoutHtml(p, idx))}" aria-label="${esc(aria)}">
        <span class="goal-guide" aria-hidden="true"></span>
        <i class="goal-dot ${p.isProjected ? "is-proj" : "is-actual"} ${isCurrent ? "is-current" : ""} ${isMinor ? "is-minor" : ""}" style="top:${yPct.toFixed(2)}%" aria-hidden="true"></i>
      </button>`;
    }).join("");

    const labelIndices = [];
    if (pts.length === 1) {
      labelIndices.push(0);
    } else if (pts.length === 2) {
      labelIndices.push(0, 1);
    } else {
      labelIndices.push(0);
      const lastActualRatio = lastActualIdx / (pts.length - 1);
      const midIdx = lastActualRatio >= 0.24 && lastActualRatio <= 0.76
        ? lastActualIdx
        : Math.floor((pts.length - 1) / 2);
      if (midIdx > 0 && midIdx < pts.length - 1) labelIndices.push(midIdx);
      labelIndices.push(pts.length - 1);
    }
    const xLabels = labelIndices.map((idx) => {
      const p = pts[idx];
      const xPct = (xOf(idx) / W) * 100;
      const edgeClass = pts.length === 1
        ? ""
        : idx === 0
          ? "is-first"
          : idx === pts.length - 1
            ? "is-last"
            : "";
      const isCurrent = idx === lastActualIdx;
      return `<span class="goal-x-label ${edgeClass} ${isCurrent ? "is-current" : ""}" style="left:${xPct.toFixed(2)}%">${esc(shortMonthText(p.period, true))}</span>`;
    }).join("");

    let trackNote = "";
    if (series.targetCents > 0 && series.currentCents >= series.targetCents) {
      trackNote = `<span class="goal-track-note is-ok">Meta atingida</span>`;
    } else if (series.duePeriod && series.reachedTargetPeriod) {
      const onTrack = series.reachedTargetPeriod <= series.duePeriod;
      trackNote = `<span class="goal-track-note ${onTrack ? "is-ok" : "is-warn"}">${onTrack ? "No prazo" : "Após o prazo"} · ${esc(shortMonthText(series.reachedTargetPeriod, true))}</span>`;
    }

    const hintText = !series.hasHistory && !series.hasProjection
      ? "Use “Guardei” ou defina um aporte mensal para ver a evolução."
      : !series.hasHistory
        ? "O histórico real se forma conforme seus próximos registros."
        : "";

    return `<div class="goal-chart">
      <div class="goal-chart-head">
        <div class="goal-chart-legend">
          <span><i class="goal-leg-line is-actual"></i>Realizado</span>
          ${series.hasProjection ? `<span><i class="goal-leg-line is-proj"></i>Projeção</span>` : ""}
          ${series.targetCents > 0 ? `<span><i class="goal-leg-line is-target"></i>Meta</span>` : ""}
        </div>
        ${trackNote}
      </div>
      <div class="goal-chart-wrap" role="img" aria-label="Evolução temporal da meta ${esc(goal.name)}">
        <div class="goal-chart-y"><span>${esc(formatAxisMoney(fromCents(axisMaxCents)))}</span><span>${esc(formatAxisMoney(fromCents(axisMaxCents / 2)))}</span><span>R$ 0</span></div>
        <div class="goal-chart-main">
          <div class="goal-chart-plot">
            <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="goal-chart-svg" aria-hidden="true">
              <line x1="0" y1="${padY}" x2="${W}" y2="${padY}" class="svg-gridline" />
              <line x1="0" y1="${padY + innerH / 2}" x2="${W}" y2="${padY + innerH / 2}" class="svg-gridline" />
              <line x1="0" y1="${baseY}" x2="${W}" y2="${baseY}" class="svg-gridline is-base" />
              ${targetY != null ? `<line x1="0" y1="${targetY.toFixed(1)}" x2="${W}" y2="${targetY.toFixed(1)}" class="svg-line-goal-target" />` : ""}
              ${actualAreaPath ? `<path d="${actualAreaPath}" class="svg-area-goal-actual" />` : ""}
              ${projLinePath ? `<path d="${projLinePath}" class="svg-line-goal-proj" />` : ""}
              ${actualLinePath ? `<path d="${actualLinePath}" class="svg-line-goal-actual" />` : ""}
            </svg>
            <div class="goal-chart-overlay">${hits}</div>
          </div>
          <div class="goal-x-axis" aria-hidden="true">${xLabels}</div>
        </div>
      </div>
      <div class="goal-readout" data-goal-readout aria-live="polite">${readoutHtml(pts[lastActualIdx], lastActualIdx)}</div>
      ${hintText ? `<p class="goal-chart-hint">${esc(hintText)}</p>` : ""}
    </div>`;
  }

  function renderAiBudgetPanel(period) {
    const state = view.aiBudgetByPeriod[period] || { status: "idle", data: null, error: "" };
    const isLoading = state.status === "loading";
    const result = state.data;
    const actionLabels = {
      create: ["Criar limite", "is-create"],
      reduce: ["Reduzir", "is-reduce"],
      increase: ["Ajustar", "is-increase"],
      maintain: ["Manter", "is-maintain"]
    };

    const pendingApplyCount = (result?.recomendacoes || []).filter((rec) => {
      if (rec.action === "maintain" && rec.currentLimit > 0) return false;
      const existing = data.monthlyBudgets.find((item) => item.period === period && item.categoryId === rec.categoryId);
      return !existing || toCents(existing.limit) !== toCents(rec.suggestedLimit);
    }).length;

    const headerActions = isLoading
      ? `<button type="button" class="button button-primary ai-budget-btn" disabled aria-busy="true">${icon("spark")} Analisando…</button>`
      : result
        ? `<div class="ai-budget-header-actions">${pendingApplyCount > 0 ? `<button type="button" class="button button-light ai-budget-btn" data-action="apply-all-ai-budgets">${icon("check")} Aplicar todos (${pendingApplyCount})</button>` : ""}<button type="button" class="button button-primary ai-budget-btn" data-action="generate-ai-budget">${icon("spark")} Atualizar análise</button></div>`
        : `<button type="button" class="button button-primary ai-budget-btn" data-action="generate-ai-budget">${icon("spark")} Gerar recomendações</button>`;

    let bodyHtml = "";
    if (isLoading) {
      bodyHtml = `<div class="ai-budget-loading" role="status" aria-live="polite"><span class="ai-budget-pulse" aria-hidden="true"></span><div><strong>Analisando seus gastos de ${esc(monthText(period, true))}…</strong><small>Considerando categorias recentes, renda registrada, parcelas e metas.</small></div></div>`;
    } else if (state.status === "error") {
      bodyHtml = `<div class="ai-budget-error" role="alert"><div><strong>Não foi possível gerar a análise</strong><p>${esc(state.error)}</p></div><button type="button" class="button button-light" data-action="generate-ai-budget">Tentar novamente</button></div>`;
    } else if (result) {
      const recsHtml = (result.recomendacoes || []).map((rec) => {
        const [label, tone] = actionLabels[rec.action] || actionLabels.create;
        const existing = data.monthlyBudgets.find((item) => item.period === period && item.categoryId === rec.categoryId);
        const alreadyApplied = Boolean(existing && toCents(existing.limit) === toCents(rec.suggestedLimit));
        const limitLine = rec.currentLimit > 0
          ? `<span>Atual <b>${money(rec.currentLimit)}</b></span><span class="ai-budget-arrow" aria-hidden="true">→</span><span class="ai-budget-suggested">Sugerido <b>${money(rec.suggestedLimit)}</b></span>`
          : `<span class="ai-budget-suggested">Sugerido <b>${money(rec.suggestedLimit)}</b></span>`;
        return `<article class="ai-budget-item ${tone}">
          <div class="ai-budget-item-top">
            <div>
              <strong>${esc(rec.categoryName)}</strong>
              <span class="ai-budget-action-tag ${tone}">${esc(label)}</span>
            </div>
            <button type="button" class="button ${alreadyApplied ? "button-quiet is-applied" : "button-light"} ai-budget-apply" data-action="apply-ai-budget" data-category-id="${esc(rec.categoryId)}" data-limit="${Number(rec.suggestedLimit).toFixed(2)}" ${alreadyApplied ? "disabled" : ""}>${alreadyApplied ? `${icon("check")} Aplicado` : "Aplicar"}</button>
          </div>
          <div class="ai-budget-metrics">
            <span>Gasto no mês <b>${money(rec.currentSpent)}</b></span>
            <span>Média <b>${money(rec.avgSpent)}</b></span>
            <span class="ai-budget-limit-shift">${limitLine}</span>
          </div>
          <p class="ai-budget-reason">${esc(rec.reason)}</p>
        </article>`;
      }).join("");

      const tipsHtml = (result.dicasGerais || []).length
        ? `<div class="ai-budget-tips"><h4>Dicas práticas</h4><ul>${result.dicasGerais.map((tip) => `<li>${esc(tip)}</li>`).join("")}</ul></div>`
        : "";

      bodyHtml = `<div class="ai-budget-summary">
        <p>${esc(result.resumo)}</p>
        ${result.taxaPoupancaAlvoPct > 0 ? `<div class="ai-budget-savings"><span>Meta de poupança</span><strong>${esc(String(result.taxaPoupancaAlvoPct))}%</strong></div>` : ""}
      </div>
      ${recsHtml ? `<div class="ai-budget-grid">${recsHtml}</div>` : `<div class="empty-inline">Nenhuma alteração necessária nas categorias analisadas.</div>`}
      ${tipsHtml}
      <p class="ai-budget-footnote">Análise baseada apenas nos totais por categoria, renda, parcelas e metas (sem enviar descrições ou nomes de terceiros).</p>`;
    }

    return `<section class="card ai-budget-card ${result ? "has-results" : ""}" aria-labelledby="ai-budget-title">
      <div class="card-header ai-budget-header">
        <div class="ai-budget-title-wrap">
          <span class="ai-budget-icon" aria-hidden="true">${icon("spark")}</span>
          <div>
            <h3 class="card-title" id="ai-budget-title">Recomendações de orçamento com IA</h3>
            <p class="card-subtitle">Sugestões personalizadas para ${esc(monthText(period, true))} com base no seu histórico recente, renda e metas.</p>
          </div>
        </div>
        ${headerActions}
      </div>
      ${bodyHtml}
    </section>`;
  }

  function renderMonthlySavingsGoalCard(period) {
    const goal = monthlySavingsGoal();
    if (!goal) {
      return `<section class="card monthly-savings-card section-gap">
        <div class="card-header">
          <div>
            <h3 class="card-title">Meta de economia mensal</h3>
            <p class="card-subtitle">Defina quanto deseja guardar por mês e acompanhe sua evolução automaticamente ou por aportes.</p>
          </div>
          <button type="button" class="button button-light" data-action="add-monthly-savings-goal">${icon("plus")} Definir meta mensal</button>
        </div>
        <div class="monthly-savings-empty">
          <span class="monthly-savings-empty-icon" aria-hidden="true">${icon("savings")}</span>
          <div>
            <strong>Comece com um alvo mensal realista</strong>
            <p>Você pode comparar automaticamente receitas menos despesas do mês ou registrar manualmente cada valor guardado.</p>
          </div>
        </div>
      </section>`;
    }

    const progress = computeMonthlySavingsProgress(goal, period, summaryFor(period));
    const allPeriods = periodsAvailable();
    const selIdx = allPeriods.indexOf(period);
    const endIdx = selIdx >= 0 && allPeriods.length - selIdx <= 6
      ? allPeriods.length
      : selIdx >= 0
        ? Math.min(allPeriods.length, selIdx + 1)
        : allPeriods.length;
    const historyPeriods = allPeriods.slice(Math.max(0, endIdx - 6), endIdx);
    const history = computeMonthlySavingsHistory(goal, historyPeriods, (p) => summaryFor(p), 6);
    const targetLinePct = computeMonthlySavingsTargetLinePct(history, progress.targetCents);

    const modeLabel = progress.mode === "manual" ? "Manual" : "Automática";
    const statusBadge =
      progress.status === "met"
        ? `<span class="monthly-savings-badge is-met">Meta atingida</span>`
        : progress.status === "deficit"
          ? `<span class="monthly-savings-badge is-deficit">No negativo</span>`
          : progress.status === "no_income"
            ? `<span class="monthly-savings-badge is-muted">Sem receita</span>`
            : `<span class="monthly-savings-badge is-progress">Em andamento</span>`;

    const statusMessage =
      progress.status === "met"
        ? progress.surplusOverTargetCents > 0
          ? `Você superou sua meta mensal em ${money(fromCents(progress.surplusOverTargetCents))}.`
          : "Parabéns! Você atingiu exatamente a sua meta de economia neste mês."
        : progress.status === "deficit"
          ? `Suas despesas superaram as receitas em ${money(fromCents(Math.abs(progress.rawSurplusCents || 0)))} neste mês.`
          : progress.status === "no_income"
            ? "Registre suas receitas deste mês para acompanhar a sobra automaticamente."
            : `Faltam ${money(fromCents(progress.remainingCents))} para atingir sua meta em ${monthText(period, true)}.`;

    const historyMarkup = history.length > 0
      ? `<div class="monthly-savings-history">
          <div class="monthly-savings-history-head">
            <span>Histórico recente</span>
            <small>Alvo: ${money(fromCents(progress.targetCents))}/mês</small>
          </div>
          <div class="monthly-savings-bars" role="list" aria-label="Progresso da meta de economia nos últimos meses">
            ${targetLinePct > 0 ? `<div class="monthly-savings-target-line" style="bottom:calc(24px + (100% - 24px) * ${(Math.min(100, targetLinePct) / 100).toFixed(4)})" aria-hidden="true"></div>` : ""}
            ${history.map((point) => {
              const isSelected = point.period === period;
              const barClass = point.status === "met" ? "is-met" : point.status === "deficit" ? "is-deficit" : "";
              const shortLabel = shortMonthText(point.period, true);
              return `<button type="button" role="listitem" class="monthly-savings-bar-col ${isSelected ? "is-selected" : ""}" data-savings-period="${esc(point.period)}" title="${esc(monthText(point.period, true))}: ${esc(money(fromCents(point.savedCents)))} (${point.percent}%)">
                <span class="monthly-savings-bar-track">
                  <span class="monthly-savings-bar-fill ${barClass}" style="height:${Math.max(point.savedCents > 0 ? 4 : 0, point.barPercent).toFixed(2)}%"></span>
                </span>
                <small>${esc(shortLabel)}</small>
              </button>`;
            }).join("")}
          </div>
        </div>`
      : "";

    const fillClass =
      progress.status === "met" ? "is-met" : progress.status === "deficit" ? "is-deficit" : "";

    return `<section class="card monthly-savings-card section-gap">
      <div class="card-header">
        <div class="monthly-savings-heading">
          <div class="monthly-savings-title-line">
            <h3 class="card-title">${esc(goal.name || "Meta de economia mensal")}</h3>
            <span class="goal-tag">${modeLabel}</span>
            ${statusBadge}
          </div>
          <p class="card-subtitle">${esc(monthText(period, true))} · ${progress.mode === "manual" ? "Aportes registrados manualmente neste mês" : "Calculado automaticamente por receitas menos despesas"}</p>
        </div>
        <div class="monthly-savings-actions">
          ${progress.mode === "manual" ? `<button type="button" class="button button-primary monthly-savings-deposit-btn" data-action="contribute-goal" data-id="${esc(goal.id)}">${icon("plus")} Guardei neste mês</button>` : ""}
          <button type="button" class="small-action" data-action="edit-goal" data-id="${esc(goal.id)}" aria-label="Editar meta de economia mensal">${icon("edit")}</button>
          <button type="button" class="small-action danger" data-action="delete-goal" data-id="${esc(goal.id)}" aria-label="Excluir meta de economia mensal">${icon("trash")}</button>
        </div>
      </div>
      <div class="monthly-savings-body">
        <div class="monthly-savings-main">
          <div class="monthly-savings-kpi">
            <strong>${money(fromCents(progress.savedCents))}</strong>
            <span>de ${money(fromCents(progress.targetCents))}</span>
            <b class="monthly-savings-pct ${fillClass}">${progress.percent}%</b>
          </div>
          <div class="progress-track monthly-savings-track" role="progressbar" aria-valuenow="${Math.min(100, Math.max(0, progress.percent))}" aria-valuemin="0" aria-valuemax="100" aria-label="Progresso da meta de economia mensal">
            <div class="progress-fill monthly-savings-fill ${fillClass}" style="width:${progress.barPercent.toFixed(2)}%"></div>
          </div>
          <p class="monthly-savings-status">${esc(statusMessage)}</p>
        </div>
        ${historyMarkup}
      </div>
    </section>`;
  }

  const period = view.planMonth;
  const budgets = data.monthlyBudgets.filter((item) => item.period === period);
  const budgetTotal = budgetTotalFor(period);
  const spent = budgetSpend(period, budgets);
  const remaining = fromCents(toCents(budgetTotal) - toCents(spent));
  const budgetAlerts = budgetAlertsFor(period);
  const totalToneClass = budgetAlerts.overallLevel === "exceeded" ? "is-exceeded" : budgetAlerts.overallLevel === "warning" ? "is-warning" : "";
  const budgetRows = budgets.map((item) => {
    const category = categoryById(item.categoryId);
    const used = categorySpendFor(period, item.categoryId);
    const evaluated = budgetAlerts.categories.find((entry) => entry.budgetId === item.id);
    const level = evaluated?.level || "ok";
    const pctDisplay = evaluated?.percent ?? (Number(item.limit) ? Math.round((used / item.limit) * 100) : 0);
    const barPct = evaluated?.barPercent ?? (Number(item.limit) ? Math.min(100, Math.max(0, (used / item.limit) * 100)) : 0);
    const fillClass = level === "exceeded" ? "is-exceeded" : level === "warning" ? "is-warning" : "";
    const badgeMarkup = level === "exceeded"
      ? `<span class="budget-row-badge is-exceeded">${evaluated?.reachedExact ? "Atingido · 100%" : `Ultrapassado · ${pctDisplay}%`}</span>`
      : level === "warning"
        ? `<span class="budget-row-badge">Perto · ${pctDisplay}%</span>`
        : "";
    const detailText = level === "exceeded" && !evaluated?.reachedExact
      ? `${money(used)} de ${money(item.limit)} · acima em ${money(fromCents(evaluated.overCents))}`
      : `${money(used)} de ${money(item.limit)}`;
    return `<div class="budget-row"><div class="budget-row-info"><div class="budget-row-title-line"><strong>${esc(category.name)}</strong>${badgeMarkup}</div><small class="${level === "exceeded" ? "is-exceeded" : ""}">${detailText}</small></div><div class="progress-track"><div class="progress-fill ${fillClass}" style="width:${barPct.toFixed(2)}%"></div></div><div class="table-actions"><button class="small-action" data-action="edit-budget" data-id="${esc(item.id)}" aria-label="Editar limite de ${esc(category.name)}">${icon("edit")}</button><button class="small-action danger" data-action="delete-budget" data-id="${esc(item.id)}" aria-label="Remover limite de ${esc(category.name)}">${icon("trash")}</button></div></div>`;
  }).join("");
  const cumulativeGoals = data.goals.filter((goal) => goal.kind !== "monthly_savings");
  const goals = cumulativeGoals.map((goal) => {
    const current = goal.kind === "emergency" ? emergencyCurrent() : Number(goal.current || 0);
    const progress = Number(goal.target) > 0 ? Math.min(100, Math.max(0, current / Number(goal.target) * 100)) : 0;
    const remainingToGoal = Math.max(0, Number(goal.target || 0) - current);
    const monthsToGoal = Number(goal.monthlyContribution || 0) > 0 ? Math.ceil(remainingToGoal / Number(goal.monthlyContribution)) : null;
    const estimatedMonth = monthsToGoal != null ? monthText(addMonths(periodOf(localToday()), monthsToGoal), true) : "Sem aporte mensal";
    return `<article class="goal-card"><div class="goal-card-top"><span class="goal-mark">✦</span><div class="table-actions"><button class="small-action" data-action="edit-goal" data-id="${esc(goal.id)}" aria-label="Editar meta ${esc(goal.name)}">${icon("edit")}</button><button class="small-action danger" data-action="delete-goal" data-id="${esc(goal.id)}" aria-label="Excluir meta ${esc(goal.name)}">${icon("trash")}</button></div></div><h3>${esc(goal.name)}${goal.kind === "emergency" ? '<span class="goal-tag">Reserva</span>' : ""}</h3><div class="goal-amounts"><strong>${money(current)}</strong><span>de ${money(goal.target)}</span></div><div class="progress-track goal-progress"><div class="progress-fill" style="width:${progress}%"></div><i style="left:50%"></i></div><div class="goal-foot"><span>${progress.toFixed(0)}% concluída · ${esc(estimatedMonth)}</span><span>${goal.dueDate ? `Prazo desejado: ${esc(dateText(goal.dueDate))}` : ""}</span></div>${goal.monthlyContribution ? `<p class="goal-contribution">Aporte desejado: ${money(goal.monthlyContribution)}/mês · estimativa sem rendimento</p>` : `<p class="goal-contribution">Defina um aporte mensal para estimar o prazo.</p>`}${renderGoalProgressChart(goal, current)}<button class="button button-light goal-save-button" data-action="contribute-goal" data-id="${esc(goal.id)}">${icon("plus")} Guardei</button></article>`;
  }).join("");
  const currentPeriod = periodOf(localToday());
  const available = periodsAvailable();
  const firstInstallment = available.find(month => installmentMonthlyTotal(month) > 0);
  const firstPeriod = [period, currentPeriod, firstInstallment].filter(Boolean).sort()[0];
  const forecastPeriods = periodRange(firstPeriod, [currentPeriod, period, available.at(-1)].sort().at(-1));
  const forecastRows = forecastPeriods.map((month) => forecastFor(month)).map((item) => {
    const budget = item.budget;
    const statusLabel = item.status === "sem dados" ? "Sem dados" : item.status === "projeção" ? "Previsão" : item.status === "parcial" ? "Parcial" : "Registrado";
    return `<tr><td><strong>${esc(monthText(item.period, true))}</strong></td><td class="amount-cell">${item.income == null ? "—" : money(item.income)}</td><td class="amount-cell">${item.hasData ? money(item.expenses) : "—"}</td><td class="amount-cell">${item.installments ? money(item.installments) : "—"}</td><td class="amount-cell">${budget ? money(budget) : "—"}</td><td>${item.income == null ? statusPill(statusLabel, "neutral") : money(item.income - item.expenses)}</td></tr>`;
  }).join("");
  const { budgetCompareCard, divergingCard, hasResults } = planningChartCards(period, budgets, forecastPeriods);
  const pairDivergingLeft = !budgetCompareCard && hasResults && cumulativeGoals.length > 0;
  const leftExtras = budgetCompareCard || (pairDivergingLeft ? divergingCard : "");
  const belowPlanningCard = divergingCard && !pairDivergingLeft
    ? `<div class="planning-below section-gap">${divergingCard}</div>`
    : "";
  const standaloneCeiling = monthlyCeilingFor(period);
  const categoryBudgetSum = budgetCategorySumFor(period);
  const ceilingBadge = standaloneCeiling != null
    ? `<span class="ceiling-source-tag is-custom">Teto total independente</span>`
    : categoryBudgetSum > 0
      ? `<span class="ceiling-source-tag">Soma das categorias</span>`
      : "";
  const ceilingActions = `<div class="ceiling-editor-row">${ceilingBadge}<button type="button" class="card-link" data-action="open-monthly-ceiling" data-id="${esc(period)}">${standaloneCeiling != null ? "Editar teto total" : "Definir teto total"}</button>${standaloneCeiling != null ? `<button type="button" class="card-link is-muted" data-action="clear-monthly-ceiling" data-id="${esc(period)}">Usar soma</button>` : ""}</div>`;
  const budgetTotalBlock = budgetTotal
    ? `<div class="budget-total-wrap"><div class="budget-total"><strong>${money(budgetTotal)}</strong><span>usado ${money(spent)} · ${remaining >= 0 ? `restam ${money(remaining)}` : `acima em ${money(Math.abs(remaining))}`}</span><b class="budget-total-head-pct ${totalToneClass}">${budgetAlerts.totalPercent}%</b></div><div class="progress-track budget-total-bar"><div class="progress-fill ${totalToneClass}" style="width:${budgetAlerts.totalBarPercent.toFixed(2)}%"></div></div>${ceilingActions}</div>`
    : `<div class="budget-total"><strong>—</strong><span>Defina um limite para acompanhar o mês.</span></div>${ceilingActions}`;
  return `<section class="page-intro"><div><h2>Metas, limites e previsões</h2><p>Planeje com os valores registrados e identifique meses sem informação suficiente.</p></div><div class="page-intro-actions">${monthNavigationMarkup(period, "plan", "Mês de planejamento", available)}<button class="button button-primary" data-action="add-goal">${icon("plus")} Nova meta</button></div></section>
    ${renderMonthlySavingsGoalCard(period)}
    ${renderAiBudgetPanel(period)}
    ${renderBudgetAlertBanner(period, { compact: false })}
    <div class="grid planning-top section-gap"><div class="planning-col"><section class="card budget-panel"><div class="card-header"><div><h3 class="card-title">Limite de ${esc(monthText(period, true))}</h3><p class="card-subtitle">Alerta configurado em ${budgetAlertSettings.warningThresholdPct}% · uso pelos lançamentos classificados.</p></div><button class="card-link" data-action="add-budget">Adicionar categoria ${icon("plus")}</button></div>${budgetTotalBlock}${budgetRows || `<div class="empty-inline">Nenhum limite configurado para este mês.</div>`}</section>${leftExtras}</div><section class="card"><div class="card-header"><div><h3 class="card-title">Metas e objetivos</h3><p class="card-subtitle">Acompanhe o progresso informado por você.</p></div><button class="card-link" data-action="add-goal">Nova meta ${icon("plus")}</button></div>${goals ? `<div class="goal-grid">${goals}</div>` : `<div class="empty-state compact-empty"><span class="empty-art">${icon("spark")}</span><h3>Escolha uma meta para acompanhar</h3><p>Registre o valor alvo, o que já guardou e, se quiser, uma data desejada.</p><button class="button button-light" data-action="add-goal">Criar meta</button></div>`}</section></div>
    ${belowPlanningCard}
    ${collapsibleTableCard({
      key: "forecast",
      title: "Previsão mês a mês",
      subtitle: "Consulte os totais mensais registrados e as parcelas informadas para os próximos meses.",
      compactSubtitle: `${forecastPeriods.length} meses listados`,
      metricLabel: "Mês ref.",
      metricValue: shortMonthText(period, true),
      bodyHtml: `<div class="table-wrap"><table class="forecast-table"><thead><tr><th>Mês</th><th>Receitas informadas</th><th>Despesas previstas</th><th>Parcelas conhecidas</th><th>Limite definido</th><th>Resultado estimado</th></tr></thead><tbody>${forecastRows}</tbody></table></div>`,
      noteHtml: `<div class="note-inline">${icon("info")}<span>Traços indicam dados não informados. Parcelas conhecidas incluem as de terceiros. Sem resumo importado, a previsão acrescenta apenas suas parcelas ainda não lançadas.</span></div>`
    })}
    <details class="card ov-more-details section-gap purchase-card-details">
      <summary class="ov-more-summary">
        <div>
          <strong>Simulador: antes de comprar</strong>
          <span>Veja o impacto de uma compra à vista ou parcelada nos limites mensais</span>
        </div>
        <span class="ov-more-chevron" aria-hidden="true">${icon("chevron-down")}</span>
      </summary>
      <div class="ov-more-body purchase-card">
        <div class="purchase-fields"><label class="field"><span>Valor total</span><input id="purchase-amount" type="text" inputmode="decimal" data-numeric="decimal" value="${esc(view.purchaseAmount)}" placeholder="0,00"></label><label class="field"><span>Parcelas</span><select id="purchase-installments">${[1, 2, 3, 6, 10, 12, 18, 24].map((number) => `<option value="${number}" ${Number(view.purchaseInstallments) === number ? "selected" : ""}>${number === 1 ? "À vista" : `${number}x`}</option>`).join("")}</select></label></div>
        <div id="purchase-result">${purchaseSimulationMarkup(period, spent, budgetTotal)}</div>
        <p class="soft-note">Conta simples, sem juros e baseada apenas nos limites por categoria configurados. O app não registra a compra nem confirma aprovação de crédito.</p>
      </div>
    </details>`;
}
