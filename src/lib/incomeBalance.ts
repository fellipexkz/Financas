import { fromCents, toCents } from "./syncLogic";

export type IncomeBalanceTargetKind = "bankAccount" | "balance";

export interface IncomeBankAccountLike {
  id: string;
  bankId?: string;
  name?: string;
  amount?: number;
}

export interface IncomeManualBalanceLike {
  id: string;
  name: string;
  amount?: number;
}

export interface IncomeBalanceMeta {
  balanceAppliedKind: IncomeBalanceTargetKind;
  balanceAppliedTargetId: string;
  balanceAppliedAmountCents: number;
  balanceAppliedLabel: string;
}

export interface IncomeTransactionShape {
  type?: string;
  status?: string;
  paymentMethod?: string;
  transactionKind?: string;
  amount?: number;
  bankId?: string;
  bankAccountId?: string;
  account?: string;
  balanceAppliedKind?: IncomeBalanceTargetKind;
  balanceAppliedTargetId?: string;
  balanceAppliedAmountCents?: number;
  balanceAppliedLabel?: string;
}

export interface ResolvedIncomeTarget {
  kind: IncomeBalanceTargetKind;
  id: string;
  label: string;
  createWallet?: boolean;
}

export interface IncomeBalanceMutationResult {
  applied: boolean;
  deltaCents: number;
  target: ResolvedIncomeTarget | null;
  meta: IncomeBalanceMeta | null;
}

export function isEligibleReceivedIncome(item: IncomeTransactionShape | null | undefined): boolean {
  if (!item || item.type !== "income") return false;
  const status = String(item.status || "received").trim().toLowerCase();
  if (status !== "received") return false;
  const method = String(item.paymentMethod || item.transactionKind || "").trim().toLowerCase();
  if (method !== "pix" && method !== "cash") return false;
  return toCents(item.amount || 0) > 0;
}

export function hasTrackedIncomeBalance(item: IncomeTransactionShape | null | undefined): boolean {
  return Boolean(
    item
    && (item.balanceAppliedKind === "bankAccount" || item.balanceAppliedKind === "balance")
    && String(item.balanceAppliedTargetId || "").trim()
    && Number(item.balanceAppliedAmountCents || 0) > 0
  );
}

/**
 * Resolves which account or wallet balance should receive/revert a Pix or cash income.
 */
export function resolveIncomeBalanceTarget(
  item: IncomeTransactionShape | null | undefined,
  context: {
    bankAccounts: ReadonlyArray<IncomeBankAccountLike>;
    balances: ReadonlyArray<IncomeManualBalanceLike>;
    primaryBankAccountId?: string;
    bankName?: (bankId: string, fallback?: string) => string;
  }
): ResolvedIncomeTarget | null {
  if (!item || item.type !== "income") return null;
  const method = String(item.paymentMethod || item.transactionKind || "").trim().toLowerCase();
  const resolveBankName = context.bankName || ((bankId: string, fallback?: string) => fallback || bankId || "Banco");

  if (method === "pix") {
    const accounts = context.bankAccounts || [];
    if (item.bankAccountId) {
      const exact = accounts.find((acc) => acc.id === item.bankAccountId);
      if (exact) {
        const sameBankCount = accounts.filter((acc) => acc.bankId && acc.bankId === exact.bankId).length;
        const bName = resolveBankName(exact.bankId || "", item.account || "Banco");
        const label = sameBankCount > 1 && exact.name ? `${bName} · ${exact.name}` : bName;
        return { kind: "bankAccount", id: exact.id, label };
      }
    }
    if (item.bankId) {
      const matching = accounts.filter((acc) => acc.bankId === item.bankId);
      if (matching.length === 1) {
        const exact = matching[0];
        const bName = resolveBankName(exact.bankId || "", item.account || "Banco");
        return { kind: "bankAccount", id: exact.id, label: bName };
      }
      if (matching.length > 1 && context.primaryBankAccountId) {
        const primary = matching.find((acc) => acc.id === context.primaryBankAccountId);
        if (primary) {
          const bName = resolveBankName(primary.bankId || "", item.account || "Banco");
          const label = primary.name ? `${bName} · ${primary.name}` : bName;
          return { kind: "bankAccount", id: primary.id, label };
        }
      }
    }
    return null;
  }

  if (method === "cash") {
    const balances = context.balances || [];
    const byWalletId = balances.find((bal) => bal.id === "wallet");
    if (byWalletId) {
      return { kind: "balance", id: byWalletId.id, label: byWalletId.name || "Carteira" };
    }
    const byWalletName = balances.find(
      (bal) => bal.id !== "cofrinho" && bal.id !== "account" && /carteira|dinheiro/i.test(String(bal.name || ""))
    );
    if (byWalletName) {
      return { kind: "balance", id: byWalletName.id, label: byWalletName.name || "Carteira" };
    }
    return { kind: "balance", id: "wallet", label: "Carteira", createWallet: true };
  }

  return null;
}

