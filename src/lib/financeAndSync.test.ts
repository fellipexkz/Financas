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
  ALLOWED_FINANCE_KEYS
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
