export const DEFAULT_INVESTMENT_TYPES = [
  "Investimento",
  "Reserva",
  "Poupança",
  "Renda fixa",
  "Ações",
  "Fundo",
  "Outro"
] as const;

export interface InvestmentAssetLike {
  id?: string;
  name?: string;
  type?: string;
  currentValue?: number;
  value?: number;
  valueCents?: number;
}

export interface InvestmentMovementLike {
  date?: string;
  amountCents?: number;
  type?: string;
  assetName?: string;
  description?: string;
}

export interface InvestmentTypeGoal {
  type: string;
  targetCents: number;
  dueDate?: string;
  note?: string;
  updatedAt?: number;
}

export type InvestmentTypeGoalStatus =
  | "reached"
  | "overdue"
  | "on-track"
  | "no-deadline";

export interface InvestmentTypeGoalProgress {
  typeKey: string;
  type: string;
  assetCount: number;
  currentCents: number;
  targetCents: number;
  remainingCents: number;
  percent: number;
  barPercent: number;
  dueDate: string;
  note: string;
  status: InvestmentTypeGoalStatus;
  monthsRemaining: number | null;
  requiredMonthlyCents: number | null;
}

export interface InvestmentMonthlyPoint {
  period: string;
  balanceCents: number;
  deltaCents: number;
  momPct: number | null;
  movementCount: number;
  isCurrentMonth: boolean;
}

export interface InvestmentGrowthSeries {
  points: InvestmentMonthlyPoint[];
  currentTotalCents: number;
  startBalanceCents: number;
  totalGrowthCents: number;
  totalGrowthPct: number | null;
  maxBalanceCents: number;
  hasMultipleMonths: boolean;
  startPeriod: string;
  endPeriod: string;
}

export function normalizeInvestmentTypeKey(raw: unknown): string {
  return String(raw || "Investimento")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .toLowerCase() || "investimento";
}

function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function periodOfDate(isoDate: string): string {
  return isoDate.slice(0, 7);
}

function addMonthsToPeriod(period: string, delta: number): string {
  const [y, m] = period.split("-").map(Number);
  const idx = y * 12 + (m - 1) + delta;
  const nextY = Math.floor(idx / 12);
  const nextM = (idx % 12) + 1;
  return `${String(nextY).padStart(4, "0")}-${String(nextM).padStart(2, "0")}`;
}

function diffMonthsBetweenPeriods(fromPeriod: string, toPeriod: string): number {
  const [fy, fm] = fromPeriod.split("-").map(Number);
  const [ty, tm] = toPeriod.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm);
}

function resolveAssetValueCents(asset: InvestmentAssetLike): number {
  if (typeof asset.valueCents === "number" && Number.isFinite(asset.valueCents)) {
    return Math.max(0, Math.round(asset.valueCents));
  }
  const num = Number(asset.value ?? asset.currentValue ?? 0);
  return Number.isFinite(num) ? Math.max(0, Math.round(num * 100)) : 0;
}

export function upsertInvestmentTypeGoal(
  existing: ReadonlyArray<InvestmentTypeGoal> | null | undefined,
  input: { type: string; targetCents: number; dueDate?: string; note?: string; nowMs?: number }
): InvestmentTypeGoal[] {
  const list = Array.isArray(existing) ? existing.filter((g) => g && g.type && g.targetCents > 0) : [];
  const cleanType = String(input.type || "").trim();
  const key = normalizeInvestmentTypeKey(cleanType);
  const targetCents = Math.max(0, Math.round(Number(input.targetCents) || 0));
  if (!cleanType || targetCents <= 0) return [...list];
  const dueDate = input.dueDate && isValidIsoDate(input.dueDate) ? input.dueDate : "";
  const note = String(input.note || "").trim().slice(0, 120);
  const nextItem: InvestmentTypeGoal = {
    type: cleanType,
    targetCents,
    dueDate,
    note,
    updatedAt: typeof input.nowMs === "number" && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
  };
  const idx = list.findIndex((item) => normalizeInvestmentTypeKey(item.type) === key);
  if (idx >= 0) {
    const next = [...list];
    next[idx] = { ...nextItem, type: list[idx].type };
    return next;
  }
  return [...list, nextItem];
}

