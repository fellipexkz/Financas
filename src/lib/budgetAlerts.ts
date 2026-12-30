export type BudgetAlertLevel = "ok" | "warning" | "exceeded";

export const BUDGET_WARNING_THRESHOLD_PCT = 80;
export const BUDGET_EXCEEDED_THRESHOLD_PCT = 100;

export interface BudgetCategoryInput {
  budgetId: string;
  categoryId: string;
  categoryName: string;
  limitCents: number;
  spentCents: number;
}

export interface BudgetAlertCategoryItem extends BudgetCategoryInput {
  remainingCents: number;
  overCents: number;
  percent: number;
  barPercent: number;
  level: BudgetAlertLevel;
  reachedExact: boolean;
}

export interface BudgetAlertsReport {
  period: string;
  totalLimitCents: number;
  totalSpentCents: number;
  totalRemainingCents: number;
  totalOverCents: number;
  totalPercent: number;
  totalBarPercent: number;
  overallLevel: BudgetAlertLevel;
  overallReachedExact: boolean;
  categories: BudgetAlertCategoryItem[];
  alertCategories: BudgetAlertCategoryItem[];
  exceededCount: number;
  warningCount: number;
  alertCount: number;
  hasAlerts: boolean;
  highestLevel: BudgetAlertLevel;
  signature: string;
}

const LEVEL_RANK: Record<BudgetAlertLevel, number> = {
  ok: 0,
  warning: 1,
  exceeded: 2
};

function resolveLevel(
  spentCents: number,
  limitCents: number,
  warningThresholdPct: number
): { level: BudgetAlertLevel; reachedExact: boolean } {
  if (limitCents <= 0) return { level: "ok", reachedExact: false };
  if (spentCents >= limitCents) {
    return { level: "exceeded", reachedExact: spentCents === limitCents };
  }
  // Exact integer comparison avoids floating-point drift (e.g. 79.9999% falsely hitting 80%).
  if (spentCents * 100 >= limitCents * warningThresholdPct) {
    return { level: "warning", reachedExact: false };
  }
  return { level: "ok", reachedExact: false };
}

export function evaluateBudgetAlerts(input: {
  period: string;
  totalLimitCents: number;
  totalSpentCents: number;
  categories: BudgetCategoryInput[];
  warningThresholdPct?: number;
}): BudgetAlertsReport {
  const period = String(input.period || "");
  const warningThresholdPct = Number.isFinite(input.warningThresholdPct)
    ? Math.max(1, Math.min(99, Math.round(Number(input.warningThresholdPct))))
    : BUDGET_WARNING_THRESHOLD_PCT;

  const totalLimitCents = Math.max(0, Math.round(Number(input.totalLimitCents || 0)));
  const totalSpentCents = Math.max(0, Math.round(Number(input.totalSpentCents || 0)));
  const totalRemainingCents = Math.max(0, totalLimitCents - totalSpentCents);
  const totalOverCents = Math.max(0, totalSpentCents - totalLimitCents);
  const totalPercent = totalLimitCents > 0 ? Math.round((totalSpentCents / totalLimitCents) * 100) : 0;
  const totalBarPercent = totalLimitCents > 0 ? Math.min(100, Math.max(0, (totalSpentCents / totalLimitCents) * 100)) : 0;
  const overall = resolveLevel(totalSpentCents, totalLimitCents, warningThresholdPct);

  const categories: BudgetAlertCategoryItem[] = (Array.isArray(input.categories) ? input.categories : []).map((raw) => {
    const limitCents = Math.max(0, Math.round(Number(raw.limitCents || 0)));
    const spentCents = Math.max(0, Math.round(Number(raw.spentCents || 0)));
    const remainingCents = Math.max(0, limitCents - spentCents);
    const overCents = Math.max(0, spentCents - limitCents);
    const percent = limitCents > 0 ? Math.round((spentCents / limitCents) * 100) : 0;
    const barPercent = limitCents > 0 ? Math.min(100, Math.max(0, (spentCents / limitCents) * 100)) : 0;
    const status = resolveLevel(spentCents, limitCents, warningThresholdPct);
    return {
      budgetId: String(raw.budgetId || ""),
      categoryId: String(raw.categoryId || ""),
      categoryName: String(raw.categoryName || "Categoria"),
      limitCents,
      spentCents,
      remainingCents,
      overCents,
      percent,
      barPercent,
      level: status.level,
      reachedExact: status.reachedExact
    };
  });

  const alertCategories = categories
    .filter((item) => item.level !== "ok")
    .sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level] || b.percent - a.percent || b.overCents - a.overCents);

  const exceededCount = alertCategories.filter((item) => item.level === "exceeded").length;
  const warningCount = alertCategories.filter((item) => item.level === "warning").length;
  const hasAlerts = overall.level !== "ok" || alertCategories.length > 0;

  let highestLevel: BudgetAlertLevel = overall.level;
  for (const item of alertCategories) {
    if (LEVEL_RANK[item.level] > LEVEL_RANK[highestLevel]) highestLevel = item.level;
  }

  const alertCount = alertCategories.length > 0
    ? alertCategories.length
    : overall.level !== "ok"
      ? 1
      : 0;

  const signatureParts = [
    period,
    `overall:${overall.level}:${overall.reachedExact ? "exact" : "open"}`,
    ...alertCategories.map((item) => `${item.categoryId}:${item.level}:${item.reachedExact ? "exact" : "open"}`)
  ];

  return {
    period,
    totalLimitCents,
    totalSpentCents,
    totalRemainingCents,
    totalOverCents,
    totalPercent,
    totalBarPercent,
    overallLevel: overall.level,
    overallReachedExact: overall.reachedExact,
    categories,
    alertCategories,
    exceededCount,
    warningCount,
    alertCount,
    hasAlerts,
    highestLevel,
    signature: signatureParts.join("|")
  };
}

