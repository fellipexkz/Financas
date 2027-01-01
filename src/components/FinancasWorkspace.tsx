import { useEffect, useRef, useState } from "react";
import type { User } from "firebase/auth";
import {
  clearCachedDriveAccessToken,
  fetchFinanceDocumentFromServer,
  getCachedDriveAccessToken,
  requestGoogleDriveAccessToken,
  saveFinanceDocument,
  signOutUser,
  subscribeFinanceDocument,
  testConnection
} from "../lib/firebase";
import {
  buildDailyDriveBackupFilename,
  daysSinceBackup,
  formatBackupDateTime,
  formatLastBackupLabel,
  isAutoBackupDue,
  isBackupOverdueAlert
} from "../lib/backupMeta";
import {
  deleteDriveBackups as deleteDriveBackupsApi,
  DriveAuthError,
  findOrCreateBackupFolder,
  listDriveBackups as listDriveBackupsApi,
  uploadBackupToDrive as uploadBackupToDriveApi
} from "../lib/googleDrive";
import {
  computeInvestmentDistribution,
  computeSnapshotSummary,
  detectSyncConflict,
  extractFinanceDataFromRemote,
  extractRemoteTimestampMs,
  fromCents,
  hasFinancialDataContent,
  linkedReceivableIdsOf,
  resolveSyncConflict,
  splitEvenlyCents,
  validateExpenseSplit,
  type SyncConflictInfo,
  type SyncSnapshotSummary,
  type SyncStatusKind
} from "../lib/syncLogic";
import { FINANCAS_SEED } from "../legacy/data";
import { materialIconMarkup } from "../lib/icons";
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
  paymentMethodLabel
} from "../lib/cardMethods";
import {
  getPWAInstallState,
  subscribePWAInstall,
  triggerPWAInstall
} from "../lib/pwaInstall";
import {
  computeDueAlerts,
  diffDaysISO,
  formatDueRelativeLabel
} from "../lib/commitments";
import {
  computeMonthComparison,
  filterTransactionsList
} from "../lib/expenseInsights";
import {
  evaluateBudgetAlerts,
  formatBudgetAlertNotification
} from "../lib/budgetAlerts";
import {
  applyRulesToTransactions,
  matchCategoryRule,
  normalizeMatchText,
  removeCategoryRule,
  suggestCategoryFromHistory,
  suggestRuleKeyword,
  upsertCategoryRule
} from "../lib/categoryRules";
import {
  applyIncomeToBalances,
  hasTrackedIncomeBalance,
  revertIncomeFromBalances,
  shouldApplyIncomeBalanceOnSave
} from "../lib/incomeBalance";
import { BrandMarkIcon } from "./BrandMarkIcon";
import {
  mountFinancasApp,
  type FinancasCloudBridge,
  type SyncActionsController
} from "../legacy/mountEngine";
import { sanitizeNumericByKind } from "../lib/inputValidation";
import {
  CATEGORY_COLOR_OPTIONS,
  DEFAULT_INCOME_CATEGORIES,
  EXPENSE_GROUP_OPTIONS,
  categoryGroupLabel,
  defaultCategoryColor,
  filterCategoriesByKind,
  incomeCategoryLabel,
  incomeCategoryOptions,
  isCustomCategory,
  normalizeCategoryKind,
  validateCustomCategoryName
} from "../lib/categories";
import {
  computeCumulativeSeries,
  computeDailyCashflowSeries,
  computeDonutSegments,
  computeGoalProgressSeries,
  computeLineChartGeometry,
  computeSalaryForecastSeries,
  computeShareItems,
  niceChartMaxCents
} from "../lib/charts";

const SIDEBAR_PREF_KEY = "financas-sidebar-collapsed";
const COMPACT_MEDIA_QUERY = "(max-width: 1199px)";

function readSavedSidebarCollapsed(): boolean | null {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_PREF_KEY);
    if (raw === "1") return true;
    if (raw === "0") return false;
    return null;
  } catch {
    return null;
  }
}

function getInitialSidebarCollapsed(): boolean {
  const saved = readSavedSidebarCollapsed();
  if (saved !== null) return saved;
  try {
    return Boolean(window.matchMedia?.(COMPACT_MEDIA_QUERY).matches);
  } catch {
    return false;
  }
}

interface Props {
  mode: "cloud" | "guest";
  user?: User | null;
  onRequestLogin?: () => void;
}

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const SYNC_DATE_TIME = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit"
});

function formatSyncTimestamp(ms: number): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return "Ainda não sincronizado";
  return SYNC_DATE_TIME.format(new Date(ms));
}

