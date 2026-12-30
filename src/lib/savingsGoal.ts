import { toCents, fromCents } from "./syncLogic";

export type MonthlySavingsMode = "auto" | "manual";

export interface MonthlySavingsGoalLike {
  id: string;
  name: string;
  kind: "monthly_savings";
  target: number;
  savingsMode?: MonthlySavingsMode;
  monthlyDeposits?: Record<string, number>;
  history?: Array<{ date: string; cents: number; source: string }>;
}

export interface MonthlySavingsPeriodSummary {
  period: string;
  income: number | null;
  expenses: number;
  hasData?: boolean;
}

export interface MonthlySavingsProgress {
  period: string;
  mode: MonthlySavingsMode;
  targetCents: number;
  savedCents: number;
  rawSurplusCents: number | null;
  remainingCents: number;
  surplusOverTargetCents: number;
  percent: number;
  barPercent: number;
  status: "met" | "progress" | "deficit" | "no_income";
}

export interface MonthlySavingsHistoryPoint {
  period: string;
  targetCents: number;
  savedCents: number;
  percent: number;
  barPercent: number;
  status: MonthlySavingsProgress["status"];
}

export function normalizeMonthlySavingsMode(value: unknown): MonthlySavingsMode {
  return value === "manual" ? "manual" : "auto";
}

/**
 * Computes progress for a monthly savings goal in a specific YYYY-MM period
 * using integer cents to avoid floating-point drift.
 */
export function computeMonthlySavingsProgress(
  goal: MonthlySavingsGoalLike,
  period: string,
  summary: MonthlySavingsPeriodSummary | null | undefined
): MonthlySavingsProgress {
  const mode = normalizeMonthlySavingsMode(goal?.savingsMode);
  const targetCents = Math.max(0, toCents(goal?.target || 0));

  if (mode === "manual") {
    const rawDeposit = goal?.monthlyDeposits && typeof goal.monthlyDeposits === "object"
      ? goal.monthlyDeposits[period]
      : 0;
    const savedCents = Math.max(0, toCents(rawDeposit || 0));
    const percent = targetCents > 0 ? Math.round((savedCents / targetCents) * 100) : 0;
    const barPercent = targetCents > 0 ? Math.min(100, Math.max(0, (savedCents / targetCents) * 100)) : 0;
    const remainingCents = Math.max(0, targetCents - savedCents);
    const surplusOverTargetCents = Math.max(0, savedCents - targetCents);
    return {
      period,
      mode,
      targetCents,
      savedCents,
      rawSurplusCents: savedCents,
      remainingCents,
      surplusOverTargetCents,
      percent,
      barPercent,
      status: targetCents > 0 && savedCents >= targetCents ? "met" : "progress"
    };
  }

  // Automatic mode: compares real monthly surplus (income - expenses) against target.
  const hasIncome = summary != null && summary.income != null && Number.isFinite(Number(summary.income));
  if (!hasIncome) {
    return {
      period,
      mode,
      targetCents,
      savedCents: 0,
      rawSurplusCents: null,
      remainingCents: targetCents,
      surplusOverTargetCents: 0,
      percent: 0,
      barPercent: 0,
      status: "no_income"
    };
  }

  const incomeCents = toCents(summary!.income);
  const expensesCents = toCents(summary!.expenses || 0);
  const rawSurplusCents = incomeCents - expensesCents;
  const savedCents = Math.max(0, rawSurplusCents);
  const percent = targetCents > 0 ? Math.round((savedCents / targetCents) * 100) : 0;
  const barPercent = targetCents > 0 ? Math.min(100, Math.max(0, (savedCents / targetCents) * 100)) : 0;
  const remainingCents = Math.max(0, targetCents - savedCents);
  const surplusOverTargetCents = Math.max(0, savedCents - targetCents);
  const status: MonthlySavingsProgress["status"] =
    rawSurplusCents < 0
      ? "deficit"
      : targetCents > 0 && savedCents >= targetCents
        ? "met"
        : "progress";

  return {
    period,
    mode,
    targetCents,
    savedCents,
    rawSurplusCents,
    remainingCents,
    surplusOverTargetCents,
    percent,
    barPercent,
    status
  };
}

/**
 * Builds up to `limit` historical bar points ending at `selectedPeriod` for the
 * monthly savings goal mini chart.
 */
export function computeMonthlySavingsHistory(
  goal: MonthlySavingsGoalLike,
  periods: string[],
  summaryByPeriod: (period: string) => MonthlySavingsPeriodSummary | null | undefined,
  maxMonths = 6
): MonthlySavingsHistoryPoint[] {
  const safePeriods = Array.isArray(periods) ? periods.filter((p) => /^\d{4}-\d{2}$/.test(p)) : [];
  const slice = safePeriods.slice(-Math.max(1, maxMonths));
  const targetCents = Math.max(0, toCents(goal?.target || 0));
  const entries = slice.map((period) => computeMonthlySavingsProgress(goal, period, summaryByPeriod(period)));
  const maxCents = Math.max(
    targetCents,
    100,
    ...entries.map((item) => Math.max(0, item.savedCents))
  );

  return entries.map((item) => ({
    period: item.period,
    targetCents: item.targetCents,
    savedCents: item.savedCents,
    percent: item.percent,
    barPercent: Math.min(100, Math.max(0, (item.savedCents / maxCents) * 100)),
    status: item.status
  }));
}

/** Returns the target bar height percentage inside the history chart relative to the max value. */
export function computeMonthlySavingsTargetLinePct(
  history: MonthlySavingsHistoryPoint[],
  targetCents: number
): number {
  const safeTarget = Math.max(0, Number(targetCents || 0));
  if (!safeTarget) return 0;
  const maxCents = Math.max(safeTarget, 100, ...history.map((item) => Math.max(0, item.savedCents)));
  return Math.min(100, Math.max(0, (safeTarget / maxCents) * 100));
}

export function addMonthlyDeposit(
  existingDeposits: Record<string, number> | null | undefined,
  period: string,
  amountCents: number
): Record<string, number> {
  const out: Record<string, number> = {};
  if (existingDeposits && typeof existingDeposits === "object") {
    for (const [key, value] of Object.entries(existingDeposits)) {
      if (/^\d{4}-\d{2}$/.test(key) && Number.isFinite(Number(value)) && Number(value) > 0) {
        out[key] = fromCents(toCents(value));
      }
    }
  }
  const safePeriod = /^\d{4}-\d{2}$/.test(period) ? period : "";
  const safeDelta = Math.round(Number(amountCents || 0));
  if (!safePeriod || safeDelta <= 0) return out;
  const currentCents = toCents(out[safePeriod] || 0);
  out[safePeriod] = fromCents(currentCents + safeDelta);
  return out;
}
