export interface CategoryRule {
  id: string;
  keyword: string;
  categoryId: string;
  natureza?: "" | "Essencial" | "Estilo de vida";
  createdAt?: number;
}

export interface CategoryHistoryEntry {
  type?: string;
  description?: string;
  category?: string;
  natureza?: string;
  date?: string;
  createdAt?: number;
}

export interface CategorySuggestion {
  categoryId: string;
  natureza?: "" | "Essencial" | "Estilo de vida";
  source: "rule" | "history";
  label: string;
}

export interface RuleApplicationEntry {
  id: string;
  type?: string;
  description?: string;
  category?: string;
  natureza?: string;
  baseline?: boolean;
  originalCategory?: string;
}

export interface RuleApplicationResult {
  updatedCount: number;
  matches: Array<{
    id: string;
    categoryId: string;
    natureza?: "" | "Essencial" | "Estilo de vida";
    keyword: string;
  }>;
}

/**
 * Normalizes free text for case-insensitive, accent-insensitive keyword matching.
 */
export function normalizeMatchText(value: unknown): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function sanitizeNatureza(value: unknown): "" | "Essencial" | "Estilo de vida" {
  return value === "Essencial" || value === "Estilo de vida" ? value : "";
}

/**
 * Matches a description against saved automatic category rules.
 * Prefers the longest matching keyword so specific rules win over broad ones.
 */
export function matchCategoryRule(
  description: string,
  rules: ReadonlyArray<CategoryRule> | null | undefined,
  validCategoryIds?: ReadonlySet<string>
): CategoryRule | null {
  const haystack = normalizeMatchText(description);
  if (!haystack || !Array.isArray(rules) || rules.length === 0) return null;

  let best: { rule: CategoryRule; length: number } | null = null;
  for (const rule of rules) {
    if (!rule || !rule.categoryId) continue;
    if (validCategoryIds && !validCategoryIds.has(rule.categoryId)) continue;
    const needle = normalizeMatchText(rule.keyword);
    if (needle.length < 2) continue;
    if (!haystack.includes(needle)) continue;
    if (!best || needle.length > best.length) {
      best = { rule, length: needle.length };
    }
  }
  return best ? best.rule : null;
}

/**
 * Suggests a category from explicit rules first, falling back to the most recent
 * matching expense in transaction history.
 */
export function suggestCategoryFromHistory(
  description: string,
  rules: ReadonlyArray<CategoryRule> | null | undefined,
  history: ReadonlyArray<CategoryHistoryEntry> | null | undefined,
  validCategoryIds?: ReadonlySet<string>
): CategorySuggestion | null {
  const normalized = normalizeMatchText(description);
  if (normalized.length < 2) return null;

  const ruleMatch = matchCategoryRule(normalized, rules, validCategoryIds);
  if (ruleMatch) {
    return {
      categoryId: ruleMatch.categoryId,
      natureza: sanitizeNatureza(ruleMatch.natureza),
      source: "rule",
      label: `Regra “${ruleMatch.keyword}”`
    };
  }

  if (!Array.isArray(history) || history.length === 0) return null;

  const candidates: Array<{
    entry: CategoryHistoryEntry;
    score: number;
    recency: string;
    createdAt: number;
  }> = [];

  for (const entry of history) {
    if (!entry || entry.type !== "expense") continue;
    const categoryId = String(entry.category || "");
    if (!categoryId || categoryId === "uncategorized") continue;
    if (validCategoryIds && !validCategoryIds.has(categoryId)) continue;

    const entryNorm = normalizeMatchText(entry.description);
    if (entryNorm.length < 2) continue;

    let score = 0;
    if (entryNorm === normalized) {
      score = 3;
    } else if (entryNorm.startsWith(normalized) || normalized.startsWith(entryNorm)) {
      score = 2;
    } else if (entryNorm.includes(normalized) || normalized.includes(entryNorm)) {
      score = 1;
    }
    if (score === 0) continue;

    candidates.push({
      entry,
      score,
      recency: String(entry.date || ""),
      createdAt: Number(entry.createdAt || 0)
    });
  }

  if (!candidates.length) return null;

  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      b.recency.localeCompare(a.recency) ||
      b.createdAt - a.createdAt
  );

  const best = candidates[0].entry;
  return {
    categoryId: String(best.category),
    natureza: sanitizeNatureza(best.natureza),
    source: "history",
    label: `Último uso em “${String(best.description || "").trim()}”`
  };
}

/**
 * Adds or updates a rule deduplicated by normalized keyword.
 */
export function upsertCategoryRule(
  existingRules: ReadonlyArray<CategoryRule> | null | undefined,
  input: {
    keyword: string;
    categoryId: string;
    natureza?: string;
    id?: string;
    nowMs?: number;
  }
): CategoryRule[] {
  const keyword = String(input.keyword || "").replace(/\s+/g, " ").trim();
  const normalized = normalizeMatchText(keyword);
  const categoryId = String(input.categoryId || "").trim();
  if (normalized.length < 2 || !categoryId || categoryId === "uncategorized") {
    return Array.isArray(existingRules) ? [...existingRules] : [];
  }

  const list = Array.isArray(existingRules) ? [...existingRules] : [];
  const natureza = sanitizeNatureza(input.natureza);
  const existingIndex = list.findIndex((item) => normalizeMatchText(item.keyword) === normalized);

  if (existingIndex >= 0) {
    const prev = list[existingIndex];
    list[existingIndex] = {
      ...prev,
      keyword,
      categoryId,
      natureza: natureza || sanitizeNatureza(prev.natureza)
    };
    return list;
  }

  const nowMs = input.nowMs ?? Date.now();
  list.unshift({
    id: input.id || `rule-${nowMs}-${Math.random().toString(36).slice(2, 7)}`,
    keyword,
    categoryId,
    natureza,
    createdAt: nowMs
  });
  return list;
}

export function removeCategoryRule(
  existingRules: ReadonlyArray<CategoryRule> | null | undefined,
  ruleId: string
): CategoryRule[] {
  if (!Array.isArray(existingRules)) return [];
  return existingRules.filter((item) => item && item.id !== ruleId);
}

/**
 * Computes which uncategorized expenses match saved automatic rules.
 * Never overwrites expenses that already have a category assigned.
 */
export function applyRulesToTransactions(
  entries: ReadonlyArray<RuleApplicationEntry> | null | undefined,
  rules: ReadonlyArray<CategoryRule> | null | undefined,
  validCategoryIds?: ReadonlySet<string>
): RuleApplicationResult {
  if (!Array.isArray(entries) || !Array.isArray(rules) || rules.length === 0) {
    return { updatedCount: 0, matches: [] };
  }

  const matches: RuleApplicationResult["matches"] = [];
  for (const entry of entries) {
    if (!entry || entry.type !== "expense") continue;
    const currentCategory = String(entry.category || "uncategorized");
    if (currentCategory && currentCategory !== "uncategorized") continue;
    const matched = matchCategoryRule(String(entry.description || ""), rules, validCategoryIds);
    if (!matched) continue;
    matches.push({
      id: entry.id,
      categoryId: matched.categoryId,
      natureza: sanitizeNatureza(matched.natureza),
      keyword: matched.keyword
    });
  }

  return { updatedCount: matches.length, matches };
}

/**
 * Builds a clean, short keyword candidate from a transaction description
 * (strips trailing installment markers like "2/10" or extra whitespace).
 */
export function suggestRuleKeyword(description: string): string {
  return String(description || "")
    .replace(/\b\d{1,2}\s*\/\s*\d{1,2}\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
