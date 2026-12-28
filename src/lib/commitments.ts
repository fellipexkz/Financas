import { toCents, validISODate } from "./syncLogic";

export type CalendarEventKind = "payment" | "recurring" | "income" | "receivable";
export type CalendarPaymentStatus = "paid" | "overdue" | "open" | "projected" | "received";

export interface PaymentAlertInput {
  id: string;
  name: string;
  dueDate?: string;
  account?: string;
  amount?: number;
  includedAmount?: number;
  paid?: boolean;
  virtual?: boolean;
  monthOnly?: boolean;
  cardId?: string;
  bankAccountId?: string;
  autoCardInvoice?: boolean;
}

export interface ReceivableAlertInput {
  id: string;
  person?: string;
  description?: string;
  dueDate?: string;
  amount?: number;
  paid?: boolean;
}

export interface RecurringCalendarInput {
  id: string;
  name: string;
  amountCents?: number;
  chargeDay?: number;
  frequency?: "monthly" | "annual" | string;
  startDate?: string;
  account?: string;
  active?: boolean;
  lastGeneratedMonth?: string;
}

export interface IncomeCalendarInput {
  id: string;
  description?: string;
  date?: string;
  amount?: number;
  account?: string;
  incomeKind?: string;
}

export interface DueAlertItem {
  id: string;
  kind: "payment" | "receivable";
  name: string;
  subtitle: string;
  dueDate: string;
  daysDiff: number;
  relativeLabel: string;
  amountCents: number;
  isOverdue: boolean;
  cardId?: string;
  autoCardInvoice?: boolean;
}

export interface DueAlertsResult {
  overdue: DueAlertItem[];
  dueSoon: DueAlertItem[];
  receivablesDueSoon: DueAlertItem[];
  overdueCount: number;
  dueSoonCount: number;
  receivablesDueSoonCount: number;
  overdueTotalCents: number;
  dueSoonTotalCents: number;
  totalAlertCents: number;
  receivablesDueSoonCents: number;
  hasAlerts: boolean;
}

export interface CalendarEvent {
  id: string;
  kind: CalendarEventKind;
  status: CalendarPaymentStatus;
  date: string;
  title: string;
  subtitle: string;
  amountCents: number;
  autoCardInvoice?: boolean;
  cardId?: string;
}

export interface CalendarDayCell {
  date: string;
  day: number;
  inMonth: boolean;
  isToday: boolean;
  events: CalendarEvent[];
  paymentCents: number;
  recurringCents: number;
  incomeCents: number;
  receivableCents: number;
  hasOverdue: boolean;
  hasOpenPayment: boolean;
  hasPaidPayment: boolean;
  hasIncome: boolean;
  hasReceivable: boolean;
  hasRecurring: boolean;
}

export interface MonthlyCalendarResult {
  period: string;
  daysInMonth: number;
  weeks: CalendarDayCell[][];
  cells: CalendarDayCell[];
  totalPaymentsCents: number;
  openPaymentsCents: number;
  paidPaymentsCents: number;
  overduePaymentsCents: number;
  totalRecurringCents: number;
  totalIncomeCents: number;
  totalReceivableCents: number;
  netRealCents: number;
  eventDaysCount: number;
}

const MS_PER_DAY = 86400000;

function isoToUtcEpochDay(iso: string): number {
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7));
  const day = Number(iso.slice(8, 10));
  return Math.floor(Date.UTC(year, month - 1, day) / MS_PER_DAY);
}

/** Exact DST-safe calendar day difference (toIso - fromIso). Returns null if invalid. */
export function diffDaysISO(fromIso: string, toIso: string): number | null {
  if (!validISODate(fromIso) || !validISODate(toIso)) return null;
  return isoToUtcEpochDay(toIso) - isoToUtcEpochDay(fromIso);
}

/** Human pt-BR relative due label for a day offset (target - today). */
export function formatDueRelativeLabel(daysDiff: number): string {
  if (daysDiff < -1) return `Venceu há ${Math.abs(daysDiff)} dias`;
  if (daysDiff === -1) return "Venceu ontem";
  if (daysDiff === 0) return "Vence hoje";
  if (daysDiff === 1) return "Vence amanhã";
  return `Vence em ${daysDiff} dias`;
}

