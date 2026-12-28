# Finanças — Controle Pessoal

Aplicação web progressiva (PWA) para controle financeiro pessoal em reais, com cálculos em centavos inteiros, visualização clara de gastos e receitas, faturas, parcelas, investimentos, metas e sincronização em nuvem.

## Funcionalidades

- **Visão geral**
  - Resumo mensal de gastos pessoais, receitas, resultado e patrimônio registrado.
  - Gráfico de linhas **Como seus gastos estão mudando** com linha tracejada de previsão visual de salário (calculada pela média dos meses com salário registrado).
  - Composição do patrimônio, gastos por categoria (donut interativo), saúde financeira, alertas e previsão por cartão.

- **Gastos e receitas**
  - Minigráfico **Fluxo diário de caixa** no topo da aba com entradas e saídas por dia (escalas separadas para destacar picos de consumo) e leitura interativa por dia.
  - Curva de ritmo acumulado no mês, comparação **Essencial vs. Estilo de vida**, receitas por origem e distribuição por banco e forma de pagamento.
  - Lançamento unificado de **Despesa** (cartão de crédito, Pix, cartão de débito ou dinheiro) e **Receita** (Pix ou dinheiro), com seleção por chips secundários e detecção de bancos elegíveis para conta corrente/Pix.
  - Categorias customizadas de despesas e receitas, edição rápida inline, classificação em lote e busca/filtros.

- **Planejamento**
  - Limites mensais por categoria com comparativo **Limite vs. gasto real**.
  - Metas financeiras com **gráfico de progresso temporal individual** (histórico real salvo automaticamente a cada criação/edição/aporte em **Guardei**, projeção tracejada sem rendimento com base no aporte mensal, linha da meta e indicação de prazo).
  - Previsão mês a mês e simulador **Antes de comprar**.

- **Compromissos**
  - Abas dedicadas para **Pagamentos**, **Faturas**, **Recorrências** (projeção de 12 meses), **A receber** (despesas divididas e reembolsos) e **Parcelas**.

- **Investimentos e Contas/Cartões**
  - Carteira de investimentos com histórico de movimentações e distribuição por instituição/classe.
  - Gestão de bancos, contas correntes/pagamentos e cartões configuráveis como **crédito**, **débito** ou **crédito e débito**.

- **Experiência no celular e PWA**
  - Instalável como app no celular e computador (`vite-plugin-pwa`).
  - No celular, as tabelas abrem como **cards compactos** expansíveis sob demanda.
  - Botão flutuante **+** para registrar novos lançamentos com um toque.
  - Temas **claro**, **escuro** e **automático do sistema**, além de ajuste de tamanho da interface.

- **Persistência, sincronização e backup**
  - Modo **local** (sem login, salvo no navegador) e modo **sincronizado** com autenticação (e-mail/senha ou Google) e Cloud Firestore.
  - Resolução de conflitos de sincronização com proteção de dados.
  - Exportação e importação manual de backup em **JSON** e integração opcional com **Google Drive**.

## Tecnologias

- **React 19** + **TypeScript**
- **Vite 8** + **Tailwind CSS 4**
- **vite-plugin-pwa** (Workbox)
- **Firebase** (Authentication e Cloud Firestore)
- **Google Drive API** (backup opcional via OAuth no cliente)
- **Node.js Test Runner (`node:test`)** via `tsx`

## Estrutura do projeto

```text
├── public/                  # Ícones PWA e assets estáticos
├── src/
│   ├── components/          # Shell React, login, verificação de e-mail e workspace
│   ├── legacy/              # Motor principal da interface e ponte TypeScript
│   ├── lib/                 # Regras puras (gráficos, categorias, cartões, sync, validação, Firebase, Drive, PWA) e testes
│   ├── App.tsx
│   ├── index.css            # Estilos globais, temas claro/escuro e responsividade
│   └── main.tsx
├── firestore.rules          # Regras de segurança do Cloud Firestore
├── firebase-blueprint.json  # Esquema de referência dos dados
├── vite.config.ts           # Configuração Vite + PWA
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

1. Copie `.env.example` para `.env` e preencha as variáveis necessárias caso utilize os recursos opcionais configurados.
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
- Categorias padrão e customizadas.
- Divisão de despesas, rateio exato de centavos e vínculos de valores a receber.
- Cálculos de gráficos (eixos arredondados, roscas, acumulado, previsão de salário pela média, progresso temporal de metas e fluxo diário de caixa).
- Lógica de sincronização, detecção de conflitos e metadados de backup.

## Segurança

- Os dados em nuvem ficam isolados por usuário autenticado (`users/{uid}/financeData/current`) e protegidos por `firestore.rules`.
- Não inclua credenciais privadas, tokens ou arquivos `.env` reais no repositório.
- O backup e o uso no modo local mantêm os dados no navegador do usuário até que ele decida sincronizar ou exportar.

## Licença

Defina a licença desejada para este repositório (por exemplo, MIT ou uso privado).
