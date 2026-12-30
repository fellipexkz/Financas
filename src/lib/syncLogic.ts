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

export interface ExpenseSplitDebtorInput {
  person: string;
  amountCents: number;
  invalidAmount?: boolean;
}

export interface ExpenseSplitNormalizedDebtor {
  person: string;
  amountCents: number;
}

export interface ExpenseSplitValidationResult {
  valid: boolean;
  totalCents: number;
  personalCents: number;
  debtorsTotalCents: number;
  assignedCents: number;
  diffCents: number;
  error: string;
  normalizedDebtors: ExpenseSplitNormalizedDebtor[];
}

/** Splits an integer-cent total evenly across `count` slots, distributing leftover cents to the first slots. */
export function splitEvenlyCents(totalCents: number, count: number): number[] {
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  if (safeCount === 0) return [];
  const safeTotal = Math.round(Number(totalCents));
  if (!Number.isFinite(safeTotal) || safeTotal <= 0) return Array(safeCount).fill(0);
  const base = Math.floor(safeTotal / safeCount);
  const remainder = safeTotal - base * safeCount;
  return Array.from({ length: safeCount }, (_, index) => base + (index < remainder ? 1 : 0));
}

/** Strictly validates a shared expense split using integer cents (exact match required). */
export function validateExpenseSplit(params: {
  totalCents: number;
  personalCents: number;
  personalInvalid?: boolean;
  debtors: ExpenseSplitDebtorInput[];
}): ExpenseSplitValidationResult {
  const rawTotal = Number(params.totalCents);
  const totalCents = Number.isFinite(rawTotal) && Number.isInteger(rawTotal) ? rawTotal : 0;
  const rawPersonal = Number(params.personalCents);
  const personalCents =
    !params.personalInvalid && Number.isFinite(rawPersonal) && Number.isInteger(rawPersonal)
      ? rawPersonal
      : 0;
  const debtors = Array.isArray(params.debtors) ? params.debtors : [];

  let debtorsTotalCents = 0;
  const normalizedDebtors: ExpenseSplitNormalizedDebtor[] = [];
  const seenNames = new Set<string>();
  let firstError = "";

  for (const row of debtors) {
    const person = String(row?.person || "").trim();
    const rawAmount = Number(row?.amountCents);
    const amountValid = !row?.invalidAmount && Number.isFinite(rawAmount) && Number.isInteger(rawAmount) && rawAmount > 0;
    const safeAmount = !row?.invalidAmount && Number.isFinite(rawAmount) && Number.isInteger(rawAmount) && rawAmount > 0
      ? rawAmount
      : 0;
    debtorsTotalCents += safeAmount;
    normalizedDebtors.push({ person, amountCents: safeAmount });

    if (!firstError) {
      if (!person) {
        firstError = "Informe o nome de todos os devedores.";
      } else {
        const key = person.toLocaleLowerCase("pt-BR");
        if (seenNames.has(key)) {
          firstError = `O devedor “${person}” foi adicionado mais de uma vez.`;
        } else {
          seenNames.add(key);
        }
      }
      if (!firstError && !amountValid) {
        firstError = `Informe um valor maior que zero para ${person}.`;
      }
    } else if (person) {
      seenNames.add(person.toLocaleLowerCase("pt-BR"));
    }
  }

  const assignedCents = personalCents + debtorsTotalCents;
  const diffCents = totalCents - assignedCents;

  let error = "";
  if (!Number.isFinite(rawTotal) || !Number.isInteger(rawTotal) || totalCents <= 0) {
    error = "Informe um valor total maior que zero.";
  } else if (params.personalInvalid || !Number.isFinite(rawPersonal) || !Number.isInteger(rawPersonal) || rawPersonal < 0) {
    error = "Sua parte deve ser um valor válido maior ou igual a zero.";
  } else if (debtors.length === 0) {
    error = "Adicione pelo menos um devedor.";
  } else if (firstError) {
    error = firstError;
  } else if (diffCents > 0) {
    error = "A soma ainda não bate com o valor total.";
  } else if (diffCents < 0) {
    error = "A soma ultrapassa o valor total da despesa.";
  }

  return {
    valid: !error,
    totalCents,
    personalCents,
    debtorsTotalCents,
    assignedCents,
    diffCents,
    error,
    normalizedDebtors
  };
}