/** Returns true only when an alert escalates in severity (ok -> warning, ok -> exceeded, warning -> exceeded). */
export function shouldNotifyBudgetEscalation(
  previousLevel: BudgetAlertLevel | undefined | null,
  nextLevel: BudgetAlertLevel
): boolean {
  const prevRank = previousLevel && previousLevel in LEVEL_RANK ? LEVEL_RANK[previousLevel] : 0;
  return LEVEL_RANK[nextLevel] > prevRank;
}

export function formatBudgetAlertNotification(
  report: BudgetAlertsReport,
  previousLevels: Record<string, BudgetAlertLevel>,
  formatMoney: (cents: number) => string,
  monthLabel: string
): { message: string; level: BudgetAlertLevel; nextLevels: Record<string, BudgetAlertLevel> } | null {
  const nextLevels: Record<string, BudgetAlertLevel> = {};
  nextLevels[`${report.period}:overall`] = report.overallLevel;
  for (const cat of report.categories) {
    nextLevels[`${report.period}:cat:${cat.categoryId}`] = cat.level;
  }

  const overallKey = `${report.period}:overall`;
  if (shouldNotifyBudgetEscalation(previousLevels[overallKey], report.overallLevel)) {
    if (report.overallLevel === "exceeded") {
      return {
        level: "exceeded",
        nextLevels,
        message: report.overallReachedExact
          ? `Teto mensal atingido: você usou 100% do limite de ${monthLabel}.`
          : `Teto mensal ultrapassado: ${formatMoney(report.totalOverCents)} acima do limite de ${monthLabel}.`
      };
    }
    return {
      level: "warning",
      nextLevels,
      message: `Atenção: você já usou ${report.totalPercent}% do teto mensal de ${monthLabel} (restam ${formatMoney(report.totalRemainingCents)}).`
    };
  }

  const escalatedCat = report.alertCategories.find((cat) =>
    shouldNotifyBudgetEscalation(previousLevels[`${report.period}:cat:${cat.categoryId}`], cat.level)
  );
  if (escalatedCat) {
    if (escalatedCat.level === "exceeded") {
      return {
        level: "exceeded",
        nextLevels,
        message: escalatedCat.reachedExact
          ? `Limite atingido: ${escalatedCat.categoryName} chegou a 100% do teto em ${monthLabel}.`
          : `Limite ultrapassado: ${escalatedCat.categoryName} passou ${formatMoney(escalatedCat.overCents)} do teto em ${monthLabel}.`
      };
    }
    return {
      level: "warning",
      nextLevels,
      message: `Perto do limite: ${escalatedCat.categoryName} atingiu ${escalatedCat.percent}% do teto em ${monthLabel}.`
    };
  }

  return null;
}
