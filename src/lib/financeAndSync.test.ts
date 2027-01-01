import test from "node:test";
import assert from "node:assert/strict";
import { FINANCAS_SEED } from "../legacy/data";
import {
  sanitizeBudgetAdvisorRequest,
  validateBudgetAdvisorResponse
} from "./budgetAdvisor";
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
  applyIncomeToBalances,
  hasTrackedIncomeBalance,
  revertIncomeFromBalances,
  shouldApplyIncomeBalanceOnSave
} from "./incomeBalance";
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
import {
  computeCumulativeSeries,
  computeDailyCashflowSeries,
  computeDonutSegments,
  computeGoalProgressSeries,
  computeLineChartGeometry,
  computeSalaryForecastSeries,
  computeShareItems,
  niceChartMaxCents
} from "./charts";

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

test("charts helpers compute rounded axes, shares, donut segments, cumulative series, and line geometry", () => {
  assert.equal(niceChartMaxCents(0), 10000);
  assert.equal(niceChartMaxCents(42000), 50000);
  assert.equal(niceChartMaxCents(112000), 150000);
  assert.equal(niceChartMaxCents(230000), 250000);

  const shares = computeShareItems([
    { key: "a", label: "Alfa", valueCents: 3000, color: "#111" },
    { key: "b", label: "Beta", valueCents: 7000, color: "#222" },
    { key: "z", label: "Zero", valueCents: 0, color: "#333" }
  ]);
  assert.equal(shares.totalCents, 10000);
  assert.equal(shares.items.length, 2);
  assert.equal(shares.items[0].key, "b");
  assert.equal(shares.items[0].percent, 70);
  assert.equal(shares.items[1].percent, 30);

  const donut = computeDonutSegments(shares.items, 60, 2);
  assert.equal(donut.segments.length, 2);
  assert.ok(donut.segments[0].dashArray.includes(" "));
  assert.equal(donut.segments[0].dashOffset, "0.00");

  assert.deepEqual(computeCumulativeSeries([100, 250, -50, 200]), [100, 350, 300, 500]);

  const geom = computeLineChartGeometry([0, 5000, 10000], 200, 100, 10000, 10, 10);
  assert.equal(geom.points.length, 3);
  assert.equal(geom.points[0].y, 90);
  assert.equal(geom.points[1].y, 50);
  assert.equal(geom.points[2].y, 10);
  assert.ok(geom.linePath.startsWith("M 10 90"));
  assert.ok(geom.areaPath.endsWith("Z"));
});

test("computeSalaryForecastSeries fills missing salary months using average of recorded salaries", () => {
  const result = computeSalaryForecastSeries([
    { period: "2026-10", expensesCents: 180000, salaryCents: 200000 },
    { period: "2026-11", expensesCents: 220000, salaryCents: 220000 },
    { period: "2026-12", expensesCents: 210000, salaryCents: null }
  ]);
  assert.equal(result.averageSalaryCents, 210000);
  assert.equal(result.recordedCount, 2);
  assert.equal(result.hasForecast, true);
  assert.equal(result.points[0].isEstimatedSalary, false);
  assert.equal(result.points[0].plotSalaryCents, 200000);
  assert.equal(result.points[2].salaryCents, null);
  assert.equal(result.points[2].isEstimatedSalary, true);
  assert.equal(result.points[2].plotSalaryCents, 210000);

  const empty = computeSalaryForecastSeries([
    { period: "2026-12", expensesCents: 50000, salaryCents: null }
  ]);
  assert.equal(empty.averageSalaryCents, null);
  assert.equal(empty.hasForecast, false);
  assert.equal(empty.points[0].plotSalaryCents, null);
});

test("computeGoalProgressSeries deduplicates history, projects to target, and handles minimal goals", () => {
  const series = computeGoalProgressSeries({
    currentCents: 300000,
    targetCents: 500000,
    monthlyContributionCents: 100000,
    dueDate: "2027-06-01",
    todayIso: "2026-12-27",
    history: [
      { date: "2026-10-01", amountCents: 100000, type: "initial" },
      { date: "2026-11-15", amountCents: 180000, type: "contribution" },
      { date: "2026-11-15", amountCents: 200000, type: "contribution" },
      { date: "2026-12-27", amountCents: 300000, type: "contribution" }
    ]
  });
  assert.equal(series.actualPoints.length, 3);
  assert.equal(series.actualPoints[1].amountCents, 200000);
  assert.equal(series.hasHistory, true);
  assert.equal(series.hasProjection, true);
  assert.equal(series.projectedPoints.length, 2);
  assert.equal(series.projectedPoints[1].amountCents, 500000);
  assert.equal(series.reachedTargetPeriod, "2027-02");
  assert.equal(series.duePeriod, "2027-06");

  const fresh = computeGoalProgressSeries({
    currentCents: 50000,
    targetCents: 200000,
    monthlyContributionCents: 0,
    todayIso: "2026-12-27",
    history: []
  });
  assert.equal(fresh.actualPoints.length, 1);
  assert.equal(fresh.hasHistory, false);
  assert.equal(fresh.hasProjection, false);
  assert.equal(fresh.reachedTargetPeriod, null);
});

