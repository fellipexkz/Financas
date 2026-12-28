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
  type: "expense" | "income";
  allocation: string;
  categoryId: string;
  parentCategoryId?: string;
  bankKey: string;
  amountCents: number;
  searchText: string;
}

export interface TransactionFilterParams {
  period: string;
  globalSearch?: boolean;
  query?: string;
  group?: string;
  category?: string;
  bank?: string;
  minAmountCents?: number | null;
  maxAmountCents?: number | null;
}

export interface TransactionFilterResult<T extends TransactionFilterCandidate> {
  items: T[];
  hasActiveFilters: boolean;
  isInvalidRange: boolean;
}

/**
 * Pure transaction filter supporting cross-month global search and integer-cent min/max amount range.
 */
export function filterTransactionsList<T extends TransactionFilterCandidate>(
  candidates: ReadonlyArray<T>,
  params: TransactionFilterParams
): TransactionFilterResult<T> {
  const globalSearch = Boolean(params.globalSearch);
  const query = String(params.query || "").trim().toLocaleLowerCase("pt-BR");
  const group = params.group || "todos";
  const category = params.category || "todas";
  const bank = params.bank || "todos";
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
      query ||
      group !== "todos" ||
      category !== "todas" ||
      bank !== "todos" ||
      minCents != null ||
      maxCents != null
  );

  if (isInvalidRange) {
    return { items: [], hasActiveFilters, isInvalidRange: true };
  }

  const items = candidates.filter((item) => {
    if (!globalSearch && item.period !== params.period) return false;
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
    if (minCents != null && item.amountCents < minCents) return false;
    if (maxCents != null && item.amountCents > maxCents) return false;
    return true;
  });

  return { items, hasActiveFilters, isInvalidRange: false };
}
