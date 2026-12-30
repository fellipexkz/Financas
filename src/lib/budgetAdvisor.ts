export type BudgetRecommendationAction = "create" | "reduce" | "maintain" | "increase";
export type BudgetRecommendationPriority = "high" | "medium" | "low";

export interface BudgetAdvisorCategoryInput {
  id: string;
  name: string;
  group: "essential" | "lifestyle" | "other";
  currentSpent: number;
  avgSpent: number;
  currentLimit: number;
}

export interface BudgetAdvisorGoalInput {
  name: string;
  target: number;
  current: number;
  monthlyContribution: number;
}

export interface BudgetAdvisorRequest {
  period: string;
  periodLabel: string;
  monthlyIncome: number;
  avgIncome: number;
  totalSpent: number;
  totalBudget: number;
  installmentsMonthly: number;
  emergencyCurrent: number;
  monthsAnalyzed: number;
  categories: BudgetAdvisorCategoryInput[];
  goals: BudgetAdvisorGoalInput[];
}

export interface BudgetRecommendationItem {
  categoryId: string;
  categoryName: string;
  currentLimit: number;
  suggestedLimit: number;
  currentSpent: number;
  avgSpent: number;
  action: BudgetRecommendationAction;
  priority: BudgetRecommendationPriority;
  reason: string;
}

export interface BudgetAdvisorResponse {
  resumo: string;
  taxaPoupancaAlvoPct: number;
  dicasGerais: string[];
  recomendacoes: BudgetRecommendationItem[];
  geradoEm: string;
}

const VALID_GROUPS = new Set(["essential", "lifestyle", "other"]);
const VALID_ACTIONS = new Set<BudgetRecommendationAction>(["create", "reduce", "maintain", "increase"]);
const VALID_PRIORITIES = new Set<BudgetRecommendationPriority>(["high", "medium", "low"]);

function roundCents(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.round(value * 100) / 100;
}

function cleanText(value: unknown, maxLen: number): string {
  return String(value ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function safeNonNegative(value: unknown, maxValue = 100_000_000): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return roundCents(Math.min(n, maxValue));
}

export function sanitizeBudgetAdvisorRequest(input: unknown): {
  ok: true;
  data: BudgetAdvisorRequest;
} | {
  ok: false;
  error: string;
} {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "Dados inválidos para gerar recomendações." };
  }
  const raw = input as Record<string, unknown>;
  const period = cleanText(raw.period, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    return { ok: false, error: "Mês de referência inválido." };
  }
  const periodLabel = cleanText(raw.periodLabel, 40) || period;

  if (!Array.isArray(raw.categories)) {
    return { ok: false, error: "Lista de categorias ausente." };
  }

  const seenIds = new Set<string>();
  const categories: BudgetAdvisorCategoryInput[] = [];
  for (const entry of raw.categories.slice(0, 40)) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const id = cleanText(item.id, 64);
    const name = cleanText(item.name, 60);
    if (!id || !name || seenIds.has(id)) continue;
    seenIds.add(id);
    const groupRaw = cleanText(item.group, 16);
    const group = VALID_GROUPS.has(groupRaw) ? (groupRaw as BudgetAdvisorCategoryInput["group"]) : "other";
    categories.push({
      id,
      name,
      group,
      currentSpent: safeNonNegative(item.currentSpent),
      avgSpent: safeNonNegative(item.avgSpent),
      currentLimit: safeNonNegative(item.currentLimit)
    });
  }

  if (categories.length === 0) {
    return { ok: false, error: "Cadastre ao menos uma categoria de despesa para analisar." };
  }

  const goals: BudgetAdvisorGoalInput[] = [];
  if (Array.isArray(raw.goals)) {
    for (const entry of raw.goals.slice(0, 12)) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as Record<string, unknown>;
      const name = cleanText(item.name, 60);
      if (!name) continue;
      goals.push({
        name,
        target: safeNonNegative(item.target),
        current: safeNonNegative(item.current),
        monthlyContribution: safeNonNegative(item.monthlyContribution)
      });
    }
  }

  const monthsRaw = Number(raw.monthsAnalyzed);
  const monthsAnalyzed = Number.isFinite(monthsRaw) ? Math.max(0, Math.min(24, Math.floor(monthsRaw))) : 0;

  return {
    ok: true,
    data: {
      period,
      periodLabel,
      monthlyIncome: safeNonNegative(raw.monthlyIncome),
      avgIncome: safeNonNegative(raw.avgIncome),
      totalSpent: safeNonNegative(raw.totalSpent),
      totalBudget: safeNonNegative(raw.totalBudget),
      installmentsMonthly: safeNonNegative(raw.installmentsMonthly),
      emergencyCurrent: safeNonNegative(raw.emergencyCurrent),
      monthsAnalyzed,
      categories,
      goals
    }
  };
}