test("computeDailyCashflowSeries aggregates daily income/expense in cents and identifies spending peak", () => {
  const series = computeDailyCashflowSeries({
    period: "2026-02",
    entries: [
      { date: "2026-02-05", type: "income", amountCents: 450000 },
      { date: "2026-02-12", type: "expense", amountCents: 12050 },
      { date: "2026-02-12", type: "expense", amountCents: 38000 },
      { date: "2026-02-20", type: "expense", amountCents: 9900 },
      { date: "2026-03-01", type: "expense", amountCents: 999999 }, // outside period
      { date: "bad-date", type: "expense", amountCents: 5000 }
    ]
  });
  assert.equal(series.daysInMonth, 28);
  assert.equal(series.totalIncomeCents, 450000);
  assert.equal(series.totalExpenseCents, 59950);
  assert.equal(series.activeDaysCount, 3);
  assert.equal(series.peakExpenseDay?.day, 12);
  assert.equal(series.peakExpenseDay?.expenseCents, 50050);
  assert.equal(series.days[11].isPeakExpense, true);
  assert.equal(series.days[4].netCents, 450000);

  const empty = computeDailyCashflowSeries({ period: "2026-12", entries: [] });
  assert.equal(empty.daysInMonth, 31);
  assert.equal(empty.peakExpenseDay, null);
  assert.equal(empty.activeDaysCount, 0);
});

test("computeDueAlerts separates overdue, next 7 days payments, and receivables accurately", async () => {
  const { computeDueAlerts, diffDaysISO, formatDueRelativeLabel } = await import("./commitments");

  assert.equal(diffDaysISO("2026-12-27", "2026-12-27"), 0);
  assert.equal(diffDaysISO("2026-12-27", "2027-01-03"), 7);
  assert.equal(diffDaysISO("2026-12-27", "2026-12-24"), -3);
  assert.equal(diffDaysISO("invalid", "2026-12-27"), null);
  assert.equal(formatDueRelativeLabel(-3), "Venceu há 3 dias");
  assert.equal(formatDueRelativeLabel(-1), "Venceu ontem");
  assert.equal(formatDueRelativeLabel(0), "Vence hoje");
  assert.equal(formatDueRelativeLabel(1), "Vence amanhã");
  assert.equal(formatDueRelativeLabel(5), "Vence em 5 dias");

  const alerts = computeDueAlerts({
    todayIso: "2026-12-27",
    windowDays: 7,
    payments: [
      { id: "p-over", name: "Aluguel", dueDate: "2026-12-25", amount: 1500, includedAmount: 1500, paid: false },
      { id: "p-today", name: "Internet", dueDate: "2026-12-27", amount: 119.9, includedAmount: 119.9, paid: false },
      { id: "p-soon", name: "Fatura Itaú", dueDate: "2027-01-03", amount: 800, includedAmount: 650.1, paid: false, cardId: "c1" },
      { id: "p-far", name: "IPVA", dueDate: "2027-01-10", amount: 900, includedAmount: 900, paid: false },
      { id: "p-paid", name: "Energia", dueDate: "2026-12-26", amount: 220, includedAmount: 220, paid: true },
      { id: "p-virt", name: "Parcela proj.", dueDate: "2026-12-28", amount: 100, virtual: true, paid: false }
    ],
    receivables: [
      { id: "r-soon", person: "Ana", description: "Jantar", dueDate: "2026-12-29", amount: 85.5, paid: false },
      { id: "r-far", person: "Lucas", description: "Viagem", dueDate: "2027-01-20", amount: 300, paid: false },
      { id: "r-paid", person: "Bia", description: "Ingresso", dueDate: "2026-12-27", amount: 50, paid: true }
    ]
  });

  assert.equal(alerts.hasAlerts, true);
  assert.equal(alerts.overdueCount, 1);
  assert.equal(alerts.dueSoonCount, 2);
  assert.equal(alerts.overdueTotalCents, 150000);
  assert.equal(alerts.dueSoonTotalCents, 77000); // 119.90 + 650.10
  assert.equal(alerts.totalAlertCents, 227000);
  assert.equal(alerts.receivablesDueSoonCount, 1);
  assert.equal(alerts.receivablesDueSoonCents, 8550);
  assert.equal(alerts.dueSoon[0].id, "p-today");
  assert.equal(alerts.dueSoon[1].id, "p-soon");
});

test("computeMonthlyCalendar builds Sunday-first grid with payments, recurring projections, incomes, and receivables", async () => {
  const { computeMonthlyCalendar } = await import("./commitments");

  const cal = computeMonthlyCalendar({
    period: "2026-12",
    todayIso: "2026-12-27",
    payments: [
      { id: "p1", name: "Aluguel", dueDate: "2026-12-10", amount: 1500, paid: true },
      { id: "p2", name: "Internet", dueDate: "2026-12-20", amount: 120, paid: false },
      { id: "p3", name: "Fatura", dueDate: "2026-12-29", amount: 500, paid: false },
      { id: "p-out", name: "Jan", dueDate: "2027-01-05", amount: 300, paid: false }
    ],
    recurringExpenses: [
      { id: "rec1", name: "Streaming", amountCents: 3990, chargeDay: 31, frequency: "monthly", startDate: "2026-01-01", active: true },
      { id: "rec2", name: "Academia", amountCents: 9900, chargeDay: 15, frequency: "monthly", startDate: "2026-01-01", active: true, lastGeneratedMonth: "2026-12" },
      { id: "rec3", name: "Seguro anual", amountCents: 120000, chargeDay: 18, frequency: "annual", startDate: "2026-12-18", active: true },
      { id: "rec-off", name: "Pausada", amountCents: 5000, chargeDay: 5, frequency: "monthly", startDate: "2026-01-01", active: false }
    ],
    incomes: [
      { id: "i1", description: "Salário", date: "2026-12-05", amount: 4500 }
    ],
    receivables: [
      { id: "r1", person: "João", description: "Almoço", dueDate: "2026-12-29", amount: 75, paid: false }
    ]
  });

  assert.equal(cal.daysInMonth, 31);
  assert.equal(cal.cells.length % 7, 0);
  assert.ok(cal.weeks.length >= 4 && cal.weeks.length <= 6);
  assert.equal(cal.totalPaymentsCents, 212000);
  assert.equal(cal.paidPaymentsCents, 150000);
  assert.equal(cal.openPaymentsCents, 62000);
  assert.equal(cal.overduePaymentsCents, 12000);
  assert.equal(cal.totalRecurringCents, 123990); // Streaming 39.90 + Seguro anual 1200.00 (Academia already generated)
  assert.equal(cal.totalIncomeCents, 450000);
  assert.equal(cal.totalReceivableCents, 7500);
  assert.equal(cal.netRealCents, 238000);
  assert.equal(cal.eventDaysCount, 6); // 5, 10, 18, 20, 29, 31

  const dec27 = cal.cells.find((c) => c.inMonth && c.day === 27);
  assert.equal(dec27?.isToday, true);
  const dec20 = cal.cells.find((c) => c.inMonth && c.day === 20);
  assert.equal(dec20?.hasOverdue, true);
  const dec29 = cal.cells.find((c) => c.inMonth && c.day === 29);
  assert.equal(dec29?.events.length, 2);
});

