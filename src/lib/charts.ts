export interface ChartShareItem {
  key: string;
  label: string;
  valueCents: number;
  color: string;
  count?: number;
  percent: number;
}

export interface DonutArcSegment extends ChartShareItem {
  dashArray: string;
  dashOffset: string;
  circumference: number;
}

export interface SparklinePoint {
  x: number;
  y: number;
  valueCents: number;
  index: number;
}

export function niceChartMaxCents(maxCents: number): number {
  const safe = Math.max(0, Math.round(Number(maxCents) || 0));
  if (safe <= 0) return 10000; // R$ 100,00 default scale
  const reais = safe / 100;
  const magnitude = Math.pow(10, Math.floor(Math.log10(reais)));
  const normalized = reais / magnitude;
  let niceFactor = 10;
  if (normalized <= 1) niceFactor = 1;
  else if (normalized <= 1.5) niceFactor = 1.5;
  else if (normalized <= 2) niceFactor = 2;
  else if (normalized <= 2.5) niceFactor = 2.5;
  else if (normalized <= 3) niceFactor = 3;
  else if (normalized <= 4) niceFactor = 4;
  else if (normalized <= 5) niceFactor = 5;
  else if (normalized <= 7.5) niceFactor = 7.5;
  return Math.round(niceFactor * magnitude * 100);
}

export function computeShareItems(
  items: ReadonlyArray<{ key: string; label: string; valueCents: number; color: string; count?: number }>
): { totalCents: number; items: ChartShareItem[] } {
  const positive = items
    .map((item) => ({
      ...item,
      valueCents: Math.max(0, Math.round(Number(item.valueCents) || 0))
    }))
    .filter((item) => item.valueCents > 0)
    .sort((a, b) => b.valueCents - a.valueCents || a.label.localeCompare(b.label, "pt-BR"));

  const totalCents = positive.reduce((sum, item) => sum + item.valueCents, 0);
  if (totalCents <= 0) return { totalCents: 0, items: [] };

  return {
    totalCents,
    items: positive.map((item) => ({
      ...item,
      percent: Math.round((item.valueCents / totalCents) * 1000) / 10
    }))
  };
}

export function computeDonutSegments(
  items: ReadonlyArray<{ key: string; label: string; valueCents: number; color: string; count?: number }>,
  radius = 60,
  gapPx = 2.5
): { totalCents: number; segments: DonutArcSegment[] } {
  const { totalCents, items: shares } = computeShareItems(items);
  if (!totalCents || !shares.length) return { totalCents: 0, segments: [] };

  const circumference = 2 * Math.PI * radius;
  const gap = shares.length > 1 ? gapPx : 0;
  let offset = 0;

  const segments: DonutArcSegment[] = shares.map((item) => {
    const rawLen = (item.valueCents / totalCents) * circumference;
    const visibleLen = Math.max(1.2, rawLen - gap);
    const dashArray = `${visibleLen.toFixed(2)} ${(circumference - visibleLen).toFixed(2)}`;
    const dashOffset = offset === 0 ? "0.00" : (-offset).toFixed(2);
    offset += rawLen;
    return {
      ...item,
      dashArray,
      dashOffset,
      circumference
    };
  });

  return { totalCents, segments };
}

export function computeCumulativeSeries(
  valuesCents: ReadonlyArray<number>
): number[] {
  let running = 0;
  return valuesCents.map((value) => {
    running += Math.round(Number(value) || 0);
    return running;
  });
}

export function computeLineChartGeometry(
  valuesCents: ReadonlyArray<number>,
  width: number,
  height: number,
  maxCents: number,
  padX = 8,
  padY = 10
): { points: SparklinePoint[]; linePath: string; areaPath: string } {
  if (!valuesCents.length) return { points: [], linePath: "", areaPath: "" };
  const safeMax = Math.max(1, Math.round(Number(maxCents) || 1));
  const innerW = Math.max(1, width - padX * 2);
  const innerH = Math.max(1, height - padY * 2);
  const stepX = valuesCents.length > 1 ? innerW / (valuesCents.length - 1) : 0;
  const baseY = padY + innerH;

  const points: SparklinePoint[] = valuesCents.map((val, index) => {
    const clamped = Math.max(0, Number(val) || 0);
    const x = valuesCents.length > 1 ? padX + stepX * index : padX + innerW / 2;
    const y = baseY - Math.min(1, clamped / safeMax) * innerH;
    return {
      x: Math.round(x * 10) / 10,
      y: Math.round(y * 10) / 10,
      valueCents: Math.round(Number(val) || 0),
      index
    };
  });

  if (points.length === 1) {
    const p = points[0];
    return {
      points,
      linePath: `M ${p.x} ${p.y}`,
      areaPath: `M ${p.x} ${baseY} L ${p.x} ${p.y} Z`
    };
  }

  const linePath = points
    .map((p, idx) => `${idx === 0 ? "M" : "L"} ${p.x} ${p.y}`)
    .join(" ");
  const last = points[points.length - 1];
  const first = points[0];
  const areaPath = `${linePath} L ${last.x} ${baseY} L ${first.x} ${baseY} Z`;

  return { points, linePath, areaPath };
}

