export interface CategoryMonthAmount {
  id: string;
  name: string;
  color: string;
  amountCents: number;
}

export interface MonthComparisonSnapshot {
  period: string;
  expensesCents: number;
  incomeCents: number | null;
  categories: ReadonlyArray<CategoryMonthAmount>;
}

export interface CategoryDeltaItem {
  id: string;
  name: string;
  color: string;
  currentCents: number;
  previousCents: number;
  deltaCents: number;
  deltaPct: number | null;
  trend: "up" | "down" | "same" | "new";
}

export interface MonthComparisonResult {
  currentPeriod: string;
  previousPeriod: string;
  hasPreviousData: boolean;
  expensesCurrentCents: number;
  expensesPreviousCents: number;
  expensesDeltaCents: number;
  expensesDeltaPct: number | null;
  incomeCurrentCents: number | null;
  incomePreviousCents: number | null;
  incomeDeltaCents: number | null;
  incomeDeltaPct: number | null;
  netCurrentCents: number | null;
  netPreviousCents: number | null;
  netDeltaCents: number | null;
  categoryDeltas: CategoryDeltaItem[];
  topIncreases: CategoryDeltaItem[];
  topDecreases: CategoryDeltaItem[];
}

function pctChange(previousCents: number, currentCents: number): number | null {
  if (!Number.isFinite(previousCents) || previousCents <= 0) return null;
  return Math.round(((currentCents - previousCents) / previousCents) * 1000) / 10;
}

/**
 * Pure integer-cent comparison between a selected month and the previous month,
 * including per-category spending deltas sorted by biggest change.
 */
export function computeMonthComparison(
  current: MonthComparisonSnapshot,
  previous: MonthComparisonSnapshot
): MonthComparisonResult {
  const expensesCurrentCents = Math.max(0, Math.round(Number(current.expensesCents || 0)));
  const expensesPreviousCents = Math.max(0, Math.round(Number(previous.expensesCents || 0)));
  const expensesDeltaCents = expensesCurrentCents - expensesPreviousCents;
  const expensesDeltaPct = pctChange(expensesPreviousCents, expensesCurrentCents);

  const incomeCurrentCents =
    current.incomeCents == null ? null : Math.max(0, Math.round(Number(current.incomeCents)));
  const incomePreviousCents =
    previous.incomeCents == null ? null : Math.max(0, Math.round(Number(previous.incomeCents)));
  const incomeDeltaCents =
    incomeCurrentCents != null && incomePreviousCents != null
      ? incomeCurrentCents - incomePreviousCents
      : null;
  const incomeDeltaPct =
    incomeCurrentCents != null && incomePreviousCents != null
      ? pctChange(incomePreviousCents, incomeCurrentCents)
      : null;

  const netCurrentCents = incomeCurrentCents == null ? null : incomeCurrentCents - expensesCurrentCents;
  const netPreviousCents = incomePreviousCents == null ? null : incomePreviousCents - expensesPreviousCents;
  const netDeltaCents =
    netCurrentCents != null && netPreviousCents != null ? netCurrentCents - netPreviousCents : null;

  const prevMap = new Map<string, CategoryMonthAmount>();
  for (const cat of previous.categories || []) {
    if (!cat?.id) continue;
    const prev = prevMap.get(cat.id);
    prevMap.set(cat.id, {
      id: cat.id,
      name: cat.name || "Sem categoria",
      color: cat.color || "#7f948e",
      amountCents: (prev?.amountCents || 0) + Math.max(0, Math.round(Number(cat.amountCents || 0)))
    });
  }

  const currMap = new Map<string, CategoryMonthAmount>();
  for (const cat of current.categories || []) {
    if (!cat?.id) continue;
    const prev = currMap.get(cat.id);
    currMap.set(cat.id, {
      id: cat.id,
      name: cat.name || "Sem categoria",
      color: cat.color || "#7f948e",
      amountCents: (prev?.amountCents || 0) + Math.max(0, Math.round(Number(cat.amountCents || 0)))
    });
  }

  const allIds = new Set([...prevMap.keys(), ...currMap.keys()]);
  const categoryDeltas: CategoryDeltaItem[] = [];
  for (const id of allIds) {
    const c = currMap.get(id);
    const p = prevMap.get(id);
    const currentCents = c?.amountCents || 0;
    const previousCents = p?.amountCents || 0;
    if (currentCents === 0 && previousCents === 0) continue;
    const deltaCents = currentCents - previousCents;
    const trend: CategoryDeltaItem["trend"] =
      previousCents === 0 && currentCents > 0
        ? "new"
        : deltaCents > 0
          ? "up"
          : deltaCents < 0
            ? "down"
            : "same";
    categoryDeltas.push({
      id,
      name: c?.name || p?.name || "Sem categoria",
      color: c?.color || p?.color || "#7f948e",
      currentCents,
      previousCents,
      deltaCents,
      deltaPct: pctChange(previousCents, currentCents),
      trend
    });
  }

  categoryDeltas.sort(
    (a, b) =>
      Math.abs(b.deltaCents) - Math.abs(a.deltaCents) ||
      b.currentCents - a.currentCents ||
      a.name.localeCompare(b.name, "pt-BR")
  );

  const topIncreases = categoryDeltas.filter((item) => item.deltaCents > 0).slice(0, 3);
  const topDecreases = categoryDeltas
    .filter((item) => item.deltaCents < 0)
    .sort((a, b) => a.deltaCents - b.deltaCents)
    .slice(0, 3);

  const hasPreviousData =
    expensesPreviousCents > 0 || (incomePreviousCents ?? 0) > 0 || prevMap.size > 0;

  return {
    currentPeriod: current.period,
    previousPeriod: previous.period,
    hasPreviousData,
    expensesCurrentCents,
    expensesPreviousCents,
    expensesDeltaCents,
    expensesDeltaPct,
    incomeCurrentCents,
    incomePreviousCents,
    incomeDeltaCents,
    incomeDeltaPct,
    netCurrentCents,
    netPreviousCents,
    netDeltaCents,
    categoryDeltas,
    topIncreases,
    topDecreases
  };
}