export function validateBudgetAdvisorResponse(
  raw: unknown,
  request: BudgetAdvisorRequest,
  nowIso = new Date().toISOString()
): BudgetAdvisorResponse {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("A resposta da IA veio em um formato inesperado.");
  }
  const obj = raw as Record<string, unknown>;
  const categoryById = new Map(request.categories.map((cat) => [cat.id, cat]));

  const resumo = cleanText(obj.resumo, 360)
    || "Análise gerada com base nos seus gastos classificados e metas atuais.";

  const pctRaw = Number(obj.taxaPoupancaAlvoPct);
  const taxaPoupancaAlvoPct = Number.isFinite(pctRaw)
    ? Math.max(0, Math.min(80, Math.round(pctRaw)))
    : 0;

  const dicasGerais = Array.isArray(obj.dicasGerais)
    ? obj.dicasGerais
        .map((tip) => cleanText(tip, 220))
        .filter(Boolean)
        .slice(0, 4)
    : [];

  const seenCats = new Set<string>();
  const recomendacoes: BudgetRecommendationItem[] = [];
  if (Array.isArray(obj.recomendacoes)) {
    for (const entry of obj.recomendacoes) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as Record<string, unknown>;
      const categoryId = cleanText(item.categoryId, 64);
      const source = categoryById.get(categoryId);
      if (!source || seenCats.has(categoryId)) continue;
      seenCats.add(categoryId);

      const suggestedLimit = safeNonNegative(item.suggestedLimit, 10_000_000);
      const rawAction = cleanText(item.action, 16) as BudgetRecommendationAction;
      let action: BudgetRecommendationAction = VALID_ACTIONS.has(rawAction) ? rawAction : "create";
      if (source.currentLimit <= 0 && action !== "create") {
        action = "create";
      } else if (source.currentLimit > 0 && action === "create") {
        action = suggestedLimit < source.currentLimit - 0.01
          ? "reduce"
          : suggestedLimit > source.currentLimit + 0.01
            ? "increase"
            : "maintain";
      }

      const rawPriority = cleanText(item.priority, 16) as BudgetRecommendationPriority;
      const priority: BudgetRecommendationPriority = VALID_PRIORITIES.has(rawPriority) ? rawPriority : "medium";

      recomendacoes.push({
        categoryId: source.id,
        categoryName: source.name,
        currentLimit: source.currentLimit,
        suggestedLimit,
        currentSpent: source.currentSpent,
        avgSpent: source.avgSpent,
        action,
        priority,
        reason: cleanText(item.reason, 220) || "Limite ajustado ao seu histórico recente."
      });
      if (recomendacoes.length >= 8) break;
    }
  }

  return {
    resumo,
    taxaPoupancaAlvoPct,
    dicasGerais,
    recomendacoes,
    geradoEm: nowIso
  };
}

export async function fetchBudgetRecommendations(
  payload: BudgetAdvisorRequest
): Promise<BudgetAdvisorResponse> {
  const response = await fetch("/api/budget-recommendations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const message =
      body && typeof body === "object" && "error" in body && typeof (body as { error?: unknown }).error === "string"
        ? (body as { error: string }).error
        : "Não foi possível gerar recomendações agora. Tente novamente.";
    throw new Error(message);
  }

  return validateBudgetAdvisorResponse(body, payload);
}
