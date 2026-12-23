import type { FinanceData } from "./data";
import type { SyncResolution } from "../lib/syncLogic";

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
    onData: (remote: Record<string, unknown> | null, hasPendingWrites: boolean) => void,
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
  onSyncState: (state: "syncing" | "synced" | "offline" | "error" | "local") => void;
}

import { mountFinancasApp as rawMountFinancasApp } from "./engine.js";

export function mountFinancasApp(bridge: FinancasCloudBridge): () => void {
  return rawMountFinancasApp(bridge) as () => void;
}
