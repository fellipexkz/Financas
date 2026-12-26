import test from "node:test";
import assert from "node:assert/strict";
import { FINANCAS_SEED } from "../legacy/data";
import {
  toCents,
  fromCents,
  sumMoney,
  parseAmount,
  cardInvoiceDatesValid,
  cardInvoiceCycle,
  resolveSyncConflict,
  buildFirestoreFinancePayload,
  extractFinanceDataFromRemote,
  extractRemoteTimestampMs,
  hasFinancialDataContent,
  estimateUtf8Bytes,
  ALLOWED_FINANCE_KEYS,
  splitEvenlyCents,
  validateExpenseSplit,
  linkedReceivableIdsOf,
  detectSyncConflict,
  computeSnapshotSummary,
  computeInvestmentDistribution
} from "./syncLogic";
import {
  buildDailyDriveBackupFilename,
  daysSinceBackup,
  formatLastBackupLabel,
  isAutoBackupDue,
  isBackupOverdueAlert
} from "./backupMeta";
import {
  sanitizeDecimalInput,
  sanitizeIntegerInput,
  sanitizeNumericByKind
} from "./inputValidation";
import {
  allowedPaymentMethodsForType,
  cardFunctionLabel,
  cardSupportsCredit,
  cardSupportsDebit,
  filterPixEligibleAccounts,
  formatBankChipLabel,
  inferTransactionPaymentMethod,
  isPixEligibleAccountType,
  normalizeCardFunction,
  paymentMethodLabel,
  paymentMethodTransactionKind
} from "./cardMethods";
import {
  categoryGroupLabel,
  filterCategoriesByKind,
  incomeCategoryLabel,
  incomeCategoryOptions,
  isCustomCategory,
  MAX_CATEGORY_NAME_LENGTH,
  normalizeCategoryKind,
  validateCustomCategoryName
} from "./categories";

test("integer-cent math avoids floating point drift", () => {
  assert.equal(toCents(0.1) + toCents(0.2), 30);
  assert.equal(sumMoney([0.1, 0.2, 19.99, 0.01]), 20.3);
  assert.equal(fromCents(toCents(-123.45)), -123.45);
});

test("parseAmount accepts pt-BR currency formats", () => {
  assert.equal(parseAmount("R$ 1.234,56"), 1234.56);
  assert.equal(parseAmount("42,90"), 42.9);
  assert.equal(parseAmount("99.50"), 99.5);
  assert.ok(Number.isNaN(parseAmount("abc")));
});

test("cardInvoiceCycle places purchases before/after closing date accurately", () => {
  const card = { closingDate: "2026-12-20", dueDate: "2026-12-28" };
  assert.equal(cardInvoiceDatesValid(card), true);

  const sameCycle = cardInvoiceCycle(card, "2026-12-20");
  assert.equal(sameCycle?.dueDate, "2026-12-28");
  assert.equal(sameCycle?.projected, false);

  const nextCycle = cardInvoiceCycle(card, "2026-12-21");
  assert.equal(nextCycle?.dueDate, "2027-01-28");
  assert.equal(nextCycle?.projected, true);

  assert.equal(cardInvoiceDatesValid({ closingDate: "2026-12-20", dueDate: "2026-12-10" }), false);
});

test("resolveSyncConflict handles first login, newer remote, newer local, and APAGAR reset", () => {
  assert.equal(
    resolveSyncConflict({
      localExists: false,
      localHasData: false,
      localUpdatedAt: 0,
      remoteExists: false,
      remoteHasData: false,
      remoteClientUpdatedAt: 0
    }).action,
    "onboarding"
  );

  assert.equal(
    resolveSyncConflict({
      localExists: true,
      localHasData: true,
      localUpdatedAt: 2000,
      remoteExists: true,
      remoteHasData: true,
      remoteClientUpdatedAt: 1000
    }).action,
    "push-local"
  );

  assert.equal(
    resolveSyncConflict({
      localExists: true,
      localHasData: true,
      localUpdatedAt: 1000,
      remoteExists: true,
      remoteHasData: true,
      remoteClientUpdatedAt: 2000
    }).action,
    "apply-remote"
  );

  // Explicit Danger Zone reset (remoteResetAt > localUpdatedAt) clears stale device cache
  assert.equal(
    resolveSyncConflict({
      localExists: true,
      localHasData: true,
      localUpdatedAt: 5000,
      remoteExists: true,
      remoteHasData: false,
      remoteClientUpdatedAt: 6000,
      remoteResetAt: 6000
    }).action,
    "apply-remote"
  );

  // Protect non-empty cloud data if local cache is empty without a reset tombstone
  assert.equal(
    resolveSyncConflict({
      localExists: true,
      localHasData: false,
      localUpdatedAt: 5000,
      remoteExists: true,
      remoteHasData: true,
      remoteClientUpdatedAt: 4000,
      remoteResetAt: 0
    }).action,
    "apply-remote"
  );
});