export interface TransactionFilterCandidate {
  id: string;
  period: string;
  date?: string;
  type: "expense" | "income";
  allocation: string;
  categoryId: string;
  parentCategoryId?: string;
  bankKey: string;
  amountCents: number;
  searchText: string;
  isEstimated?: boolean;
}

export interface TransactionFilterParams {
  period: string;
  globalSearch?: boolean;
  dateFrom?: string;
  dateTo?: string;
  query?: string;
  group?: string;
  category?: string;
  bank?: string;
  unclassifiedOnly?: boolean;
  minAmountCents?: number | null;
  maxAmountCents?: number | null;
}

export interface TransactionFilterResult<T extends TransactionFilterCandidate> {
  items: T[];
  hasActiveFilters: boolean;
  isInvalidRange: boolean;
  isInvalidDateRange: boolean;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Pure transaction filter supporting cross-month global search, custom ISO date range,
 * and integer-cent min/max amount range.
 */
export function filterTransactionsList<T extends TransactionFilterCandidate>(
  candidates: ReadonlyArray<T>,
  params: TransactionFilterParams
): TransactionFilterResult<T> {
  const globalSearch = Boolean(params.globalSearch);
  const rawFrom = String(params.dateFrom || "").trim();
  const rawTo = String(params.dateTo || "").trim();
  const dateFrom = ISO_DATE_RE.test(rawFrom) ? rawFrom : "";
  const dateTo = ISO_DATE_RE.test(rawTo) ? rawTo : "";
  const hasDateRange = Boolean(dateFrom || dateTo);
  const isInvalidDateRange = Boolean(dateFrom && dateTo && dateFrom > dateTo);

  const query = String(params.query || "").trim().toLocaleLowerCase("pt-BR");
  const group = params.group || "todos";
  const category = params.category || "todas";
  const bank = params.bank || "todos";
  const unclassifiedOnly = Boolean(params.unclassifiedOnly);
  const minCents =
    params.minAmountCents != null && Number.isFinite(params.minAmountCents) && params.minAmountCents >= 0
      ? Math.round(params.minAmountCents)
      : null;
  const maxCents =
    params.maxAmountCents != null && Number.isFinite(params.maxAmountCents) && params.maxAmountCents >= 0
      ? Math.round(params.maxAmountCents)
      : null;
  const isInvalidRange = minCents != null && maxCents != null && minCents > maxCents;

  const hasActiveFilters = Boolean(
    globalSearch ||
      hasDateRange ||
      query ||
      group !== "todos" ||
      category !== "todas" ||
      bank !== "todos" ||
      unclassifiedOnly ||
      minCents != null ||
      maxCents != null
  );

  if (isInvalidRange || isInvalidDateRange) {
    return { items: [], hasActiveFilters, isInvalidRange, isInvalidDateRange };
  }

  const items = candidates.filter((item) => {
    if (hasDateRange) {
      const itemDate = ISO_DATE_RE.test(String(item.date || "")) ? String(item.date) : "";
      if (!itemDate) return false;
      if (dateFrom && itemDate < dateFrom) return false;
      if (dateTo && itemDate > dateTo) return false;
    } else if (!globalSearch && item.period !== params.period) {
      return false;
    }
    if (query && !item.searchText.toLocaleLowerCase("pt-BR").includes(query)) return false;
    if (group !== "todos") {
      if (item.type === "income") {
        if (group !== "receitas") return false;
      } else if (item.allocation !== group) {
        return false;
      }
    }
    if (category !== "todas") {
      if (item.type !== "expense") return false;
      if (item.categoryId !== category && item.parentCategoryId !== category) return false;
    }
    if (bank !== "todos" && item.bankKey !== bank) return false;
    if (unclassifiedOnly) {
      if (item.type !== "expense") return false;
      const isUncategorized = !item.categoryId || item.categoryId === "uncategorized";
      if (!isUncategorized && !item.isEstimated) return false;
    }
    if (minCents != null && item.amountCents < minCents) return false;
    if (maxCents != null && item.amountCents > maxCents) return false;
    return true;
  });

  return { items, hasActiveFilters, isInvalidRange: false, isInvalidDateRange: false };
}