test("computeMonthComparison calculates integer-cent deltas and sorted category variations", async () => {
  const { computeMonthComparison } = await import("./expenseInsights");

  const cmp = computeMonthComparison(
    {
      period: "2026-12",
      expensesCents: 245050,
      incomeCents: 500000,
      categories: [
        { id: "food", name: "Alimentação", color: "#287b70", amountCents: 90000 },
        { id: "home", name: "Casa", color: "#d67b35", amountCents: 100000 },
        { id: "leisure", name: "Lazer", color: "#6e7eb8", amountCents: 55050 }
      ]
    },
    {
      period: "2026-11",
      expensesCents: 200000,
      incomeCents: 450000,
      categories: [
        { id: "food", name: "Alimentação", color: "#287b70", amountCents: 60000 },
        { id: "home", name: "Casa", color: "#d67b35", amountCents: 120000 },
        { id: "health", name: "Saúde", color: "#b55246", amountCents: 20000 }
      ]
    }
  );

  assert.equal(cmp.hasPreviousData, true);
  assert.equal(cmp.expensesDeltaCents, 45050);
  assert.equal(cmp.expensesDeltaPct, 22.5);
  assert.equal(cmp.incomeDeltaCents, 50000);
  assert.equal(cmp.incomeDeltaPct, 11.1);
  assert.equal(cmp.netCurrentCents, 254950);
  assert.equal(cmp.netPreviousCents, 250000);
  assert.equal(cmp.netDeltaCents, 4950);
  assert.equal(cmp.categoryDeltas[0].id, "leisure");
  assert.equal(cmp.categoryDeltas[0].trend, "new");
  assert.equal(cmp.categoryDeltas[0].deltaCents, 55050);
  assert.equal(cmp.categoryDeltas[0].deltaPct, null);
  assert.equal(cmp.topIncreases[0].id, "leisure");
  assert.equal(cmp.topIncreases[1].id, "food");
  assert.equal(cmp.topDecreases[0].id, "home");
  assert.equal(cmp.topDecreases[0].deltaCents, -20000);
  assert.equal(cmp.topDecreases[1].id, "health");

  const noPrev = computeMonthComparison(
    { period: "2026-12", expensesCents: 10000, incomeCents: null, categories: [] },
    { period: "2026-11", expensesCents: 0, incomeCents: null, categories: [] }
  );
  assert.equal(noPrev.hasPreviousData, false);
  assert.equal(noPrev.expensesDeltaPct, null);
  assert.equal(noPrev.incomeDeltaCents, null);
  assert.equal(noPrev.netCurrentCents, null);
});

test("filterTransactionsList supports cross-month global search, amount range, and invalid range guard", async () => {
  const { filterTransactionsList } = await import("./expenseInsights");

  const candidates = [
    { id: "t1", period: "2026-12", type: "expense" as const, allocation: "me", categoryId: "food-rest", parentCategoryId: "food", bankKey: "itau", amountCents: 15000, searchText: "Jantar Restaurante Itaú" },
    { id: "t2", period: "2026-11", type: "expense" as const, allocation: "shared", categoryId: "food", bankKey: "nubank", amountCents: 32050, searchText: "Supermercado Compra Nubank" },
    { id: "t3", period: "2026-10", type: "income" as const, allocation: "me", categoryId: "", bankKey: "itau", amountCents: 450000, searchText: "Salário Empresa Itaú" },
    { id: "t4", period: "2026-12", type: "expense" as const, allocation: "me", categoryId: "home", bankKey: "nubank", amountCents: 120000, searchText: "Aluguel Dezembro Nubank" }
  ];

  // Single month default
  const decOnly = filterTransactionsList(candidates, { period: "2026-12" });
  assert.equal(decOnly.items.length, 2);
  assert.equal(decOnly.hasActiveFilters, false);
  assert.equal(decOnly.isInvalidRange, false);

  // Parent category match
  const foodDec = filterTransactionsList(candidates, { period: "2026-12", category: "food" });
  assert.deepEqual(foodDec.items.map((i) => i.id), ["t1"]);
  assert.equal(foodDec.hasActiveFilters, true);

  // Cross-month global search + min/max range
  const globalRange = filterTransactionsList(candidates, {
    period: "2026-12",
    globalSearch: true,
    minAmountCents: 10000,
    maxAmountCents: 40000
  });
  assert.deepEqual(globalRange.items.map((i) => i.id), ["t1", "t2"]);
  assert.equal(globalRange.hasActiveFilters, true);

  // Global search by query + bank
  const salaryItau = filterTransactionsList(candidates, {
    period: "2026-12",
    globalSearch: true,
    query: "salário",
    bank: "itau",
    group: "receitas"
  });
  assert.deepEqual(salaryItau.items.map((i) => i.id), ["t3"]);

  // Invalid range guard (min > max)
  const invalid = filterTransactionsList(candidates, {
    period: "2026-12",
    minAmountCents: 50000,
    maxAmountCents: 10000
  });
  assert.equal(invalid.isInvalidRange, true);
  assert.equal(invalid.items.length, 0);
  assert.equal(invalid.hasActiveFilters, true);
});