test("buildFirestoreFinancePayload strips undefined and enforces allowed schema keys", () => {
  const sample = {
    ...JSON.parse(JSON.stringify(FINANCAS_SEED)),
    transactions: [
      { id: "txn-1", type: "expense", date: "2026-12-23", description: "Café", amount: 12.5, extra: undefined }
    ]
  };

  const payload = buildFirestoreFinancePayload(sample, "uid_123", 1700000000000, 0);
  assert.equal(payload.ownerId, "uid_123");
  assert.equal(payload.clientUpdatedAt, 1700000000000);
  assert.equal(Object.keys(payload).every((k) => (ALLOWED_FINANCE_KEYS as readonly string[]).includes(k)), true);
  assert.equal("extra" in (payload.transactions[0] as Record<string, unknown>), false);
  assert.equal(hasFinancialDataContent(payload as any), true);
  assert.ok(estimateUtf8Bytes(payload) < 900_000);

  const restored = extractFinanceDataFromRemote(payload as unknown as Record<string, unknown>);
  assert.equal(restored.transactions.length, 1);
  assert.equal(extractRemoteTimestampMs({ clientUpdatedAt: 1000, updatedAt: { toMillis: () => 2500 } }), 2500);
});

test("splitEvenlyCents distributes leftover cents cleanly", () => {
  assert.deepEqual(splitEvenlyCents(10000, 3), [3334, 3333, 3333]);
  assert.deepEqual(splitEvenlyCents(100, 3), [34, 33, 33]);
  assert.deepEqual(splitEvenlyCents(5000, 2), [2500, 2500]);
  assert.deepEqual(splitEvenlyCents(5000, 1), [5000]);
  assert.deepEqual(splitEvenlyCents(0, 3), [0, 0, 0]);
  assert.deepEqual(splitEvenlyCents(1000, 0), []);
});

test("validateExpenseSplit enforces exact integer-cent balance and debtor rules", () => {
  const validWithPersonal = validateExpenseSplit({
    totalCents: 10000,
    personalCents: 3334,
    debtors: [
      { person: "Ana", amountCents: 3333 },
      { person: "Bruno", amountCents: 3333 }
    ]
  });
  assert.equal(validWithPersonal.valid, true);
  assert.equal(validWithPersonal.diffCents, 0);
  assert.equal(validWithPersonal.assignedCents, 10000);
  assert.equal(validWithPersonal.debtorsTotalCents, 6666);

  const validZeroPersonal = validateExpenseSplit({
    totalCents: 9000,
    personalCents: 0,
    debtors: [
      { person: "Ana", amountCents: 4000 },
      { person: "Bruno", amountCents: 5000 }
    ]
  });
  assert.equal(validZeroPersonal.valid, true);
  assert.equal(validZeroPersonal.diffCents, 0);

  const missingOneCent = validateExpenseSplit({
    totalCents: 10000,
    personalCents: 3333,
    debtors: [
      { person: "Ana", amountCents: 3333 },
      { person: "Bruno", amountCents: 3333 }
    ]
  });
  assert.equal(missingOneCent.valid, false);
  assert.equal(missingOneCent.diffCents, 1);

  const overflowOneCent = validateExpenseSplit({
    totalCents: 10000,
    personalCents: 3335,
    debtors: [
      { person: "Ana", amountCents: 3333 },
      { person: "Bruno", amountCents: 3333 }
    ]
  });
  assert.equal(overflowOneCent.valid, false);
  assert.equal(overflowOneCent.diffCents, -1);

  const duplicateName = validateExpenseSplit({
    totalCents: 10000,
    personalCents: 0,
    debtors: [
      { person: "Ana", amountCents: 5000 },
      { person: "ana ", amountCents: 5000 }
    ]
  });
  assert.equal(duplicateName.valid, false);
  assert.match(duplicateName.error, /mais de uma vez/i);

  const emptyName = validateExpenseSplit({
    totalCents: 10000,
    personalCents: 5000,
    debtors: [{ person: "   ", amountCents: 5000 }]
  });
  assert.equal(emptyName.valid, false);

  const zeroDebtorAmount = validateExpenseSplit({
    totalCents: 10000,
    personalCents: 10000,
    debtors: [{ person: "Ana", amountCents: 0 }]
  });
  assert.equal(zeroDebtorAmount.valid, false);

  const invalidPersonal = validateExpenseSplit({
    totalCents: 10000,
    personalCents: -100,
    personalInvalid: true,
    debtors: [{ person: "Ana", amountCents: 10000 }]
  });
  assert.equal(invalidPersonal.valid, false);

  const noDebtors = validateExpenseSplit({
    totalCents: 10000,
    personalCents: 10000,
    debtors: []
  });
  assert.equal(noDebtors.valid, false);
});

