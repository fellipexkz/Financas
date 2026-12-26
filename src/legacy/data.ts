/* Estrutura inicial do app. Dados financeiros começam vazios e ficam sincronizados com a nuvem e cache local. */
export interface FinanceCategory {
  id: string;
  name: string;
  group: string;
  color?: string;
  parentId?: string;
  kind?: "expense" | "income";
  custom?: boolean;
}

export interface FinanceBank {
  id: string;
  name: string;
}

export interface FinanceOverdraft {
  limit: number | null;
  used: number | null;
}

export interface FinanceData {
  version: number;
  categorySchemaVersion: number;
  monthlySummary: any[];
  categoryBreakdowns: Record<string, any>;
  archivedCategories: any[];
  transactions: any[];
  categories: FinanceCategory[];
  people: string[];
  monthlyBudgets: any[];
  goals: any[];
  investmentAccounts: any[];
  investmentHistory: any[];
  banks: FinanceBank[];
  bankAccounts: any[];
  primaryBankAccountId: string;
  theme: "light" | "dark" | "system";
  interfaceSize: "standard" | "enlarged" | "large";
  activityLog: any[];
  overdraft: FinanceOverdraft;
  payments: any[];
  receivables: any[];
  recurringExpenses: any[];
  installments: any[];
  balances: any[];
  creditLimits: any[];
  _storageUpdatedAt?: number;
  exportedAt?: string;
}

export const FINANCAS_SEED: FinanceData = {
  version: 2,
  categorySchemaVersion: 3,
  monthlySummary: [],
  categoryBreakdowns: {},
  archivedCategories: [],
  transactions: [],
  categories: [
    { id: "food", name: "Alimentação", group: "essential", color: "#69a891" },
    { id: "housing", name: "Moradia", group: "essential", color: "#7ca28f" },
    { id: "transport", name: "Transporte", group: "essential", color: "#6eaaa8" },
    { id: "health", name: "Saúde", group: "essential", color: "#8da99b" },
    { id: "education", name: "Educação", group: "essential", color: "#91a4bb" },
    { id: "shopping", name: "Compras", group: "lifestyle", color: "#e5a184" },
    { id: "subscriptions", name: "Assinaturas", group: "lifestyle", color: "#d996b0" },
    { id: "leisure", name: "Lazer", group: "lifestyle", color: "#d2a25c" },
    { id: "services", name: "Serviços", group: "essential", color: "#6b9c94" },
    { id: "other", name: "Outros", group: "other", color: "#9aa6a2" },
    { id: "uncategorized", name: "Sem categoria", group: "uncategorized", color: "#a7b0ac" }
  ],
  people: [],
  monthlyBudgets: [],
  goals: [],
  investmentAccounts: [],
  investmentHistory: [],
  banks: [
    { id: "bank-sicoob", name: "Sicoob" },
    { id: "bank-mercado-pago", name: "Mercado Pago" },
    { id: "bank-itau", name: "Itaú" },
    { id: "bank-nubank", name: "Nubank" },
    { id: "bank-picpay", name: "PicPay" },
    { id: "bank-pierre", name: "Pierre" },
    { id: "bank-99", name: "99" }
  ],
  bankAccounts: [],
  primaryBankAccountId: "",
  theme: "system",
  interfaceSize: "enlarged",
  activityLog: [],
  overdraft: { limit: null, used: null },
  payments: [],
  receivables: [],
  recurringExpenses: [],
  installments: [],
  balances: [],
  creditLimits: []
};