export function removeInvestmentTypeGoal(
  existing: ReadonlyArray<InvestmentTypeGoal> | null | undefined,
  typeOrKey: string
): InvestmentTypeGoal[] {
  const targetKey = normalizeInvestmentTypeKey(typeOrKey);
  if (!Array.isArray(existing)) return [];
  return existing.filter((item) => item && normalizeInvestmentTypeKey(item.type) !== targetKey);
}

export function computeInvestmentTypeGoalsProgress(input: {
  assets: ReadonlyArray<InvestmentAssetLike> | null | undefined;
  goals: ReadonlyArray<InvestmentTypeGoal> | null | undefined;
  todayIso: string;
}): InvestmentTypeGoalProgress[] {
  const assets = Array.isArray(input.assets) ? input.assets : [];
  const goals = Array.isArray(input.goals) ? input.goals : [];
  const todayIso = isValidIsoDate(input.todayIso) ? input.todayIso : new Date().toISOString().slice(0, 10);
  const todayPeriod = periodOfDate(todayIso);

  const totals = new Map<string, { cents: number; count: number }>();
  for (const asset of assets) {
    const key = normalizeInvestmentTypeKey(asset?.type || "Investimento");
    const prev = totals.get(key) || { cents: 0, count: 0 };
    totals.set(key, {
      cents: prev.cents + resolveAssetValueCents(asset),
      count: prev.count + 1
    });
  }

  const seen = new Set<string>();
  const results: InvestmentTypeGoalProgress[] = [];

  for (const goal of goals) {
    if (!goal || !goal.type) continue;
    const targetCents = Math.max(0, Math.round(Number(goal.targetCents) || 0));
    if (targetCents <= 0) continue;
    const typeKey = normalizeInvestmentTypeKey(goal.type);
    if (seen.has(typeKey)) continue;
    seen.add(typeKey);

    const bucket = totals.get(typeKey) || { cents: 0, count: 0 };
    const currentCents = bucket.cents;
    const remainingCents = Math.max(0, targetCents - currentCents);
    const percent = Math.round((currentCents / targetCents) * 1000) / 10;
    const barPercent = Math.min(100, Math.max(0, (currentCents / targetCents) * 100));
    const dueDate = goal.dueDate && isValidIsoDate(goal.dueDate) ? goal.dueDate : "";

    let status: InvestmentTypeGoalStatus = "no-deadline";
    let monthsRemaining: number | null = null;
    let requiredMonthlyCents: number | null = null;

    if (currentCents >= targetCents) {
      status = "reached";
      if (dueDate) {
        const diff = diffMonthsBetweenPeriods(todayPeriod, periodOfDate(dueDate));
        monthsRemaining = Math.max(0, diff);
      }
    } else if (dueDate) {
      const duePeriod = periodOfDate(dueDate);
      if (dueDate < todayIso) {
        status = "overdue";
        monthsRemaining = 0;
      } else {
        status = "on-track";
        const diff = diffMonthsBetweenPeriods(todayPeriod, duePeriod);
        monthsRemaining = Math.max(1, diff === 0 ? 1 : diff);
        requiredMonthlyCents = Math.ceil(remainingCents / monthsRemaining);
      }
    }

    results.push({
      typeKey,
      type: goal.type.trim(),
      assetCount: bucket.count,
      currentCents,
      targetCents,
      remainingCents,
      percent,
      barPercent,
      dueDate,
      note: String(goal.note || "").trim(),
      status,
      monthsRemaining,
      requiredMonthlyCents
    });
  }

  return results.sort((a, b) => {
    const order = (s: InvestmentTypeGoalStatus) =>
      s === "overdue" ? 0 : s === "on-track" ? 1 : s === "no-deadline" ? 2 : 3;
    const diff = order(a.status) - order(b.status);
    if (diff !== 0) return diff;
    return a.type.localeCompare(b.type, "pt-BR");
  });
}

