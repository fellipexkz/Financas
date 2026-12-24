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