function effectivePaymentCents(item: PaymentAlertInput): number {
  const raw = item.includedAmount != null ? item.includedAmount : item.amount;
  return Math.max(0, toCents(raw || 0));
}

/**
 * Computes overdue and upcoming (next `windowDays` days, inclusive) unpaid bills and open receivables.
 * Strict integer-cent totals keep payments separate from receivables.
 */
export function computeDueAlerts(input: {
  payments?: ReadonlyArray<PaymentAlertInput>;
  receivables?: ReadonlyArray<ReceivableAlertInput>;
  todayIso: string;
  windowDays?: number;
}): DueAlertsResult {
  const windowDays = Math.max(0, Math.floor(input.windowDays ?? 7));
  const todayIso = validISODate(input.todayIso) ? input.todayIso : "";
  const overdue: DueAlertItem[] = [];
  const dueSoon: DueAlertItem[] = [];
  const receivablesDueSoon: DueAlertItem[] = [];

  if (todayIso) {
    for (const item of input.payments || []) {
      if (!item || item.paid || item.virtual || item.monthOnly) continue;
      if (!item.dueDate || !validISODate(item.dueDate)) continue;
      const daysDiff = diffDaysISO(todayIso, item.dueDate);
      if (daysDiff == null || daysDiff > windowDays) continue;
      const amountCents = effectivePaymentCents(item);
      if (amountCents <= 0) continue;
      const entry: DueAlertItem = {
        id: item.id,
        kind: "payment",
        name: String(item.name || "Pagamento").trim() || "Pagamento",
        subtitle: String(item.account || "Sem conta").trim() || "Sem conta",
        dueDate: item.dueDate,
        daysDiff,
        relativeLabel: formatDueRelativeLabel(daysDiff),
        amountCents,
        isOverdue: daysDiff < 0,
        cardId: item.cardId || undefined,
        autoCardInvoice: Boolean(item.autoCardInvoice)
      };
      if (daysDiff < 0) overdue.push(entry);
      else dueSoon.push(entry);
    }

    for (const item of input.receivables || []) {
      if (!item || item.paid || !item.dueDate || !validISODate(item.dueDate)) continue;
      const daysDiff = diffDaysISO(todayIso, item.dueDate);
      if (daysDiff == null || daysDiff > windowDays) continue;
      const amountCents = Math.max(0, toCents(item.amount || 0));
      if (amountCents <= 0) continue;
      receivablesDueSoon.push({
        id: item.id,
        kind: "receivable",
        name: String(item.person || "Reembolso").trim() || "Reembolso",
        subtitle: String(item.description || "Valor a receber").trim() || "Valor a receber",
        dueDate: item.dueDate,
        daysDiff,
        relativeLabel: formatDueRelativeLabel(daysDiff),
        amountCents,
        isOverdue: daysDiff < 0
      });
    }
  }

  const sortAlerts = (a: DueAlertItem, b: DueAlertItem) =>
    a.dueDate.localeCompare(b.dueDate) || b.amountCents - a.amountCents || a.name.localeCompare(b.name, "pt-BR");

  overdue.sort(sortAlerts);
  dueSoon.sort(sortAlerts);
  receivablesDueSoon.sort(sortAlerts);

  const overdueTotalCents = overdue.reduce((sum, item) => sum + item.amountCents, 0);
  const dueSoonTotalCents = dueSoon.reduce((sum, item) => sum + item.amountCents, 0);
  const receivablesDueSoonCents = receivablesDueSoon.reduce((sum, item) => sum + item.amountCents, 0);

  return {
    overdue,
    dueSoon,
    receivablesDueSoon,
    overdueCount: overdue.length,
    dueSoonCount: dueSoon.length,
    receivablesDueSoonCount: receivablesDueSoon.length,
    overdueTotalCents,
    dueSoonTotalCents,
    totalAlertCents: overdueTotalCents + dueSoonTotalCents,
    receivablesDueSoonCents,
    hasAlerts: overdue.length > 0 || dueSoon.length > 0
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatISODate(year: number, month1Based: number, day: number): string {
  return `${year}-${pad2(month1Based)}-${pad2(day)}`;
}

function isValidPeriod(period: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(period || ""));
}

function projectedRecurringDateForPeriod(item: RecurringCalendarInput, period: string, daysInMonth: number): string | null {
  if (!item || item.active === false) return null;
  const amountCents = Math.max(0, Math.round(Number(item.amountCents || 0)));
  if (amountCents <= 0) return null;
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5, 7));
  const startDate = item.startDate && validISODate(item.startDate) ? item.startDate : "";
  const startPeriod = startDate ? startDate.slice(0, 7) : "";
  if (startPeriod && period < startPeriod) return null;
  const frequency = item.frequency === "annual" ? "annual" : "monthly";
  if (frequency === "annual") {
    const startMonth = startDate ? Number(startDate.slice(5, 7)) : 1;
    if (month !== startMonth) return null;
  }
  const rawDay = Math.max(1, Math.floor(Number(item.chargeDay || 1)));
  const day = Math.min(rawDay, daysInMonth);
  const date = formatISODate(year, month, day);
  if (startDate && date < startDate) return null;
  if (item.lastGeneratedMonth === period) return null;
  return date;
}

