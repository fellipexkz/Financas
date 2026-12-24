import type { FinanceData } from "./data";
import type {
  ExpenseSplitDebtorInput,
  ExpenseSplitValidationResult,
  InitialSyncDecision,
  InvestmentDistributionResult,
  SyncConflictInfo,
  SyncResolution,
  SyncSnapshotSummary,
  SyncStatusKind
} from "../lib/syncLogic";
import type { PWAInstallState } from "../lib/pwaInstall";

export interface SyncActionsController {
  syncNow: () => Promise<void>;
  useCloudVersion: () => Promise<void>;
  useLocalVersion: () => Promise<void>;
  downloadLocalBackup: () => void;
}

export interface FinancasCloudBridge {
  uid: string;
  email: string;
  isLocalOnly?: boolean;
  onRequestLogin?: () => void;
  seed: FinanceData;
  iconMarkup: (name: string) => string;
  fetchRemote: () => Promise<Record<string, unknown> | null>;
  saveRemote: (
    data: FinanceData,
    clientUpdatedAt: number,
    options?: { isCreate?: boolean; resetAt?: number }
  ) => Promise<void>;
  subscribeRemote: (
    onData: (
      remote: Record<string, unknown> | null,
      hasPendingWrites: boolean,
      fromCache: boolean
    ) => void,
    onError: (error: unknown) => void
  ) => () => void;
  extractFinanceDataFromRemote: (remote: Record<string, unknown>) => FinanceData;
  extractRemoteTimestampMs: (remote: Record<string, unknown> | null | undefined) => number;
  hasFinancialDataContent: (source: Partial<FinanceData> | null | undefined) => boolean;
  resolveSyncConflict: (params: {
    localExists: boolean;
    localHasData: boolean;
    localUpdatedAt: number;
    remoteExists: boolean;
    remoteHasData: boolean;
    remoteClientUpdatedAt: number;
    remoteResetAt?: number;
  }) => SyncResolution;
  detectSyncConflict: (params: {
    localExists: boolean;
    localHasData: boolean;
    localDirty: boolean;
    localUpdatedAt: number;
    lastSyncedRemoteStamp: number;
    remoteExists: boolean;
    remoteHasData: boolean;
    remoteStamp: number;
    remoteResetAt?: number;
  }) => InitialSyncDecision;
  computeSnapshotSummary: (
    source: Partial<FinanceData> | null | undefined,
    updatedAtMs: number
  ) => SyncSnapshotSummary;
  computeInvestmentDistribution: (
    assets: any[],
    mode: "institution" | "category",
    resolveLabel: (asset: any) => string,
    resolveValueCents: (asset: any) => number
  ) => InvestmentDistributionResult;
  splitEvenlyCents: (totalCents: number, count: number) => number[];
  validateExpenseSplit: (params: {
    totalCents: number;
    personalCents: number;
    personalInvalid?: boolean;
    debtors: ExpenseSplitDebtorInput[];
  }) => ExpenseSplitValidationResult;
  linkedReceivableIdsOf: (
    item: { linkedReceivableId?: string; linkedReceivableIds?: string[] } | null | undefined
  ) => string[];
  onSyncState: (state: SyncStatusKind, detail?: string, lastSyncedAtMs?: number) => void;
  onConflictChange?: (conflict: SyncConflictInfo | null) => void;
  onRegisterSyncActions?: (actions: SyncActionsController) => void;
  getPWAInstallState?: () => PWAInstallState;
  subscribePWAInstall?: (listener: (state: PWAInstallState) => void) => () => void;
  triggerPWAInstall?: () => Promise<boolean>;
}

import { mountFinancasApp as rawMountFinancasApp } from "./engine.js";

export function mountFinancasApp(bridge: FinancasCloudBridge): () => void {
  return rawMountFinancasApp(bridge) as () => void;
}