/** Collects deduplicated linked receivable IDs across both legacy single-ID and multi-ID transactions. */
export function linkedReceivableIdsOf(
  item: { linkedReceivableId?: string; linkedReceivableIds?: string[] } | null | undefined
): string[] {
  if (!item) return [];
  const ids: string[] = [];
  const push = (value: unknown) => {
    const clean = String(value || "").trim();
    if (clean && !ids.includes(clean)) ids.push(clean);
  };
  if (Array.isArray(item.linkedReceivableIds)) {
    item.linkedReceivableIds.forEach(push);
  }
  push(item.linkedReceivableId);
  return ids;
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

export type SyncStatusKind = "syncing" | "synced" | "offline" | "error" | "local" | "conflict";

export type InitialSyncDecision =
  | { action: "apply-remote"; reason: string; remoteStamp: number }
  | { action: "push-local"; reason: string; localStamp: number }
  | { action: "conflict"; reason: string; remoteStamp: number; localStamp: number }
  | { action: "onboarding"; reason: string }
  | { action: "noop"; reason: string };

/**
 * Classifies cloud vs local reconciliation with dirty-state awareness.
 * Auto-updates when there are no pending local edits; raises a real conflict only
 * when BOTH the device has unsynced local changes AND the cloud document diverged.
 */
export function detectSyncConflict(params: {
  localExists: boolean;
  localHasData: boolean;
  localDirty: boolean;
  localUpdatedAt: number;
  lastSyncedRemoteStamp: number;
  lastSavedClientUpdatedAt?: number;
  remoteExists: boolean;
  remoteHasData: boolean;
  remoteStamp: number;
  remoteClientUpdatedAt?: number;
  remoteResetAt?: number;
}): InitialSyncDecision {
  const {
    localExists,
    localHasData,
    localDirty,
    localUpdatedAt,
    lastSyncedRemoteStamp,
    lastSavedClientUpdatedAt = 0,
    remoteExists,
    remoteHasData,
    remoteStamp,
    remoteClientUpdatedAt = 0,
    remoteResetAt = 0
  } = params;

  if (!remoteExists) {
    if (localExists && localHasData) {
      return { action: "push-local", reason: "local-has-data-remote-empty", localStamp: localUpdatedAt };
    }
    return { action: "onboarding", reason: "first-login-empty-cloud" };
  }

  // If the remote snapshot matches the exact clientUpdatedAt we just wrote, it is our own
  // confirmed server echo (possibly with a slightly later serverTimestamp). Never conflict with ourselves.
  const isOwnWriteEcho =
    lastSavedClientUpdatedAt > 0 &&
    remoteClientUpdatedAt > 0 &&
    remoteClientUpdatedAt === lastSavedClientUpdatedAt;

  if (isOwnWriteEcho && !localDirty) {
    return { action: "noop", reason: "own-write-echo" };
  }

  // Case 1: No unsynced local edits -> server wins automatically whenever newer, changed since
  // last sync (even if device clocks are skewed), or local cache is empty.
  if (!localDirty) {
    if (remoteResetAt > 0 && (remoteResetAt > lastSyncedRemoteStamp || remoteResetAt > localUpdatedAt)) {
      return { action: "apply-remote", reason: "remote-reset-newer", remoteStamp };
    }
    if (!localHasData && remoteHasData) {
      return { action: "apply-remote", reason: "hydrate-empty-local", remoteStamp };
    }
    if (remoteStamp > localUpdatedAt) {
      return { action: "apply-remote", reason: "remote-newer-clean-local", remoteStamp };
    }
    if (lastSyncedRemoteStamp > 0 && remoteStamp > 0 && remoteStamp !== lastSyncedRemoteStamp) {
      return { action: "apply-remote", reason: "remote-changed-since-last-sync", remoteStamp };
    }
    if (lastSyncedRemoteStamp === 0 && remoteStamp > 0 && remoteHasData) {
      return { action: "apply-remote", reason: "initial-cloud-hydration", remoteStamp };
    }
    if (!remoteHasData && !localHasData) {
      return { action: "onboarding", reason: "both-empty" };
    }
    return { action: "noop", reason: "in-sync" };
  }

  // Case 2: Local device has unsynced edits.
  if (isOwnWriteEcho) {
    return { action: "push-local", reason: "own-write-echo-follow-up", localStamp: localUpdatedAt };
  }

  if (!remoteHasData && localHasData) {
    return { action: "push-local", reason: "local-dirty-remote-empty", localStamp: localUpdatedAt };
  }

  if (localHasData && remoteHasData) {
    const cloudChangedSinceLastSync =
      lastSyncedRemoteStamp > 0
        ? remoteStamp > lastSyncedRemoteStamp
        : remoteStamp > 0 && remoteStamp !== localUpdatedAt;

    if (cloudChangedSinceLastSync) {
      return { action: "conflict", reason: "both-sides-changed", remoteStamp, localStamp: localUpdatedAt };
    }
    return { action: "push-local", reason: "only-local-changed", localStamp: localUpdatedAt };
  }

  if (remoteResetAt > 0 && remoteResetAt > localUpdatedAt) {
    return { action: "apply-remote", reason: "remote-reset-newer", remoteStamp };
  }

  return { action: "push-local", reason: "local-dirty-push", localStamp: localUpdatedAt };
}

export interface ConflictRecentItem {
  title: string;
  subtitle: string;
  valueLabel: string;
}

export interface SyncSnapshotSummary {
  updatedAtMs: number;
  netWorthCents: number;
  transactionCount: number;
  recentItems: ConflictRecentItem[];
}

export interface SyncConflictInfo {
  local: SyncSnapshotSummary;
  remote: SyncSnapshotSummary;
  detectedAtMs: number;
}

const BRL_FORMATTER = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

function computeNetWorthCents(source: Partial<FinanceData> | null | undefined): number {
  if (!source) return 0;
  const bankTotal = (Array.isArray(source.bankAccounts) ? source.bankAccounts : []).reduce(
    (sum, item: any) => sum + toCents(item?.amount || 0),
    0
  );
  const balanceTotal = (Array.isArray(source.balances) ? source.balances : []).reduce(
    (sum, item: any) => sum + toCents(item?.amount || 0),
    0
  );
  const unlinkedInvestments = (Array.isArray(source.investmentAccounts) ? source.investmentAccounts : []).reduce(
    (sum, item: any) => {
      if (item?.linkedBalanceId) return sum;
      const cents =
        item?.currentValueCents != null
          ? Number(item.currentValueCents)
          : toCents(item?.currentValue ?? item?.amount ?? 0);
      return sum + (Number.isFinite(cents) ? cents : 0);
    },
    0
  );
  return bankTotal + balanceTotal + unlinkedInvestments;
}

/** Extracts a concise side-by-side summary for the conflict resolution modal. */
export function computeSnapshotSummary(
  source: Partial<FinanceData> | null | undefined,
  updatedAtMs: number
): SyncSnapshotSummary {
  const transactions = Array.isArray(source?.transactions) ? (source!.transactions as any[]) : [];
  const activity = Array.isArray(source?.activityLog) ? (source!.activityLog as any[]) : [];
  const recentItems: ConflictRecentItem[] = [];

  if (activity.length > 0) {
    for (const entry of activity.slice(0, 3)) {
      const title = String(entry?.name || entry?.entity || "Alteração").trim();
      const action = String(entry?.action || "Atualizado").trim();
      const detail = String(entry?.detail || "").trim();
      recentItems.push({
        title,
        subtitle: detail ? `${action} · ${detail}` : action,
        valueLabel: entry?.at
          ? new Intl.DateTimeFormat("pt-BR", {
              day: "2-digit",
              month: "2-digit",
              hour: "2-digit",
              minute: "2-digit"
            }).format(new Date(entry.at))
          : ""
      });
    }
  } else {
    const sorted = [...transactions]
      .sort((a, b) => String(b?.date || "").localeCompare(String(a?.date || "")))
      .slice(0, 3);
    for (const txn of sorted) {
      const amountCents = toCents(txn?.amount || 0);
      recentItems.push({
        title: String(txn?.description || "Lançamento").trim(),
        subtitle: String(txn?.date || "").split("-").reverse().join("/") || "Sem data",
        valueLabel: `${txn?.type === "income" ? "+" : "−"}${BRL_FORMATTER.format(fromCents(amountCents))}`
      });
    }
  }

  return {
    updatedAtMs: Math.max(0, Number(updatedAtMs) || 0),
    netWorthCents: computeNetWorthCents(source),
    transactionCount: transactions.length,
    recentItems
  };
}

export const INVESTMENT_DONUT_PALETTE = [
  "#287b70",
  "#4f86c6",
  "#e28a72",
  "#8e7cc3",
  "#d4a24c",
  "#5aa99f",
  "#c96d78",
  "#6e94b8"
] as const;

export interface InvestmentDistributionSlice {
  key: string;
  label: string;
  valueCents: number;
  count: number;
  percent: number;
  color: string;
}

export interface InvestmentDistributionResult {
  mode: "institution" | "category";
  totalCents: number;
  slices: InvestmentDistributionSlice[];
}

/** Groups positive investment balances by institution or asset category using exact integer cents. */
export function computeInvestmentDistribution(
  assets: Array<{
    institutionId?: string;
    institution?: string;
    type?: string;
    currentValue?: number;
    currentValueCents?: number;
    amount?: number;
    linkedBalanceId?: string;
  }>,
  mode: "institution" | "category",
  resolveLabel: (asset: any) => string,
  resolveValueCents: (asset: any) => number
): InvestmentDistributionResult {
  const buckets = new Map<string, { label: string; valueCents: number; count: number }>();
  let totalCents = 0;

  for (const asset of Array.isArray(assets) ? assets : []) {
    const rawCents = Math.round(Number(resolveValueCents(asset) || 0));
    if (!Number.isFinite(rawCents) || rawCents <= 0) continue;
    const label = String(resolveLabel(asset) || "").trim() || (mode === "institution" ? "Sem instituição" : "Outro");
    const key = label.toLocaleLowerCase("pt-BR");
    const current = buckets.get(key) || { label, valueCents: 0, count: 0 };
    current.valueCents += rawCents;
    current.count += 1;
    buckets.set(key, current);
    totalCents += rawCents;
  }

  const slices = [...buckets.entries()]
    .sort((a, b) => b[1].valueCents - a[1].valueCents || a[1].label.localeCompare(b[1].label, "pt-BR"))
    .map(([key, entry], index) => ({
      key,
      label: entry.label,
      valueCents: entry.valueCents,
      count: entry.count,
      percent: totalCents > 0 ? (entry.valueCents / totalCents) * 100 : 0,
      color: INVESTMENT_DONUT_PALETTE[index % INVESTMENT_DONUT_PALETTE.length]
    }));

  return { mode, totalCents, slices };
}

