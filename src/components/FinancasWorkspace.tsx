import { useEffect, useState } from "react";
import type { User } from "firebase/auth";
import {
  Wallet,
  LayoutGrid,
  Receipt,
  TrendingUp,
  CalendarCheck,
  CalendarDays,
  Landmark,
  Settings,
  Menu,
  ArrowUp,
  ArrowDown,
  X,
  LogOut
} from "lucide-react";
import {
  fetchFinanceDocument,
  saveFinanceDocument,
  signOutUser,
  subscribeFinanceDocument
} from "../lib/firebase";
import {
  extractFinanceDataFromRemote,
  extractRemoteTimestampMs,
  hasFinancialDataContent,
  resolveSyncConflict
} from "../lib/syncLogic";
import { FINANCAS_SEED } from "../legacy/data";
import { svgIconMarkup } from "../lib/icons";
import { mountFinancasApp, type FinancasCloudBridge } from "../legacy/mountEngine";

interface Props {
  user: User;
}

type SyncState = "syncing" | "synced" | "offline" | "error";

export function FinancasWorkspace({ user }: Props) {
  const [syncState, setSyncState] = useState<SyncState>("syncing");
  const [signingOut, setSigningOut] = useState(false);

  const initials = (user.displayName || user.email || "U")
    .trim()
    .charAt(0)
    .toLocaleUpperCase("pt-BR");

  useEffect(() => {
    const bridge: FinancasCloudBridge = {
      uid: user.uid,
      email: user.email || "",
      seed: FINANCAS_SEED,
      iconMarkup: svgIconMarkup,
      fetchRemote: () => fetchFinanceDocument(user.uid),
      saveRemote: (data, clientUpdatedAt, options) =>
        saveFinanceDocument(user.uid, data, clientUpdatedAt, options),
      subscribeRemote: (onData, onError) =>
        subscribeFinanceDocument(user.uid, onData, onError),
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
  }, [user.uid, user.email]);

  const handleSignOut = async () => {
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
              <Wallet size={21} strokeWidth={2.1} className="app-icon" />
            </span>
            <span className="brand-copy">
              <strong>Finanças</strong>
              <small>controle pessoal</small>
            </span>
          </a>

          <nav className="main-nav" aria-label="Navegação principal">
            <button className="nav-item active" data-page="overview">
              <LayoutGrid size={17} className="app-icon" aria-hidden="true" />
              <span>Visão geral</span>
            </button>
            <button className="nav-item" data-page="expenses">
              <Receipt size={17} className="app-icon" aria-hidden="true" />
              <span>Gastos e receitas</span>
            </button>
            <button className="nav-item" data-page="investments">
              <TrendingUp size={17} className="app-icon" aria-hidden="true" />
              <span>Investimentos</span>
            </button>
            <button className="nav-item" data-page="planning">
              <CalendarCheck size={17} className="app-icon" aria-hidden="true" />
              <span>Planejamento</span>
            </button>
            <button className="nav-item" data-page="commitments">
              <CalendarDays size={17} className="app-icon" aria-hidden="true" />
              <span>Compromissos</span>
              <span className="nav-count hidden" id="nav-payment-count"></span>
            </button>
            <button className="nav-item" data-page="balances">
              <Landmark size={17} className="app-icon" aria-hidden="true" />
              <span>Contas e cartões</span>
            </button>
            <button className="nav-item" data-page="settings">
              <Settings size={17} className="app-icon" aria-hidden="true" />
              <span>Configurações</span>
            </button>
          </nav>

          <div className="sidebar-bottom">
            <div className="sidebar-account">
              <span className="sidebar-account-avatar" aria-hidden="true">
                {user.photoURL ? (
                  <img src={user.photoURL} alt="" referrerPolicy="no-referrer" />
                ) : (
                  initials
                )}
              </span>
              <div className="sidebar-account-copy">
                <strong title={user.displayName || user.email || "Usuário"}>
                  {user.displayName || user.email?.split("@")[0] || "Conta"}
                </strong>
                <small title={user.email || ""}>{user.email}</small>
              </div>
              <button
                type="button"
                className="sidebar-logout-btn"
                onClick={handleSignOut}
                disabled={signingOut}
                aria-label="Sair da conta"
                title="Sair da conta"
              >
                <LogOut size={15} aria-hidden="true" />
              </button>
            </div>

            <div className="sync-status">
              <span className={`sync-dot sync-${syncState}`} aria-hidden="true"></span>
              <span id="save-status">Sincronizando…</span>
            </div>
          </div>
        </aside>

        <div className="workspace">
          <header className="topbar">
            <button className="icon-button menu-toggle" id="menu-toggle" aria-label="Abrir menu">
              <Menu size={18} className="app-icon" aria-hidden="true" />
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
                <ArrowUp size={15} className="app-icon" aria-hidden="true" />
                <span>Receita</span>
              </button>
              <button
                className="button button-primary quick-add-expense"
                data-action="quick-add-expense"
                aria-label="Adicionar despesa"
              >
                <ArrowDown size={15} className="app-icon" aria-hidden="true" />
                <span>Despesa</span>
              </button>
            </div>
          </header>

          <main id="main-content" className="workspace-content" tabIndex={-1}>
            <div className="empty-inline">Carregando seus dados financeiros…</div>
          </main>
          <footer className="page-footer">
            Dados sincronizados na nuvem com cache local rápido neste navegador.
          </footer>
        </div>
      </div>

      <div id="modal-root"></div>
      <dialog id="mini-invoice" aria-labelledby="mini-invoice-title" aria-describedby="mini-invoice-subtitle">
        <header className="modal-head">
          <div>
            <h2 id="mini-invoice-title">Mini Fatura</h2>
            <p id="mini-invoice-subtitle"></p>
          </div>
          <form method="dialog">
            <button className="modal-close" aria-label="Fechar mini fatura" autoFocus>
              <X size={16} className="app-icon" aria-hidden="true" />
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
