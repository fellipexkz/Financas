import { computeMonthlyCalendar } from "../../lib/commitments";

export { computeMonthlyCalendar };

export function renderCommitmentsPanel(ctx) {
  const {
    data,
    view,
    esc,
    icon,
    money,
    dateText,
    monthText,
    shortMonthText,
    toCents,
    fromCents,
    fromISO,
    localToday,
    addMonths,
    periodOf,
    periodsAvailable,
    dueStatus,
    effectivePayment,
    statusPill,
    commitmentsFor,
    invoiceStatusLabel,
    historicalInvoiceKey,
    invoiceHistoryPeriods,
    monthNavigationMarkup,
    collapsibleTableCard,
    stackedRatioBarMarkup,
    bankKey,
    bankName,
    formatPct,
    receiveTotals,
    installmentMonthlyTotal,
    installmentTotal,
    installmentPersonalTotal,
    chartShares,
    paymentsFor,
    paymentTotals,
    renderDueAlertBanner,
    renderRecurringExpenses,
    calendarPeriodsAvailable,
    moneyCompact
  } = ctx;

  function renderPaymentTable(items) {
    if (!items.length) return `<div class="empty-state"><span class="empty-art">${icon("calendar")}</span><h3>Nenhum pagamento neste mês</h3><p>Cadastre uma conta ou fatura para acompanhar o vencimento e o status de pagamento.</p><button class="button button-primary" data-action="add-payment">${icon("plus")} Adicionar pagamento</button></div>`;
    const rows = items.map((item) => {
      const status = dueStatus(item);
      const raw = Number(item.amount || 0);
      const included = effectivePayment(item);
      if (item.virtual) {
        const isVirtualInvoice = Boolean(item.cardId);
        const pill = isVirtualInvoice && !item.projected ? statusPill("Em aberto", "") : statusPill("Previsto", "projected");
        const link = isVirtualInvoice
          ? `<button class="card-link" data-tab="invoices">Ver faturas</button>`
          : `<button class="card-link" data-tab="installments">Ver parcelas</button>`;
        return `<tr><td>${esc(item.monthOnly ? shortMonthText(periodOf(item.dueDate), true) : dateText(item.dueDate))}</td><td><strong>${esc(item.name)}</strong><span class="sub-cell">${esc(item.account)}</span></td><td class="amount-cell">${money(included)}</td><td>${pill}</td><td class="amount-cell">${link}</td></tr>`;
      }
      const paidFromNote = item.paid && item.paidFromLabel ? `<span class="sub-cell is-paid-from">Paga via ${esc(item.paidFromLabel)}${item.paidAt ? ` · ${esc(dateText(item.paidAt))}` : ""}</span>` : "";
      return `<tr>
        <td class="payment-date"><span class="date-day">${esc(fromISO(item.dueDate)?.toLocaleDateString("pt-BR", { day: "2-digit" }) || "—")}</span><span class="date-month">${esc(dateText(item.dueDate))}</span></td>
        <td><strong>${esc(item.name)}</strong><span class="sub-cell">${esc(item.account || "Sem conta")}</span>${item.autoCardInvoice ? '<span class="sub-cell">Gerada automaticamente pelas compras no cartão</span>' : ""}${paidFromNote}</td>
        <td class="amount-cell"><span class="split-amount"><strong>${money(included)}</strong>${item.projected ? `<small>Inclui parcelas previstas</small>` : raw !== included ? `<small>do original <em>${money(raw)}</em></small>` : ""}</span></td>
        <td>${statusPill(status[0], status[1])}</td>
        <td><div class="table-actions">${item.paid ? `<button class="button button-quiet" data-action="reopen-payment" data-id="${esc(item.id)}">${icon("undo")} Reabrir</button>` : `<button class="button button-quiet is-pay-cta" data-action="open-pay-payment" data-id="${esc(item.id)}">${icon("check")} Pagar</button>`}${item.autoCardInvoice ? "" : `<button class="small-action" data-action="edit-payment" data-id="${esc(item.id)}" aria-label="Editar ${esc(item.name)}">${icon("edit")}</button><button class="small-action danger" data-action="delete-payment" data-id="${esc(item.id)}" aria-label="Excluir ${esc(item.name)}">${icon("trash")}</button>`}</div></td>
      </tr>`;
    }).join("");
    return `<div class="table-wrap"><table><thead><tr><th>Vencimento</th><th>Conta / compromisso</th><th>Valor previsto</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  function renderInvoiceHistory() {
    const periods = invoiceHistoryPeriods();
    if (!periods.includes(view.invoiceHistoryMonth)) view.invoiceHistoryMonth = periods.find(month => month >= view.invoiceHistoryMonth) || periods.at(-1) || periodOf(localToday());
    const invoices = commitmentsFor(view.invoiceHistoryMonth).invoices;
    const totalCents = invoices.reduce((sum, item) => sum + toCents(effectivePayment(item)), 0);
    const openCents = invoices.filter((item) => !item.paid).reduce((sum, item) => sum + toCents(effectivePayment(item)), 0);
    const rows = invoices.map((item) => {
      const card = data.creditLimits.find((entry) => entry.id === item.cardId);
      const label = invoiceStatusLabel(item);
      const status = item.historicalPaidOverride ? "paid" : (item.projected || item.historical ? "neutral" : item.paid ? "paid" : "");
      const isRealPayment = Boolean(item.id && !item.virtual && data.payments.some((p) => p.id === item.id));
      const invRef = isRealPayment ? `payment:${item.id}` : `key:${item.invoiceKey || historicalInvoiceKey(item, view.invoiceHistoryMonth)}`;
      const isPaid = Boolean(item.paid && !item.historical) || Boolean(item.historicalPaidOverride);
      const actionBtn = isPaid
        ? `<button type="button" class="button button-quiet invoice-pay-btn is-reopen" data-action="reopen-invoice" data-id="${esc(invRef)}" data-choice-value="${esc(view.invoiceHistoryMonth)}">Reabrir</button>`
        : `<button type="button" class="button button-light invoice-pay-btn" data-action="mark-invoice-paid" data-id="${esc(invRef)}" data-choice-value="${esc(view.invoiceHistoryMonth)}">${icon("check")} Marcar paga</button>`;
      return `<tr><td>${esc(item.monthOnly ? shortMonthText(view.invoiceHistoryMonth, true) : dateText(item.dueDate))}</td><td><strong>${esc(card?.cardName || item.name)}</strong><span class="sub-cell">${esc(bankName(card?.bankId || item.bankId, item.account))}</span></td><td class="amount-cell">${money(fromCents(toCents(effectivePayment(item))))}</td><td>${statusPill(label, status)}</td><td class="invoice-action-cell">${actionBtn}</td></tr>`;
    }).join("");
    return `${invoices.length ? `<div class="toolbar">${monthNavigationMarkup(view.invoiceHistoryMonth, "invoice-history", "Mês do histórico de faturas", periods)}</div>` : ""}${invoices.length ? `<div class="summary-strip"><div class="summary-mini"><span>Faturas no período</span><strong>${invoices.length}</strong></div><div class="summary-mini"><span>Total registrado ou projetado</span><strong>${money(fromCents(totalCents))}</strong></div><div class="summary-mini"><span>Em aberto</span><strong>${money(fromCents(openCents))}</strong></div></div>${collapsibleTableCard({
      key: "invoices",
      title: "Histórico de faturas",
      subtitle: `${monthText(view.invoiceHistoryMonth, true)} · marque faturas antigas ou abertas como pagas em 1 clique.`,
      compactSubtitle: `${invoices.length} ${invoices.length === 1 ? "fatura" : "faturas"} em ${shortMonthText(view.invoiceHistoryMonth, true)}`,
      metricLabel: "Total",
      metricValue: money(fromCents(totalCents)),
      sectionClass: "",
      bodyHtml: `<div class="table-wrap"><table><thead><tr><th>Vencimento</th><th>Cartão</th><th>Valor da fatura</th><th>Status</th><th>Ação</th></tr></thead><tbody>${rows}</tbody></table></div>`
    })}` : `<section class="card empty-state invoice-empty"><span class="empty-art">${icon("calendar")}</span><h3>Nenhum registro de fatura encontrado para este período</h3><p>As faturas serão acumuladas automaticamente a partir das compras registradas em cada cartão.</p></section>`}`;
  }

  function renderReceivablesCharts(totals) {
    const paidCents = Math.max(0, toCents(totals.all) - toCents(totals.open));
    const openCents = Math.max(0, toCents(totals.open));
    const statusSegs = [
      { key: "paid", label: "Já recebido", valueCents: paidCents, color: "#2c8a7a" },
      { key: "open", label: "Em aberto", valueCents: openCents, color: "#d2a25c" }
    ];
    const byPerson = new Map();
    for (const item of totals.openItems || []) {
      const person = String(item.person || "Sem nome").trim() || "Sem nome";
      byPerson.set(person, (byPerson.get(person) || 0) + toCents(item.amount || 0));
    }
    const debtors = [...byPerson.entries()]
      .map(([label, valueCents]) => ({ label, valueCents }))
      .sort((a, b) => b.valueCents - a.valueCents)
      .slice(0, 6);
    const maxDebtor = Math.max(1, ...debtors.map((d) => d.valueCents));
    return `<div class="grid analytics-grid section-gap">
      <section class="card">
        <div class="card-header"><div><h3 class="card-title">Status dos reembolsos</h3><p class="card-subtitle">Comparação entre valores já recebidos e pendentes.</p></div></div>
        ${paidCents > 0 || openCents > 0 ? stackedRatioBarMarkup(statusSegs, "Status dos valores a receber") : `<div class="empty-inline">Sem valores registrados.</div>`}
      </section>
      <section class="card">
        <div class="card-header"><div><h3 class="card-title">Maiores valores em aberto</h3><p class="card-subtitle">Agrupado por pessoa pendente.</p></div></div>
        ${debtors.length ? debtors.map((d) => `<div class="analytics-row"><div><strong>${esc(d.label)}</strong><span><b>${formatPct(openCents > 0 ? (d.valueCents / openCents) * 100 : 0)}</b> · ${money(fromCents(d.valueCents))}</span></div><div class="progress-track"><div class="progress-fill warm" style="width:${(d.valueCents / maxDebtor) * 100}%"></div></div></div>`).join("") : `<div class="empty-inline">Todos os reembolsos estão quitados.</div>`}
      </section>
    </div>`;
  }

  function renderReceivables() {
    const totals = receiveTotals();
    if (!data.receivables.length) return `<div class="empty-state"><span class="empty-art">${icon("coins")}</span><h3>Nenhum valor a receber</h3><p>Adicione um reembolso ou uma despesa dividida para acompanhar o que falta voltar para você.</p><button class="button button-primary" data-action="add-receivable">${icon("plus")} Adicionar valor</button></div>`;
    const filters = [{ id: "pending", label: "Pendentes" }, { id: "paid", label: "Pagos" }, { id: "all", label: "Todos" }];
    const filteredReceivables = data.receivables.filter((item) => view.receivableFilter === "all"
      || (view.receivableFilter === "paid" ? item.paid : !item.paid));
    const rows = [...filteredReceivables].sort((a, b) => Number(a.paid) - Number(b.paid) || a.person.localeCompare(b.person, "pt-BR")).map((item) => `<tr>
      <td><strong>${esc(item.person)}</strong></td><td>${esc(item.description || "Reembolso")}</td>
      <td class="amount-cell">${money(item.amount)}</td><td>${item.dueDate ? esc(dateText(item.dueDate)) : "<span class='sub-cell'>Sem vencimento</span>"}</td>
      <td>${item.paid ? statusPill("Pago", "paid") : statusPill("Em aberto", "")}</td>
      <td><div class="table-actions"><button class="button button-quiet" data-action="toggle-receivable" data-id="${esc(item.id)}">${item.paid ? icon("undo") : icon("check")} ${item.paid ? "Reabrir" : "Recebido"}</button><button class="small-action" data-action="edit-receivable" data-id="${esc(item.id)}" aria-label="Editar valor a receber">${icon("edit")}</button><button class="small-action danger" data-action="delete-receivable" data-id="${esc(item.id)}" aria-label="Excluir valor a receber">${icon("trash")}</button></div></td>
    </tr>`).join("");
    return `<div class="summary-strip"><div class="summary-mini"><span>Em aberto</span><strong>${money(totals.open)}</strong></div><div class="summary-mini"><span>Total registrado</span><strong>${money(totals.all)}</strong></div><div class="summary-mini"><span>Registros pendentes</span><strong>${totals.openItems.length}</strong></div></div>
      ${renderReceivablesCharts(totals)}
      ${collapsibleTableCard({
        key: "receivables",
        title: "Reembolsos e despesas divididas",
        subtitle: "Valores já recebidos ficam no histórico e saem do total em aberto.",
        compactSubtitle: `${filteredReceivables.length} ${filteredReceivables.length === 1 ? "registro" : "registros"}`,
        metricLabel: "Em aberto",
        metricValue: money(totals.open),
        headerAction: `<button class="button button-light" data-action="add-receivable">${icon("plus")} Adicionar</button>`,
        topContent: `<div class="tabs receivable-filters" role="tablist" aria-label="Filtrar valores a receber">${filters.map((filter) => `<button class="tab-button ${view.receivableFilter === filter.id ? "active" : ""}" type="button" data-receivable-filter="${filter.id}">${filter.label}</button>`).join("")}</div>`,
        bodyHtml: rows ? `<div class="table-wrap"><table><thead><tr><th>Pessoa</th><th>Descrição</th><th>Valor</th><th>Prazo</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty-inline">Nenhum valor ${view.receivableFilter === "paid" ? "pago" : "pendente"} neste filtro.</div>`
      })}
      <div class="note-inline section-gap">${icon("info")}<span>O total registrado é ${money(totals.all)}. Desse valor, ${money(totals.open)} ainda está pendente.</span></div>`;
  }

  function renderInstallments() {
    const active = data.installments.filter((item) => item.remainingCount > 0);
    const period = view.planMonth;
    const monthly = installmentMonthlyTotal(period);
    const rows = data.installments.length ? data.installments.map((item) => {
      const closed = !item.remainingCount;
      return `<tr>
        <td data-label="Compra"><strong>${esc(item.name)}</strong><span class="sub-cell">${esc(item.account || "Sem cartão")}</span></td>
        <td data-label="Restantes" class="amount-cell">${item.remainingCount || 0} ${item.remainingCount === 1 ? "parcela" : "parcelas"}</td>
        <td data-label="Parcela" class="amount-cell">${money(item.monthlyAmount || 0)}</td>
        <td data-label="Saldo restante" class="amount-cell">${money(item.remainingAmount || 0)}</td>
        <td data-label="Responsável">${esc(item.owner || "Eu")}${item.owner && item.owner !== "Eu" ? `<span class="sub-cell">terceiro</span>` : ""}</td>
        <td data-label="Período">${closed ? statusPill("Encerrado", "neutral") : `${esc(monthText(item.firstDueMonth, true))} — ${esc(monthText(item.endMonth, true))}`}</td>
        <td data-label="Ações"><div class="table-actions">${closed ? "" : `<button class="button button-quiet" data-action="pay-installment" data-id="${esc(item.id)}">${icon("check")} Marcar paga</button>`}<button class="small-action" data-action="edit-installment" data-id="${esc(item.id)}" aria-label="Editar parcela">${icon("edit")}</button><button class="small-action danger" data-action="delete-installment" data-id="${esc(item.id)}" aria-label="Excluir parcela">${icon("trash")}</button></div></td>
      </tr>`;
    }).join("") : "";
    const periods = [...new Set([...periodsAvailable(), period])].sort();
    const monthlyValues = periods.filter(month => month >= period).map((item) => ({ period: item, total: installmentMonthlyTotal(item) }));
    const maximum = Math.max(1, ...monthlyValues.map((item) => item.total));
    const projection = monthlyValues.filter((item) => item.total > 0).map((item) => `<div class="month-plan"><span class="month-plan-label">${esc(shortMonthText(item.period, true))}</span><div class="month-plan-track"><div class="month-plan-fill" style="width:${(item.total / maximum) * 100}%"></div></div><span class="month-plan-value">${money(item.total)}</span></div>`).join("") || `<div class="empty-inline">Nenhuma parcela prevista neste intervalo.</div>`;
    const byCard = new Map();
    const cardPalette = ["#8e7cc3", "#2c8a7a", "#5d8fc4", "#d2a25c", "#e5a184", "#69a891"];
    for (const item of active) {
      const card = item.cardId ? data.creditLimits.find((c) => c.id === item.cardId) : null;
      const label = card ? (card.cardName || bankName(card.bankId, card.name)) : (item.account || "Sem cartão vinculado");
      const cur = byCard.get(label) || { label, valueCents: 0, count: 0, color: cardPalette[byCard.size % cardPalette.length] };
      cur.valueCents += toCents(item.remainingAmount || 0);
      cur.count += 1;
      byCard.set(label, cur);
    }
    const cardShares = chartShares([...byCard.values()]);
    const maxCardCents = Math.max(1, ...cardShares.items.map((c) => c.valueCents));
    const cardBreakdown = cardShares.items.length
      ? cardShares.items.map((c) => `<div class="analytics-row"><div><span class="cat-row-title"><i style="background:${esc(c.color)}" aria-hidden="true"></i><strong>${esc(c.label)}</strong></span><span>${c.count} · <b>${formatPct(c.percent)}</b> · ${money(fromCents(c.valueCents))}</span></div><div class="progress-track"><div class="progress-fill" style="width:${(c.valueCents / maxCardCents) * 100}%;background:${esc(c.color)}"></div></div></div>`).join("")
      : `<div class="empty-inline">Nenhum saldo futuro ativo por cartão.</div>`;
    return `<div class="installment-hero"><div class="installment-total"><span class="mini-label">Parcelas restantes listadas</span><strong>${money(installmentTotal())}</strong><small>${active.length} parcelamentos em andamento · ${money(installmentPersonalTotal())} associados a você</small></div><div class="monthly-commitment"><span class="mini-label">Compromisso em ${esc(monthText(period, true))}</span><strong>${money(monthly)}</strong><div class="select-wrap"><select class="select-compact" id="plan-month" aria-label="Mês de projeção">${periods.map((item) => `<option value="${item}" ${item === period ? "selected" : ""}>${esc(monthText(item, true))}</option>`).join("")}</select></div></div></div>
      <div class="grid dashboard-grid"><section class="card"><div class="card-header"><div><h3 class="card-title">Parcelas por mês</h3><p class="card-subtitle">Projeção a partir de ${esc(monthText(period, true))}.</p></div></div>${projection}</section><section class="card"><div class="card-header"><div><h3 class="card-title">Saldo futuro por cartão</h3><p class="card-subtitle">Concentração das parcelas em aberto por cartão.</p></div></div>${cardBreakdown}<div class="callout section-gap"><strong>Não some esse valor às faturas previstas.</strong><br>As parcelas já fazem parte dos valores de cartão.</div></section></div>
      ${collapsibleTableCard({
        key: "installments",
        title: "Parcelamentos",
        subtitle: `${active.length} em andamento${data.installments.length > active.length ? ` · ${data.installments.length - active.length} encerrado(s)` : ""}`,
        metricLabel: "Saldo futuro",
        metricValue: money(installmentTotal()),
        headerAction: `<button class="button button-light" data-action="add-installment">${icon("plus")} Adicionar parcela</button>`,
        sectionClass: "installment-list section-gap",
        bodyHtml: rows ? `<div class="table-wrap"><table><thead><tr><th>Compra</th><th>Restantes</th><th>Por mês</th><th>Valor futuro</th><th>Responsável</th><th>Período</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty-inline" style="padding:24px">Nenhum parcelamento cadastrado.</div>`
      })}`;
  }

  function renderCalendarTab() {
    const todayIso = localToday();
    const periods = calendarPeriodsAvailable();
    if (!periods.includes(view.calendarMonth)) view.calendarMonth = periodOf(todayIso);
    const period = view.calendarMonth;
    const incomes = data.transactions.filter((item) => item.type === "income" && periodOf(item.date) === period);
    const cal = computeMonthlyCalendar({
      period,
      todayIso,
      payments: data.payments,
      recurringExpenses: data.recurringExpenses,
      incomes,
      receivables: data.receivables
    });

    if (!view.calendarSelectedDay || periodOf(view.calendarSelectedDay) !== period) {
      const todayCell = cal.cells.find((cell) => cell.isToday);
      const firstEventCell = cal.cells.find((cell) => cell.inMonth && cell.events.length > 0);
      view.calendarSelectedDay = todayCell?.date || firstEventCell?.date || `${period}-01`;
    }
    const selectedCell = cal.cells.find((cell) => cell.inMonth && cell.date === view.calendarSelectedDay) || cal.cells.find((cell) => cell.inMonth) || null;
    const weekdays = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

    const cellsHtml = cal.cells.map((cell) => {
      const isSelected = selectedCell && cell.date === selectedCell.date;
      const dots = [];
      if (cell.hasOverdue) dots.push('<i class="cal-dot is-overdue" title="Vencida"></i>');
      if (cell.hasOpenPayment) dots.push('<i class="cal-dot is-open" title="A pagar"></i>');
      if (cell.hasPaidPayment) dots.push('<i class="cal-dot is-paid" title="Pago"></i>');
      if (cell.hasRecurring) dots.push('<i class="cal-dot is-recurring" title="Recorrência projetada"></i>');
      if (cell.hasIncome) dots.push('<i class="cal-dot is-income" title="Receita"></i>');
      if (cell.hasReceivable) dots.push('<i class="cal-dot is-receivable" title="A receber"></i>');
      const totalOutCents = cell.paymentCents + cell.recurringCents;
      const amountHint = cell.incomeCents > 0 && totalOutCents === 0
        ? `<span class="cal-amt is-income">+${moneyCompact(fromCents(cell.incomeCents))}</span>`
        : totalOutCents > 0
          ? `<span class="cal-amt ${cell.hasOverdue ? "is-overdue" : "is-expense"}">${moneyCompact(fromCents(totalOutCents))}</span>`
          : cell.receivableCents > 0
            ? `<span class="cal-amt is-receivable">+${moneyCompact(fromCents(cell.receivableCents))}</span>`
            : "";
      const classes = [
        "cal-cell",
        cell.inMonth ? "in-month" : "is-outside",
        cell.isToday ? "is-today" : "",
        isSelected ? "is-selected" : "",
        cell.events.length ? "has-events" : ""
      ].filter(Boolean).join(" ");
      if (!cell.inMonth) {
        return `<div class="${classes}" aria-hidden="true"><span class="cal-day">${cell.day}</span></div>`;
      }
      const ariaEvents = cell.events.length ? `${cell.events.length} evento(s)` : "sem eventos";
      return `<button type="button" class="${classes}" data-calendar-day="${cell.date}" aria-label="${esc(dateText(cell.date))}, ${ariaEvents}" aria-pressed="${isSelected ? "true" : "false"}">
        <span class="cal-day">${cell.day}</span>
        ${amountHint}
        ${dots.length ? `<span class="cal-dots" aria-hidden="true">${dots.join("")}</span>` : ""}
      </button>`;
    }).join("");

    const detailItems = selectedCell?.events.length
      ? selectedCell.events.map((ev) => {
          let badge = "";
          let cta = "";
          let tone = "is-open";
          if (ev.kind === "payment") {
            if (ev.status === "paid") {
              badge = statusPill("Pago", "paid");
              tone = "is-paid";
              cta = `<button type="button" class="button button-quiet" data-action="reopen-payment" data-id="${esc(ev.id)}">${icon("undo")} Reabrir</button>`;
            } else {
              badge = statusPill(ev.status === "overdue" ? "Vencido" : "A pagar", "");
              tone = ev.status === "overdue" ? "is-overdue" : "is-open";
              cta = `<button type="button" class="button button-quiet is-pay-cta" data-action="open-pay-payment" data-id="${esc(ev.id)}">${icon("check")} Pagar</button>`;
            }
          } else if (ev.kind === "recurring") {
            badge = statusPill("Recorrência", "projected");
            tone = "is-recurring";
            cta = `<button type="button" class="card-link" data-page="commitments" data-tab="recurring">Ver</button>`;
          } else if (ev.kind === "income") {
            badge = statusPill("Receita", "paid");
            tone = "is-income";
          } else {
            badge = ev.status === "paid" ? statusPill("Recebido", "paid") : statusPill("A receber", "projected");
            tone = "is-receivable";
            cta = ev.status === "paid"
              ? ""
              : `<button type="button" class="button button-quiet" data-action="toggle-receivable" data-id="${esc(ev.id)}">${icon("check")} Recebido</button>`;
          }
          const prefix = ev.kind === "income" || ev.kind === "receivable" ? "+" : "−";
          return `<li class="cal-event-row ${tone}">
            <div class="cal-event-info">
              <div class="cal-event-title"><strong>${esc(ev.title)}</strong>${badge}</div>
              <small>${esc(ev.subtitle)}</small>
            </div>
            <div class="cal-event-right">
              <span class="cal-event-amount ${ev.kind === "income" || ev.kind === "receivable" ? "is-income" : ""}">${prefix}${money(fromCents(ev.amountCents))}</span>
              ${cta}
            </div>
          </li>`;
        }).join("")
      : `<div class="empty-inline cal-empty-day">Nenhum vencimento ou receita nesta data.</div>`;

    return `<div class="toolbar"><div class="toolbar-group">${monthNavigationMarkup(period, "calendar", "Mês do calendário", periods)}</div></div>
      <div class="summary-strip metrics-four">
        <div class="summary-mini"><span>A pagar no mês</span><strong>${money(fromCents(cal.openPaymentsCents))}</strong></div>
        <div class="summary-mini"><span>Já pagos</span><strong>${money(fromCents(cal.paidPaymentsCents))}</strong></div>
        <div class="summary-mini"><span>Receitas registradas</span><strong>${money(fromCents(cal.totalIncomeCents))}</strong></div>
        <div class="summary-mini"><span>Recorrências proj.</span><strong>${money(fromCents(cal.totalRecurringCents))}</strong></div>
      </div>
      <div class="cal-layout section-gap">
        <section class="card cal-card">
          <div class="card-header">
            <div><h3 class="card-title">${esc(monthText(period, true))}</h3><p class="card-subtitle">${cal.eventDaysCount} ${cal.eventDaysCount === 1 ? "dia com movimentação" : "dias com movimentação"} · toque em um dia para ver detalhes.</p></div>
          </div>
          <div class="cal-weekdays" aria-hidden="true">${weekdays.map((w) => `<span>${w}</span>`).join("")}</div>
          <div class="cal-grid" role="grid" aria-label="Calendário de ${esc(monthText(period, true))}">${cellsHtml}</div>
          <div class="cal-legend" aria-label="Legenda do calendário">
            <span><i class="cal-dot is-overdue"></i> Vencida</span>
            <span><i class="cal-dot is-open"></i> A pagar</span>
            <span><i class="cal-dot is-paid"></i> Pago</span>
            <span><i class="cal-dot is-income"></i> Receita</span>
            <span><i class="cal-dot is-recurring"></i> Recorrente (proj.)</span>
            <span><i class="cal-dot is-receivable"></i> A receber</span>
          </div>
        </section>
        <section class="card cal-detail-card">
          <div class="card-header">
            <div><h3 class="card-title">${selectedCell ? esc(dateText(selectedCell.date)) : "Selecione um dia"}</h3><p class="card-subtitle">${selectedCell?.isToday ? "Hoje · " : ""}${selectedCell?.events.length || 0} ${(selectedCell?.events.length || 0) === 1 ? "evento" : "eventos"} neste dia</p></div>
            <button type="button" class="button button-light" data-action="add-payment">${icon("plus")} Conta</button>
          </div>
          <ul class="cal-event-list">${detailItems}</ul>
        </section>
      </div>`;
  }

  const tab = view.commitmentTab;
  const tabAction = (key, label, iconKey) => `<button class="tab-button ${tab === key ? "active" : ""}" data-tab="${key}">${icon(iconKey)}<span>${label}</span></button>`;
  let body = "";
  let action = "";
  if (tab === "payments") {
    const allPeriods = periodsAvailable().filter(month => paymentsFor(month).length);
    if (!allPeriods.includes(view.commitmentMonth) && allPeriods.length) view.commitmentMonth = allPeriods[0];
    const paymentPeriods = allPeriods.length ? allPeriods : [addMonths(periodOf(localToday()), 1)];
    const ambiguousManualInvoices = data.payments.filter((payment) => !payment.cardId && !payment.autoCardInvoice
      && periodOf(payment.dueDate) === view.commitmentMonth
      && data.creditLimits.some((card) => data.creditLimits.filter((other) => other.bankId === card.bankId).length > 1
        && bankKey(payment.account) === bankKey(bankName(card.bankId, card.name))
        && data.payments.some((invoice) => invoice.autoCardInvoice && invoice.cardId === card.id
          && periodOf(invoice.dueDate) === periodOf(payment.dueDate))
        && (/fatura/i.test(payment.name || "") || bankKey(payment.name) === bankKey(bankName(card.bankId, card.name)))));
    const totals = paymentTotals(view.commitmentMonth);
    const payments = paymentsFor(view.commitmentMonth);
    const todayIso = localToday();
    let paidCents = 0;
    let overdueCents = 0;
    let openCents = 0;
    for (const item of payments) {
      const val = Math.max(0, toCents(effectivePayment(item)));
      if (item.paid) paidCents += val;
      else if (!item.virtual && item.dueDate && item.dueDate < todayIso) overdueCents += val;
      else openCents += val;
    }
    const statusSegs = [
      { key: "paid", label: "Pago", valueCents: paidCents, color: "#2c8a7a" },
      { key: "open", label: "Em aberto", valueCents: openCents, color: "#5d8fc4" },
      { key: "overdue", label: "Vencido", valueCents: overdueCents, color: "#c85e54" }
    ];
    const statusChart = (paidCents + openCents + overdueCents) > 0
      ? `<section class="card section-gap"><div class="card-header"><div><h3 class="card-title">Status dos pagamentos do mês</h3><p class="card-subtitle">Proporção quitada, a vencer e em atraso em ${esc(monthText(view.commitmentMonth, true))}.</p></div></div>${stackedRatioBarMarkup(statusSegs, "Status dos pagamentos do mês")}</section>`
      : "";
    action = `<button class="button button-primary" data-action="add-payment">${icon("plus")} Novo pagamento</button>`;
    body = `<div class="toolbar"><div class="toolbar-group"><div class="select-wrap"><select class="select-compact" id="commitment-month" aria-label="Mês de vencimento">${paymentPeriods.map((period) => `<option value="${period}" ${period === view.commitmentMonth ? "selected" : ""}>${esc(monthText(period, true))}</option>`).join("")}</select></div></div></div>
      ${renderDueAlertBanner({ compact: false })}
      <div class="summary-strip"><div class="summary-mini"><span>Previsão líquida do mês</span><strong>${money(totals.planned)}</strong></div><div class="summary-mini"><span>Em aberto</span><strong>${money(totals.open)}</strong></div><div class="summary-mini"><span>Já pagos</span><strong>${money(totals.paid)}</strong></div></div>
      ${statusChart}
      ${ambiguousManualInvoices.length ? `<div class="note-inline section-gap warning">${icon("info")}<span>${ambiguousManualInvoices.length} fatura(s) manual(is) sem cartão coincide(m) com faturas automáticas em um banco com vários cartões. Confira se os registros representam a mesma fatura para não contar o valor duas vezes.</span></div>` : ""}
      ${collapsibleTableCard({
        key: "payments",
        title: "Contas e faturas",
        subtitle: "Ordenadas pela data de vencimento.",
        compactSubtitle: `${payments.length} ${payments.length === 1 ? "item" : "itens"} em ${shortMonthText(view.commitmentMonth, true)}`,
        metricLabel: "Em aberto",
        metricValue: money(totals.open),
        sectionClass: "payment-list section-gap",
        bodyHtml: renderPaymentTable(payments)
      })}`;
  } else if (tab === "calendar") {
    action = `<button class="button button-primary" data-action="add-payment">${icon("plus")} Novo pagamento</button>`;
    body = renderCalendarTab();
  } else if (tab === "invoices") {
    action = "";
    body = renderInvoiceHistory();
  } else if (tab === "recurring") {
    action = `<button class="button button-primary" data-action="add-recurring">${icon("plus")} Nova recorrência</button>`;
    body = renderRecurringExpenses();
  } else if (tab === "receivables") {
    action = `<button class="button button-primary" data-action="add-receivable">${icon("plus")} Novo valor</button>`;
    body = renderReceivables();
  } else {
    action = `<button class="button button-primary" data-action="add-installment">${icon("plus")} Nova parcela</button>`;
    body = renderInstallments();
  }
  return `<section class="page-intro"><div><h2>Compromissos</h2><p>Pagamentos, reembolsos e parcelas futuras em áreas separadas.</p></div><div class="page-intro-actions">${action}</div></section>
    <div class="commitment-head"><div class="tabs" role="tablist" aria-label="Tipo de compromisso">${tabAction("payments", "Pagamentos", "event-note")}${tabAction("calendar", "Calendário", "calendar")}${tabAction("invoices", "Faturas", "receipt")}${tabAction("recurring", "Recorrências", "recurring")}${tabAction("receivables", "A receber", "payments")}${tabAction("installments", "Parcelas", "calendar")}</div></div>
    ${body}`;
}