/**
 * Builds a Sunday-first 7-column calendar grid for `period` (YYYY-MM), aggregating payments,
 * projected recurring expenses, real incomes, and receivables strictly in integer cents.
 */
export function computeMonthlyCalendar(input: {
  period: string;
  todayIso: string;
  payments?: ReadonlyArray<PaymentAlertInput>;
  recurringExpenses?: ReadonlyArray<RecurringCalendarInput>;
  incomes?: ReadonlyArray<IncomeCalendarInput>;
  receivables?: ReadonlyArray<ReceivableAlertInput>;
}): MonthlyCalendarResult {
  const safePeriod = isValidPeriod(input.period)
    ? input.period
    : isValidPeriod(String(input.todayIso || "").slice(0, 7))
      ? String(input.todayIso).slice(0, 7)
      : "2026-01";
  const year = Number(safePeriod.slice(0, 4));
  const month = Number(safePeriod.slice(5, 7));
  const daysInMonth = new Date(year, month, 0, 12).getDate();
  const firstWeekday = new Date(year, month - 1, 1, 12).getDay(); // 0 = Sun
  const totalSlots = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;

  const eventsByDate = new Map<string, CalendarEvent[]>();
  const pushEvent = (event: CalendarEvent) => {
    const list = eventsByDate.get(event.date) || [];
    list.push(event);
    eventsByDate.set(event.date, list);
  };

  let totalPaymentsCents = 0;
  let openPaymentsCents = 0;
  let paidPaymentsCents = 0;
  let overduePaymentsCents = 0;
  let totalRecurringCents = 0;
  let totalIncomeCents = 0;
  let totalReceivableCents = 0;

  for (const item of input.payments || []) {
    if (!item || item.virtual || item.monthOnly || !item.dueDate || !validISODate(item.dueDate)) continue;
    if (item.dueDate.slice(0, 7) !== safePeriod) continue;
    const amountCents = effectivePaymentCents(item);
    const status: CalendarPaymentStatus = item.paid
      ? "paid"
      : input.todayIso && item.dueDate < input.todayIso
        ? "overdue"
        : "open";
    totalPaymentsCents += amountCents;
    if (status === "paid") paidPaymentsCents += amountCents;
    else if (status === "overdue") {
      openPaymentsCents += amountCents;
      overduePaymentsCents += amountCents;
    } else openPaymentsCents += amountCents;
    pushEvent({
      id: item.id,
      kind: "payment",
      status,
      date: item.dueDate,
      title: String(item.name || "Pagamento").trim() || "Pagamento",
      subtitle: String(item.account || "Sem conta").trim() || "Sem conta",
      amountCents,
      autoCardInvoice: Boolean(item.autoCardInvoice),
      cardId: item.cardId || undefined
    });
  }

  for (const item of input.recurringExpenses || []) {
    const date = projectedRecurringDateForPeriod(item, safePeriod, daysInMonth);
    if (!date) continue;
    const amountCents = Math.max(0, Math.round(Number(item.amountCents || 0)));
    totalRecurringCents += amountCents;
    pushEvent({
      id: item.id,
      kind: "recurring",
      status: "projected",
      date,
      title: String(item.name || "Recorrência").trim() || "Recorrência",
      subtitle: `${item.frequency === "annual" ? "Anual" : "Mensal"} · projeção`,
      amountCents
    });
  }

  for (const item of input.incomes || []) {
    if (!item || !item.date || !validISODate(item.date) || item.date.slice(0, 7) !== safePeriod) continue;
    const amountCents = Math.max(0, toCents(item.amount || 0));
    if (amountCents <= 0) continue;
    totalIncomeCents += amountCents;
    pushEvent({
      id: item.id,
      kind: "income",
      status: "received",
      date: item.date,
      title: String(item.description || "Receita").trim() || "Receita",
      subtitle: String(item.account || "Receita registrada").trim() || "Receita registrada",
      amountCents
    });
  }

  for (const item of input.receivables || []) {
    if (!item || !item.dueDate || !validISODate(item.dueDate) || item.dueDate.slice(0, 7) !== safePeriod) continue;
    const amountCents = Math.max(0, toCents(item.amount || 0));
    if (amountCents <= 0) continue;
    if (!item.paid) totalReceivableCents += amountCents;
    pushEvent({
      id: item.id,
      kind: "receivable",
      status: item.paid ? "paid" : "open",
      date: item.dueDate,
      title: String(item.person || "Reembolso").trim() || "Reembolso",
      subtitle: String(item.description || "Valor a receber").trim() || "Valor a receber",
      amountCents
    });
  }

  const kindOrder: Record<CalendarEventKind, number> = {
    payment: 0,
    recurring: 1,
    receivable: 2,
    income: 3
  };

  const cells: CalendarDayCell[] = [];
  let eventDaysCount = 0;

  for (let slot = 0; slot < totalSlots; slot += 1) {
    const offset = slot - firstWeekday + 1;
    const cellDateObj = new Date(year, month - 1, offset, 12);
    const cellYear = cellDateObj.getFullYear();
    const cellMonth = cellDateObj.getMonth() + 1;
    const cellDay = cellDateObj.getDate();
    const date = formatISODate(cellYear, cellMonth, cellDay);
    const inMonth = cellYear === year && cellMonth === month;
    const events = inMonth
      ? (eventsByDate.get(date) || []).slice().sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind] || b.amountCents - a.amountCents)
      : [];
    if (inMonth && events.length > 0) eventDaysCount += 1;

    let paymentCents = 0;
    let recurringCents = 0;
    let incomeCents = 0;
    let receivableCents = 0;
    let hasOverdue = false;
    let hasOpenPayment = false;
    let hasPaidPayment = false;
    let hasIncome = false;
    let hasReceivable = false;
    let hasRecurring = false;

    for (const ev of events) {
      if (ev.kind === "payment") {
        paymentCents += ev.amountCents;
        if (ev.status === "overdue") hasOverdue = true;
        else if (ev.status === "open") hasOpenPayment = true;
        else if (ev.status === "paid") hasPaidPayment = true;
      } else if (ev.kind === "recurring") {
        recurringCents += ev.amountCents;
        hasRecurring = true;
      } else if (ev.kind === "income") {
        incomeCents += ev.amountCents;
        hasIncome = true;
      } else if (ev.kind === "receivable") {
        receivableCents += ev.amountCents;
        hasReceivable = true;
      }
    }

    cells.push({
      date,
      day: cellDay,
      inMonth,
      isToday: inMonth && date === input.todayIso,
      events,
      paymentCents,
      recurringCents,
      incomeCents,
      receivableCents,
      hasOverdue,
      hasOpenPayment,
      hasPaidPayment,
      hasIncome,
      hasReceivable,
      hasRecurring
    });
  }

  const weeks: CalendarDayCell[][] = [];
  for (let i = 0; i < cells.length; i += 7) {
    weeks.push(cells.slice(i, i + 7));
  }

  return {
    period: safePeriod,
    daysInMonth,
    weeks,
    cells,
    totalPaymentsCents,
    openPaymentsCents,
    paidPaymentsCents,
    overduePaymentsCents,
    totalRecurringCents,
    totalIncomeCents,
    totalReceivableCents,
    netRealCents: totalIncomeCents - totalPaymentsCents,
    eventDaysCount
  };
}
