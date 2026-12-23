import { useEffect, useState } from "react";
import type { User } from "firebase/auth";
import {
  fetchFinanceDocument,
  saveFinanceDocument,
  signOutUser,
  subscribeFinanceDocument,
  testConnection
} from "../lib/firebase";
import {
  extractFinanceDataFromRemote,
  extractRemoteTimestampMs,
  hasFinancialDataContent,
  resolveSyncConflict
} from "../lib/syncLogic";
import { FINANCAS_SEED } from "../legacy/data";
import { materialIconMarkup } from "../lib/icons";
import { mountFinancasApp, type FinancasCloudBridge } from "../legacy/mountEngine";

interface Props {
  mode: "cloud" | "guest";
  user?: User | null;
  onRequestLogin?: () => void;
}

type SyncState = "syncing" | "synced" | "offline" | "error" | "local";

export function FinancasWorkspace({ mode, user = null, onRequestLogin }: Props) {
  const isGuest = mode === "guest" || !user;
  const effectiveUid = isGuest ? "guest" : user.uid;
  const effectiveEmail = isGuest ? "" : user.email || "";

  const [syncState, setSyncState] = useState<SyncState>(isGuest ? "local" : "syncing");
  const [signingOut, setSigningOut] = useState(false);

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
        : () => fetchFinanceDocument(effectiveUid),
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
      onSyncState: (state) => setSyncState(state)
    };

    const cleanup = mountFinancasApp(bridge);
    return () => {
      cleanup();
    };
  }, [effectiveUid, effectiveEmail, isGuest, onRequestLogin]);

  const handleSignOut = async () => {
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

          <div className="sidebar-bottom">
            <div className="sidebar-account">
              <span className="sidebar-account-avatar" aria-hidden="true">
                {isGuest ? (
                  <span className="material-symbols-outlined" aria-hidden="true">hard_drive</span>
                ) : user?.photoURL ? (
                  <img src={user.photoURL} alt="" referrerPolicy="no-referrer" />
                ) : (
                  initials
                )}
              </span>
              <div className="sidebar-account-copy">
                <strong title={isGuest ? "Modo local" : user?.displayName || effectiveEmail || "Usuário"}>
                  {isGuest
                    ? "Modo local"
                    : user?.displayName || effectiveEmail.split("@")[0] || "Conta"}
                </strong>
                <small title={isGuest ? "Salvo apenas neste navegador" : effectiveEmail}>
                  {isGuest ? "Neste navegador" : effectiveEmail}
                </small>
              </div>
              <button
                type="button"
                className="sidebar-logout-btn"
                onClick={handleSignOut}
                disabled={signingOut}
                aria-label={isGuest ? "Fazer login / Sincronizar na nuvem" : "Sair da conta"}
                title={isGuest ? "Fazer login / Sincronizar na nuvem" : "Sair da conta"}
              >
                {isGuest ? (
                  <span className="material-symbols-outlined" aria-hidden="true">login</span>
                ) : (
                  <span className="material-symbols-outlined" aria-hidden="true">logout</span>
                )}
              </button>
            </div>

            <div className="sync-status">
              <span className={`sync-dot sync-${syncState}`} aria-hidden="true"></span>
              <span id="save-status">
                {isGuest ? "Modo local · Este navegador" : "Sincronizando…"}
              </span>
            </div>
          </div>
        </aside>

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
                className="button button-light quick-add-income"
                data-action="quick-add-income"
                aria-label="Adicionar receita"
              >
                <span className="material-symbols-outlined app-icon" aria-hidden="true">arrow_upward</span>
                <span>Receita</span>
              </button>
              <button
                className="button button-primary quick-add-expense"
                data-action="quick-add-expense"
                aria-label="Adicionar despesa"
              >
                <span className="material-symbols-outlined app-icon" aria-hidden="true">arrow_downward</span>
                <span>Despesa</span>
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
          <footer className="page-footer">
            {isGuest
              ? "Dados salvos exclusivamente neste navegador (modo local). Exporte um backup JSON quando desejar."
              : "Dados sincronizados na nuvem com cache local rápido neste navegador."}
          </footer>
        </div>
      </div>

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
