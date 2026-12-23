import { FINANCAS_SEED, type FinanceData } from "../legacy/data";

/**
 * Pure monetary & invoice calculation helpers matching the original app.js semantics.
 * Exported here for deterministic unit testing and shared reuse.
 */
export function round(value: unknown): number {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}

export function toCents(value: unknown): number {
  const amount = Number(value || 0);
  return Number.isFinite(amount) ? Math.round((amount + Math.sign(amount) * Number.EPSILON) * 100) : 0;
}

export function fromCents(value: unknown): number {
  return Number(value || 0) / 100;
}

export function sumMoney<T>(items: T[], amountOf: (item: T) => unknown = (item) => item): number {
  return fromCents(items.reduce((sum, item) => sum + toCents(amountOf(item)), 0));
}

export function parseAmount(value: unknown): number {
  let text = String(value ?? "").trim().replace(/\s|R\$/gi, "");
  if (text.includes(",")) text = text.replace(/\./g, "").replace(",", ".");
  const parsed = Number(text);
  return Number.isFinite(parsed) ? round(parsed) : NaN;
}

export function fromISO(value: unknown): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ""));
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day, 12);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

export function validISODate(value: unknown): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return false;
  const str = String(value);
  const date = fromISO(str);
  return Boolean(
    date &&
      date.getFullYear() === Number(str.slice(0, 4)) &&
      date.getMonth() + 1 === Number(str.slice(5, 7)) &&
      date.getDate() === Number(str.slice(8, 10))
  );
}

export function periodOf(date: unknown): string {
  return String(date || "").slice(0, 7);
}

export function diffMonths(from: string, to: string): number {
  const [fromYear, fromMonth] = from.split("-").map(Number);
  const [toYear, toMonth] = to.split("-").map(Number);
  return (toYear - fromYear) * 12 + toMonth - fromMonth;
}