test("filterTransactionsList supports custom cross-month ISO date range and invalid date guard", async () => {
  const { filterTransactionsList } = await import("./expenseInsights");

  const candidates = [
    { id: "d1", period: "2026-11", date: "2026-11-20", type: "expense" as const, allocation: "me", categoryId: "food", bankKey: "itau", amountCents: 5000, searchText: "Padaria" },
    { id: "d2", period: "2026-12", date: "2026-12-05", type: "expense" as const, allocation: "me", categoryId: "transport", bankKey: "itau", amountCents: 2500, searchText: "Passagem" },
    { id: "d3", period: "2026-12", date: "2026-12-27", type: "expense" as const, allocation: "me", categoryId: "food", bankKey: "itau", amountCents: 1500, searchText: "Lanche" },
    { id: "d4", period: "2026-12", date: "", type: "expense" as const, allocation: "me", categoryId: "food", bankKey: "itau", amountCents: 9900, searchText: "Sem data" }
  ];

  const range = filterTransactionsList(candidates, {
    period: "2026-12",
    dateFrom: "2026-11-18",
    dateTo: "2026-12-10"
  });
  assert.equal(range.hasActiveFilters, true);
  assert.equal(range.isInvalidDateRange, false);
  assert.deepEqual(range.items.map((i) => i.id), ["d1", "d2"]);

  const openStart = filterTransactionsList(candidates, {
    period: "2026-12",
    dateFrom: "2026-12-10"
  });
  assert.deepEqual(openStart.items.map((i) => i.id), ["d3"]);

  const invalidDate = filterTransactionsList(candidates, {
    period: "2026-12",
    dateFrom: "2026-12-20",
    dateTo: "2026-12-01"
  });
  assert.equal(invalidDate.isInvalidDateRange, true);
  assert.equal(invalidDate.hasActiveFilters, true);
  assert.equal(invalidDate.items.length, 0);
});

test("budgetAdvisor sanitizes inputs and filters AI responses to allowed categories", () => {
  const invalid = sanitizeBudgetAdvisorRequest({ period: "invalid", categories: [] });
  assert.equal(invalid.ok, false);

  const sanitized = sanitizeBudgetAdvisorRequest({
    period: "2027-01",
    periodLabel: "Janeiro de 2027",
    monthlyIncome: 3000,
    avgIncome: -50,
    totalSpent: 1200.456,
    totalBudget: 800,
    installmentsMonthly: 350,
    emergencyCurrent: 2000,
    monthsAnalyzed: 3,
    categories: [
      { id: "food", name: "Alimentação", group: "essential", currentSpent: 520.33, avgSpent: 480.1, currentLimit: 0 },
      { id: "leisure", name: "Lazer", group: "lifestyle", currentSpent: 400, avgSpent: 320, currentLimit: 300 },
      { id: "food", name: "Duplicada", group: "essential", currentSpent: 10, avgSpent: 10, currentLimit: 0 }
    ],
    goals: [{ name: "Reserva", target: 10000, current: 2000, monthlyContribution: 500 }]
  });
  assert.equal(sanitized.ok, true);
  if (!sanitized.ok) return;
  assert.equal(sanitized.data.avgIncome, 0);
  assert.equal(sanitized.data.totalSpent, 1200.46);
  assert.equal(sanitized.data.categories.length, 2);

  const validated = validateBudgetAdvisorResponse(
    {
      resumo: "  Foque em reduzir lazer e definir teto para alimentação. ",
      taxaPoupancaAlvoPct: 22.4,
      dicasGerais: ["Defina limites semanais.", "   "],
      recomendacoes: [
        { categoryId: "food", suggestedLimit: 450.555, action: "reduce", priority: "high", reason: "Sem limite definido." },
        { categoryId: "leisure", suggestedLimit: 250, action: "create", priority: "high", reason: "Acima do limite." },
        { categoryId: "injected-unknown", suggestedLimit: 999, action: "create", priority: "low", reason: "Inválida." }
      ]
    },
    sanitized.data,
    "2026-12-29T12:00:00.000Z"
  );

  assert.equal(validated.taxaPoupancaAlvoPct, 22);
  assert.equal(validated.dicasGerais.length, 1);
  assert.equal(validated.recomendacoes.length, 2);
  assert.equal(validated.recomendacoes[0].action, "create");
  assert.equal(validated.recomendacoes[0].suggestedLimit, 450.56);
  assert.equal(validated.recomendacoes[1].action, "reduce");
  assert.equal(validated.recomendacoes[1].categoryName, "Lazer");
});

