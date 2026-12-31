# Finanças — Controle Pessoal

Aplicação web progressiva (PWA) para controle financeiro pessoal em reais, com cálculos em centavos inteiros, visualização clara de gastos e receitas, faturas, parcelas, investimentos, metas, recomendações de orçamento e sincronização em nuvem.

![Visão geral do Finanças no desktop](docs/screenshots/overview-desktop.png)

> *As imagens deste README utilizam dados fictícios ilustrativos.*

## Capturas de tela

### Desktop

| Visão geral | Gastos e receitas |
| :---: | :---: |
| ![Visão geral](docs/screenshots/overview-desktop.png) | ![Gastos e receitas com fluxo diário](docs/screenshots/expenses-desktop.png) |

| Investimentos | Planejamento |
| :---: | :---: |
| ![Investimentos](docs/screenshots/investments-desktop.png) | ![Planejamento](docs/screenshots/planning-desktop.png) |

| Compromissos (Calendário) | Acesso e login |
| :---: | :---: |
| ![Calendário de compromissos](docs/screenshots/commitments-calendar.png) | ![Tela de login](docs/screenshots/login.png) |

### Mobile (tema claro e escuro)

<table>
  <tr>
    <th align="center">Modo claro</th>
    <th align="center">Modo escuro</th>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/mobile-light.png" alt="Interface mobile no modo claro" width="280" /></td>
    <td align="center"><img src="docs/screenshots/mobile-dark.png" alt="Interface mobile no modo escuro" width="280" /></td>
  </tr>
</table>

## Funcionalidades

- **Visão geral**
  - Resumo mensal de saldo principal, outros saldos, investimentos, receitas, despesas pessoais, resultado e patrimônio total.
  - Alertas de vencimentos próximos/atrasados e de categorias próximas ou acima do limite do mês.
  - Gráfico de linhas **Como seus gastos estão mudando** com previsão visual de salário (média dos meses com salário registrado).
  - Gráfico de barras diário do mês, donut interativo de gastos por categoria, composição do patrimônio, saúde financeira e cartões.

- **Gastos e receitas**
  - Minigráfico **Fluxo diário de caixa** com entradas e saídas por dia (escalas separadas para destacar picos) e leitura interativa.
  - Curva de **Ritmo acumulado no mês**, comparação **Essencial vs. Estilo de vida**, receitas por origem e distribuição por banco/forma de pagamento.
  - Lançamento unificado de **Despesa** (crédito, Pix, débito ou dinheiro) e **Receita** (Pix ou dinheiro) com chips de seleção rápida e detecção de bancos elegíveis para Pix.
  - Categorias customizadas, edição inline, regras automáticas de categorização, classificação em lote, busca e filtros avançados.

- **Planejamento** *(carregamento sob demanda)*
  - **Meta de economia mensal** com acompanhamento automático (receitas menos despesas) ou aportes manuais.
  - **Recomendações de orçamento com IA** baseadas no histórico recente, renda e metas.
  - Limites mensais por categoria e teto total independente, com comparativo **Limite vs. gasto real** e alertas configuráveis.
  - Metas financeiras com **gráfico de progresso temporal** (histórico realizado, projeção tracejada sem rendimento, linha da meta e prazo).
  - Previsão mês a mês e simulador **Antes de comprar**.

- **Compromissos** *(carregamento sob demanda)*
  - Abas dedicadas para **Pagamentos**, **Calendário**, **Faturas**, **Recorrências** (projeção de 12 meses), **A receber** (despesas divididas e reembolsos) e **Parcelas**.

- **Investimentos** *(carregamento sob demanda)*
  - Carteira consolidada com histórico de movimentações e curva **Patrimônio acumulado por mês**.
  - **Metas e prazos por tipo** de ativo (Reserva, Renda fixa, Poupança, Ações, etc.) com barras de progresso dedicadas.
  - Distribuição por instituição e classe de ativo.

- **Contas e cartões**
  - Gestão de bancos (com logotipos carregados sob demanda), contas correntes/carteira e cartões configuráveis como **crédito**, **débito** ou **crédito e débito**.
  - Ciclos de fechamento e vencimento com acompanhamento de limite usado e disponível.

- **Navegação responsiva e PWA**
  - **Desktop**: menu lateral expansível/compactável (inicia compacto automaticamente em telas menores e salva a preferência do usuário) e transições suaves entre abas.
  - **Mobile**: barra superior minimalista com botão rápido **`+`** à esquerda, marca **Finanças** centralizada (SVG inline instantâneo) e avatar da conta à direita (com atalho para **Configurações**); barra inferior flutuante em cápsula mostrando o rótulo apenas na aba ativa e selos de alerta em tempo real.
  - Instalável como app (`vite-plugin-pwa`), temas **claro**, **escuro** e **automático do sistema**, além de ajuste de tamanho da interface.