export function addDateMonths(value: string, amount: number, anchorDay: number | null = null): string {
  const date = fromISO(value);
  if (!date) return "";
  const target = new Date(date.getFullYear(), date.getMonth() + amount, 1, 12);
  const day = Math.min(
    anchorDay || date.getDate(),
    new Date(target.getFullYear(), target.getMonth() + 1, 0, 12).getDate()
  );
  target.setDate(day);
  return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, "0")}-${String(target.getDate()).padStart(2, "0")}`;
}

export function cardInvoiceDatesValid(card: { closingDate?: string; dueDate?: string } | null | undefined): boolean {
  if (!validISODate(card?.closingDate) || !validISODate(card?.dueDate) || card!.dueDate! < card!.closingDate!) {
    return false;
  }
  return diffMonths(periodOf(card!.closingDate), periodOf(card!.dueDate)) <= 1;
}

export function cardInvoiceCycle(
  card: { closingDate?: string; dueDate?: string } | null | undefined,
  purchaseDate: string
): { closingDate: string; dueDate: string; projected: boolean } | null {
  if (!validISODate(purchaseDate) || !cardInvoiceDatesValid(card)) return null;
  const closingAnchor = fromISO(card!.closingDate!)!.getDate();
  const dueAnchor = fromISO(card!.dueDate!)!.getDate();
  let cycleOffset = 0;
  const closingAt = (offset: number) => addDateMonths(card!.closingDate!, offset, closingAnchor);
  const dueAt = (offset: number) => addDateMonths(card!.dueDate!, offset, dueAnchor);
  while (purchaseDate > closingAt(cycleOffset) && cycleOffset < 36) cycleOffset += 1;
  while (purchaseDate <= closingAt(cycleOffset - 1) && cycleOffset > -36) cycleOffset -= 1;
  const closingDate = closingAt(cycleOffset);
  if (!closingDate || purchaseDate > closingDate || purchaseDate <= closingAt(cycleOffset - 1)) return null;
  return { closingDate, dueDate: dueAt(cycleOffset), projected: cycleOffset !== 0 };
}

export function hasFinancialDataContent(source: Partial<FinanceData> | null | undefined): boolean {
  if (!source) return false;
  const collections: (keyof FinanceData)[] = [
    "monthlySummary",
    "transactions",
    "investmentHistory",
    "monthlyBudgets",
    "goals",
    "investmentAccounts",
    "bankAccounts",
    "payments",
    "receivables",
    "recurringExpenses",
    "installments",
    "creditLimits"
  ];
  if (collections.some((key) => Array.isArray(source[key]) && (source[key] as unknown[]).length > 0)) {
    return true;
  }
  if ((source.balances || []).some((item: any) => Number(item?.amount || 0) !== 0)) return true;
  return source.overdraft?.limit != null || source.overdraft?.used != null;
}

/** Recursively strip undefined values so Firestore accepts native maps/lists cleanly. */
export function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : stripUndefined(item))) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry === undefined) continue;
      out[key] = stripUndefined(entry);
    }
    return out as T;
  }
  return value;
}

export const FIRESTORE_DOC_MAX_BYTES = 900_000;

export const ALLOWED_FINANCE_KEYS = [
  "ownerId",
  "version",
  "categorySchemaVersion",
  "clientUpdatedAt",
  "resetAt",
  "primaryBankAccountId",
  "theme",
  "interfaceSize",
  "overdraft",
  "categoryBreakdowns",
  "monthlySummary",
  "archivedCategories",
  "transactions",
  "categories",
  "people",
  "monthlyBudgets",
  "goals",
  "investmentAccounts",
  "investmentHistory",
  "banks",
  "bankAccounts",
  "activityLog",
  "payments",
  "receivables",
  "recurringExpenses",
  "installments",
  "balances",
  "creditLimits",
  "createdAt",
  "updatedAt"
] as const;

export interface FirestoreFinancePayload {
  ownerId: string;
  version: number;
  categorySchemaVersion: number;
  clientUpdatedAt: number;
  resetAt: number;
  primaryBankAccountId: string;
  theme: "light" | "dark" | "system";
  interfaceSize: "standard" | "enlarged" | "large";
  overdraft: { limit: number | null; used: number | null };
  categoryBreakdowns: Record<string, unknown>;
  monthlySummary: unknown[];
  archivedCategories: unknown[];
  transactions: unknown[];
  categories: unknown[];
  people: string[];
  monthlyBudgets: unknown[];
  goals: unknown[];
  investmentAccounts: unknown[];
  investmentHistory: unknown[];
  banks: unknown[];
  bankAccounts: unknown[];
  activityLog: unknown[];
  payments: unknown[];
  receivables: unknown[];
  recurringExpenses: unknown[];
  installments: unknown[];
  balances: unknown[];
  creditLimits: unknown[];
}

/**
 * Converts app state into a strictly typed, blueprint-compliant Firestore payload
 * (without server timestamp fields — callers attach createdAt/updatedAt serverTimestamp).
 */
export function buildFirestoreFinancePayload(
  source: FinanceData,
  ownerId: string,
  clientUpdatedAt: number,
  resetAt = 0
): FirestoreFinancePayload {
  const safeTheme = ["light", "dark", "system"].includes(source.theme) ? source.theme : "system";
  const safeSize = ["standard", "enlarged", "large"].includes(source.interfaceSize)
    ? source.interfaceSize
    : "enlarged";
  const overdraftLimit =
    source.overdraft?.limit == null || !Number.isFinite(Number(source.overdraft.limit))
      ? null
      : Number(source.overdraft.limit);
  const overdraftUsed =
    source.overdraft?.used == null || !Number.isFinite(Number(source.overdraft.used))
      ? null
      : Number(source.overdraft.used);

  const payload: FirestoreFinancePayload = {
    ownerId: String(ownerId),
    version: Number(source.version || FINANCAS_SEED.version),
    categorySchemaVersion: Number(source.categorySchemaVersion || FINANCAS_SEED.categorySchemaVersion),
    clientUpdatedAt: Math.max(0, Math.floor(Number(clientUpdatedAt) || Date.now())),
    resetAt: Math.max(0, Math.floor(Number(resetAt) || 0)),
    primaryBankAccountId: String(source.primaryBankAccountId || "").slice(0, 128),
    theme: safeTheme,
    interfaceSize: safeSize,
    overdraft: { limit: overdraftLimit, used: overdraftUsed },
    categoryBreakdowns: stripUndefined(
      source.categoryBreakdowns && typeof source.categoryBreakdowns === "object" && !Array.isArray(source.categoryBreakdowns)
        ? source.categoryBreakdowns
        : {}
    ),
    monthlySummary: stripUndefined(Array.isArray(source.monthlySummary) ? source.monthlySummary.slice(0, 600) : []),
    archivedCategories: stripUndefined(Array.isArray(source.archivedCategories) ? source.archivedCategories.slice(0, 200) : []),
    transactions: stripUndefined(Array.isArray(source.transactions) ? source.transactions.slice(0, 5000) : []),
    categories: stripUndefined(Array.isArray(source.categories) ? source.categories.slice(0, 250) : FINANCAS_SEED.categories),
    people: stripUndefined(
      Array.isArray(source.people)
        ? source.people.map((person) => String(person).slice(0, 200)).slice(0, 300)
        : []
    ),
    monthlyBudgets: stripUndefined(Array.isArray(source.monthlyBudgets) ? source.monthlyBudgets.slice(0, 1000) : []),
    goals: stripUndefined(Array.isArray(source.goals) ? source.goals.slice(0, 200) : []),
    investmentAccounts: stripUndefined(Array.isArray(source.investmentAccounts) ? source.investmentAccounts.slice(0, 300) : []),
    investmentHistory: stripUndefined(Array.isArray(source.investmentHistory) ? source.investmentHistory.slice(0, 2000) : []),
    banks: stripUndefined(Array.isArray(source.banks) ? source.banks.slice(0, 150) : FINANCAS_SEED.banks),
    bankAccounts: stripUndefined(Array.isArray(source.bankAccounts) ? source.bankAccounts.slice(0, 150) : []),
    activityLog: stripUndefined(Array.isArray(source.activityLog) ? source.activityLog.slice(0, 50) : []),
    payments: stripUndefined(Array.isArray(source.payments) ? source.payments.slice(0, 1000) : []),
    receivables: stripUndefined(Array.isArray(source.receivables) ? source.receivables.slice(0, 1000) : []),
    recurringExpenses: stripUndefined(Array.isArray(source.recurringExpenses) ? source.recurringExpenses.slice(0, 500) : []),
    installments: stripUndefined(Array.isArray(source.installments) ? source.installments.slice(0, 500) : []),
    balances: stripUndefined(Array.isArray(source.balances) ? source.balances.slice(0, 100) : []),
    creditLimits: stripUndefined(Array.isArray(source.creditLimits) ? source.creditLimits.slice(0, 100) : [])
  };

  return payload;
}

export function estimateUtf8Bytes(value: unknown): number {
  const json = JSON.stringify(value);
  return new TextEncoder().encode(json).length;
}

export function extractRemoteTimestampMs(remote: Record<string, unknown> | null | undefined): number {
  if (!remote) return 0;
  const clientMs = Number(remote.clientUpdatedAt || 0);
  let serverMs = 0;
  const rawUpdatedAt = remote.updatedAt as { toMillis?: () => number; seconds?: number } | number | string | null | undefined;
  if (rawUpdatedAt && typeof rawUpdatedAt === "object" && typeof rawUpdatedAt.toMillis === "function") {
    serverMs = Number(rawUpdatedAt.toMillis() || 0);
  } else if (rawUpdatedAt && typeof rawUpdatedAt === "object" && typeof rawUpdatedAt.seconds === "number") {
    serverMs = rawUpdatedAt.seconds * 1000;
  } else if (typeof rawUpdatedAt === "number") {
    serverMs = rawUpdatedAt;
  } else if (typeof rawUpdatedAt === "string") {
    const parsed = Date.parse(rawUpdatedAt);
    serverMs = Number.isFinite(parsed) ? parsed : 0;
  }
  return Math.max(Number.isFinite(clientMs) ? clientMs : 0, Number.isFinite(serverMs) ? serverMs : 0);
}

export type SyncResolution =
  | { action: "apply-remote"; reason: string; remoteStamp: number }
  | { action: "push-local"; reason: string; localStamp: number }
  | { action: "onboarding"; reason: string }
  | { action: "noop"; reason: string };

/**
 * Deterministic Last-Write-Wins conflict resolution between local cache and Firestore document.
 * Prevents stale devices from overwriting newer changes and honors explicit resets (APAGAR).
 */
export function resolveSyncConflict(params: {
  localExists: boolean;
  localHasData: boolean;
  localUpdatedAt: number;
  remoteExists: boolean;
  remoteHasData: boolean;
  remoteClientUpdatedAt: number;
  remoteResetAt?: number;
}): SyncResolution {
  const {
    localExists,
    localHasData,
    localUpdatedAt,
    remoteExists,
    remoteHasData,
    remoteClientUpdatedAt,
    remoteResetAt = 0
  } = params;

  if (!remoteExists) {
    if (localExists && localHasData) {
      return { action: "push-local", reason: "local-has-data-remote-empty", localStamp: localUpdatedAt };
    }
    return { action: "onboarding", reason: "first-login-empty-cloud" };
  }

  // An explicit reset (Danger Zone APAGAR) with a newer timestamp must clear stale local caches.
  if (remoteResetAt > 0 && remoteResetAt > localUpdatedAt) {
    return { action: "apply-remote", reason: "remote-reset-newer", remoteStamp: remoteClientUpdatedAt };
  }

  if (remoteClientUpdatedAt > localUpdatedAt) {
    return { action: "apply-remote", reason: "remote-newer", remoteStamp: remoteClientUpdatedAt };
  }

  if (localExists && localUpdatedAt > remoteClientUpdatedAt) {
    if (localHasData || !remoteHasData) {
      return { action: "push-local", reason: "local-newer", localStamp: localUpdatedAt };
    }
    // If local is empty without a reset tombstone newer than remote, favor non-empty cloud data.
    return { action: "apply-remote", reason: "protect-cloud-data", remoteStamp: remoteClientUpdatedAt };
  }

  if (!remoteHasData && !localHasData) {
    return { action: "onboarding", reason: "both-empty" };
  }

  return { action: "noop", reason: "in-sync" };
}

export function extractFinanceDataFromRemote(remote: Record<string, unknown>): FinanceData {
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(FINANCAS_SEED)) {
    if (Object.prototype.hasOwnProperty.call(remote, key)) {
      copy[key] = remote[key];
    } else {
      copy[key] = JSON.parse(JSON.stringify((FINANCAS_SEED as unknown as Record<string, unknown>)[key]));
    }
  }
  return JSON.parse(JSON.stringify(copy)) as FinanceData;
}
