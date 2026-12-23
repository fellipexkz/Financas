import { useEffect, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { Wallet } from "lucide-react";
import { auth } from "./lib/firebase";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { LoginScreen } from "./components/LoginScreen";
import { EmailVerificationScreen } from "./components/EmailVerificationScreen";
import { FinancasWorkspace } from "./components/FinancasWorkspace";

function applySystemThemePreference() {
  const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme = prefersDark ? "dark" : "light";
  const meta = document.querySelector<HTMLMetaElement>("meta[name='theme-color']");
  if (meta) meta.content = prefersDark ? "#101715" : "#173837";
}

function AuthGate() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [verifiedTick, setVerifiedTick] = useState(0);

  useEffect(() => {
    applySystemThemePreference();
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        applySystemThemePreference();
      }
    });
    return unsubscribe;
  }, []);

  if (!authReady) {
    return (
      <div className="auth-shell auth-shell-centered" role="status" aria-live="polite">
        <div className="auth-loading">
          <span className="brand-mark auth-loading-mark" aria-hidden="true">
            <Wallet size={24} strokeWidth={2.1} />
          </span>
          <p>Verificando sua sessão…</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <LoginScreen />;
  }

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

  return <FinancasWorkspace key={`${user.uid}-${verifiedTick}`} user={user} />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthGate />
    </ErrorBoundary>
  );
}
