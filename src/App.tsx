import { useEffect, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { auth } from "./lib/firebase";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { LoginScreen } from "./components/LoginScreen";
import { EmailVerificationScreen } from "./components/EmailVerificationScreen";
import { FinancasWorkspace } from "./components/FinancasWorkspace";

const ACCESS_MODE_KEY = "financas-access-mode";

function readSavedGuestMode(): boolean {
  try {
    return window.localStorage.getItem(ACCESS_MODE_KEY) === "guest";
  } catch {
    return false;
  }
}

function saveAccessMode(mode: "guest" | null) {
  try {
    if (mode === "guest") {
      window.localStorage.setItem(ACCESS_MODE_KEY, "guest");
    } else {
      window.localStorage.removeItem(ACCESS_MODE_KEY);
    }
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

function applySystemThemePreference() {
  const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme = prefersDark ? "dark" : "light";
  const meta = document.querySelector<HTMLMetaElement>("meta[name='theme-color']");
  if (meta) meta.content = prefersDark ? "#101715" : "#173837";
}

function AuthGate() {
  const [guestMode, setGuestMode] = useState<boolean>(() => readSavedGuestMode());
  const [authReady, setAuthReady] = useState<boolean>(() => readSavedGuestMode());
  const [user, setUser] = useState<User | null>(null);
  const [verifiedTick, setVerifiedTick] = useState(0);

  useEffect(() => {
    const prefersQuery = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onSchemeChange = () => {
      if (!auth.currentUser && !readSavedGuestMode()) applySystemThemePreference();
    };
    if (!readSavedGuestMode()) {
      applySystemThemePreference();
    }
    prefersQuery?.addEventListener?.("change", onSchemeChange);

    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser) {
        saveAccessMode(null);
        setGuestMode(false);
      } else if (!readSavedGuestMode()) {
        applySystemThemePreference();
      }
    });
    return () => {
      unsubscribe();
      prefersQuery?.removeEventListener?.("change", onSchemeChange);
    };
  }, []);

  const handleContinueLocal = () => {
    saveAccessMode("guest");
    setGuestMode(true);
    setAuthReady(true);
  };

  const handleRequestLogin = () => {
    // Preserves all guest data stored under financas-pessoais-v1:guest / principal:guest.
    saveAccessMode(null);
    setGuestMode(false);
    applySystemThemePreference();
  };

  if (!authReady && !guestMode) {
    return (
      <div className="auth-shell auth-shell-centered" role="status" aria-live="polite">
        <div className="auth-loading">
          <span className="brand-mark auth-loading-mark" aria-hidden="true">
            <span className="material-symbols-outlined" aria-hidden="true">account_balance_wallet</span>
          </span>
          <p>Verificando sua sessão…</p>
        </div>
      </div>
    );
  }

  if (user) {
    if (!user.emailVerified) {
      return (
        <EmailVerificationScreen
          user={user}
          onVerified={async () => {
            setVerifiedTick((n) => n + 1);
          }}
        />
      );
    }
    return <FinancasWorkspace key={`cloud-${user.uid}-${verifiedTick}`} mode="cloud" user={user} />;
  }

  if (guestMode) {
    return <FinancasWorkspace key="guest" mode="guest" onRequestLogin={handleRequestLogin} />;
  }

  return <LoginScreen onContinueLocal={handleContinueLocal} />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthGate />
    </ErrorBoundary>
  );
}
