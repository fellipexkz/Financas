import type { FinanceCategory } from "../legacy/data";

export type CategoryKind = "expense" | "income";
export type ExpenseCategoryGroup = "essential" | "lifestyle" | "other";

export interface DefaultIncomeCategory {
  id: "salary" | "other";
  name: string;
  color: string;
}

export const DEFAULT_INCOME_CATEGORIES: ReadonlyArray<DefaultIncomeCategory> = [
  { id: "salary", name: "Salário", color: "#2c8a7a" },
  { id: "other", name: "Outra receita", color: "#7f948e" }
];

export const EXPENSE_GROUP_OPTIONS: ReadonlyArray<{ value: ExpenseCategoryGroup; label: string }> = [
  { value: "essential", label: "Essencial" },
  { value: "lifestyle", label: "Estilo de vida" },
  { value: "other", label: "Outros" }
];

export const CATEGORY_COLOR_OPTIONS: ReadonlyArray<string> = [
  "#2c8a7a",
  "#69a891",
  "#5d8fc4",
  "#8e7cc3",
  "#d996b0",
  "#e5a184",
  "#d2a25c",
  "#b86e66",
  "#6b9c94",
  "#8c9994"
];

export const MAX_CATEGORY_NAME_LENGTH = 40;

function normalizeNameKey(value: string): string {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLocaleLowerCase("pt-BR");
}

export function normalizeCategoryKind(category?: { kind?: string | null } | null): CategoryKind {
  return category?.kind === "income" ? "income" : "expense";
}

export function isCustomCategory(
  category: FinanceCategory | null | undefined,
  defaultExpenseIds: ReadonlySet<string>
): boolean {
  if (!category) return false;
  if (category.custom === true) return true;
  if (normalizeCategoryKind(category) === "income") return true;
  if (category.parentId) return true;
  return !defaultExpenseIds.has(category.id);
}

export function filterCategoriesByKind(
  categories: ReadonlyArray<FinanceCategory> | null | undefined,
  kind: CategoryKind
): FinanceCategory[] {
  if (!Array.isArray(categories)) return [];
  return categories.filter((item) => normalizeCategoryKind(item) === kind);
}

export function categoryGroupLabel(group?: string | null): string {
  if (group === "essential") return "Essencial";
  if (group === "lifestyle") return "Estilo de vida";
  if (group === "income") return "Receita";
  return "Outros";
}

export function defaultCategoryColor(kind: CategoryKind): string {
  return kind === "income" ? "#2c8a7a" : "#69a891";
}

export interface CategoryValidationResult {
  valid: boolean;
  name: string;
  error: string;
}

export function validateCustomCategoryName(
  rawName: string,
  kind: CategoryKind,
  categories: ReadonlyArray<FinanceCategory> | null | undefined,
  options?: { editingId?: string | null }
): CategoryValidationResult {
  const name = String(rawName || "").trim().replace(/\s+/g, " ");
  if (!name) {
    return { valid: false, name: "", error: "Informe um nome para a categoria." };
  }
  if (name.length > MAX_CATEGORY_NAME_LENGTH) {
    return {
      valid: false,
      name,
      error: `Use no máximo ${MAX_CATEGORY_NAME_LENGTH} caracteres no nome da categoria.`
    };
  }
  const key = normalizeNameKey(name);
  const editingId = options?.editingId || "";

  if (kind === "income") {
    const collidesDefault = DEFAULT_INCOME_CATEGORIES.some(
      (def) => normalizeNameKey(def.name) === key
    );
    if (collidesDefault) {
      return {
        valid: false,
        name,
        error: "Esse nome já faz parte das categorias padrão de receita."
      };
    }
  }

  const list = filterCategoriesByKind(categories, kind);
  const duplicate = list.some(
    (item) => item.id !== editingId && normalizeNameKey(item.name) === key
  );
  if (duplicate) {
    return {
      valid: false,
      name,
      error: kind === "income"
        ? "Já existe uma categoria de receita com esse nome."
        : "Já existe uma categoria de despesa com esse nome."
    };
  }

  return { valid: true, name, error: "" };
}

export function incomeCategoryOptions(
  categories: ReadonlyArray<FinanceCategory> | null | undefined
): Array<{ value: string; label: string; color?: string; custom: boolean }> {
  const customIncome = filterCategoriesByKind(categories, "income").map((item) => ({
    value: item.id,
    label: item.name,
    color: item.color || defaultCategoryColor("income"),
    custom: true
  }));
  return [
    { value: "salary", label: "Salário", color: "#2c8a7a", custom: false },
    ...customIncome,
    { value: "other", label: "Outra receita", color: "#7f948e", custom: false }
  ];
}

export function incomeCategoryLabel(
  incomeKind: string | null | undefined,
  categories: ReadonlyArray<FinanceCategory> | null | undefined
): string {
  const raw = String(incomeKind || "").trim();
  if (!raw || raw === "other") return "Outra receita";
  if (raw === "salary") return "Salário";
  const match = filterCategoriesByKind(categories, "income").find((item) => item.id === raw);
  return match ? match.name : "Outra receita";
}