test("detectSyncConflict handles cross-device clock skew and own-write server timestamp echo", () => {
  // Clean device whose local clock is ahead of the other device still pulls changed remoteStamp
  assert.equal(
    detectSyncConflict({
      localExists: true,
      localHasData: true,
      localDirty: false,
      localUpdatedAt: 9000,
      lastSyncedRemoteStamp: 1000,
      remoteExists: true,
      remoteHasData: true,
      remoteStamp: 2500
    }).action,
    "apply-remote"
  );

  // Own write echoed back with a slightly later serverTimestamp is ignored when clean
  assert.equal(
    detectSyncConflict({
      localExists: true,
      localHasData: true,
      localDirty: false,
      localUpdatedAt: 5000,
      lastSyncedRemoteStamp: 4900,
      lastSavedClientUpdatedAt: 5000,
      remoteExists: true,
      remoteHasData: true,
      remoteStamp: 5120,
      remoteClientUpdatedAt: 5000
    }).action,
    "noop"
  );

  // Own write echoed back while local became dirty again safely pushes local instead of conflicting
  assert.equal(
    detectSyncConflict({
      localExists: true,
      localHasData: true,
      localDirty: true,
      localUpdatedAt: 5500,
      lastSyncedRemoteStamp: 4900,
      lastSavedClientUpdatedAt: 5000,
      remoteExists: true,
      remoteHasData: true,
      remoteStamp: 5120,
      remoteClientUpdatedAt: 5000
    }).action,
    "push-local"
  );

  // Initial sync on clean device with no prior remote cursor pulls non-empty remote
  assert.equal(
    detectSyncConflict({
      localExists: true,
      localHasData: true,
      localDirty: false,
      localUpdatedAt: 9000,
      lastSyncedRemoteStamp: 0,
      remoteExists: true,
      remoteHasData: true,
      remoteStamp: 2000
    }).action,
    "apply-remote"
  );
});

test("savingsGoal helpers compute auto/manual progress, history, target line, and deposits accurately", async () => {
  const {
    normalizeMonthlySavingsMode,
    computeMonthlySavingsProgress,
    computeMonthlySavingsHistory,
    computeMonthlySavingsTargetLinePct,
    addMonthlyDeposit
  } = await import("./savingsGoal");

  assert.equal(normalizeMonthlySavingsMode("manual"), "manual");
  assert.equal(normalizeMonthlySavingsMode("auto"), "auto");
  assert.equal(normalizeMonthlySavingsMode("other"), "auto");

  const autoGoal = { id: "ms-1", name: "Economia mensal", target: 1000, kind: "monthly_savings" as const, savingsMode: "auto" as const };
  const met = computeMonthlySavingsProgress(autoGoal, "2026-12", { period: "2026-12", income: 4000, expenses: 2700 });
  assert.equal(met.status, "met");
  assert.equal(met.savedCents, 130000);
  assert.equal(met.surplusOverTargetCents, 30000);
  assert.equal(met.remainingCents, 0);
  assert.equal(met.percent, 130);
  assert.equal(met.barPercent, 100);

  const partial = computeMonthlySavingsProgress(autoGoal, "2026-12", { period: "2026-12", income: 3000, expenses: 2400 });
  assert.equal(partial.status, "progress");
  assert.equal(partial.savedCents, 60000);
  assert.equal(partial.remainingCents, 40000);
  assert.equal(partial.percent, 60);

  const deficit = computeMonthlySavingsProgress(autoGoal, "2026-12", { period: "2026-12", income: 2000, expenses: 2450.5 });
  assert.equal(deficit.status, "deficit");
  assert.equal(deficit.savedCents, 0);
  assert.equal(deficit.rawSurplusCents, -45050);

  const noIncome = computeMonthlySavingsProgress(autoGoal, "2026-12", { period: "2026-12", income: null, expenses: 500 });
  assert.equal(noIncome.status, "no_income");

  const manualGoal = { id: "ms-2", name: "Economia manual", target: 500, kind: "monthly_savings" as const, savingsMode: "manual" as const, monthlyDeposits: { "2026-11": 250 } };
  const updatedDeposits = addMonthlyDeposit(manualGoal.monthlyDeposits, "2026-11", 12550);
  assert.equal(updatedDeposits["2026-11"], 375.5);
  const manualWithDeposits = { ...manualGoal, monthlyDeposits: addMonthlyDeposit(updatedDeposits, "2026-12", 50000) };

  const hist = computeMonthlySavingsHistory(manualWithDeposits, ["2026-10", "2026-11", "2026-12"], (period) => ({ period, income: null, expenses: 0 }), 6);
  assert.equal(hist.length, 3);
  assert.equal(hist[0].status, "progress");
  assert.equal(hist[1].savedCents, 37550);
  assert.equal(hist[2].status, "met");

  const linePct = computeMonthlySavingsTargetLinePct(hist, 50000);
  assert.ok(linePct > 0 && linePct <= 100);
  assert.equal(computeMonthlySavingsTargetLinePct([], 0), 0);
});