test("linkedReceivableIdsOf merges legacy single ID and multi ID arrays uniquely", () => {
  assert.deepEqual(
    linkedReceivableIdsOf({ linkedReceivableId: "r1", linkedReceivableIds: ["r1", "r2", ""] }),
    ["r1", "r2"]
  );
  assert.deepEqual(linkedReceivableIdsOf({ linkedReceivableId: "r3" }), ["r3"]);
  assert.deepEqual(linkedReceivableIdsOf(null), []);
});

test("detectSyncConflict distinguishes auto-update from real two-sided conflict", () => {
  // No pending local changes + newer cloud => silent auto-update
  assert.equal(
    detectSyncConflict({
      localExists: true,
      localHasData: true,
      localDirty: false,
      localUpdatedAt: 1000,
      lastSyncedRemoteStamp: 1000,
      remoteExists: true,
      remoteHasData: true,
      remoteStamp: 2000
    }).action,
    "apply-remote"
  );

  // Pending local changes + cloud unchanged since last sync => safe push
  assert.equal(
    detectSyncConflict({
      localExists: true,
      localHasData: true,
      localDirty: true,
      localUpdatedAt: 3000,
      lastSyncedRemoteStamp: 1000,
      remoteExists: true,
      remoteHasData: true,
      remoteStamp: 1000
    }).action,
    "push-local"
  );

  // Pending local changes + cloud ALSO changed since last sync => real conflict modal
  assert.equal(
    detectSyncConflict({
      localExists: true,
      localHasData: true,
      localDirty: true,
      localUpdatedAt: 3000,
      lastSyncedRemoteStamp: 1000,
      remoteExists: true,
      remoteHasData: true,
      remoteStamp: 2500
    }).action,
    "conflict"
  );
});

test("computeSnapshotSummary returns net worth in cents, count, and top 3 items", () => {
  const sample = {
    bankAccounts: [{ amount: 1500.5 }],
    balances: [{ id: "wallet", amount: 100.25 }],
    investmentAccounts: [
      { currentValue: 400, linkedBalanceId: "" },
      { currentValue: 999, linkedBalanceId: "cofrinho" }
    ],
    transactions: [
      { date: "2026-12-20", description: "Mercado", amount: 120, type: "expense" },
      { date: "2026-12-22", description: "Salário", amount: 5000, type: "income" }
    ],
    activityLog: [
      { name: "Item 1", action: "Adicionado", detail: "R$ 10,00", at: "2026-12-24T10:00:00.000Z" },
      { name: "Item 2", action: "Atualizado", detail: "R$ 20,00", at: "2026-12-24T09:00:00.000Z" },
      { name: "Item 3", action: "Excluído", detail: "R$ 30,00", at: "2026-12-24T08:00:00.000Z" },
      { name: "Item 4", action: "Adicionado", detail: "R$ 40,00", at: "2026-12-24T07:00:00.000Z" }
    ]
  } as any;

  const summary = computeSnapshotSummary(sample, 1700000000000);
  assert.equal(summary.netWorthCents, 200075);
  assert.equal(summary.transactionCount, 2);
  assert.equal(summary.recentItems.length, 3);
  assert.equal(summary.recentItems[0].title, "Item 1");
});

