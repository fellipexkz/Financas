export type CardFunction = "credit" | "debit" | "both";
export type PaymentMethod = "credit" | "pix" | "debit" | "cash";
export type TransactionEntryType = "expense" | "income";

export const CARD_FUNCTION_OPTIONS: ReadonlyArray<{ value: CardFunction; label: string }> = [
  { value: "credit", label: "Crédito" },
  { value: "debit", label: "Débito" },
  { value: "both", label: "Crédito e débito" }
];

export interface CardFunctionLike {
  cardFunction?: string | null;
}

export function normalizeCardFunction(card?: CardFunctionLike | string | null): CardFunction {
  const raw = typeof card === "string" ? card : card?.cardFunction;
  if (raw === "debit" || raw === "both" || raw === "credit") return raw;
  return "credit";
}

export function cardSupportsCredit(card?: CardFunctionLike | null): boolean {
  const fn = normalizeCardFunction(card);
  return fn === "credit" || fn === "both";
}

export function cardSupportsDebit(card?: CardFunctionLike | null): boolean {
  const fn = normalizeCardFunction(card);
  return fn === "debit" || fn === "both";
}

export function cardFunctionLabel(card?: CardFunctionLike | string | null): string {
  const fn = normalizeCardFunction(card);
  if (fn === "debit") return "Débito";
  if (fn === "both") return "Crédito e débito";
  return "Crédito";
}

export function allowedPaymentMethodsForType(type: TransactionEntryType): PaymentMethod[] {
  return type === "income" ? ["pix", "cash"] : ["credit", "pix", "debit", "cash"];
}

export function paymentMethodLabel(method: PaymentMethod): string {
  switch (method) {
    case "credit":
      return "Cartão de crédito";
    case "pix":
      return "Pix";
    case "debit":
      return "Cartão de débito";
    case "cash":
      return "Dinheiro";
  }
}

export function paymentMethodTransactionKind(method: PaymentMethod): "credit" | "pix" | "debit" | "cash" {
  return method;
}

export interface TransactionPaymentShape {
  type?: string;
  transactionKind?: string;
  paymentMethod?: string;
  cardId?: string;
  bankAccountId?: string;
  bankId?: string;
  account?: string;
}

/**
 * Infers the primary chip payment method for a new or existing (including legacy) transaction.
 */
export function inferTransactionPaymentMethod(
  item: TransactionPaymentShape | null | undefined,
  options?: { hasCreditCards?: boolean; hasDebitCards?: boolean; hasBanks?: boolean }
): PaymentMethod {
  const isIncome = item?.type === "income";
  const allowed = allowedPaymentMethodsForType(isIncome ? "income" : "expense");
  const explicit = item?.paymentMethod as PaymentMethod | undefined;
  if (explicit && allowed.includes(explicit)) return explicit;

  const accountLower = String(item?.account || "").trim().toLocaleLowerCase("pt-BR");
  const kind = String(item?.transactionKind || "").trim().toLocaleLowerCase("pt-BR");

  if (kind === "cash" || accountLower === "dinheiro" || accountLower === "carteira") {
    return "cash";
  }

  if (isIncome) {
    if (!item?.bankAccountId && !item?.bankId && (!item?.account || accountLower === "sem conta")) {
      return options?.hasBanks === false ? "cash" : "pix";
    }
    return "pix";
  }

  if (kind === "debit") return "debit";
  if (kind === "pix") return "pix";
  if (item?.cardId || kind === "credit") return "credit";
  if (item?.bankAccountId || item?.bankId) return "pix";

  if (options?.hasCreditCards) return "credit";
  if (options?.hasBanks !== false) return "pix";
  if (options?.hasDebitCards) return "debit";
  return "cash";
}

export function formatBankChipLabel(bankName: string, accountName?: string, accountCountInBank = 1): string {
  const cleanBank = String(bankName || "").trim() || "Banco";
  const cleanAccount = String(accountName || "").trim();
  if (accountCountInBank > 1 && cleanAccount) {
    return `${cleanBank} · ${cleanAccount}`;
  }
  return cleanBank;
}

export interface BankAccountLike {
  id: string;
  bankId: string;
  name?: string;
  type?: string | null;
  isPrimary?: boolean;
}

/**
 * Returns true if the account type supports checking/payment (Pix) operations.
 * Legacy accounts without a stored type default to checking (eligible).
 */
export function isPixEligibleAccountType(type?: string | null): boolean {
  const normalized = String(type || "").trim().toLowerCase();
  if (!normalized) return true;
  return normalized === "checking" || normalized === "payment";
}

/**
 * Filters bank accounts to only checking/payment accounts eligible for Pix.
 * Institutions that only have credit cards or investments are automatically excluded.
 * Optionally preserves a specific account ID when editing a legacy transaction.
 */
export function filterPixEligibleAccounts<T extends BankAccountLike>(
  accounts: ReadonlyArray<T>,
  includeAccountId?: string | null
): T[] {
  return accounts.filter((account) => {
    if (isPixEligibleAccountType(account.type)) return true;
    return Boolean(includeAccountId && account.id === includeAccountId);
  });
}