function syncMetaFor(state: SyncStatusKind): {
  icon: string;
  label: string;
  detail: string;
} {
  switch (state) {
    case "synced":
      return {
        icon: "cloud_done",
        label: "Sincronizado",
        detail: "Sincronização em tempo real ativa entre este dispositivo, PC e celular."
      };
    case "syncing":
      return {
        icon: "sync",
        label: "Sincronizando…",
        detail: "Verificando e enviando alterações para a nuvem."
      };
    case "conflict":
      return {
        icon: "warning",
        label: "Conflito detectado",
        detail: "Há alterações pendentes neste aparelho e também na nuvem. Escolha qual versão manter."
      };
    case "offline":
      return {
        icon: "cloud_off",
        label: "Offline / Pendente",
        detail: "Alterações salvas localmente. Serão enviadas assim que a conexão voltar."
      };
    case "error":
      return {
        icon: "cloud_off",
        label: "Pendente",
        detail: "Não foi possível concluir a sincronização agora. Tente novamente."
      };
    case "local":
    default:
      return {
        icon: "hard_drive",
        label: "Modo local",
        detail: "Dados salvos apenas neste navegador. Entre com sua conta para sincronizar entre dispositivos."
      };
  }
}

function ConflictSnapshotCard({
  title,
  badge,
  iconName,
  snapshot,
  tone
}: {
  title: string;
  badge: string;
  iconName: string;
  snapshot: SyncSnapshotSummary;
  tone: "local" | "remote";
}) {
  return (
    <section className={`conflict-side-card is-${tone}`}>
      <header className="conflict-side-head">
        <div className="conflict-side-title">
          <span className="material-symbols-outlined" aria-hidden="true">{iconName}</span>
          <strong>{title}</strong>
        </div>
        <span className="conflict-side-badge">{badge}</span>
      </header>
      <div className="conflict-side-time">
        <span>Última alteração</span>
        <strong>{formatSyncTimestamp(snapshot.updatedAtMs)}</strong>
      </div>
      <div className="conflict-metrics">
        <div>
          <span>Saldo total</span>
          <strong>{BRL.format(fromCents(snapshot.netWorthCents))}</strong>
        </div>
        <div>
          <span>Lançamentos</span>
          <strong>{snapshot.transactionCount}</strong>
        </div>
      </div>
      <div className="conflict-recent">
        <span className="conflict-recent-label">Últimos 3 itens alterados</span>
        {snapshot.recentItems.length ? (
          <ul>
            {snapshot.recentItems.map((item, idx) => (
              <li key={`${tone}-${idx}-${item.title}`}>
                <div>
                  <strong>{item.title}</strong>
                  <small>{item.subtitle}</small>
                </div>
                {item.valueLabel ? <time>{item.valueLabel}</time> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="conflict-empty-recent">Nenhum item recente registrado.</p>
        )}
      </div>
    </section>
  );
}

export function FinancasWorkspace({ mode, user = null, onRequestLogin }: Props) {
  const isGuest = mode === "guest" || !user;
  const effectiveUid = isGuest ? "guest" : user.uid;
  const effectiveEmail = isGuest ? "" : user.email || "";

  const [syncState, setSyncState] = useState<SyncStatusKind>(isGuest ? "local" : "syncing");
  const [lastSyncedAtMs, setLastSyncedAtMs] = useState<number>(0);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [conflict, setConflict] = useState<SyncConflictInfo | null>(null);
  const [conflictModalOpen, setConflictModalOpen] = useState(false);
  const [resolving, setResolving] = useState<"" | "cloud" | "local">("");
  const [signingOut, setSigningOut] = useState(false);
  const [fabOpen, setFabOpen] = useState(false);
  const [mobileAccountOpen, setMobileAccountOpen] = useState(false);
  const [mobileTopbarHidden, setMobileTopbarHidden] = useState(false);
  const [sidebarManualPref, setSidebarManualPref] = useState<boolean | null>(() => readSavedSidebarCollapsed());
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => getInitialSidebarCollapsed());

  const actionsRef = useRef<SyncActionsController | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const mobileAccountRef = useRef<HTMLDivElement | null>(null);

  const initials = isGuest
    ? "L"
    : (user?.displayName || user?.email || "U")
        .trim()
        .charAt(0)
        .toLocaleUpperCase("pt-BR");

  useEffect(() => {
    if (!isGuest) {
      void testConnection();
    }
    const bridge: FinancasCloudBridge = {
      uid: effectiveUid,
      email: effectiveEmail,
      isLocalOnly: isGuest,
      onRequestLogin,
      seed: FINANCAS_SEED,
      iconMarkup: materialIconMarkup,
      fetchRemote: isGuest
        ? async () => null
        : () => fetchFinanceDocumentFromServer(effectiveUid),
      saveRemote: isGuest
        ? async () => {}
        : (data, clientUpdatedAt, options) =>
            saveFinanceDocument(effectiveUid, data, clientUpdatedAt, options),
      subscribeRemote: isGuest
        ? () => () => {}
        : (onData, onError) => subscribeFinanceDocument(effectiveUid, onData, onError),
      extractFinanceDataFromRemote,
      extractRemoteTimestampMs,
      hasFinancialDataContent,
      resolveSyncConflict,
      detectSyncConflict,
      computeSnapshotSummary,
      computeInvestmentDistribution,
      splitEvenlyCents,
      validateExpenseSplit,
      linkedReceivableIdsOf,
      onSyncState: (state, _detail, syncedAt) => {
        setSyncState(state);
        if (typeof syncedAt === "number" && syncedAt > 0) {
          setLastSyncedAtMs(syncedAt);
        }
      },
      onConflictChange: (nextConflict) => {
        setConflict(nextConflict);
        setConflictModalOpen(Boolean(nextConflict));
        if (!nextConflict) setResolving("");
      },
      onRegisterSyncActions: (actions) => {
        actionsRef.current = actions;
      },
      getPWAInstallState,
      subscribePWAInstall,
      triggerPWAInstall,
      buildDailyDriveBackupFilename,
      formatLastBackupLabel,
      formatBackupDateTime,
      daysSinceBackup,
      isBackupOverdueAlert,
      isAutoBackupDue,
      hasDriveToken: isGuest ? () => false : () => Boolean(getCachedDriveAccessToken()),
      uploadBackupToDrive: isGuest
        ? undefined
        : async (fileName, jsonContent, interactive) => {
            let token = getCachedDriveAccessToken();
            if (!token) {
              if (!interactive) {
                throw new DriveAuthError("Autorize o Google Drive para enviar o backup automático.");
              }
              token = await requestGoogleDriveAccessToken();
            }
            try {
              return await uploadBackupToDriveApi(token, fileName, jsonContent);
            } catch (error) {
              if (error instanceof DriveAuthError) {
                clearCachedDriveAccessToken();
                if (interactive) {
                  const freshToken = await requestGoogleDriveAccessToken();
                  return await uploadBackupToDriveApi(freshToken, fileName, jsonContent);
                }
              }
              throw error;
            }
          },
      listDriveBackups: isGuest
        ? undefined
        : async () => {
            let token = getCachedDriveAccessToken();
            if (!token) token = await requestGoogleDriveAccessToken();
            try {
              const folderId = await findOrCreateBackupFolder(token);
              const files = await listDriveBackupsApi(token, folderId);
              return { folderId, files };
            } catch (error) {
              if (error instanceof DriveAuthError) clearCachedDriveAccessToken();
              throw error;
            }
          },
      deleteDriveBackups: isGuest
        ? undefined
        : async (fileIds) => {
            let token = getCachedDriveAccessToken();
            if (!token) token = await requestGoogleDriveAccessToken();
            try {
              return await deleteDriveBackupsApi(token, fileIds);
            } catch (error) {
              if (error instanceof DriveAuthError) clearCachedDriveAccessToken();
              throw error;
            }
          },
      sanitizeNumericByKind,
      normalizeCardFunction,
      cardSupportsCredit,
      cardSupportsDebit,
      cardFunctionLabel,
      allowedPaymentMethodsForType,
      paymentMethodLabel,
      inferTransactionPaymentMethod,
      formatBankChipLabel,
      isPixEligibleAccountType,
      filterPixEligibleAccounts,
      DEFAULT_INCOME_CATEGORIES,
      EXPENSE_GROUP_OPTIONS,
      CATEGORY_COLOR_OPTIONS,
      normalizeCategoryKind,
      isCustomCategory,
      filterCategoriesByKind,
      categoryGroupLabel,
      defaultCategoryColor,
      validateCustomCategoryName,
      incomeCategoryOptions,
      incomeCategoryLabel,
      niceChartMaxCents,
      computeShareItems,
      computeDonutSegments,
      computeCumulativeSeries,
      computeLineChartGeometry,
      computeSalaryForecastSeries,
      computeGoalProgressSeries,
      computeDailyCashflowSeries,
      diffDaysISO,
      formatDueRelativeLabel,
      computeDueAlerts,
      computeMonthComparison,
      filterTransactionsList,
      downloadFinancialReportPdf: async (report, filenameSlug) => {
        const mod = await import("../lib/pdfReport");
        return mod.downloadFinancialReportPdf(report, filenameSlug);
      },
      fetchBudgetRecommendations: async (payload) => {
        const mod = await import("../lib/budgetAdvisor");
        return mod.fetchBudgetRecommendations(payload);
      },
      evaluateBudgetAlerts,
      formatBudgetAlertNotification,
      normalizeMatchText,
      matchCategoryRule,
      suggestCategoryFromHistory,
      upsertCategoryRule,
      removeCategoryRule,
      applyRulesToTransactions,
      suggestRuleKeyword,
      hasTrackedIncomeBalance,
      shouldApplyIncomeBalanceOnSave,
      applyIncomeToBalances,
      revertIncomeFromBalances
    };

    const cleanup = mountFinancasApp(bridge);
    return () => {
      actionsRef.current = null;
      cleanup();
    };
  }, [effectiveUid, effectiveEmail, isGuest, onRequestLogin]);

  useEffect(() => {
    if (!fabOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFabOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fabOpen]);

  useEffect(() => {
    if (!popoverOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) {
        setPopoverOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPopoverOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [popoverOpen]);

  useEffect(() => {
    if (!mobileAccountOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (mobileAccountRef.current && !mobileAccountRef.current.contains(event.target as Node)) {
        setMobileAccountOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileAccountOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [mobileAccountOpen]);

  useEffect(() => {
    if (sidebarManualPref !== null) return;
    const mql = window.matchMedia?.(COMPACT_MEDIA_QUERY);
    if (!mql) return;
    const onChange = (event: MediaQueryListEvent) => {
      setSidebarCollapsed(event.matches);
    };
    setSidebarCollapsed(mql.matches);
    mql.addEventListener?.("change", onChange);
    return () => mql.removeEventListener?.("change", onChange);
  }, [sidebarManualPref]);

  useEffect(() => {
    const mobileQuery = window.matchMedia?.("(max-width: 820px)");
    let lastY = window.scrollY || 0;
    let rafId = 0;

    const handleScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const currentY = Math.max(0, window.scrollY || 0);
        if (!mobileQuery?.matches || fabOpen || mobileAccountOpen || currentY <= 48) {
          setMobileTopbarHidden(false);
          lastY = currentY;
          return;
        }
        const delta = currentY - lastY;
        if (delta > 8 && currentY > 72) {
          setMobileTopbarHidden(true);
          lastY = currentY;
        } else if (delta < -8) {
          setMobileTopbarHidden(false);
          lastY = currentY;
        }
      });
    };

    const handleResize = () => {
      if (!mobileQuery?.matches) setMobileTopbarHidden(false);
    };

    const handleNavReveal = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.("[data-page]")) {
        setMobileTopbarHidden(false);
      }
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    mobileQuery?.addEventListener?.("change", handleResize);
    document.addEventListener("click", handleNavReveal, true);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", handleScroll);
      mobileQuery?.removeEventListener?.("change", handleResize);
      document.removeEventListener("click", handleNavReveal, true);
    };
  }, [fabOpen, mobileAccountOpen]);

  useEffect(() => {
    if (fabOpen || mobileAccountOpen) {
      setMobileTopbarHidden(false);
    }
  }, [fabOpen, mobileAccountOpen]);

  const handleToggleSidebar = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      setSidebarManualPref(next);
      try {
        window.localStorage.setItem(SIDEBAR_PREF_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage quota/privacy errors
      }
      return next;
    });
  };

  const handleSignOut = async () => {
    setPopoverOpen(false);
    setMobileAccountOpen(false);
    if (isGuest) {
      onRequestLogin?.();
      return;
    }
    setSigningOut(true);
    try {
      await signOutUser();
    } finally {
      setSigningOut(false);
    }
  };

  const handleSyncNow = async () => {
    if (isGuest || !actionsRef.current) return;
    await actionsRef.current.syncNow();
  };

  const handleUseCloud = async () => {
    if (!actionsRef.current || resolving) return;
    setResolving("cloud");
    try {
      await actionsRef.current.useCloudVersion();
    } finally {
      setResolving("");
    }
  };

  const handleUseLocal = async () => {
    if (!actionsRef.current || resolving) return;
    setResolving("local");
    try {
      await actionsRef.current.useLocalVersion();
    } finally {
      setResolving("");
    }
  };

  const handleDownloadBackup = () => {
    actionsRef.current?.downloadLocalBackup();
  };

  const meta = syncMetaFor(syncState);
  const displayName = isGuest
    ? "Modo local"
    : user?.displayName || effectiveEmail.split("@")[0] || "Conta";

  return (
    <>
      <div className="app-shell">
        <aside className={`sidebar${sidebarCollapsed ? " is-compact" : ""}`} id="sidebar">
          <div className="sidebar-brand-row">
            <a className="brand" href="#" aria-label="Finanças, visão geral" title="Finanças" data-page="overview">
              <span className="brand-mark" aria-hidden="true">
                <BrandMarkIcon />
              </span>
              <span className="brand-copy">
                <strong>Finanças</strong>
                <small>controle pessoal</small>
              </span>
            </a>
            <button
              type="button"
              className="sidebar-collapse-toggle"
              onClick={handleToggleSidebar}
              aria-expanded={!sidebarCollapsed}
              aria-label={sidebarCollapsed ? "Expandir menu lateral" : "Compactar menu lateral"}
              title={sidebarCollapsed ? "Expandir menu" : "Compactar menu"}
            >
              <span className="material-symbols-outlined app-icon" aria-hidden="true">
                {sidebarCollapsed ? "left_panel_open" : "left_panel_close"}
              </span>
            </button>
          </div>

          <nav className="main-nav" aria-label="Navegação principal">
            <button className="nav-item active" data-page="overview" title="Visão geral" aria-label="Visão geral">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">dashboard</span>
              <span>Visão geral</span>
            </button>
            <button className="nav-item" data-page="expenses" title="Gastos e receitas" aria-label="Gastos e receitas">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">receipt_long</span>
              <span>Gastos e receitas</span>
            </button>
            <button className="nav-item" data-page="investments" title="Investimentos" aria-label="Investimentos">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">trending_up</span>
              <span>Investimentos</span>
            </button>
            <button className="nav-item" data-page="planning" title="Planejamento" aria-label="Planejamento">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">analytics</span>
              <span>Planejamento</span>
              <span className="nav-count hidden" id="nav-budget-alert-count"></span>
            </button>
            <button className="nav-item" data-page="commitments" title="Compromissos" aria-label="Compromissos">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">calendar_month</span>
              <span>Compromissos</span>
              <span className="nav-count hidden" id="nav-payment-count"></span>
            </button>
            <button className="nav-item" data-page="balances" title="Contas e cartões" aria-label="Contas e cartões">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">credit_card</span>
              <span>Contas e cartões</span>
            </button>
            <button className="nav-item" data-page="settings" title="Configurações" aria-label="Configurações">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">settings</span>
              <span>Configurações</span>
            </button>
          </nav>

          <div className="sidebar-bottom" ref={popoverRef}>
            {popoverOpen && (
              <div className="profile-sync-popover sidebar-sync-popover" role="dialog" aria-label="Menu da conta e sincronização">
                <div className="sync-popover-user">
                  <strong>{displayName}</strong>
                  <small>{isGuest ? "Dados locais · Este navegador" : effectiveEmail}</small>
                </div>

                <div className={`sync-popover-status is-${syncState}`}>
                  <span className={`material-symbols-outlined ${syncState === "syncing" ? "sync-spin" : ""}`} aria-hidden="true">
                    {meta.icon}
                  </span>
                  <div>
                    <strong>{meta.label}</strong>
                    <p>{meta.detail}</p>
                  </div>
                </div>

                {!isGuest && (
                  <div className="sync-popover-time">
                    <span>Última sincronização</span>
                    <strong>{formatSyncTimestamp(lastSyncedAtMs)}</strong>
                  </div>
                )}

                <div className="sync-popover-actions">
                  {conflict && !isGuest ? (
                    <button
                      type="button"
                      className="button button-primary"
                      onClick={() => {
                        setPopoverOpen(false);
                        setConflictModalOpen(true);
                      }}
                    >
                      <span className="material-symbols-outlined" aria-hidden="true">warning</span>
                      <span>Resolver conflito</span>
                    </button>
                  ) : !isGuest ? (
                    <button
                      type="button"
                      className="button button-primary"
                      onClick={handleSyncNow}
                      disabled={syncState === "syncing"}
                    >
                      <span className={`material-symbols-outlined ${syncState === "syncing" ? "sync-spin" : ""}`} aria-hidden="true">sync</span>
                      <span>Sincronizar agora</span>
                    </button>
                  ) : null}

                  <button
                    type="button"
                    className="button button-light"
                    onClick={handleSignOut}
                    disabled={signingOut}
                  >
                    <span className="material-symbols-outlined" aria-hidden="true">
                      {isGuest ? "login" : "logout"}
                    </span>
                    <span>{isGuest ? "Fazer login / Nuvem" : "Sair da conta"}</span>
                  </button>
                </div>
              </div>
            )}

            <button
              type="button"
              className={`sidebar-account sidebar-account-trigger is-${syncState} ${popoverOpen ? "is-open" : ""}`}
              onClick={() => setPopoverOpen((prev) => !prev)}
              aria-expanded={popoverOpen}
              aria-haspopup="dialog"
              aria-label={`Conta e sincronização: ${displayName}, ${meta.label}`}
              title={`${displayName} · ${isGuest ? "Neste navegador" : effectiveEmail}`}
            >
              <span className="sidebar-account-avatar" aria-hidden="true">
                {isGuest ? (
                  <span className="material-symbols-outlined" aria-hidden="true">hard_drive</span>
                ) : user?.photoURL ? (
                  <img src={user.photoURL} alt="" loading="lazy" decoding="async" width="36" height="36" referrerPolicy="no-referrer" />
                ) : (
                  initials
                )}
              </span>
              <span className="sidebar-account-copy">
                <strong>{displayName}</strong>
                <span className={`sidebar-account-status is-${syncState}`}>
                  {!isGuest && (
                    <span
                      className={`material-symbols-outlined ${syncState === "syncing" ? "sync-spin" : ""}`}
                      aria-hidden="true"
                    >
                      {meta.icon}
                    </span>
                  )}
                  <span>{isGuest ? "Neste navegador" : meta.label}</span>
                </span>
              </span>
              <span className="sidebar-account-chevron" aria-hidden="true">
                <span className="material-symbols-outlined">more_vert</span>
              </span>
            </button>
          </div>
        </aside>
        <div className="sidebar-backdrop" id="sidebar-backdrop" aria-hidden="true"></div>

        <div className="workspace">
          <header className={`topbar${mobileTopbarHidden ? " is-scroll-hidden" : ""}`}>
            <div className="mobile-top-left">
              <button
                type="button"
                className={`icon-button mobile-top-add${fabOpen ? " is-open" : ""}`}
                aria-label={fabOpen ? "Fechar atalhos" : "Adicionar gasto ou receita"}
                aria-expanded={fabOpen}
                aria-haspopup="menu"
                onClick={() => {
                  setMobileAccountOpen(false);
                  setFabOpen((prev) => !prev);
                }}
              >
                <span className="material-symbols-outlined app-icon" aria-hidden="true">
                  {fabOpen ? "close" : "add"}
                </span>
              </button>
              {fabOpen && (
                <div className="mobile-quick-menu" role="menu" aria-label="Ações rápidas">
                  <button
                    type="button"
                    role="menuitem"
                    className="mobile-quick-item"
                    data-action="quick-expense-simple"
                    onClick={() => setFabOpen(false)}
                  >
                    <span className="fab-menu-icon is-expense" aria-hidden="true">
                      <span className="material-symbols-outlined">bolt</span>
                    </span>
                    <span>Gasto rápido</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="mobile-quick-item"
                    data-action="quick-add-income"
                    onClick={() => setFabOpen(false)}
                  >
                    <span className="fab-menu-icon is-income" aria-hidden="true">
                      <span className="material-symbols-outlined">arrow_upward</span>
                    </span>
                    <span>Receita rápida</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="mobile-quick-item"
                    data-action="add-transaction"
                    onClick={() => setFabOpen(false)}
                  >
                    <span className="fab-menu-icon is-neutral" aria-hidden="true">
                      <span className="material-symbols-outlined">edit_note</span>
                    </span>
                    <span>Lançamento completo</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="mobile-quick-item"
                    data-page="commitments"
                    data-tab="invoices"
                    onClick={() => setFabOpen(false)}
                  >
                    <span className="fab-menu-icon is-neutral" aria-hidden="true">
                      <span className="material-symbols-outlined">receipt_long</span>
                    </span>
                    <span>Conferir faturas</span>
                  </button>
                </div>
              )}
            </div>

            <a className="mobile-top-brand" href="#" data-page="overview" aria-label="Finanças, visão geral">
              <span className="brand-mark" aria-hidden="true">
                <BrandMarkIcon />
              </span>
              <strong>Finanças</strong>
            </a>

            <div className="mobile-top-right" ref={mobileAccountRef}>
              <button
                type="button"
                className={`mobile-top-account is-${syncState}${mobileAccountOpen ? " is-open" : ""}`}
                onClick={() => {
                  setFabOpen(false);
                  setMobileAccountOpen((prev) => !prev);
                }}
                aria-expanded={mobileAccountOpen}
                aria-haspopup="dialog"
                aria-label={`Conta e configurações: ${displayName}`}
              >
                <span className="sidebar-account-avatar" aria-hidden="true">
                  {isGuest ? (
                    <span className="material-symbols-outlined" aria-hidden="true">person</span>
                  ) : user?.photoURL ? (
                    <img src={user.photoURL} alt="" loading="lazy" decoding="async" width="36" height="36" referrerPolicy="no-referrer" />
                  ) : (
                    initials
                  )}
                </span>
              </button>
              {mobileAccountOpen && (
                <div className="profile-sync-popover mobile-account-popover" role="dialog" aria-label="Conta, sincronização e configurações">
                  <div className="sync-popover-user">
                    <strong>{displayName}</strong>
                    <small>{isGuest ? "Dados locais · Este navegador" : effectiveEmail}</small>
                  </div>

                  <button
                    type="button"
                    className="mobile-popover-settings-btn"
                    data-page="settings"
                    onClick={() => setMobileAccountOpen(false)}
                  >
                    <span className="material-symbols-outlined" aria-hidden="true">settings</span>
                    <span>Configurações</span>
                  </button>

                  <div className={`sync-popover-status is-${syncState}`}>
                    <span className={`material-symbols-outlined ${syncState === "syncing" ? "sync-spin" : ""}`} aria-hidden="true">
                      {meta.icon}
                    </span>
                    <div>
                      <strong>{meta.label}</strong>
                      <p>{meta.detail}</p>
                    </div>
                  </div>

                  {!isGuest && (
                    <div className="sync-popover-time">
                      <span>Última sincronização</span>
                      <strong>{formatSyncTimestamp(lastSyncedAtMs)}</strong>
                    </div>
                  )}

                  <div className="sync-popover-actions">
                    {conflict && !isGuest ? (
                      <button
                        type="button"
                        className="button button-primary"
                        onClick={() => {
                          setMobileAccountOpen(false);
                          setConflictModalOpen(true);
                        }}
                      >
                        <span className="material-symbols-outlined" aria-hidden="true">warning</span>
                        <span>Resolver conflito</span>
                      </button>
                    ) : !isGuest ? (
                      <button
                        type="button"
                        className="button button-primary"
                        onClick={handleSyncNow}
                        disabled={syncState === "syncing"}
                      >
                        <span className={`material-symbols-outlined ${syncState === "syncing" ? "sync-spin" : ""}`} aria-hidden="true">sync</span>
                        <span>Sincronizar agora</span>
                      </button>
                    ) : null}

                    <button
                      type="button"
                      className="button button-light"
                      onClick={handleSignOut}
                      disabled={signingOut}
                    >
                      <span className="material-symbols-outlined" aria-hidden="true">
                        {isGuest ? "login" : "logout"}
                      </span>
                      <span>{isGuest ? "Fazer login / Nuvem" : "Sair da conta"}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="topbar-title">
              <p className="eyebrow" id="page-eyebrow">SEU RESUMO FINANCEIRO</p>
              <h1 id="page-title">Visão geral</h1>
            </div>
            <div className="topbar-actions">
              <button
                className="button button-primary quick-add-transaction"
                data-action="add-transaction"
                aria-label="Novo lançamento"
              >
                <span className="material-symbols-outlined app-icon" aria-hidden="true">add</span>
                <span>Novo lançamento</span>
              </button>
            </div>
          </header>

          {isGuest && (
            <div className="local-mode-banner" role="region" aria-label="Aviso de modo local">
              <div className="local-mode-banner-copy">
                <span className="material-symbols-outlined" aria-hidden="true">hard_drive</span>
                <span>Modo local · Dados salvos apenas neste navegador</span>
              </div>
              <button
                type="button"
                className="local-mode-banner-btn"
                onClick={() => onRequestLogin?.()}
              >
                <span className="material-symbols-outlined" aria-hidden="true">login</span>
                <span>Fazer login / Sincronizar na nuvem</span>
              </button>
            </div>
          )}

          <main id="main-content" className="workspace-content" tabIndex={-1}>
            <div className="empty-inline">Carregando seus dados financeiros…</div>
          </main>

          <nav className={`mobile-bottom-nav${mobileTopbarHidden ? " is-scroll-hidden" : ""}`} aria-label="Navegação inferior">
            <button type="button" className="mobile-nav-item active" data-page="overview" aria-label="Visão geral" title="Visão geral">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">dashboard</span>
              <span className="mobile-nav-label">Visão geral</span>
            </button>
            <button type="button" className="mobile-nav-item" data-page="expenses" aria-label="Gastos e receitas" title="Gastos e receitas">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">receipt_long</span>
              <span className="mobile-nav-label">Gastos e receitas</span>
            </button>
            <button type="button" className="mobile-nav-item" data-page="investments" aria-label="Investimentos" title="Investimentos">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">trending_up</span>
              <span className="mobile-nav-label">Investimentos</span>
            </button>
            <button type="button" className="mobile-nav-item" data-page="planning" aria-label="Planejamento" title="Planejamento">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">analytics</span>
              <span className="mobile-nav-label">Planejamento</span>
              <span className="mobile-nav-badge hidden" data-mobile-badge="planning" aria-hidden="true"></span>
            </button>
            <button type="button" className="mobile-nav-item" data-page="commitments" aria-label="Compromissos" title="Compromissos">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">calendar_month</span>
              <span className="mobile-nav-label">Compromissos</span>
              <span className="mobile-nav-badge hidden" data-mobile-badge="commitments" aria-hidden="true"></span>
            </button>
            <button type="button" className="mobile-nav-item" data-page="balances" aria-label="Contas e cartões" title="Contas e cartões">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">credit_card</span>
              <span className="mobile-nav-label">Contas e cartões</span>
            </button>
          </nav>

          {fabOpen && (
            <button
              type="button"
              className="fab-backdrop"
              aria-label="Fechar atalhos rápidos"
              onClick={() => setFabOpen(false)}
            />
          )}
          <div className={`fab-speed-dial${fabOpen ? " is-open" : ""}`} aria-label="Atalhos rápidos">
            {fabOpen && (
              <div className="fab-menu" role="menu" aria-label="Ações rápidas">
                <button
                  type="button"
                  role="menuitem"
                  className="fab-menu-item"
                  data-page="commitments"
                  data-tab="invoices"
                  onClick={() => setFabOpen(false)}
                >
                  <span className="fab-menu-label">Conferir faturas</span>
                  <span className="fab-menu-icon is-neutral" aria-hidden="true">
                    <span className="material-symbols-outlined">receipt_long</span>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="fab-menu-item"
                  data-action="add-transaction"
                  onClick={() => setFabOpen(false)}
                >
                  <span className="fab-menu-label">Lançamento completo</span>
                  <span className="fab-menu-icon is-neutral" aria-hidden="true">
                    <span className="material-symbols-outlined">edit_note</span>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="fab-menu-item"
                  data-action="quick-add-income"
                  onClick={() => setFabOpen(false)}
                >
                  <span className="fab-menu-label">Receita rápida</span>
                  <span className="fab-menu-icon is-income" aria-hidden="true">
                    <span className="material-symbols-outlined">arrow_upward</span>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="fab-menu-item"
                  data-action="quick-expense-simple"
                  onClick={() => setFabOpen(false)}
                >
                  <span className="fab-menu-label">Gasto rápido</span>
                  <span className="fab-menu-icon is-expense" aria-hidden="true">
                    <span className="material-symbols-outlined">bolt</span>
                  </span>
                </button>
              </div>
            )}
            <button
              type="button"
              className={`mobile-fab${fabOpen ? " is-open" : ""}`}
              aria-label={fabOpen ? "Fechar atalhos" : "Atalhos rápidos"}
              aria-expanded={fabOpen}
              aria-haspopup="menu"
              onClick={() => setFabOpen((prev) => !prev)}
            >
              <span className="material-symbols-outlined app-icon" aria-hidden="true">
                {fabOpen ? "close" : "add"}
              </span>
            </button>
          </div>
        </div>
      </div>

      {conflict && conflictModalOpen && (
        <div className="modal-backdrop conflict-modal-backdrop">
          <section
            className="modal conflict-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="conflict-modal-title"
          >
            <div className="modal-head">
              <div className="conflict-modal-heading">
                <span className="conflict-modal-icon" aria-hidden="true">
                  <span className="material-symbols-outlined">warning</span>
                </span>
                <div>
                  <h2 id="conflict-modal-title">Conflito de sincronização detectado</h2>
                  <p>Existem alterações pendentes neste aparelho e também uma versão mais recente na nuvem. Nenhuma gravação automática foi feita.</p>
                </div>
              </div>
            </div>

            <div className="conflict-modal-body">
              <div className="conflict-compare-grid">
                <ConflictSnapshotCard
                  title="Este Dispositivo"
                  badge="Local pendente"
                  iconName="devices"
                  snapshot={conflict.local}
                  tone="local"
                />
                <ConflictSnapshotCard
                  title="Nuvem"
                  badge="Servidor"
                  iconName="cloud"
                  snapshot={conflict.remote}
                  tone="remote"
                />
              </div>
            </div>

            <div className="conflict-modal-actions">
              <button
                type="button"
                className="button button-light"
                onClick={handleDownloadBackup}
                disabled={Boolean(resolving)}
              >
                <span className="material-symbols-outlined" aria-hidden="true">download</span>
                <span>Baixar backup local (.json)</span>
              </button>
              <div className="conflict-primary-choices">
                <button
                  type="button"
                  className="button button-light"
                  onClick={handleUseLocal}
                  disabled={Boolean(resolving)}
                >
                  <span className="material-symbols-outlined" aria-hidden="true">cloud_upload</span>
                  <span>{resolving === "local" ? "Enviando…" : "Manter versão deste dispositivo"}</span>
                </button>
                <button
                  type="button"
                  className="button button-primary"
                  onClick={handleUseCloud}
                  disabled={Boolean(resolving)}
                >
                  <span className="material-symbols-outlined" aria-hidden="true">cloud_download</span>
                  <span>{resolving === "cloud" ? "Aplicando…" : "Usar versão da Nuvem"}</span>
                </button>
              </div>
            </div>
          </section>
        </div>
      )}

      <div id="modal-root"></div>
      <dialog id="mini-invoice" aria-labelledby="mini-invoice-title" aria-describedby="mini-invoice-subtitle">
        <header className="modal-head">
          <div>
            <h2 id="mini-invoice-title">Resumo da fatura</h2>
            <p id="mini-invoice-subtitle"></p>
          </div>
          <form method="dialog">
            <button className="modal-close" aria-label="Fechar resumo da fatura" autoFocus>
              <span className="material-symbols-outlined app-icon" aria-hidden="true">close</span>
            </button>
          </form>
        </header>
        <div id="mini-invoice-body"></div>
      </dialog>
      <div id="toast" className="toast" role="status" aria-live="polite"></div>
      <input id="backup-file" type="file" accept="application/json,.json" hidden />
    </>
  );
}