test("computeInvestmentDistribution aggregates values in integer cents and sorts descending", () => {
  const assets = [
    { institution: "Nubank", type: "Reserva", currentValue: 300 },
    { institution: "Itaú", type: "Renda fixa", currentValue: 500 },
    { institution: "Nubank", type: "Renda fixa", currentValue: 200 },
    { institution: "99", type: "Outro", currentValue: 0 }
  ];

  const byInst = computeInvestmentDistribution(
    assets,
    "institution",
    (item) => item.institution || "Sem banco",
    (item) => toCents(item.currentValue)
  );
  assert.equal(byInst.totalCents, 100000);
  assert.equal(byInst.slices.length, 2);
  assert.equal(byInst.slices[0].label, "Itaú");
  assert.equal(byInst.slices[0].valueCents, 50000);
  assert.equal(byInst.slices[0].percent, 50);
  assert.equal(byInst.slices[1].label, "Nubank");
  assert.equal(byInst.slices[1].valueCents, 50000);

  const byCat = computeInvestmentDistribution(
    assets,
    "category",
    (item) => item.type || "Investimento",
    (item) => toCents(item.currentValue)
  );
  assert.equal(byCat.slices[0].label, "Renda fixa");
  assert.equal(byCat.slices[0].valueCents, 70000);
  assert.equal(byCat.slices[0].percent, 70);
});

test("backupMeta computes days elapsed, labels, 15-day alert, and auto-backup due state", () => {
  const now = Date.parse("2026-12-24T12:00:00.000Z");
  const dayMs = 86_400_000;

  assert.equal(daysSinceBackup(null, now), null);
  assert.equal(daysSinceBackup("invalid", now), null);
  assert.equal(daysSinceBackup(new Date(now - 2 * 3_600_000).toISOString(), now), 0);
  assert.equal(daysSinceBackup(new Date(now - dayMs).toISOString(), now), 1);
  assert.equal(daysSinceBackup(new Date(now - 15 * dayMs).toISOString(), now), 15);

  assert.equal(formatLastBackupLabel(null, now), "Nenhum backup realizado ainda");
  assert.equal(formatLastBackupLabel(new Date(now).toISOString(), now), "Último backup: hoje");
  assert.equal(formatLastBackupLabel(new Date(now - dayMs).toISOString(), now), "Último backup há 1 dia");
  assert.equal(formatLastBackupLabel(new Date(now - 18 * dayMs).toISOString(), now), "Último backup há 18 dias");

  assert.equal(isBackupOverdueAlert(new Date(now - 14 * dayMs).toISOString(), true, now), false);
  assert.equal(isBackupOverdueAlert(new Date(now - 15 * dayMs).toISOString(), true, now), true);
  assert.equal(isBackupOverdueAlert(new Date(now - 30 * dayMs).toISOString(), false, now), false);
  assert.equal(isBackupOverdueAlert(null, true, now), false);

  assert.equal(isAutoBackupDue("off", null, now), false);
  assert.equal(isAutoBackupDue("weekly", null, now), true);
  assert.equal(isAutoBackupDue("weekly", new Date(now - 6 * dayMs).toISOString(), now), false);
  assert.equal(isAutoBackupDue("weekly", new Date(now - 7 * dayMs).toISOString(), now), true);
  assert.equal(isAutoBackupDue("monthly", new Date(now - 29 * dayMs).toISOString(), now), false);
  assert.equal(isAutoBackupDue("monthly", new Date(now - 30 * dayMs).toISOString(), now), true);

  assert.equal(
    buildDailyDriveBackupFilename(new Date(2026, 11, 24, 15, 30, 0)),
    "financas-backup-2026-12-24.json"
  );
});

test("inputValidation blocks letters and symbols while preserving valid numeric formats", () => {
  assert.equal(sanitizeIntegerInput("12abc3"), "123");
  assert.equal(sanitizeIntegerInput("-15.5,0e2"), "15502");
  assert.equal(sanitizeIntegerInput("  "), "");

  assert.equal(sanitizeDecimalInput("R$ 1.234,56abc"), "1.234,56");
  assert.equal(sanitizeDecimalInput("12,34,56"), "12,3456");
  assert.equal(sanitizeDecimalInput("-50,25", false), "50,25");
  assert.equal(sanitizeDecimalInput("-50,25", true), "-50,25");
  assert.equal(sanitizeDecimalInput("12-34,5", true), "1234,5");
  assert.equal(sanitizeDecimalInput("abc"), "");

  assert.equal(sanitizeNumericByKind("9a8b", "integer"), "98");
  assert.equal(sanitizeNumericByKind("-10,5x", "decimal"), "10,5");
  assert.equal(sanitizeNumericByKind("-10,5x", "signed-decimal"), "-10,5");
});