export function computeInvestmentGrowthSeries(input: {
  currentTotalCents: number;
  movements: ReadonlyArray<InvestmentMovementLike> | null | undefined;
  todayIso: string;
  maxMonths?: number;
}): InvestmentGrowthSeries {
  const currentTotalCents = Math.max(0, Math.round(Number(input.currentTotalCents) || 0));
  const todayIso = isValidIsoDate(input.todayIso) ? input.todayIso : new Date().toISOString().slice(0, 10);
  const endPeriod = periodOfDate(todayIso);
  const maxMonths = Math.max(2, Math.min(36, Math.round(Number(input.maxMonths) || 24)));

  const movements = (Array.isArray(input.movements) ? input.movements : [])
    .filter((entry) => entry && isValidIsoDate(entry.date) && entry.date <= todayIso);

  const deltaByPeriod = new Map<string, number>();
  const countByPeriod = new Map<string, number>();
  let earliestPeriod = endPeriod;

  for (const entry of movements) {
    const p = periodOfDate(entry.date as string);
    const amount = Math.round(Number(entry.amountCents) || 0);
    deltaByPeriod.set(p, (deltaByPeriod.get(p) || 0) + amount);
    countByPeriod.set(p, (countByPeriod.get(p) || 0) + 1);
    if (p < earliestPeriod) earliestPeriod = p;
  }

  const totalSpan = diffMonthsBetweenPeriods(earliestPeriod, endPeriod) + 1;
  const startPeriod = totalSpan > maxMonths
    ? addMonthsToPeriod(endPeriod, -(maxMonths - 1))
    : earliestPeriod;

  const periods: string[] = [];
  let cursor = startPeriod;
  while (cursor <= endPeriod) {
    periods.push(cursor);
    cursor = addMonthsToPeriod(cursor, 1);
  }

  const endBalances = new Array<number>(periods.length).fill(0);
  endBalances[periods.length - 1] = currentTotalCents;

  for (let i = periods.length - 2; i >= 0; i--) {
    const nextPeriod = periods[i + 1];
    const nextDelta = deltaByPeriod.get(nextPeriod) || 0;
    endBalances[i] = Math.max(0, endBalances[i + 1] - nextDelta);
  }

  const points: InvestmentMonthlyPoint[] = periods.map((period, idx) => {
    const balanceCents = endBalances[idx];
    const prevBalance = idx > 0 ? endBalances[idx - 1] : null;
    const rawDelta = deltaByPeriod.get(period) || 0;
    const deltaCents = idx > 0 ? balanceCents - (prevBalance ?? 0) : rawDelta;
    const momPct = prevBalance !== null && prevBalance > 0
      ? Math.round(((balanceCents - prevBalance) / prevBalance) * 1000) / 10
      : null;
    return {
      period,
      balanceCents,
      deltaCents,
      momPct,
      movementCount: countByPeriod.get(period) || 0,
      isCurrentMonth: period === endPeriod
    };
  });

  const startBalanceCents = points[0]?.balanceCents ?? currentTotalCents;
  const totalGrowthCents = currentTotalCents - startBalanceCents;
  const totalGrowthPct = startBalanceCents > 0
    ? Math.round((totalGrowthCents / startBalanceCents) * 1000) / 10
    : null;
  const maxBalanceCents = points.reduce((max, pt) => Math.max(max, pt.balanceCents), 0);

  return {
    points,
    currentTotalCents,
    startBalanceCents,
    totalGrowthCents,
    totalGrowthPct,
    maxBalanceCents,
    hasMultipleMonths: points.length >= 2,
    startPeriod,
    endPeriod
  };
}