test("budgetAlerts evaluates 80%/100% thresholds in integer cents and deduplicates escalation notifications", async () => {
  const {
    evaluateBudgetAlerts,
    shouldNotifyBudgetEscalation,
    formatBudgetAlertNotification
  } = await import("./budgetAlerts");

  // 79.99% stays ok (exact integer check prevents float rounding to 80%)
  const justBelow = evaluateBudgetAlerts({
    period: "2026-12",
    totalLimitCents: 100000,
    totalSpentCents: 79999,
    categories: [{ budgetId: "b1", categoryId: "food", categoryName: "Alimentação", limitCents: 100000, spentCents: 79999 }]
  });
  assert.equal(justBelow.overallLevel, "ok");
  assert.equal(justBelow.hasAlerts, false);
  assert.equal(justBelow.highestLevel, "ok");

  // Exactly 80% triggers warning
  const atWarning = evaluateBudgetAlerts({
    period: "2026-12",
    totalLimitCents: 100000,
    totalSpentCents: 80000,
    categories: [{ budgetId: "b1", categoryId: "food", categoryName: "Alimentação", limitCents: 100000, spentCents: 80000 }]
  });
  assert.equal(atWarning.overallLevel, "warning");
  assert.equal(atWarning.warningCount, 1);
  assert.equal(atWarning.exceededCount, 0);
  assert.equal(atWarning.hasAlerts, true);

  // Mixed category alerts sort exceeded before warning
  const mixed = evaluateBudgetAlerts({
    period: "2026-12",
    totalLimitCents: 200000,
    totalSpentCents: 215000,
    categories: [
      { budgetId: "b1", categoryId: "leisure", categoryName: "Lazer", limitCents: 50000, spentCents: 45000 },
      { budgetId: "b2", categoryId: "food", categoryName: "Alimentação", limitCents: 100000, spentCents: 120000 },
      { budgetId: "b3", categoryId: "home", categoryName: "Moradia", limitCents: 50000, spentCents: 50000 }
    ]
  });
  assert.equal(mixed.overallLevel, "exceeded");
  assert.equal(mixed.overallReachedExact, false);
  assert.equal(mixed.totalOverCents, 15000);
  assert.equal(mixed.exceededCount, 2);
  assert.equal(mixed.warningCount, 1);
  assert.equal(mixed.alertCategories[0].categoryId, "food");
  assert.equal(mixed.alertCategories[1].categoryId, "home");
  assert.equal(mixed.alertCategories[1].reachedExact, true);
  assert.equal(mixed.alertCategories[2].categoryId, "leisure");

  // Escalation rules
  assert.equal(shouldNotifyBudgetEscalation("ok", "warning"), true);
  assert.equal(shouldNotifyBudgetEscalation("warning", "exceeded"), true);
  assert.equal(shouldNotifyBudgetEscalation("warning", "warning"), false);
  assert.equal(shouldNotifyBudgetEscalation("exceeded", "warning"), false);

  const fmt = (cents: number) => `R$ ${(cents / 100).toFixed(2).replace(".", ",")}`;
  const firstNotice = formatBudgetAlertNotification(atWarning, {}, fmt, "Dezembro de 2026");
  assert.ok(firstNotice);
  assert.equal(firstNotice?.level, "warning");
  assert.match(firstNotice!.message, /80%/);

  // Same level does not re-notify
  assert.equal(formatBudgetAlertNotification(atWarning, firstNotice!.nextLevels, fmt, "Dezembro de 2026"), null);

  // Escalation to exceeded notifies again
  const escalated = formatBudgetAlertNotification(mixed, firstNotice!.nextLevels, fmt, "Dezembro de 2026");
  assert.ok(escalated);
  assert.equal(escalated?.level, "exceeded");
  assert.match(escalated!.message, /ultrapassado/i);
});

test("categoryRules matches accent-insensitively, prioritizes rules over history, and leaves categorized items untouched", async () => {
  const {
    normalizeMatchText,
    matchCategoryRule,
    suggestCategoryFromHistory,
    upsertCategoryRule,
    removeCategoryRule,
    applyRulesToTransactions,
    suggestRuleKeyword
  } = await import("./categoryRules");

  assert.equal(normalizeMatchText("  Café  São  Paulo  "), "cafe sao paulo");
  assert.equal(suggestRuleKeyword("Relógio 4/5"), "Relógio");

  const valid = new Set(["food", "transport", "leisure"]);
  let rules = upsertCategoryRule([], { keyword: "cafe", categoryId: "food", natureza: "Essencial", nowMs: 100 });
  rules = upsertCategoryRule(rules, { keyword: "cafe aeroporto", categoryId: "leisure", nowMs: 200 });
  rules = upsertCategoryRule(rules, { keyword: "CAFE", categoryId: "food", natureza: "Estilo de vida", nowMs: 300 });
  assert.equal(rules.length, 2); // deduplicated by normalized keyword

  // Longest matching keyword wins
  assert.equal(matchCategoryRule("Compra no Café Aeroporto", rules, valid)?.categoryId, "leisure");
  assert.equal(matchCategoryRule("Café da manhã", rules, valid)?.natureza, "Estilo de vida");

  // Precedence: explicit rule beats history; history fallback uses latest match
  const history = [
    { type: "expense", description: "Café da padaria", category: "transport", date: "2026-12-20", createdAt: 10 },
    { type: "expense", description: "Uber Centro", category: "transport", date: "2026-12-22", createdAt: 20 },
    { type: "expense", description: "Uber Aeroporto", category: "leisure", date: "2026-12-25", createdAt: 30 }
  ];
  const fromRule = suggestCategoryFromHistory("Café expresso", rules, history, valid);
  assert.equal(fromRule?.source, "rule");
  assert.equal(fromRule?.categoryId, "food");

  const fromHistory = suggestCategoryFromHistory("Uber", rules, history, valid);
  assert.equal(fromHistory?.source, "history");
  assert.equal(fromHistory?.categoryId, "leisure"); // most recent

  // Bulk apply touches only uncategorized expenses
  const applied = applyRulesToTransactions(
    [
      { id: "e1", type: "expense", description: "Café manhã", category: "uncategorized" },
      { id: "e2", type: "expense", description: "Café almoço", category: "transport" },
      { id: "e3", type: "income", description: "Reembolso café", category: "" }
    ],
    rules,
    valid
  );
  assert.equal(applied.updatedCount, 1);
  assert.equal(applied.matches[0].id, "e1");
  assert.equal(applied.matches[0].categoryId, "food");

  const remaining = removeCategoryRule(rules, rules[0].id);
  assert.equal(remaining.length, 1);
});

