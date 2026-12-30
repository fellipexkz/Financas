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
  computeMonthlyCalendar,
  diffDaysISO,
  formatDueRelativeLabel
} from "../lib/commitments";
import {
  computeMonthComparison,
  filterTransactionsList
} from "../lib/expenseInsights";
import { downloadFinancialReportPdf } from "../lib/pdfReport";
import { fetchBudgetRecommendations } from "../lib/budgetAdvisor";
import {
  addMonthlyDeposit,
  computeMonthlySavingsHistory,
  computeMonthlySavingsProgress,
  computeMonthlySavingsTargetLinePct
} from "../lib/savingsGoal";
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
  DEFAULT_INVESTMENT_TYPES,
  computeInvestmentGrowthSeries,
  computeInvestmentTypeGoalsProgress,
  normalizeInvestmentTypeKey,
  removeInvestmentTypeGoal,
  upsertInvestmentTypeGoal
} from "../lib/investmentAnalytics";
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

  const actionsRef = useRef<SyncActionsController | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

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
      computeMonthlyCalendar,
      computeMonthComparison,
      filterTransactionsList,
      downloadFinancialReportPdf,
      fetchBudgetRecommendations,
      computeMonthlySavingsProgress,
      computeMonthlySavingsHistory,
      computeMonthlySavingsTargetLinePct,
      addMonthlyDeposit,
      evaluateBudgetAlerts,
      formatBudgetAlertNotification,
      normalizeMatchText,
      matchCategoryRule,
      suggestCategoryFromHistory,
      upsertCategoryRule,
      removeCategoryRule,
      applyRulesToTransactions,
      suggestRuleKeyword,
      DEFAULT_INVESTMENT_TYPES,
      normalizeInvestmentTypeKey,
      upsertInvestmentTypeGoal,
      removeInvestmentTypeGoal,
      computeInvestmentTypeGoalsProgress,
      computeInvestmentGrowthSeries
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

  const handleSignOut = async () => {
    setPopoverOpen(false);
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
        <aside className="sidebar" id="sidebar">
          <a className="brand" href="#" aria-label="Finanças, visão geral" data-page="overview">
            <span className="brand-mark" aria-hidden="true">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">account_balance_wallet</span>
            </span>
            <span className="brand-copy">
              <strong>Finanças</strong>
              <small>controle pessoal</small>
            </span>
          </a>

          <nav className="main-nav" aria-label="Navegação principal">
            <button className="nav-item active" data-page="overview">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">dashboard</span>
              <span>Visão geral</span>
            </button>
            <button className="nav-item" data-page="expenses">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">receipt_long</span>
              <span>Gastos e receitas</span>
            </button>
            <button className="nav-item" data-page="investments">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">trending_up</span>
              <span>Investimentos</span>
            </button>
            <button className="nav-item" data-page="planning">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">analytics</span>
              <span>Planejamento</span>
              <span className="nav-count hidden" id="nav-budget-alert-count"></span>
            </button>
            <button className="nav-item" data-page="commitments">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">calendar_month</span>
              <span>Compromissos</span>
              <span className="nav-count hidden" id="nav-payment-count"></span>
            </button>
            <button className="nav-item" data-page="balances">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">credit_card</span>
              <span>Contas e cartões</span>
            </button>
            <button className="nav-item" data-page="settings">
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
                  <img src={user.photoURL} alt="" referrerPolicy="no-referrer" />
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
          <header className="topbar">
            <button className="icon-button menu-toggle" id="menu-toggle" aria-label="Abrir menu">
              <span className="material-symbols-outlined app-icon" aria-hidden="true">menu</span>
            </button>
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
