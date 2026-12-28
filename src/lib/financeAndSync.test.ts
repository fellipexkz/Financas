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