test("filterTransactionsList unclassifiedOnly returns uncategorized or estimated expenses only", async () => {
  const { filterTransactionsList } = await import("./expenseInsights");

  const candidates = [
    { id: "u1", period: "2026-12", type: "expense" as const, allocation: "me", categoryId: "uncategorized", bankKey: "itau", amountCents: 1000, searchText: "Sem cat" },
    { id: "u2", period: "2026-12", type: "expense" as const, allocation: "unknown", categoryId: "food", bankKey: "itau", amountCents: 2000, searchText: "Estimada", isEstimated: true },
    { id: "u3", period: "2026-12", type: "expense" as const, allocation: "me", categoryId: "food", bankKey: "itau", amountCents: 3000, searchText: "Classificada", isEstimated: false },
    { id: "u4", period: "2026-12", type: "income" as const, allocation: "me", categoryId: "", bankKey: "itau", amountCents: 4000, searchText: "Receita" }
  ];

  const result = filterTransactionsList(candidates, { period: "2026-12", unclassifiedOnly: true });
  assert.equal(result.hasActiveFilters, true);
  assert.deepEqual(result.items.map((item) => item.id), ["u1", "u2"]);
});

test("evaluateBudgetAlerts respects custom warningThresholdPct", async () => {
  const { evaluateBudgetAlerts } = await import("./budgetAlerts");

  const defaultReport = evaluateBudgetAlerts({
    period: "2026-12",
    totalLimitCents: 100000,
    totalSpentCents: 72000,
    categories: [{ budgetId: "b1", categoryId: "food", categoryName: "Alimentação", limitCents: 100000, spentCents: 72000 }]
  });
  assert.equal(defaultReport.overallLevel, "ok");

  const customReport = evaluateBudgetAlerts({
    period: "2026-12",
    totalLimitCents: 100000,
    totalSpentCents: 72000,
    warningThresholdPct: 70,
    categories: [{ budgetId: "b1", categoryId: "food", categoryName: "Alimentação", limitCents: 100000, spentCents: 72000 }]
  });
  assert.equal(customReport.overallLevel, "warning");
  assert.equal(customReport.warningCount, 1);
  assert.equal(customReport.alertCategories[0].level, "warning");
});

test("investmentAnalytics computes type goals with deadlines, monthly pace, and backward-reconstructed monthly growth series", async () => {
  const {
    normalizeInvestmentTypeKey,
    upsertInvestmentTypeGoal,
    removeInvestmentTypeGoal,
    computeInvestmentTypeGoalsProgress,
    computeInvestmentGrowthSeries
  } = await import("./investmentAnalytics");

  assert.equal(normalizeInvestmentTypeKey("  Poupança  "), "poupanca");
  assert.equal(normalizeInvestmentTypeKey("Renda fixa"), "renda fixa");

  // Upsert deduplicates case/accent-insensitively
  let goals = upsertInvestmentTypeGoal([], {
    type: "Renda fixa",
    targetCents: 1000000,
    dueDate: "2027-06-30",
    nowMs: 100
  });
  goals = upsertInvestmentTypeGoal(goals, {
    type: "renda fixa",
    targetCents: 1200000,
    dueDate: "2027-06-30",
    note: "Aposentadoria",
    nowMs: 200
  });
  goals = upsertInvestmentTypeGoal(goals, {
    type: "Reserva",
    targetCents: 500000,
    dueDate: "2027-02-28",
    nowMs: 300
  });
  goals = upsertInvestmentTypeGoal(goals, {
    type: "Poupança",
    targetCents: 200000,
    dueDate: "2026-10-15",
    nowMs: 400
  });
  assert.equal(goals.length, 3);

  const progress = computeInvestmentTypeGoalsProgress({
    assets: [
      { id: "a1", type: "Renda fixa", valueCents: 600000 },
      { id: "a2", type: "renda fixa", valueCents: 200000 },
      { id: "a3", type: "Reserva", valueCents: 550000 },
      { id: "a4", type: "Poupança", valueCents: 100000 }
    ],
    goals,
    todayIso: "2026-12-30"
  });

  // Sort order: overdue -> on-track -> no-deadline -> reached
  assert.deepEqual(progress.map((p) => p.type), ["Poupança", "Renda fixa", "Reserva"]);

  const overdue = progress[0];
  assert.equal(overdue.status, "overdue");
  assert.equal(overdue.remainingCents, 100000);
  assert.equal(overdue.percent, 50);
  assert.equal(overdue.barPercent, 50);

  const onTrack = progress[1];
  assert.equal(onTrack.status, "on-track");
  assert.equal(onTrack.assetCount, 2);
  assert.equal(onTrack.currentCents, 800000);
  assert.equal(onTrack.remainingCents, 400000);
  assert.equal(onTrack.monthsRemaining, 6);
  assert.equal(onTrack.requiredMonthlyCents, Math.ceil(400000 / 6));

  const reached = progress[2];
  assert.equal(reached.status, "reached");
  assert.equal(reached.remainingCents, 0);
  assert.equal(reached.barPercent, 100);
  assert.equal(reached.percent, 110);

  const afterRemove = removeInvestmentTypeGoal(goals, "POUPANÇA");
  assert.equal(afterRemove.length, 2);

  // Growth series reconstructs backwards so final point always equals currentTotalCents
  const series = computeInvestmentGrowthSeries({
    currentTotalCents: 1450000,
    todayIso: "2026-12-30",
    movements: [
      { date: "2026-09-10", amountCents: 500000 },
      { date: "2026-10-15", amountCents: 300000 },
      { date: "2026-12-05", amountCents: 250000 },
      { date: "2026-12-20", amountCents: 100000 },
      { date: "2027-01-10", amountCents: 999999 } // future movement ignored
    ]
  });
  assert.equal(series.hasMultipleMonths, true);
  assert.deepEqual(series.points.map((p) => p.period), ["2026-09", "2026-10", "2026-11", "2026-12"]);
  assert.deepEqual(series.points.map((p) => p.balanceCents), [800000, 1100000, 1100000, 1450000]);
  assert.equal(series.points[3].deltaCents, 350000);
  assert.equal(series.points[3].movementCount, 2);
  assert.equal(series.totalGrowthCents, 650000);
  assert.equal(series.points[2].movementCount, 0); // continuous month gap preserved

  // Empty movements yields single honest current month point
  const single = computeInvestmentGrowthSeries({
    currentTotalCents: 250000,
    movements: [],
    todayIso: "2026-12-30"
  });
  assert.equal(single.hasMultipleMonths, false);
  assert.equal(single.points.length, 1);
  assert.equal(single.points[0].balanceCents, 250000);
});

