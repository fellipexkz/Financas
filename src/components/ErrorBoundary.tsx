import React from "react";

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || "Erro inesperado na aplicação."
    };
  }

  componentDidCatch(error: Error): void {
    console.error("App ErrorBoundary:", error);
  }

  render() {
    if (this.state.hasError) {
      let friendly = "Algo impediu o carregamento dos seus dados. Tente recarregar a página.";
      try {
        const parsed = JSON.parse(this.state.message);
        if (parsed?.error) {
          friendly = parsed.error.includes("Missing or insufficient permissions")
            ? "Sem permissão para acessar os dados na nuvem. Verifique se seu e-mail está confirmado e tente entrar novamente."
            : String(parsed.error);
        }
      } catch {
        // Keep default friendly message.
      }
      return (
        <div className="min-h-screen flex items-center justify-center p-6 bg-[var(--paper)] text-[var(--ink)]">
          <div className="max-w-md w-full rounded-[18px] border border-[var(--line)] bg-[var(--surface)] p-6 shadow-[var(--shadow)]">
            <h2 className="text-lg font-semibold mb-2">Não foi possível abrir o app</h2>
            <p className="text-sm text-[var(--muted)] leading-relaxed mb-5">{friendly}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="button button-primary w-full"
            >
              Recarregar página
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