export interface SalaryTrendInput {
  period: string;
  expensesCents: number;
  salaryCents: number | null;
}

export interface SalaryTrendPoint extends SalaryTrendInput {
  plotSalaryCents: number | null;
  isEstimatedSalary: boolean;
}

export interface SalaryForecastResult {
  averageSalaryCents: number | null;
  recordedCount: number;
  hasForecast: boolean;
  points: SalaryTrendPoint[];
}

export function computeSalaryForecastSeries(
  items: ReadonlyArray<SalaryTrendInput>
): SalaryForecastResult {
  const recorded = items
    .map((item) => (item.salaryCents != null && Number.isFinite(item.salaryCents) && item.salaryCents > 0
      ? Math.round(item.salaryCents)
      : null))
    .filter((value): value is number => value !== null);

  const averageSalaryCents = recorded.length > 0
    ? Math.round(recorded.reduce((sum, v) => sum + v, 0) / recorded.length)
    : null;

  let hasForecast = false;
  const points: SalaryTrendPoint[] = items.map((item) => {
    const rawSalary = item.salaryCents != null && Number.isFinite(item.salaryCents) && item.salaryCents > 0
      ? Math.round(item.salaryCents)
      : null;
    if (rawSalary !== null) {
      return {
        ...item,
        expensesCents: Math.max(0, Math.round(Number(item.expensesCents) || 0)),
        salaryCents: rawSalary,
        plotSalaryCents: rawSalary,
        isEstimatedSalary: false
      };
    }
    if (averageSalaryCents !== null) {
      hasForecast = true;
      return {
        ...item,
        expensesCents: Math.max(0, Math.round(Number(item.expensesCents) || 0)),
        salaryCents: null,
        plotSalaryCents: averageSalaryCents,
        isEstimatedSalary: true
      };
    }
    return {
      ...item,
      expensesCents: Math.max(0, Math.round(Number(item.expensesCents) || 0)),
      salaryCents: null,
      plotSalaryCents: null,
      isEstimatedSalary: false
    };
  });

  return {
    averageSalaryCents,
    recordedCount: recorded.length,
    hasForecast,
    points
  };
}

export interface GoalHistoryEntry {
  date: string;
  amountCents: number;
  type?: "initial" | "contribution" | "update";
}

export interface GoalProgressInput {
  currentCents: number;
  targetCents: number;
  monthlyContributionCents: number;
  dueDate?: string;
  todayIso: string;
  history?: ReadonlyArray<GoalHistoryEntry>;
  maxProjectedMonths?: number;
}

export interface GoalProgressPoint {
  date: string;
  period: string;
  amountCents: number;
  isProjected: boolean;
}

export interface GoalProgressSeries {
  points: GoalProgressPoint[];
  actualPoints: GoalProgressPoint[];
  projectedPoints: GoalProgressPoint[];
  maxCents: number;
  hasHistory: boolean;
  hasProjection: boolean;
  reachedTargetPeriod: string | null;
  targetCents: number;
  currentCents: number;
  duePeriod: string | null;
}