test("cardMethods handles credit, debit, dual cards and legacy defaults", () => {
  assert.equal(normalizeCardFunction(undefined), "credit");
  assert.equal(normalizeCardFunction({}), "credit");
  assert.equal(normalizeCardFunction({ cardFunction: "debit" }), "debit");
  assert.equal(normalizeCardFunction({ cardFunction: "both" }), "both");
  assert.equal(normalizeCardFunction({ cardFunction: "unknown" }), "credit");

  assert.equal(cardSupportsCredit({}), true);
  assert.equal(cardSupportsDebit({}), false);
  assert.equal(cardSupportsCredit({ cardFunction: "debit" }), false);
  assert.equal(cardSupportsDebit({ cardFunction: "debit" }), true);
  assert.equal(cardSupportsCredit({ cardFunction: "both" }), true);
  assert.equal(cardSupportsDebit({ cardFunction: "both" }), true);

  assert.equal(cardFunctionLabel("credit"), "Crédito");
  assert.equal(cardFunctionLabel("debit"), "Débito");
  assert.equal(cardFunctionLabel("both"), "Crédito e débito");

  assert.deepEqual(allowedPaymentMethodsForType("income"), ["pix", "cash"]);
  assert.deepEqual(allowedPaymentMethodsForType("expense"), ["credit", "pix", "debit", "cash"]);
  assert.equal(paymentMethodLabel("credit"), "Cartão de crédito");
  assert.equal(paymentMethodLabel("debit"), "Cartão de débito");
  assert.equal(paymentMethodLabel("pix"), "Pix");
  assert.equal(paymentMethodLabel("cash"), "Dinheiro");
  assert.equal(paymentMethodTransactionKind("cash"), "cash");

  assert.equal(formatBankChipLabel("Itaú", "Conta corrente", 1), "Itaú");
  assert.equal(formatBankChipLabel("Itaú", "Poupança", 2), "Itaú · Poupança");
});

test("inferTransactionPaymentMethod maps new and legacy records accurately", () => {
  assert.equal(inferTransactionPaymentMethod({ type: "income", account: "Dinheiro" }), "cash");
  assert.equal(inferTransactionPaymentMethod({ type: "income", bankId: "itau" }), "pix");
  assert.equal(inferTransactionPaymentMethod({ type: "income", account: "Sem conta" }, { hasBanks: false }), "cash");
  assert.equal(inferTransactionPaymentMethod({ type: "income", account: "Sem conta" }, { hasBanks: true }), "pix");

  assert.equal(inferTransactionPaymentMethod({ type: "expense", transactionKind: "debit", cardId: "c1" }), "debit");
  assert.equal(inferTransactionPaymentMethod({ type: "expense", transactionKind: "credit", cardId: "c1" }), "credit");
  assert.equal(inferTransactionPaymentMethod({ type: "expense", cardId: "c1" }), "credit");
  assert.equal(inferTransactionPaymentMethod({ type: "expense", transactionKind: "pix", bankId: "itau" }), "pix");
  assert.equal(inferTransactionPaymentMethod({ type: "expense", transactionKind: "cash", account: "Dinheiro" }), "cash");
  assert.equal(inferTransactionPaymentMethod({ type: "expense", bankAccountId: "a1" }), "pix");
  assert.equal(inferTransactionPaymentMethod({ type: "expense" }, { hasCreditCards: true }), "credit");
  assert.equal(inferTransactionPaymentMethod({ type: "expense" }, { hasCreditCards: false, hasBanks: true }), "pix");
});