test("incomeBalance auto-applies, reverts, and guards Pix and cash income updates", () => {
  const bankNames: Record<string, string> = { "bank-itau": "Itaú", "bank-nubank": "Nubank" };
  const bankName = (id: string, fallback?: string) => bankNames[id] || fallback || id;
  const store = {
    bankAccounts: [
      { id: "acc-itau", bankId: "bank-itau", name: "Conta Corrente", amount: 1000.25 },
      { id: "acc-nubank", bankId: "bank-nubank", name: "Principal", amount: 500 }
    ],
    balances: [] as Array<{ id: string; name: string; amount?: number }>,
    primaryBankAccountId: "acc-nubank"
  };

  // 1) New received Pix income adds exact cents to Itaú
  const pixIncome = {
    type: "income",
    status: "received",
    paymentMethod: "pix",
    amount: 250.75,
    bankId: "bank-itau",
    bankAccountId: "acc-itau"
  };
  assert.equal(shouldApplyIncomeBalanceOnSave(null, pixIncome), true);
  const pixApplied = applyIncomeToBalances(store, pixIncome, bankName);
  assert.equal(pixApplied.applied, true);
  assert.equal(pixApplied.target?.label, "Itaú");
  assert.equal(store.bankAccounts[0].amount, 1251);
  assert.equal(hasTrackedIncomeBalance({ ...pixIncome, ...pixApplied.meta }), true);

  // 2) Edit tracked Pix income: revert old from Itaú, apply new to Nubank
  const oldTracked = { ...pixIncome, ...pixApplied.meta };
  const reverted = revertIncomeFromBalances(store, oldTracked);
  assert.equal(reverted.reverted, true);
  assert.equal(store.bankAccounts[0].amount, 1000.25);

  const editedPix = {
    type: "income",
    status: "received",
    paymentMethod: "pix",
    amount: 300.5,
    bankId: "bank-nubank",
    bankAccountId: "acc-nubank"
  };
  assert.equal(shouldApplyIncomeBalanceOnSave(oldTracked, editedPix), true);
  const editedApplied = applyIncomeToBalances(store, editedPix, bankName);
  assert.equal(editedApplied.applied, true);
  assert.equal(store.bankAccounts[1].amount, 800.5);

  // 3) New received cash income creates Carteira wallet balance if missing
  const cashIncome = {
    type: "income",
    status: "received",
    paymentMethod: "cash",
    amount: 120.4
  };
  const cashApplied = applyIncomeToBalances(store, cashIncome, bankName);
  assert.equal(cashApplied.applied, true);
  assert.equal(cashApplied.target?.id, "wallet");
  assert.equal(store.balances.length, 1);
  assert.equal(store.balances[0].amount, 120.4);

  // 4) Pending ("due") income does NOT alter balance until marked received
  const dueIncome = {
    type: "income",
    status: "due",
    paymentMethod: "pix",
    amount: 400,
    bankId: "bank-itau",
    bankAccountId: "acc-itau"
  };
  assert.equal(shouldApplyIncomeBalanceOnSave(null, dueIncome), false);
  const dueResult = applyIncomeToBalances(store, dueIncome, bankName);
  assert.equal(dueResult.applied, false);
  assert.equal(store.bankAccounts[0].amount, 1000.25);

  // Transitioning pending -> received applies cleanly
  const nowReceived = { ...dueIncome, status: "received" };
  assert.equal(shouldApplyIncomeBalanceOnSave(dueIncome, nowReceived), true);

  // 5) Editing an already-received legacy income without tracking metadata must NOT double-add
  const legacyReceived = {
    type: "income",
    status: "received",
    paymentMethod: "pix",
    amount: 500,
    bankId: "bank-itau",
    bankAccountId: "acc-itau"
  };
  assert.equal(hasTrackedIncomeBalance(legacyReceived), false);
  assert.equal(shouldApplyIncomeBalanceOnSave(legacyReceived, { ...legacyReceived, amount: 520 }), false);

  // 6) Reverting cash income subtracts exact cents back to 0
  const cashReverted = revertIncomeFromBalances(store, { ...cashIncome, ...cashApplied.meta });
  assert.equal(cashReverted.reverted, true);
  assert.equal(store.balances[0].amount, 0);
});