/**
 * Adds a received Pix/cash income amount in integer cents to the resolved bank account or wallet balance.
 */
export function applyIncomeToBalances(
  store: {
    bankAccounts: IncomeBankAccountLike[];
    balances: IncomeManualBalanceLike[];
    primaryBankAccountId?: string;
  },
  item: IncomeTransactionShape,
  bankName?: (bankId: string, fallback?: string) => string
): IncomeBalanceMutationResult {
  if (!isEligibleReceivedIncome(item)) {
    return { applied: false, deltaCents: 0, target: null, meta: null };
  }
  const target = resolveIncomeBalanceTarget(item, {
    bankAccounts: store.bankAccounts,
    balances: store.balances,
    primaryBankAccountId: store.primaryBankAccountId,
    bankName
  });
  if (!target) {
    return { applied: false, deltaCents: 0, target: null, meta: null };
  }
  const amountCents = toCents(item.amount || 0);
  if (amountCents <= 0) {
    return { applied: false, deltaCents: 0, target: null, meta: null };
  }

  if (target.kind === "bankAccount") {
    const account = store.bankAccounts.find((acc) => acc.id === target.id);
    if (!account) return { applied: false, deltaCents: 0, target: null, meta: null };
    account.amount = fromCents(toCents(account.amount || 0) + amountCents);
  } else {
    let balance = store.balances.find((bal) => bal.id === target.id);
    if (!balance && target.createWallet) {
      balance = { id: "wallet", name: "Carteira", amount: 0 };
      store.balances.push(balance);
    }
    if (!balance) return { applied: false, deltaCents: 0, target: null, meta: null };
    balance.amount = fromCents(toCents(balance.amount || 0) + amountCents);
  }

  return {
    applied: true,
    deltaCents: amountCents,
    target,
    meta: {
      balanceAppliedKind: target.kind,
      balanceAppliedTargetId: target.id,
      balanceAppliedAmountCents: amountCents,
      balanceAppliedLabel: target.label
    }
  };
}

/**
 * Reverts a previously auto-applied Pix/cash income delta from its target balance.
 */
export function revertIncomeFromBalances(
  store: {
    bankAccounts: IncomeBankAccountLike[];
    balances: IncomeManualBalanceLike[];
  },
  item: IncomeTransactionShape | null | undefined
): { reverted: boolean; amountCents: number; label: string } {
  if (!hasTrackedIncomeBalance(item)) {
    return { reverted: false, amountCents: 0, label: "" };
  }
  const amountCents = Math.max(0, Math.round(Number(item!.balanceAppliedAmountCents || 0)));
  const targetId = String(item!.balanceAppliedTargetId || "").trim();
  const label = String(item!.balanceAppliedLabel || "").trim();

  if (item!.balanceAppliedKind === "bankAccount") {
    const account = store.bankAccounts.find((acc) => acc.id === targetId);
    if (!account) return { reverted: false, amountCents: 0, label };
    account.amount = fromCents(Math.max(0, toCents(account.amount || 0) - amountCents));
    return { reverted: true, amountCents, label };
  }

  const balance = store.balances.find((bal) => bal.id === targetId);
  if (!balance) return { reverted: false, amountCents: 0, label };
  balance.amount = fromCents(Math.max(0, toCents(balance.amount || 0) - amountCents));
  return { reverted: true, amountCents, label };
}

/**
 * Determines whether saving a transaction should automatically apply a balance increment.
 * - New received Pix/cash income: always apply.
 * - Edited income that was already tracked: always re-apply (after reverting old).
 * - Edited legacy income transitioning from pending ("due") to "received": apply.
 * - Edited legacy income that was already "received" without tracking metadata: do not double-add.
 */
export function shouldApplyIncomeBalanceOnSave(
  oldRecord: IncomeTransactionShape | null | undefined,
  nextRecord: IncomeTransactionShape
): boolean {
  if (!isEligibleReceivedIncome(nextRecord)) return false;
  if (!oldRecord) return true;
  if (hasTrackedIncomeBalance(oldRecord)) return true;
  const oldStatus = String(oldRecord.status || "received").trim().toLowerCase();
  return oldRecord.type === "income" && oldStatus !== "received";
}
