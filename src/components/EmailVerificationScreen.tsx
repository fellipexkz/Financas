import { useState } from "react";
import type { User } from "firebase/auth";
import { resendVerificationEmail, signOutUser, friendlyAuthError } from "../lib/firebase";

interface Props {
  user: User;
  onVerified: () => Promise<void>;
}

export function EmailVerificationScreen({ user, onVerified }: Props) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const handleCheck = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await user.reload();
      if (user.emailVerified) {
        await user.getIdToken(true);
        await onVerified();
      } else {
        setNotice("Seu e-mail ainda consta como não verificado. Clique no link enviado à sua caixa de entrada e tente novamente.");
      }
    } catch (err) {
      setError(friendlyAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleResend = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await resendVerificationEmail(user);
      setNotice("Reenviamos o e-mail de verificação. Confira também a pasta de spam.");
    } catch (err) {
      setError(friendlyAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-shell auth-shell-centered">
      <main className="auth-card auth-verify-card">
        <div className="auth-verify-icon" aria-hidden="true">
          <span className="material-symbols-outlined" aria-hidden="true">mark_email_read</span>
        </div>
        <span className="auth-eyebrow">CONFIRMAÇÃO NECESSÁRIA</span>
        <h2>Verifique seu e-mail</h2>
        <p>
          Para proteger seus dados financeiros na nuvem, confirme o endereço{" "}
          <strong>{user.email}</strong> clicando no link que enviamos.
        </p>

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

        <div className="auth-verify-actions">
          <button
            type="button"
            className="button button-primary w-full"
            onClick={handleCheck}
            disabled={busy}
          >
            <span className="material-symbols-outlined app-icon" aria-hidden="true">refresh</span>
            <span>{busy ? "Verificando..." : "Já verifiquei — Continuar"}</span>
          </button>
          <button
            type="button"
            className="button button-light w-full"
            onClick={handleResend}
            disabled={busy}
          >
            Reenviar e-mail de verificação
          </button>
          <button
            type="button"
            className="button button-quiet w-full"
            onClick={() => void signOutUser()}
            disabled={busy}
          >
            <span className="material-symbols-outlined app-icon" aria-hidden="true">logout</span>
            <span>Sair e usar outra conta</span>
          </button>
        </div>
      </main>
    </div>
  );
}