- **Persistência, sincronização e relatórios**
  - Modo **local** (sem login, salvo no navegador) e modo **sincronizado** com Firebase Authentication (e-mail/senha ou Google) e Cloud Firestore.
  - Resolução de conflitos de sincronização com proteção de dados.
  - Exportação de **relatórios em PDF** (carregado sob demanda via `jsPDF`), **Markdown** e backup manual em **JSON**, além de integração opcional com **Google Drive**.

## Desempenho e carregamento inicial

- **Divisão de código (code splitting)** via `React.lazy` e `import()` dinâmico para telas de autenticação/workspace, painéis pesados (**Investimentos**, **Planejamento** e **Compromissos**), geração de **PDF** e **recomendações de orçamento com IA**.
- Pacote de entrada enxuto (`~15 kB` minificado / `~5,8 kB` gzip) e chunks nomeados por domínio e dependência via Vite 8 / Rolldown.
- **Logo em SVG inline** (`BrandMarkIcon`) para renderização imediata nos modos claro e escuro sem depender do carregamento de fontes de ícones.
- Fonte `Material Symbols Outlined` com `display=swap` e **lazy loading** (`loading="lazy" decoding="async"`) com dimensões fixas em logotipos de bancos e avatares de conta.

## Tecnologias

- **React 19** + **TypeScript**
- **Vite 8** (Rolldown code splitting) + **Tailwind CSS 4**
- **vite-plugin-pwa** (Workbox)
- **Firebase** (Authentication e Cloud Firestore)
- **Google Drive API** (backup opcional via OAuth no cliente)
- **jsPDF** + **jspdf-autotable** (relatórios em PDF sob demanda)
- **Node.js Test Runner (`node:test`)** via `tsx`

## Estrutura do projeto

```text
├── docs/
│   └── screenshots/         # Capturas de tela usadas neste README
├── public/                  # Ícones PWA e assets estáticos
├── src/
│   ├── components/          # BrandMarkIcon, LoginScreen, EmailVerificationScreen, ErrorBoundary e FinancasWorkspace
│   ├── legacy/
│   │   ├── panels/          # Painéis carregados sob demanda (investmentsPanel, planningPanel, commitmentsPanel)
│   │   ├── data.ts          # Estrutura inicial (seed) e tipos
│   │   ├── engine.js        # Motor principal da interface e roteamento de painéis
│   │   └── mountEngine.ts   # Ponte TypeScript entre React e o motor
│   ├── lib/                 # Regras puras (gráficos, categorias, cartões, metas, compromissos, IA, PDF, sync, Firebase, Drive, PWA) e testes
│   ├── App.tsx              # Gate de autenticação com lazy loading das telas
│   ├── index.css            # Estilos globais, temas claro/escuro e responsividade
│   └── main.tsx
├── firestore.rules          # Regras de segurança do Cloud Firestore
├── firebase-blueprint.json  # Esquema de referência dos dados
├── vite.config.ts           # Configuração Vite, PWA e chunks nomeados
├── package.json
└── .env.example             # Modelo de variáveis de ambiente
```

## Como executar localmente

### Pré-requisitos

- **Node.js** 20 ou superior
- **npm**

### Instalação

```bash
git clone <url-do-repositorio>
cd <pasta-do-projeto>
npm install
```

### Configuração

1. Copie `.env.example` para `.env` e preencha as variáveis necessárias caso utilize recursos opcionais configurados no servidor.
2. Para usar login e sincronização em nuvem, configure seu projeto Firebase (Authentication e Firestore) e forneça `firebase-applet-config.json` (sem commitar chaves privadas ou credenciais sensíveis).
3. As regras de acesso do Firestore ficam em `firestore.rules`.

### Scripts disponíveis

```bash
# Servidor de desenvolvimento (porta 3000)
npm run dev

# Checagem de tipos TypeScript
npm run lint

# Testes unitários da lógica financeira, gráficos e sincronização
npx tsx --test src/lib/financeAndSync.test.ts

# Build de produção
npm run build

# Pré-visualização do build
npm run preview
```

## Testes

Os testes unitários em `src/lib/financeAndSync.test.ts` cobrem:

- Aritmética em centavos inteiros e parse de valores em formato `pt-BR`.
- Ciclos de fechamento/vencimento de cartão, elegibilidade de Pix e suporte a crédito/débito/múltiplo.
- Categorias padrão e customizadas e regras de categorização.
- Divisão de despesas, rateio exato de centavos e vínculos de valores a receber.
- Cálculos de gráficos (eixos arredondados, roscas, acumulado, previsão de salário pela média, progresso temporal de metas e fluxo diário de caixa).
- Lógica de sincronização, detecção de conflitos e metadados de backup.

## Segurança

- Os dados em nuvem ficam isolados por usuário autenticado (`users/{uid}/financeData/current`) e protegidos por `firestore.rules`.
- Não inclua credenciais privadas, tokens ou arquivos `.env` reais no repositório.
- O backup e o uso no modo local mantêm os dados no navegador do usuário até que ele decida sincronizar ou exportar.

## Licença

Defina a licença desejada para este repositório (por exemplo, MIT ou uso privado).