function addMonthsToPeriod(period: string, count: number): string {
  const [y, m] = period.split("-").map(Number);
  const d = new Date(y, (m || 1) - 1 + count, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function computeGoalProgressSeries(input: GoalProgressInput): GoalProgressSeries {
  const currentCents = Math.max(0, Math.round(Number(input.currentCents) || 0));
  const targetCents = Math.max(0, Math.round(Number(input.targetCents) || 0));
  const monthlyCents = Math.max(0, Math.round(Number(input.monthlyContributionCents) || 0));
  const todayIso = /^\d{4}-\d{2}-\d{2}$/.test(input.todayIso || "") ? input.todayIso : "2026-01-01";
  const currentPeriod = todayIso.slice(0, 7);
  const duePeriod = input.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(input.dueDate) ? input.dueDate.slice(0, 7) : null;
  const maxMonths = Math.max(1, Math.min(36, Math.round(input.maxProjectedMonths ?? 24)));

  // Deduplicate historical entries by ISO date (keeping latest snapshot per date)
  const byDate = new Map<string, number>();
  for (const entry of input.history || []) {
    if (!entry || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date || "")) continue;
    byDate.set(entry.date, Math.max(0, Math.round(Number(entry.amountCents) || 0)));
  }

  const sortedDates = [...byDate.keys()].sort((a, b) => a.localeCompare(b));
  const actualPoints: GoalProgressPoint[] = sortedDates.map((date) => ({
    date,
    period: date.slice(0, 7),
    amountCents: byDate.get(date) ?? 0,
    isProjected: false
  }));

  if (!actualPoints.length) {
    actualPoints.push({ date: todayIso, period: currentPeriod, amountCents: currentCents, isProjected: false });
  } else {
    const last = actualPoints[actualPoints.length - 1];
    if (last.date === todayIso) {
      last.amountCents = currentCents;
    } else if (last.date < todayIso && last.amountCents !== currentCents) {
      actualPoints.push({ date: todayIso, period: currentPeriod, amountCents: currentCents, isProjected: false });
    }
  }

  const hasHistory = actualPoints.length >= 2;
  const projectedPoints: GoalProgressPoint[] = [];
  let reachedTargetPeriod: string | null = currentCents >= targetCents && targetCents > 0 ? currentPeriod : null;

  if (monthlyCents > 0 && targetCents > 0 && currentCents < targetCents) {
    let running = currentCents;
    for (let m = 1; m <= maxMonths; m += 1) {
      running = Math.min(targetCents, running + monthlyCents);
      const nextPeriod = addMonthsToPeriod(currentPeriod, m);
      projectedPoints.push({
        date: `${nextPeriod}-01`,
        period: nextPeriod,
        amountCents: running,
        isProjected: true
      });
      if (running >= targetCents) {
        reachedTargetPeriod = nextPeriod;
        break;
      }
    }
  }

  const hasProjection = projectedPoints.length > 0;
  const points = [...actualPoints, ...projectedPoints];
  const peak = Math.max(targetCents, currentCents, ...points.map((p) => p.amountCents));
  const maxCents = peak > 0 ? peak : 10000;

  return {
    points,
    actualPoints,
    projectedPoints,
    maxCents,
    hasHistory,
    hasProjection,
    reachedTargetPeriod,
    targetCents,
    currentCents,
    duePeriod
  };
}

export interface DailyCashflowInput {
  period: string; // YYYY-MM
  entries: ReadonlyArray<{
    date: string; // YYYY-MM-DD
    type: "expense" | "income";
    amountCents: number;
  }>;
}

export interface DailyCashflowDay {
  day: number;
  date: string;
  incomeCents: number;
  expenseCents: number;
  netCents: number;
  isPeakExpense: boolean;
}

export interface DailyCashflowSeries {
  period: string;
  daysInMonth: number;
  days: DailyCashflowDay[];
  totalIncomeCents: number;
  totalExpenseCents: number;
  maxExpenseCents: number;
  maxIncomeCents: number;
  peakExpenseDay: DailyCashflowDay | null;
  activeDaysCount: number;
}

export function computeDailyCashflowSeries(input: DailyCashflowInput): DailyCashflowSeries {
  const period = /^\d{4}-\d{2}$/.test(input.period || "") ? input.period : "2026-01";
  const [yearStr, monthStr] = period.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const daysInMonth = Number.isFinite(year) && Number.isFinite(month) && month >= 1 && month <= 12
    ? new Date(year, month, 0).getDate()
    : 30;

  const incomeByDay = new Array<number>(daysInMonth).fill(0);
  const expenseByDay = new Array<number>(daysInMonth).fill(0);

  for (const entry of input.entries || []) {
    if (!entry || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date || "")) continue;
    if (entry.date.slice(0, 7) !== period) continue;
    const day = Number(entry.date.slice(8, 10));
    if (!Number.isInteger(day) || day < 1 || day > daysInMonth) continue;
    const cents = Math.max(0, Math.round(Number(entry.amountCents) || 0));
    if (cents <= 0) continue;
    if (entry.type === "income") incomeByDay[day - 1] += cents;
    else if (entry.type === "expense") expenseByDay[day - 1] += cents;
  }

  let maxExpenseCents = 0;
  let maxIncomeCents = 0;
  let peakIndex = -1;
  let totalIncomeCents = 0;
  let totalExpenseCents = 0;
  let activeDaysCount = 0;

  for (let i = 0; i < daysInMonth; i += 1) {
    const inc = incomeByDay[i];
    const exp = expenseByDay[i];
    totalIncomeCents += inc;
    totalExpenseCents += exp;
    if (inc > maxIncomeCents) maxIncomeCents = inc;
    if (exp > maxExpenseCents) {
      maxExpenseCents = exp;
      peakIndex = i;
    }
    if (inc > 0 || exp > 0) activeDaysCount += 1;
  }

  const days: DailyCashflowDay[] = Array.from({ length: daysInMonth }, (_, i) => {
    const day = i + 1;
    const incomeCents = incomeByDay[i];
    const expenseCents = expenseByDay[i];
    return {
      day,
      date: `${period}-${String(day).padStart(2, "0")}`,
      incomeCents,
      expenseCents,
      netCents: incomeCents - expenseCents,
      isPeakExpense: i === peakIndex && maxExpenseCents > 0
    };
  });

  return {
    period,
    daysInMonth,
    days,
    totalIncomeCents,
    totalExpenseCents,
    maxExpenseCents,
    maxIncomeCents,
    peakExpenseDay: peakIndex >= 0 && maxExpenseCents > 0 ? days[peakIndex] : null,
    activeDaysCount
  };
}