test("filterPixEligibleAccounts includes only checking/payment accounts and legacy defaults", () => {
  assert.equal(isPixEligibleAccountType("checking"), true);
  assert.equal(isPixEligibleAccountType("payment"), true);
  assert.equal(isPixEligibleAccountType(undefined), true);
  assert.equal(isPixEligibleAccountType(""), true);
  assert.equal(isPixEligibleAccountType("savings"), false);
  assert.equal(isPixEligibleAccountType("other"), false);

  const accounts = [
    { id: "a1", bankId: "itau", type: "checking" },
    { id: "a2", bankId: "mp", type: "payment" },
    { id: "a3", bankId: "legacy", type: undefined },
    { id: "a4", bankId: "caixa", type: "savings" },
    { id: "a5", bankId: "outro", type: "other" }
  ];

  assert.deepEqual(
    filterPixEligibleAccounts(accounts).map((a) => a.id),
    ["a1", "a2", "a3"]
  );
  // Editing a legacy transaction referencing a savings account keeps it selectable
  assert.deepEqual(
    filterPixEligibleAccounts(accounts, "a4").map((a) => a.id),
    ["a1", "a2", "a3", "a4"]
  );
});

test("categories helpers separate expense/income, detect custom items, and validate duplicates", () => {
  const defaultIds = new Set(FINANCAS_SEED.categories.map((item) => item.id));
  const mixed = [
    ...FINANCAS_SEED.categories,
    { id: "cat-pets", name: "Pets", group: "essential", color: "#5d8fc4", kind: "expense" as const, custom: true },
    { id: "cat-sub", name: "Supermercado", group: "essential", parentId: "food", color: "#69a891" },
    { id: "cat-freela", name: "Freelance", group: "income", color: "#2c8a7a", kind: "income" as const, custom: true }
  ];

  assert.equal(normalizeCategoryKind(undefined), "expense");
  assert.equal(normalizeCategoryKind({ kind: "income" }), "income");
  assert.equal(categoryGroupLabel("essential"), "Essencial");
  assert.equal(categoryGroupLabel("lifestyle"), "Estilo de vida");
  assert.equal(categoryGroupLabel("other"), "Outros");

  const expenses = filterCategoriesByKind(mixed, "expense");
  const incomes = filterCategoriesByKind(mixed, "income");
  assert.equal(expenses.some((c) => c.id === "cat-freela"), false);
  assert.equal(expenses.some((c) => c.id === "cat-pets"), true);
  assert.equal(incomes.map((c) => c.id).join(","), "cat-freela");

  assert.equal(isCustomCategory(FINANCAS_SEED.categories[0], defaultIds), false);
  assert.equal(isCustomCategory(mixed.find((c) => c.id === "cat-pets"), defaultIds), true);
  assert.equal(isCustomCategory(mixed.find((c) => c.id === "cat-sub"), defaultIds), true);
  assert.equal(isCustomCategory(mixed.find((c) => c.id === "cat-freela"), defaultIds), true);

  // Validation: rejects empty, too long, same-kind duplicate, and default income collision
  assert.equal(validateCustomCategoryName("   ", "expense", mixed).valid, false);
  assert.equal(validateCustomCategoryName("A".repeat(MAX_CATEGORY_NAME_LENGTH + 1), "expense", mixed).valid, false);
  assert.equal(validateCustomCategoryName("pets", "expense", mixed).valid, false);
  assert.equal(validateCustomCategoryName("Alimentação", "expense", mixed).valid, false);
  assert.equal(validateCustomCategoryName("alimentacao", "expense", mixed).valid, false);
  assert.equal(validateCustomCategoryName("Pets", "expense", mixed, { editingId: "cat-pets" }).valid, true);
  // Same name in different kind is allowed
  assert.equal(validateCustomCategoryName("Pets", "income", mixed).valid, true);
  assert.equal(validateCustomCategoryName("Salário", "income", mixed).valid, false);
  assert.equal(validateCustomCategoryName("Outra receita", "income", mixed).valid, false);
  assert.equal(validateCustomCategoryName("freelance", "income", mixed).valid, false);
  assert.equal(validateCustomCategoryName("Dividendos", "income", mixed).valid, true);

  // Income options & labels include custom income categories cleanly
  const options = incomeCategoryOptions(mixed);
  assert.deepEqual(
    options.map((item) => item.label),
    ["Salário", "Freelance", "Outra receita"]
  );
  assert.equal(incomeCategoryLabel("salary", mixed), "Salário");
  assert.equal(incomeCategoryLabel("cat-freela", mixed), "Freelance");
  assert.equal(incomeCategoryLabel("other", mixed), "Outra receita");
  assert.equal(incomeCategoryLabel("deleted-id", mixed), "Outra receita");
});


