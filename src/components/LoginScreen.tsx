import { useState, type FormEvent } from "react";
import {
  friendlyAuthError,
  registerWithEmail,
  sendPasswordReset,
  signInWithEmail,
  signInWithGoogle
} from "../lib/firebase";

type AuthMode = "login" | "register" | "reset";

interface LoginScreenProps {
  onContinueLocal: () => void;
}

export function LoginScreen({ onContinueLocal }: LoginScreenProps) {
  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState<"google" | "email" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setError("");
    setNotice("");
    setPassword("");
    setConfirmPassword("");
  };

  const handleGoogle = async () => {
    setError("");
    setNotice("");
    setBusy("google");
    try {
      await signInWithGoogle();
    } catch (err) {
      setError(friendlyAuthError(err));
    } finally {
      setBusy(null);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setNotice("");

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setError("Informe um endereço de e-mail válido.");
      return;
    }

    if (mode === "reset") {
      setBusy("email");
      try {
        await sendPasswordReset(trimmedEmail);
        setNotice("Enviamos um link de recuperação para o seu e-mail, se a conta existir.");
      } catch (err) {
        setError(friendlyAuthError(err));
      } finally {
        setBusy(null);
      }
      return;
    }

    if (password.length < 6) {
      setError("A senha precisa ter pelo menos 6 caracteres.");
      return;
    }

    if (mode === "register" && password !== confirmPassword) {
      setError("As senhas não coincidem.");
      return;
    }

    setBusy("email");
    try {
      if (mode === "register") {
        await registerWithEmail(trimmedEmail, password);
      } else {
        await signInWithEmail(trimmedEmail, password);
      }
    } catch (err) {
      setError(friendlyAuthError(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="auth-shell">
      <aside className="auth-brand-panel" aria-label="Apresentação do Finanças">
        <div className="auth-brand-header">
          <span className="brand-mark" aria-hidden="true">
            <span className="material-symbols-outlined" aria-hidden="true">account_balance_wallet</span>
          </span>
          <div className="brand-copy">
            <strong>Finanças</strong>
            <small>controle pessoal</small>
          </div>
        </div>

        <div className="auth-hero-copy">
          <h1>Seu dinheiro organizado em qualquer dispositivo.</h1>
          <p>
            Acompanhe gastos em centavos inteiros, faturas, parcelas, investimentos e metas com
            sincronização automática na nuvem e cache local rápido.
          </p>
        </div>

        <ul className="auth-feature-list">
          <li>
            <span className="auth-feature-icon" aria-hidden="true">
              <span className="material-symbols-outlined" aria-hidden="true">cloud_sync</span>
            </span>
            <div>
              <strong>Sincronização em tempo real</strong>
              <span>Celular, PC pessoal e PC do trabalho sempre atualizados.</span>
            </div>
          </li>
          <li>
            <span className="auth-feature-icon" aria-hidden="true">
              <span className="material-symbols-outlined" aria-hidden="true">verified_user</span>
            </span>
            <div>
              <strong>Acesso privado por conta</strong>
              <span>Seus registros ficam isolados e protegidos pelo seu login.</span>
            </div>
          </li>
          <li>
            <span className="auth-feature-icon" aria-hidden="true">
              <span className="material-symbols-outlined" aria-hidden="true">sync</span>
            </span>
            <div>
              <strong>Backup JSON quando quiser</strong>
              <span>Restaure seu histórico local logo após entrar pela primeira vez.</span>
            </div>
          </li>
        </ul>

        <p className="auth-brand-footer">Exporte relatórios em JSON ou Markdown sempre que precisar.</p>
      </aside>

      <main className="auth-form-panel">
        <div className="auth-card">
          <div className="auth-mobile-brand">
            <span className="brand-mark" aria-hidden="true">
              <span className="material-symbols-outlined" aria-hidden="true">account_balance_wallet</span>
            </span>
            <div>
              <strong>Finanças</strong>
              <small>controle pessoal</small>
            </div>
          </div>

          <header className="auth-card-head">
            <span className="auth-eyebrow">ACESSO SEGURO</span>
            <h2>
              {mode === "login"
                ? "Entrar na sua conta"
                : mode === "register"
                  ? "Criar nova conta"
                  : "Recuperar senha"}
            </h2>
            <p>
              {mode === "login"
                ? "Entre para abrir seus dados financeiros sincronizados."
                : mode === "register"
                  ? "Crie sua conta para proteger e sincronizar seus registros na nuvem."
                  : "Digite seu e-mail para receber o link de redefinição de senha."}
            </p>
          </header>

          {mode !== "reset" && (
            <>
              <button
                type="button"
                className="auth-google-button"
                onClick={handleGoogle}
                disabled={busy !== null}
              >
                <svg className="auth-google-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"
                  />
                </svg>
                <span>{busy === "google" ? "Conectando..." : "Continuar com Google"}</span>
              </button>

              <div className="auth-divider" role="separator">
                <span>ou com e-mail</span>
              </div>
            </>
          )}

          {error && (
            <div className="auth-alert auth-alert-error" role="alert">
              {error}
            </div>
          )}

          {notice && (
            <div className="auth-alert auth-alert-success" role="status">
              {notice}
            </div>
          )}

          <form className="auth-form" onSubmit={handleSubmit} noValidate>
            <div className="auth-field">
              <label htmlFor="auth-email">E-mail</label>
              <div className="auth-input-wrap">
                <span className="material-symbols-outlined auth-input-icon" aria-hidden="true">mail</span>
                <input
                  id="auth-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="voce@exemplo.com"
                  required
                />
              </div>
            </div>

            {mode !== "reset" && (
              <div className="auth-field">
                <div className="auth-label-row">
                  <label htmlFor="auth-password">Senha</label>
                  {mode === "login" && (
                    <button
                      type="button"
                      className="auth-text-link"
                      onClick={() => switchMode("reset")}
                    >
                      Esqueci minha senha
                    </button>
                  )}
                </div>
                <div className="auth-input-wrap">
                  <span className="material-symbols-outlined auth-input-icon" aria-hidden="true">lock</span>
                  <input
                    id="auth-password"
                    name="password"
                    type={showPassword ? "text" : "password"}
                    autoComplete={mode === "login" ? "current-password" : "new-password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={mode === "register" ? "Mínimo de 6 caracteres" : "Sua senha"}
                    required
                  />
                  <button
                    type="button"
                    className="auth-eye-btn"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
                  >
                    <span className="material-symbols-outlined" aria-hidden="true">
                      {showPassword ? "visibility_off" : "visibility"}
                    </span>
                  </button>
                </div>
              </div>
            )}

            {mode === "register" && (
              <div className="auth-field">
                <label htmlFor="auth-confirm-password">Confirmar senha</label>
                <div className="auth-input-wrap">
                  <span className="material-symbols-outlined auth-input-icon" aria-hidden="true">lock</span>
                  <input
                    id="auth-confirm-password"
                    name="confirmPassword"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repita a senha"
                    required
                  />
                </div>
              </div>
            )}

            <button type="submit" className="button button-primary auth-submit-btn" disabled={busy !== null}>
              <span>
                {busy === "email"
                  ? "Aguarde..."
                  : mode === "login"
                    ? "Entrar"
                    : mode === "register"
                      ? "Criar conta"
                      : "Enviar link de recuperação"}
              </span>
              {busy !== "email" && (
                <span className="material-symbols-outlined app-icon" aria-hidden="true">arrow_forward</span>
              )}
            </button>
          </form>

          <footer className="auth-switch">
            {mode === "login" && (
              <p>
                Ainda não tem conta?{" "}
                <button type="button" className="auth-text-link" onClick={() => switchMode("register")}>
                  Criar conta
                </button>
              </p>
            )}
            {mode === "register" && (
              <p>
                Já tem uma conta?{" "}
                <button type="button" className="auth-text-link" onClick={() => switchMode("login")}>
                  Entrar
                </button>
              </p>
            )}
            {mode === "reset" && (
              <p>
                Lembrou sua senha?{" "}
                <button type="button" className="auth-text-link" onClick={() => switchMode("login")}>
                  Voltar ao login
                </button>
              </p>
            )}
          </footer>

          <div className="auth-guest-section">
            <button
              type="button"
              className="auth-guest-button"
              onClick={onContinueLocal}
              disabled={busy !== null}
            >
              <span className="material-symbols-outlined app-icon" aria-hidden="true">hard_drive</span>
              <span>Continuar sem login (salvar apenas neste navegador)</span>
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
