export function mountFinancasApp(cloudBridge) {
  "use strict";

  const uid = cloudBridge.uid;
  const isLocalOnly = Boolean(cloudBridge.isLocalOnly);
  const STORAGE_KEY = "financas-pessoais-v1:" + uid;
  const CATEGORY_MIGRATION_BACKUP_KEY = "financas-category-migration-backup-v1:" + uid;
  const DIRTY_STORAGE_KEY = "financas-dirty-v1:" + uid;
  const LAST_REMOTE_STAMP_KEY = "financas-last-remote-stamp-v1:" + uid;
  const LAST_CLIENT_UPDATED_KEY = "financas-last-client-updated-v1:" + uid;
  const LAST_SYNC_AT_KEY = "financas-last-sync-at-v1:" + uid;
  const BACKUP_META_STORAGE_KEY = "financas-backup-meta-v1:" + uid;
  const DATABASE_NAME = "financas-pessoais";
  const DATABASE_STORE = "app-state";
  const DATABASE_KEY = "principal:" + uid;
  const seed = cloudBridge.seed;
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  let disposed = false;
  let unsubscribeRemote = null;
  let realtimeRetryTimer = 0;
  let realtimeRetryAttempt = 0;
  let lastCloudRefreshMs = 0;
  let remoteDocExists = false;
  let localResetTimestamp = 0;
  let cloudWriteGateOpen = isLocalOnly;
  let pendingRemoteConflict = null;
  let localDirty = false;
  let lastSyncedRemoteStamp = 0;
  let lastSavedClientUpdatedAt = 0;
  let lastSyncedAtMs = 0;
  let backupMeta = { lastBackupAt: null, autoBackupFrequency: "off" };
  let driveUploading = false;
  let driveLastBackupFiles = [];
  let driveAutoBackupAttempted = false;
  let driveLastError = "";
  try {
    localDirty = !isLocalOnly && localStorage.getItem(DIRTY_STORAGE_KEY) === "1";
    lastSyncedRemoteStamp = Number(localStorage.getItem(LAST_REMOTE_STAMP_KEY) || 0) || 0;
    lastSavedClientUpdatedAt = Number(localStorage.getItem(LAST_CLIENT_UPDATED_KEY) || 0) || 0;
    lastSyncedAtMs = Number(localStorage.getItem(LAST_SYNC_AT_KEY) || 0) || 0;
    const rawBackupMeta = JSON.parse(localStorage.getItem(BACKUP_META_STORAGE_KEY) || "null");
    if (rawBackupMeta && typeof rawBackupMeta === "object") {
      backupMeta = {
        lastBackupAt: typeof rawBackupMeta.lastBackupAt === "string" && rawBackupMeta.lastBackupAt ? rawBackupMeta.lastBackupAt : null,
        autoBackupFrequency: rawBackupMeta.autoBackupFrequency === "weekly" || rawBackupMeta.autoBackupFrequency === "monthly" ? rawBackupMeta.autoBackupFrequency : "off"
      };
    }
  } catch (error) { /* Ignore restricted storage errors. */ }
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const currency = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
  const fullMonth = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" });
  const shortMonth = new Intl.DateTimeFormat("pt-BR", { month: "short" });
  const fullDate = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short", year: "numeric" });
  const activityDateTime = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

  let data = clone(seed);
  let storageMode = "indexeddb";
  let appReady = false;
  let lastRenderedPage = "";
  let lastRenderedMonthByPage = {};
  let pendingMonthDirection = "";
  let pageEnterTimer = 0;
  let chartAnimTimer = 0;
  let hasPlayedInitialChartAnim = false;

  let toastTimer = 0;
  let saveQueue = Promise.resolve();
  let lastStorageTimestamp = 0;
  const BUDGET_ALERTS_KEY = "financas-budget-alerts-v1";
  let budgetAlertState = { levels: {}, dismissed: {} };
  try {
    const rawAlerts = JSON.parse(localStorage.getItem(BUDGET_ALERTS_KEY) || "null");
    if (rawAlerts && typeof rawAlerts === "object") {
      budgetAlertState = {
        levels: rawAlerts.levels && typeof rawAlerts.levels === "object" ? rawAlerts.levels : {},
        dismissed: rawAlerts.dismissed && typeof rawAlerts.dismissed === "object" ? rawAlerts.dismissed : {}
      };
    }
  } catch (error) { /* Ignore restricted storage errors. */ }
  function saveBudgetAlertState() {
    try { localStorage.setItem(BUDGET_ALERTS_KEY, JSON.stringify(budgetAlertState)); } catch (error) { /* Ignore storage errors. */ }
  }
  const CATEGORY_RULES_KEY = "financas-category-rules-v1:" + uid;
  const BUDGET_ALERT_SETTINGS_KEY = "financas-budget-alert-settings-v1:" + uid;
  const MONTHLY_CEILING_KEY = "financas-monthly-ceiling-v1:" + uid;
  const PAID_HISTORICAL_INVOICES_KEY = "financas-paid-historical-invoices-v1:" + uid;
  const INVESTMENT_TYPE_GOALS_KEY = "financas-investment-type-goals-v1:" + uid;
  let categoryRules = [];
  let budgetAlertSettings = { warningThresholdPct: 80, browserNotifications: false };
  let monthlyCeilingOverrides = { defaultLimit: null, byPeriod: {} };
  let paidHistoricalInvoices = {};
  let investmentTypeGoals = [];
  try {
    const rawRules = JSON.parse(localStorage.getItem(CATEGORY_RULES_KEY) || "null");
    if (Array.isArray(rawRules)) categoryRules = rawRules.filter((r) => r && r.id && r.keyword && r.categoryId);
    const rawAlertSettings = JSON.parse(localStorage.getItem(BUDGET_ALERT_SETTINGS_KEY) || "null");
    if (rawAlertSettings && typeof rawAlertSettings === "object") {
      const pct = Math.round(Number(rawAlertSettings.warningThresholdPct));
      budgetAlertSettings = {
        warningThresholdPct: Number.isFinite(pct) && pct >= 50 && pct <= 95 ? pct : 80,
        browserNotifications: Boolean(rawAlertSettings.browserNotifications)
      };
    }
    const rawCeilings = JSON.parse(localStorage.getItem(MONTHLY_CEILING_KEY) || "null");
    if (rawCeilings && typeof rawCeilings === "object") {
      const def = Number(rawCeilings.defaultLimit);
      monthlyCeilingOverrides = {
        defaultLimit: Number.isFinite(def) && def > 0 ? round(def) : null,
        byPeriod: rawCeilings.byPeriod && typeof rawCeilings.byPeriod === "object" ? rawCeilings.byPeriod : {}
      };
    }
    const rawPaidHist = JSON.parse(localStorage.getItem(PAID_HISTORICAL_INVOICES_KEY) || "null");
    if (rawPaidHist && typeof rawPaidHist === "object") paidHistoricalInvoices = rawPaidHist;
    const rawInvTypeGoals = JSON.parse(localStorage.getItem(INVESTMENT_TYPE_GOALS_KEY) || "null");
    if (Array.isArray(rawInvTypeGoals)) {
      investmentTypeGoals = rawInvTypeGoals.filter((g) => g && g.type && Number(g.targetCents) > 0);
    }
  } catch (error) { /* Ignore restricted storage errors. */ }
  function saveCategoryRules() {
    try { localStorage.setItem(CATEGORY_RULES_KEY, JSON.stringify(categoryRules)); } catch (error) { /* Ignore storage errors. */ }
  }
  function saveBudgetAlertSettings() {
    try { localStorage.setItem(BUDGET_ALERT_SETTINGS_KEY, JSON.stringify(budgetAlertSettings)); } catch (error) { /* Ignore storage errors. */ }
  }
  function saveMonthlyCeilingOverrides() {
    try { localStorage.setItem(MONTHLY_CEILING_KEY, JSON.stringify(monthlyCeilingOverrides)); } catch (error) { /* Ignore storage errors. */ }
  }
  function savePaidHistoricalInvoices() {
    try { localStorage.setItem(PAID_HISTORICAL_INVOICES_KEY, JSON.stringify(paidHistoricalInvoices)); } catch (error) { /* Ignore storage errors. */ }
  }
  function saveInvestmentTypeGoals() {
    try { localStorage.setItem(INVESTMENT_TYPE_GOALS_KEY, JSON.stringify(investmentTypeGoals)); } catch (error) { /* Ignore storage errors. */ }
  }
  function historicalInvoiceKey(item, period) {
    return `${item.cardId || item.account || "card"}|${periodOf(item.dueDate) || period || ""}|${item.dueDate || ""}`;
  }
  function browserNotificationStatus() {
    if (typeof window === "undefined" || typeof Notification === "undefined") return "unsupported";
    return Notification.permission || "default";
  }
  function maybeSendBrowserBudgetNotification(notice) {
    if (!notice || !budgetAlertSettings.browserNotifications) return;
    if (browserNotificationStatus() !== "granted") return;
    try {
      const title = notice.level === "exceeded" ? "Teto de gastos atingido" : "Aviso de teto de gastos";
      new Notification(title, { body: notice.message, tag: "financas-budget-alert" });
    } catch (error) { /* Ignore browser notification restrictions. */ }
  }
  function expenseCategoryIdSet() {
    return new Set(expenseCategories().filter((cat) => cat.id !== "uncategorized").map((cat) => cat.id));
  }
  function findCategorySuggestion(description) {
    if (typeof cloudBridge.suggestCategoryFromHistory !== "function") return null;
    return cloudBridge.suggestCategoryFromHistory(
      String(description || ""),
      categoryRules,
      data.transactions,
      expenseCategoryIdSet()
    );
  }
  function monthlyCeilingFor(period) {
    const specific = Number(monthlyCeilingOverrides.byPeriod?.[period]);
    if (Number.isFinite(specific) && specific > 0) return round(specific);
    const fallback = Number(monthlyCeilingOverrides.defaultLimit);
    if (Number.isFinite(fallback) && fallback > 0) return round(fallback);
    return null;
  }
  let onboardingStep = 1;
  let onboardingValues = {};
  const systemThemeQuery = window.matchMedia?.("(prefers-color-scheme: dark)");
  let view = {
    page: "overview",
    month: periodOf(localToday()),
    expenseMonth: periodOf(localToday()),
    expenseGlobalSearch: false,
    expenseDateFrom: "",
    expenseDateTo: "",
    expenseDateFromDraft: "",
    expenseDateToDraft: "",
    expenseDateError: "",
    expenseSearch: "",
    expenseGroup: "todos",
    expenseCategory: "todas",
    expenseBank: "todos",
    expenseUnclassifiedOnly: false,
    expenseMinAmount: "",
    expenseMaxAmount: "",
    selectedTransactions: [],
    bulkCategory: "",
    bulkNatureza: "",
    bulkPersonal100: false,
    lastQuickCategory: "",
    commitmentTab: "payments",
    commitmentMonth: addMonths(periodOf(localToday()), 1),
    calendarMonth: periodOf(localToday()),
    calendarSelectedDay: localToday(),
    invoiceHistoryMonth: periodOf(localToday()),
    receivableFilter: "pending",
    planMonth: addMonths(periodOf(localToday()), 1),
    cardFilter: "todos",
    showCardTable: false,
    openTables: {},
    purchaseAmount: "",
    purchaseInstallments: "1",
    investmentChartMode: "institution",
    investmentActiveSlice: "",
    categoryActiveSlice: "",
    mascotMessage: 0,
    settingsCategoryTab: "expense",
    aiBudgetByPeriod: {}
  };

  const pageInfo = {
    overview: ["SEU RESUMO FINANCEIRO", "Visão geral"],
    expenses: ["ENTRADAS E SAÍDAS", "Gastos e receitas"],
    investments: ["PATRIMÔNIO E RESERVAS", "Investimentos"],
    planning: ["METAS E PREVISÕES", "Planejamento"],
    commitments: ["O QUE VEM PELA FRENTE", "Compromissos"],
    balances: ["SALDOS E CRÉDITO", "Contas e cartões"],
    settings: ["PREFERÊNCIAS E DADOS", "Configurações"]
  };
  const pageOrder = ["overview", "expenses", "commitments", "balances", "investments", "planning", "settings"];
  const commitmentTabOrder = ["payments", "calendar", "invoices", "recurring", "receivables", "installments"];
  let lastRenderedCommitmentTab = "";

  function openLocalDatabase() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error("IndexedDB indisponível"));
      const request = window.indexedDB.open(DATABASE_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(DATABASE_STORE)) db.createObjectStore(DATABASE_STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Falha ao abrir banco local"));
      request.onblocked = () => reject(new Error("Banco local bloqueado por outra aba"));
    });
  }

  async function readLocalDatabase(key = DATABASE_KEY) {
    const db = await openLocalDatabase();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(DATABASE_STORE, "readonly");
      const request = transaction.objectStore(DATABASE_STORE).get(key);
      request.onsuccess = () => { const value = request.result || null; db.close(); resolve(value); };
      request.onerror = () => { const error = request.error; db.close(); reject(error || new Error("Falha ao ler banco local")); };
      transaction.onabort = () => { db.close(); reject(transaction.error || new Error("Leitura cancelada")); };
    });
  }

  async function writeLocalDatabase(value, key = DATABASE_KEY) {
    const db = await openLocalDatabase();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(DATABASE_STORE, "readwrite");
      transaction.objectStore(DATABASE_STORE).put(value, key);
      transaction.oncomplete = () => { db.close(); resolve(); };
      transaction.onerror = () => { const error = transaction.error; db.close(); reject(error || new Error("Falha ao gravar banco local")); };
      transaction.onabort = () => { db.close(); reject(transaction.error || new Error("Gravação cancelada")); };
    });
  }

  function validSavedData(value) {
    if (value?.investmentHistory != null && !Array.isArray(value.investmentHistory)) return false;
    const legacyCollections = ["monthlySummary", "transactions", "payments", "receivables", "installments", "balances", "creditLimits"];
    const currentCollections = ["monthlySummary", "transactions", "categories", "people", "monthlyBudgets", "goals", "investmentAccounts", "banks", "bankAccounts", "payments", "receivables", "recurringExpenses", "installments", "balances", "creditLimits", "activityLog"];
    if (!value || ![1, seed.version].includes(value.version)) return false;
    if (!(value.version === seed.version ? currentCollections : legacyCollections).every((key) => Array.isArray(value[key]))) return false;
    if (value.version !== seed.version) return true;
    return Boolean(value.categoryBreakdowns && typeof value.categoryBreakdowns === "object" && !Array.isArray(value.categoryBreakdowns)
      && value.overdraft && typeof value.overdraft === "object" && !Array.isArray(value.overdraft)
      && typeof value.primaryBankAccountId === "string"
      && ["light", "dark", "system"].includes(value.theme)
      && ["standard", "enlarged", "large"].includes(value.interfaceSize));
  }

  function mergeSavedData(value) {
    if (value.version === seed.version) {
      const exact = clone(value);
      exact.investmentHistory ??= [];
      delete exact._storageUpdatedAt;
      delete exact.exportedAt;
      return exact;
    }
    const merged = { ...clone(seed), ...clone(value), categorySchemaVersion: value.categorySchemaVersion || 1 };
    merged.categories = Array.isArray(merged.categories) && merged.categories.length ? merged.categories : clone(seed.categories);
    const knownCategoryIds = new Set(merged.categories.map((item) => item.id));
    merged.categories = [...clone(seed.categories.filter((item) => !knownCategoryIds.has(item.id))), ...merged.categories];
    merged.monthlyBudgets = Array.isArray(merged.monthlyBudgets) ? merged.monthlyBudgets : [];
    merged.goals = Array.isArray(merged.goals) ? merged.goals : [];
    merged.recurringExpenses = Array.isArray(merged.recurringExpenses) ? merged.recurringExpenses : [];
    merged.people = Array.isArray(merged.people) ? clone(merged.people) : [];
    merged.investmentAccounts = Array.isArray(merged.investmentAccounts) ? merged.investmentAccounts : [];
    merged.transactions = Array.isArray(merged.transactions) ? merged.transactions : clone(seed.transactions);
    merged.overdraft = merged.overdraft || clone(seed.overdraft);
    merged.banks = Array.isArray(value.banks) ? clone(value.banks) : [];
    for (const defaultBank of seed.banks) {
      if (!merged.banks.some((bank) => bankKey(bank.name) === bankKey(defaultBank.name))) {
        merged.banks.push(clone(defaultBank));
      }
    }
    merged.bankAccounts = Array.isArray(value.bankAccounts) ? clone(value.bankAccounts) : clone(seed.bankAccounts);
    const addBankIfMissing = (name, requestedId = "") => {
      const match = merged.banks.find((bank) => bankKey(bank.name) === bankKey(name));
      if (match) return match;
      const bank = { id: requestedId || id("bank"), name: String(name || "Banco").trim() };
      merged.banks.push(bank);
      return bank;
    };
    merged.creditLimits = merged.creditLimits.map((item) => {
      const defaults = seed.creditLimits.find((base) => base.id === item.id) || {};
      const mergedCard = { ...defaults, ...item };
      const bank = merged.banks.find((entry) => entry.id === mergedCard.bankId) || addBankIfMissing(mergedCard.name, mergedCard.bankId);
      return { ...mergedCard, bankId: bank.id };
    });
    merged.bankAccounts = merged.bankAccounts.map((account) => {
      const bank = merged.banks.find((entry) => entry.id === account.bankId) || (account.bankName ? addBankIfMissing(account.bankName) : null);
      return { ...account, bankId: bank?.id || "" };
    });
    merged.primaryBankAccountId = merged.bankAccounts.some((account) => account.id === value.primaryBankAccountId)
      ? value.primaryBankAccountId
      : merged.bankAccounts.find((account) => account.isPrimary)?.id || "";
    merged.bankAccounts = merged.bankAccounts.map((account) => ({ ...account, isPrimary: account.id === merged.primaryBankAccountId }));
    const findBankFor = (name) => merged.banks.find((bank) => bankKey(bank.name) === bankKey(name));
    merged.transactions = merged.transactions.map((item) => ({ ...item, bankId: item.bankId || findBankFor(item.account)?.id || "" }));
    merged.payments = merged.payments.map((item) => ({ ...item, bankId: item.bankId || findBankFor(item.account)?.id || "" }));
    merged.installments = merged.installments.map((item) => ({ ...item, bankId: item.bankId || findBankFor(item.account)?.id || "" }));
    merged.investmentAccounts = merged.investmentAccounts.map((item) => {
      const bank = merged.banks.find((entry) => entry.id === item.institutionId)
        || findBankFor(item.institution)
        || (item.institution ? addBankIfMissing(item.institution, item.institutionId) : null);
      return { ...item, institutionId: bank?.id || "" };
    });
    merged.theme = ["light", "dark", "system"].includes(value.theme) ? value.theme : "system";
    merged.interfaceSize = ["standard", "enlarged", "large"].includes(value.interfaceSize) ? value.interfaceSize : "enlarged";
    merged.activityLog = Array.isArray(value.activityLog) ? clone(value.activityLog).slice(0, 50) : [];
    merged.people = Array.isArray(value.people) ? clone(value.people) : [];
    merged.version = seed.version;
    delete merged._storageUpdatedAt;
    delete merged.exportedAt;
    return merged;
  }

  function normalizedText(value) {
    return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
  }

  function categoryForMigration(item) {
    const text = normalizedText(item.description || item.name);
    const rules = [
      ["subscriptions", /\b(spotify|chatgpt|netflix|prime video|youtube premium|assinaturas?|tim|internet|ifood club)\b/],
      ["shopping", /\b(compras?|amazon|shopee|shein|magalu|mercado ?livre|ml|roupas?|camisas?|celular|relogio|monitor|teclado|cooler|tanquinho)\b/],
      ["food", /\b(supermercado|mercado(?! pago)|atacadao|mateus|ifood|restaurante|pizza|lanche|comida|alimentacao|padaria|acougue)\b/],
      ["transport", /\b(uber|99pop|99 taxi|passagem|onibus|combustivel|gasolina|transporte|corrida)\b/],
      ["health", /\b(farmacia|remedio|saude|academia|clinica|consulta|hospital|oculos)\b/],
      ["education", /\b(escola|faculdade|curso|livro|educacao)\b/],
      ["housing", /\b(aluguel|condominio|energia|eletricidade|agua|luz|moradia)\b/],
      ["leisure", /\b(cinema|jogo|steam|lazer|show|ingresso)\b/],
      ["services", /\b(servicos?|manutencao|conserto|cabeleireiro|barbearia|barbeiro)\b/]
    ];
    return rules.find(([, pattern]) => pattern.test(text))?.[0] || "uncategorized";
  }

  async function backupBeforeCategoryMigration(source) {
    const backupKey = `${CATEGORY_MIGRATION_BACKUP_KEY}-${Date.now()}`;
    const backup = {
      schema: 1,
      createdAt: new Date().toISOString(),
      backupKey,
      reason: "Snapshot anterior à migração da árvore de categorias.",
      data: clone(source)
    };
    let saved = false;
    try { await writeLocalDatabase(backup, backupKey); saved = true; } catch (error) { /* Tenta a cópia local. */ }
    if (!saved) {
      try { localStorage.setItem(backupKey, JSON.stringify(backup)); saved = true; } catch (error) { /* Sem um snapshot não se deve migrar os dados. */ }
    }
    if (!saved) throw new Error("Não foi possível criar o backup interno anterior à migração de categorias.");

  }


  function legacyGroup(value) {
    return ["essential", "lifestyle", "essenciais", "estilo de vida"].includes(normalizedText(value).replace(/[-_]/g, " "));
  }

  async function migrateCategoryTree(source, original) {
    const roots = seed.categories;
    const names = new Map(roots.map(item => [normalizedText(item.name), item.id]));
    const known = new Map(roots.map(item => [item.id, item.id]));
    const archived = new Map((source.archivedCategories || []).map(item => [item.id, item]));
    const children = [];
    const customExpenseRoots = [];
    const customIncomeCategories = [];
    const broad = new Set();
    for (const item of source.categories) {
      if (item?.kind === "income") {
        customIncomeCategories.push({ ...item, kind: "income", group: "income", custom: true });
        known.set(item.id, item.id);
        continue;
      }
      if (known.has(item.id)) continue;
      const same = names.get(normalizedText(item.name));
      if (legacyGroup(item.id) || legacyGroup(item.name) || same) {
        archived.set(item.id, item);
        if (same) known.set(item.id, same);
        else broad.add(item.id);
        continue;
      }
      if (item.custom === true && !item.parentId) {
        const safeGroup = ["essential", "lifestyle", "other"].includes(item.group) ? item.group : "other";
        customExpenseRoots.push({ ...item, kind: "expense", group: safeGroup, custom: true });
        known.set(item.id, item.id);
        continue;
      }
      // Categorias pessoais continuam selecionáveis dentro da árvore nativa.
      const parent = roots.find(root => root.id === item.parentId) || roots.find(root => root.id === "other");
      children.push({ ...item, parentId: parent.id });
      known.set(item.id, item.id);
    }
    const categories = [
      ...roots.flatMap(root => [clone(root), ...children.filter(item => item.parentId === root.id)]),
      ...customExpenseRoots,
      ...customIncomeCategories
    ];
    const expenses = [...source.transactions.filter(item => item.type === "expense"), ...source.recurringExpenses];
    const limits = [...source.monthlyBudgets, ...source.goals];
    const needsMapping = key => key && known.get(key) !== key;
    if (source.categorySchemaVersion === seed.categorySchemaVersion &&
      JSON.stringify(source.categories) === JSON.stringify(categories) &&
      !expenses.some(item => needsMapping(item.category)) && !limits.some(item => needsMapping(item.categoryId))) return false;

    await backupBeforeCategoryMigration(original);
    function mapReference(item, field) {
      const old = item[field];
      if (!needsMapping(old)) return;
      const label = archived.get(old)?.name || old;
      item.legacyCategoryId ??= old;
      item.legacyCategoryName ??= label;
      if (field === "category") {
        item.originalCategory ??= old;
        item.originalCategoryName ??= label;
      }
      const match = known.get(old) || names.get(normalizedText(label));
      const infer = field === "category" && (broad.has(old) || legacyGroup(old));
      item[field] = match || (infer ? categoryForMigration(item) : "uncategorized");
    }
    expenses.forEach(item => mapReference(item, "category"));
    limits.forEach(item => mapReference(item, "categoryId"));
    source.categories = categories;
    source.archivedCategories = [...archived.values()];
    source.categorySchemaVersion = seed.categorySchemaVersion;
    return true;
  }

  async function writeLocalCacheOnly(restored, stamp) {
    const snapshot = { ...clone(restored), _storageUpdatedAt: stamp };
    const serialized = JSON.stringify(snapshot);
    let indexedSaved = false;
    let localSaved = false;
    try { await writeLocalDatabase(snapshot); indexedSaved = true; } catch (error) { indexedSaved = false; }
    try { localStorage.setItem(STORAGE_KEY, serialized); localSaved = true; } catch (error) { localSaved = false; }
    storageMode = indexedSaved ? "indexeddb" : localSaved ? "localStorage" : "memory";
  }

  async function loadLocalCache() {
    let indexed = null;
    let legacy = null;
    let unreadable = false;
    try { indexed = await readLocalDatabase(); } catch (error) { unreadable = Boolean(window.indexedDB); }
    try {
      const serialized = localStorage.getItem(STORAGE_KEY);
      legacy = serialized ? JSON.parse(serialized) : null;
    } catch (error) { unreadable = true; }

    const indexedValid = validSavedData(indexed);
    const localValid = validSavedData(legacy);
    if (indexedValid || localValid) {
      const indexedStamp = Number(indexed?._storageUpdatedAt || 0);
      const localStamp = Number(legacy?._storageUpdatedAt || 0);
      const useLocal = localValid && (!indexedValid || localStamp > indexedStamp);
      const selected = useLocal ? legacy : indexed;
      const restored = mergeSavedData(selected);
      const migrated = await migrateCategoryTree(restored, selected);
      const stamp = migrated ? Math.max(nextStorageTimestamp(), indexedStamp + 1, localStamp + 1) : Number(selected._storageUpdatedAt || nextStorageTimestamp());
      lastStorageTimestamp = Math.max(lastStorageTimestamp, stamp);
      const snapshot = { ...restored, _storageUpdatedAt: stamp };
      let indexedSaved = !useLocal && indexedValid;
      let localSaved = useLocal && localValid;
      try { await writeLocalDatabase(snapshot); indexedSaved = true; } catch (error) { indexedSaved = false; }
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot)); localSaved = true; } catch (error) { localSaved = false; }
      storageMode = indexedSaved ? "indexeddb" : localSaved ? "localStorage" : "memory";
      if (migrated && !indexedSaved && !localSaved) throw new Error("Falha ao gravar a migração.");
      return { restored, hasLocal: true, stamp };
    }

    if (unreadable || indexed != null || legacy != null) {
      return { restored: clone(seed), hasLocal: false, stamp: 0 };
    }
    return { restored: clone(seed), hasLocal: false, stamp: 0 };
  }

  function nextStorageTimestamp() {
    lastStorageTimestamp = Math.max(Date.now(), lastStorageTimestamp + 1);
    return lastStorageTimestamp;
  }

  function setLocalDirty(flag) {
    localDirty = Boolean(flag);
    if (isLocalOnly) return;
    try {
      if (localDirty) localStorage.setItem(DIRTY_STORAGE_KEY, "1");
      else localStorage.removeItem(DIRTY_STORAGE_KEY);
    } catch (error) { /* Ignore storage errors. */ }
  }

  function setLastSyncedRemoteStamp(stamp) {
    const safe = Math.max(0, Number(stamp) || 0);
    if (!safe) return;
    lastSyncedRemoteStamp = safe;
    if (isLocalOnly) return;
    try { localStorage.setItem(LAST_REMOTE_STAMP_KEY, String(safe)); } catch (error) { /* Ignore storage errors. */ }
  }

  function setLastSavedClientUpdatedAt(stamp) {
    const safe = Math.max(0, Number(stamp) || 0);
    if (!safe) return;
    lastSavedClientUpdatedAt = safe;
    if (isLocalOnly) return;
    try { localStorage.setItem(LAST_CLIENT_UPDATED_KEY, String(safe)); } catch (error) { /* Ignore storage errors. */ }
  }

  function setLastSyncedAt(ms) {
    const safe = Math.max(0, Number(ms) || 0);
    if (!safe) return;
    lastSyncedAtMs = safe;
    if (isLocalOnly) return;
    try { localStorage.setItem(LAST_SYNC_AT_KEY, String(safe)); } catch (error) { /* Ignore storage errors. */ }
  }

  let currentSyncState = isLocalOnly ? "local" : "syncing";

  function isOfflineSyncError(error) {
    const code = String(error?.code || "").toLowerCase();
    if (code === "unavailable") return true;
    const msg = String(error?.message || error || "").toLowerCase();
    return msg.includes("the client is offline") || msg.includes("could not reach cloud firestore backend") || msg.includes("code=unavailable");
  }

  function setSyncLabel(state, text) {
    if (disposed) return;
    currentSyncState = state;
    cloudBridge.onSyncState(state, text, lastSyncedAtMs);
    const status = $("#save-status");
    if (status) status.textContent = text;
  }

  function emitConflict(remote, remoteStamp, remoteResetAt) {
    const remoteData = mergeSavedData(cloudBridge.extractFinanceDataFromRemote(remote));
    pendingRemoteConflict = { remote, remoteData, remoteStamp, remoteResetAt };
    const info = {
      local: cloudBridge.computeSnapshotSummary(data, lastStorageTimestamp),
      remote: cloudBridge.computeSnapshotSummary(remoteData, remoteStamp),
      detectedAtMs: Date.now()
    };
    cloudBridge.onConflictChange?.(info);
    setSyncLabel("conflict", "Conflito detectado");
  }

  function persist(message = "Alterações salvas", activityEvent = null, persistOptions = {}) {
    if (disposed) return Promise.resolve();
    if (activityEvent) {
      const event = { id: id("activity"), at: new Date().toISOString(), ...activityEvent };
      data.activityLog = [event, ...(Array.isArray(data.activityLog) ? data.activityLog : [])].slice(0, 50);
    }
    const stamp = nextStorageTimestamp();
    const resetAt = persistOptions.resetAt != null ? persistOptions.resetAt : localResetTimestamp;
    const dataToSave = clone(data);
    const snapshot = { ...dataToSave, _storageUpdatedAt: stamp };
    const save = async () => {
      if (disposed) return;
      if (!isLocalOnly && persistOptions.skipCloud !== true && cloudWriteGateOpen && !pendingRemoteConflict) {
        setSyncLabel("syncing", "Sincronizando…");
      }
      const serialized = JSON.stringify(snapshot);
      let localOk = false;
      try {
        await writeLocalDatabase(snapshot);
        storageMode = "indexeddb";
        try { localStorage.setItem(STORAGE_KEY, serialized); } catch (error) { /* IndexedDB is the primary copy. */ }
        localOk = true;
      } catch (error) {
        try {
          localStorage.setItem(STORAGE_KEY, serialized);
          storageMode = "localStorage";
          localOk = true;
        } catch (storageError) {
          localOk = false;
        }
      }
      if (!disposed) render();
      if (isLocalOnly) {
        if (!localOk) {
          setSyncLabel("error", "Falha ao salvar");
          showToast("Não consegui salvar neste navegador. Baixe um backup para proteger suas alterações.", true);
          return;
        }
        setSyncLabel("local", "Salvo neste navegador");
      } else if (persistOptions.skipCloud !== true) {
        const allowCloudWrite = Boolean(persistOptions.forceCloud) || (cloudWriteGateOpen && !pendingRemoteConflict);
        if (!allowCloudWrite) {
          setLocalDirty(true);
          if (pendingRemoteConflict) {
            setSyncLabel("conflict", "Conflito detectado");
          } else {
            setSyncLabel("offline", localOk ? "Offline / Pendente" : "Falha ao salvar");
          }
          if (message && !disposed) showToast(message + " (aguardando sincronização)");
          return;
        }
        try {
          setLastSavedClientUpdatedAt(stamp);
          await cloudBridge.saveRemote(dataToSave, stamp, { isCreate: !remoteDocExists, resetAt });
          remoteDocExists = true;
          setLocalDirty(false);
          setLastSyncedRemoteStamp(Math.max(lastSyncedRemoteStamp, stamp));
          setLastSyncedAt(Date.now());
          setSyncLabel("synced", "Sincronizado");
        } catch (cloudError) {
          console.error("Cloud sync write error:", cloudError);
          setLocalDirty(true);
          setSyncLabel(localOk ? "offline" : "error", localOk ? "Offline / Pendente" : "Falha ao salvar");
          if (!localOk) {
            showToast("Não consegui salvar. Baixe um backup para proteger suas alterações.", true);
            return;
          }
          showToast(cloudError?.message?.includes("900 KB") ? cloudError.message : "Salvo localmente. A nuvem será atualizada quando a conexão voltar.", true);
          return;
        }
      } else if (localOk) {
        setSyncLabel("synced", "Sincronizado");
      }
      if (message && !disposed) {
        const alertNotice = persistOptions.budgetAlertNotice;
        if (alertNotice) {
          showToast(alertNotice.message, alertNotice.level === "exceeded" ? true : "warning", 4600);
          maybeSendBrowserBudgetNotification(alertNotice);
        } else {
          showToast(message);
        }
      }
    };
    const task = saveQueue.then(save, save);
    saveQueue = task.catch(() => {});
    return task;
  }

  function applyTheme() {
    const theme = data.theme === "system" ? (systemThemeQuery?.matches ? "dark" : "light") : data.theme === "dark" ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.interfaceSize = ["standard", "enlarged", "large"].includes(data.interfaceSize) ? data.interfaceSize : "enlarged";
    const meta = $("meta[name='theme-color']");
    if (meta) meta.content = theme === "dark" ? "#101715" : "#173837";
  }

  const onSystemThemeChange = () => { if (!disposed && appReady && data.theme === "system") { applyTheme(); render(); } };
  systemThemeQuery?.addEventListener?.("change", onSystemThemeChange);

  function round(value) {
    return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
  }

  function toCents(value) {
    const amount = Number(value || 0);
    return Number.isFinite(amount) ? Math.round((amount + Math.sign(amount) * Number.EPSILON) * 100) : 0;
  }

  function fromCents(value) {
    return Number(value || 0) / 100;
  }

  function sumMoney(items, amountOf = (item) => item) {
    return fromCents(items.reduce((sum, item) => sum + toCents(amountOf(item)), 0));
  }

  function money(value) {
    return currency.format(round(value));
  }

  function parseAmount(value) {
    let text = String(value ?? "").trim().replace(/\s|R\$/gi, "");
    if (text.includes(",")) text = text.replace(/\./g, "").replace(",", ".");
    const parsed = Number(text);
    return Number.isFinite(parsed) ? round(parsed) : NaN;
  }

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  }

  function id(prefix) {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  function localToday() {
    const date = new Date();
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function localDateTimeStamp() {
    const date = new Date();
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    const hours = String(date.getHours()).padStart(2, "0");
    const minutes = String(date.getMinutes()).padStart(2, "0");
    const seconds = String(date.getSeconds()).padStart(2, "0");
    return `${year}-${month}-${day}_${hours}-${minutes}-${seconds}`;
  }

  function fromISO(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ""));
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(year, month - 1, day, 12);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
  }

  function validISODate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return false;
    const date = fromISO(value);
    return Boolean(date && date.getFullYear() === Number(value.slice(0, 4))
      && date.getMonth() + 1 === Number(value.slice(5, 7))
      && date.getDate() === Number(value.slice(8, 10)));
  }

  function periodOf(date) {
    return String(date || "").slice(0, 7);
  }

  function addMonths(period, amount) {
    const [year, month] = period.split("-").map(Number);
    const date = new Date(year, month - 1 + amount, 15, 12);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
  }

  function addDateMonths(value, amount, anchorDay = null) {
    const date = fromISO(value);
    if (!date) return "";
    const target = new Date(date.getFullYear(), date.getMonth() + amount, 1, 12);
    const day = Math.min(anchorDay || date.getDate(), new Date(target.getFullYear(), target.getMonth() + 1, 0, 12).getDate());
    target.setDate(day);
    return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, "0")}-${String(target.getDate()).padStart(2, "0")}`;
  }

  function cardInvoiceDatesValid(card) {
    if (!validISODate(card?.closingDate) || !validISODate(card?.dueDate) || card.dueDate < card.closingDate) return false;
    return diffMonths(periodOf(card.closingDate), periodOf(card.dueDate)) <= 1;
  }

  function cardInvoiceCycle(card, purchaseDate) {
    if (!validISODate(purchaseDate) || !cardInvoiceDatesValid(card)) return null;
    const closingAnchor = fromISO(card.closingDate).getDate();
    const dueAnchor = fromISO(card.dueDate).getDate();
    let cycleOffset = 0;
    const closingAt = (offset) => addDateMonths(card.closingDate, offset, closingAnchor);
    const dueAt = (offset) => addDateMonths(card.dueDate, offset, dueAnchor);
    while (purchaseDate > closingAt(cycleOffset) && cycleOffset < 36) cycleOffset += 1;
    while (purchaseDate <= closingAt(cycleOffset - 1) && cycleOffset > -36) cycleOffset -= 1;
    const closingDate = closingAt(cycleOffset);
    if (!closingDate || purchaseDate > closingDate || purchaseDate <= closingAt(cycleOffset - 1)) return null;
    return { closingDate, dueDate: dueAt(cycleOffset), projected: cycleOffset !== 0 };
  }

  function diffMonths(from, to) {
    const [fromYear, fromMonth] = from.split("-").map(Number);
    const [toYear, toMonth] = to.split("-").map(Number);
    return (toYear - fromYear) * 12 + toMonth - fromMonth;
  }

  function monthText(period, capitalize = false) {
    const date = fromISO(`${period}-15`);
    if (!date) return "";
    let label = fullMonth.format(date);
    if (capitalize) label = label.charAt(0).toLocaleUpperCase("pt-BR") + label.slice(1);
    return label;
  }

  function shortMonthText(period, includeYear = false) {
    const date = fromISO(`${period}-15`);
    if (!date) return "";
    if (includeYear) {
      const mm = String(date.getMonth() + 1).padStart(2, "0");
      const yy = String(date.getFullYear()).slice(-2);
      return `${mm}/${yy}`;
    }
    return shortMonth.format(date).replace(".", "");
  }

  function dateText(value) {
    const date = fromISO(value);
    return date ? fullDate.format(date).replace(" de ", " ") : "Sem data";
  }

  function periodsAvailable() {
    const points = [
      ...data.monthlySummary.map((item) => item.period),
      ...data.transactions.flatMap((item) => [transactionPeriod(item), periodOf(item.invoiceDueDate)]),
      ...data.payments.map((item) => periodOf(item.dueDate)),
      ...data.recurringExpenses.filter((item) => item.active !== false).map((item) => periodOf(item.startDate)),
      ...data.monthlyBudgets.map(item => item.period),
      ...data.receivables.map(item => periodOf(item.dueDate)),
      ...data.installments.filter(installmentEnd).flatMap(item => [item.firstDueMonth, installmentEnd(item)])
    ].filter((period) => /^\d{4}-\d{2}$/.test(String(period || ""))).sort();
    if (!points.length) return [periodOf(localToday())];
    const start = points[0];
    const end = points[points.length - 1];
    return Array.from({ length: Math.max(1, diffMonths(start, end) + 1) }, (_, index) => addMonths(start, index));
  }

  function periodRange(start, end) {
    if (!start || !end || end < start) return [];
    return Array.from({ length: diffMonths(start, end) + 1 }, (_, index) => addMonths(start, index));
  }

  function periodOptions(selected, periods = periodsAvailable()) {
    const values = [...new Set([...periods, selected].filter(Boolean))].sort();
    return values.map((period) => `<option value="${esc(period)}" ${period === selected ? "selected" : ""}>${esc(monthText(period, true))}</option>`).join("");
  }

  function monthNavigationMarkup(period, target, label, periods = periodsAvailable()) {
    const index = periods.indexOf(period);
    return `<div class="month-navigation"><button class="month-navigation-arrow" type="button" data-period-step="-1" data-period-target="${target}" aria-label="Mês anterior" ${index <= 0 ? "disabled" : ""}>${icon("chevron-left")}</button><div class="select-wrap"><select class="select-compact" id="${target}-month" aria-label="${label}">${periodOptions(period, periods)}</select></div><button class="month-navigation-arrow" type="button" data-period-step="1" data-period-target="${target}" aria-label="Próximo mês" ${index < 0 || index >= periods.length - 1 ? "disabled" : ""}>${icon("chevron-right")}</button></div>`;
  }

  function monthBase(period) {
    return data.monthlySummary.find((item) => item.period === period) || null;
  }

  function transactionPeriod(item) {
    // A data de fechamento importada representa a fatura, não o dia da compra.
    return periodOf(item.baseline && item.datePrecision === "cycle" && item.invoiceDueDate || item.date);
  }

  function transactionsIn(period) {
    return data.transactions.filter(item => transactionPeriod(item) === period);
  }

  function transactionOrderMap() {
    const map = new Map();
    data.transactions.forEach((item, index) => {
      if (item?.id) map.set(item.id, index);
    });
    return map;
  }

  function compareTransactionsDesc(a, b, orderMap) {
    const dateDiff = String(b.date || "").localeCompare(String(a.date || ""));
    if (dateDiff) return dateDiff;
    const createdA = Number(a.createdAt || 0);
    const createdB = Number(b.createdAt || 0);
    if (createdA !== createdB) return createdB - createdA;
    const rowA = Number(a.sourceRow || 0);
    const rowB = Number(b.sourceRow || 0);
    if (rowA !== rowB) return rowB - rowA;
    return (orderMap.get(b.id) ?? -1) - (orderMap.get(a.id) ?? -1);
  }

  function normalizedAllocation(item) {
    if (item.type === "income") return "income";
    if (["me", "shared", "other", "unknown"].includes(item.allocation)) return item.allocation;
    if (["essential", "lifestyle"].includes(item.allocation)) return "me";
    return "unknown";
  }

  const DEFAULT_EXPENSE_CATEGORY_IDS = new Set((seed.categories || []).map((item) => item.id));

  function categoryKindOf(category) {
    if (cloudBridge.normalizeCategoryKind) return cloudBridge.normalizeCategoryKind(category);
    return category?.kind === "income" ? "income" : "expense";
  }

  function isCategoryCustom(category) {
    if (cloudBridge.isCustomCategory) return cloudBridge.isCustomCategory(category, DEFAULT_EXPENSE_CATEGORY_IDS);
    return Boolean(category && (category.custom === true || category.parentId || categoryKindOf(category) === "income" || !DEFAULT_EXPENSE_CATEGORY_IDS.has(category.id)));
  }

  function expenseCategories() {
    if (cloudBridge.filterCategoriesByKind) return cloudBridge.filterCategoriesByKind(data.categories, "expense");
    return (data.categories || []).filter((item) => categoryKindOf(item) === "expense");
  }

  function incomeCategories() {
    if (cloudBridge.filterCategoriesByKind) return cloudBridge.filterCategoriesByKind(data.categories, "income");
    return (data.categories || []).filter((item) => categoryKindOf(item) === "income");
  }

  function categoryById(categoryId) {
    return data.categories.find((item) => item.id === categoryId) || data.categories.find((item) => item.id === "uncategorized") || { id: "uncategorized", name: "Sem categoria", group: "uncategorized" };
  }

  function categoryLabel(categoryId) {
    const category = categoryById(categoryId);
    return category.parentId ? categoryById(category.parentId).name + " › " + category.name : category.name;
  }

  function categoryOptions(selected = "uncategorized") {
    return expenseCategories().map((category) => `<option value="${esc(category.id)}" ${category.id === selected ? "selected" : ""}>${esc(categoryLabel(category.id))}</option>`).join("");
  }

  function incomeKindOptions() {
    if (cloudBridge.incomeCategoryOptions) return cloudBridge.incomeCategoryOptions(data.categories);
    return [
      { value: "salary", label: "Salário", color: "#2c8a7a", custom: false },
      ...incomeCategories().map((item) => ({ value: item.id, label: item.name, color: item.color || "#2c8a7a", custom: true })),
      { value: "other", label: "Outra receita", color: "#7f948e", custom: false }
    ];
  }

  function incomeKindLabel(value) {
    if (cloudBridge.incomeCategoryLabel) return cloudBridge.incomeCategoryLabel(value, data.categories);
    if (!value || value === "other") return "Outra receita";
    if (value === "salary") return "Salário";
    const found = incomeCategories().find((item) => item.id === value);
    return found ? found.name : "Outra receita";
  }

  function summaryFor(period) {
    return summarizeTransactions(period, transactionsIn(period), monthBase(period));
  }

  function summarizeTransactions(period, items, base) {
    const expensesAdded = items.filter((item) => item.type === "expense" && !item.baseline);
    const incomeAdded = items.filter((item) => item.type === "income");
    const addedExpense = sumMoney(expensesAdded, (item) => item.personalAmount ?? item.amount ?? 0);
    const addedIncome = sumMoney(incomeAdded, (item) => item.amount);
    const salaryAdded = sumMoney(incomeAdded.filter((item) => item.incomeKind === "salary"), (item) => item.amount);
    const importedForecast = items.filter((item) => item.baseline && item.status === "forecast");
    const importedForecastTotal = sumMoney(importedForecast, (item) => item.personalAmount ?? item.amount ?? 0);
    const baseExpense = base ? Number(base.expenses || 0) : importedForecastTotal;
    const baseSalary = base?.salary == null ? null : Number(base.salary);
    return {
      period,
      expenses: fromCents(toCents(baseExpense) + toCents(addedExpense)),
      baseExpense,
      addedExpense,
      salary: baseSalary == null && !salaryAdded ? null : fromCents(toCents(baseSalary || 0) + toCents(salaryAdded)),
      income: baseSalary == null && !incomeAdded.length ? null : fromCents(toCents(baseSalary || 0) + toCents(addedIncome)),
      addedIncome,
      status: base?.status || (importedForecast.length ? "projeção" : "app"),
      hasBase: Boolean(base || importedForecast.length),
      items
    };
  }

  function changeRate(period) {
    const previous = summaryFor(addMonths(period, -1));
    const current = summaryFor(period);
    if (!previous.expenses) return null;
    return ((current.expenses - previous.expenses) / previous.expenses) * 100;
  }

  function effectivePayment(payment) {
    return Number(payment.includedAmount ?? payment.amount ?? 0);
  }

  function paymentsFor(period) {
    return commitmentsFor(period).payments;
  }

  function paymentTotals(period) {
    return summarizePayments(paymentsFor(period));
  }

  function summarizePayments(payments) {
    return {
      planned: fromCents(payments.reduce((sum, item) => sum + toCents(effectivePayment(item)), 0)),
      open: fromCents(payments.filter((item) => !item.paid).reduce((sum, item) => sum + toCents(effectivePayment(item)), 0)),
      paid: fromCents(payments.filter((item) => item.paid).reduce((sum, item) => sum + toCents(effectivePayment(item)), 0)),
      count: payments.filter((item) => !item.paid).length
    };
  }

  function receiveTotals(items = data.receivables) {
    const openItems = items.filter((item) => !item.paid);
    return {
      open: sumMoney(openItems, (item) => item.amount),
      all: sumMoney(items, (item) => item.amount),
      openItems
    };
  }

  function installmentTotal() {
    return sumMoney(data.installments, (item) => item.remainingAmount);
  }

  function installmentPersonalTotal() {
    return sumMoney(data.installments.filter((item) => item.owner === "Eu"), (item) => item.remainingAmount);
  }

  function installmentEnd(item) {
    const count = Number(item.remainingCount);
    if (!item.firstDueMonth || !Number.isInteger(count) || count < 1 || toCents(item.monthlyAmount) <= 0) return "";
    const end = addMonths(item.firstDueMonth, count - 1);
    return item.endMonth && item.endMonth < end ? item.endMonth : end;
  }

  function isInstallment(item) {
    if (item.installmentId || Number(item.installmentCount) > 1) return true;
    const match = (item.description || "").match(/\b(\d{1,3})\s*\/\s*(\d{1,3})\b/);
    return Boolean(match && +match[1] > 0 && +match[2] > 1 && +match[1] <= +match[2]);
  }

  function cardKeyFor(item) {
    const kind = transactionKind(item);
    if (["debit", "pix", "cash", "transfer"].includes(kind) && !item.invoiceDueDate) return "";
    if (item.cardId) {
      const linkedCard = data.creditLimits.find(card => card.id === item.cardId);
      if (linkedCard && !cardSupportsCredit(linkedCard)) return "";
      return item.cardId;
    }
    if (kind !== "credit" || !item.account) return "";
    const key = bankKey(item.account);
    const cards = data.creditLimits.filter(card => bankKey(bankName(card.bankId, card.name)) === key);
    return cards.length === 1 ? cards[0].id : "history-" + key;
  }

  function installmentName(value) {
    return normalizedText(value).replace(/\s*\d+\s*\/\s*\d+\b/g, "").replace(/\s*\([^)]*\)/g, "").trim();
  }

  // Apenas as leituras da mesma renderização compartilham as projeções.
  const monthlyProjections = new Map();
  function commitmentsFor(period) {
    if (monthlyProjections.has(period)) return monthlyProjections.get(period);
    const purchases = data.transactions.filter(item => item.type === "expense" && periodOf(item.invoiceDueDate || item.date) === period);
    const installments = purchases.filter(isInstallment);
    const unmatched = new Set(installments);
    const payments = data.payments.filter(item => periodOf(item.dueDate) === period).map(item => ({ ...item }));
    const invoices = payments.filter(item => item.cardId);
    const groups = new Map();
    function groupFor(key, source) {
      if (!groups.has(key)) groups.set(key, { source, purchases: [], plans: [], planned: 0 });
      return groups.get(key);
    }
    for (const item of purchases) {
      const key = cardKeyFor(item);
      if (key) groupFor(key, item).purchases.push(item);
    }
    let installmentCents = installments.reduce((sum, item) => sum + toCents(item.amount), 0);
    let projectedPersonalCents = 0;
    for (const plan of data.installments) {
      if (period < plan.firstDueMonth || period > installmentEnd(plan)) continue;
      const key = cardKeyFor(plan);
      const cents = toCents(plan.monthlyAmount);
      const recorded = [...unmatched].find(item => item.installmentId === plan.id ||
        (cardKeyFor(item) === key && installmentName(item.description) === installmentName(plan.name)
          && toCents(item.amount) === cents && (key || item.account === plan.account)));
      if (recorded) {
        unmatched.delete(recorded);
        continue;
      }
      installmentCents += cents;
      if (!plan.owner || plan.owner === "Eu") projectedPersonalCents += cents;
      if (key) {
        const group = groupFor(key, plan);
        group.planned += cents;
        group.plans.push(plan);
      } else if (!payments.some(p => p.installmentId === plan.id || (!p.cardId && p.account === plan.account
        && installmentName(p.name) === installmentName(plan.name) && toCents(effectivePayment(p)) === cents))) {
        payments.push({ ...plan, dueDate: period + "-01", amount: fromCents(cents), projected: true, monthOnly: true, virtual: true });
      }
    }
    for (const [key, group] of groups) {
      const card = data.creditLimits.find(entry => entry.id === key);
      const payment = invoices.find(item => item.cardId === key);
      const recordedCents = group.purchases.reduce((sum, item) => sum + toCents(item.amount), 0);
      if (payment) {
        // Uma fatura manual cobre o valor informado. Uma automática cobre as compras já vinculadas.
        if (group.planned && !payment.paid) {
          const existing = toCents(effectivePayment(payment));
          const expected = Math.max(existing, recordedCents + group.planned);
          if (expected > existing) {
            payment.includedAmount = fromCents(expected);
            payment.projected = true;
          }
        }
        continue;
      }
      if (!recordedCents && !group.planned) continue;
      const historical = !group.planned && group.purchases.every(item => item.status === "historical" ||
        (item.baseline && item.status !== "forecast" && !item.invoiceDueDate));
      const due = group.purchases.find(item => item.invoiceDueDate)?.invoiceDueDate;
      const projectedDue = group.planned && validISODate(card?.dueDate)
        ? addDateMonths(card.dueDate, diffMonths(periodOf(card.dueDate), period)) : "";
      const account = bankName(card?.bankId, group.source.account);
      const dueStr = due || projectedDue || period + "-01";
      const histKey = historicalInvoiceKey({ cardId: key, account, dueDate: dueStr }, period);
      const userMarkedPaid = Boolean(paidHistoricalInvoices[histKey]);
      const invoice = {
        cardId: key, bankId: card?.bankId || group.source.bankId, account,
        name: "Fatura · " + (card?.cardName || account), dueDate: dueStr,
        amount: fromCents(recordedCents + group.planned), monthOnly: !due && !projectedDue,
        paid: historical || userMarkedPaid, historical, historicalPaidOverride: userMarkedPaid,
        invoiceKey: histKey, projected: Boolean(group.planned), virtual: true
      };
      invoices.push(invoice);
      if (!historical && !userMarkedPaid) payments.push(invoice);
    }
    const byDate = (a, b) => a.dueDate.localeCompare(b.dueDate);
    const result = { cardGroups: groups, payments: payments.sort(byDate), invoices: invoices.sort(byDate),
      installments: fromCents(installmentCents), projectedPersonal: fromCents(projectedPersonalCents) };
    monthlyProjections.set(period, result);
    return result;
  }

  function installmentMonthlyTotal(period) {
    return commitmentsFor(period).installments;
  }

  function investmentValue(item) {
    if (item.linkedBalanceId) return Number(data.balances.find((balance) => balance.id === item.linkedBalanceId)?.amount || 0);
    return Number(item.currentValue || 0);
  }

  function investmentTotal() {
    return sumMoney(data.investmentAccounts, investmentValue);
  }

  function budgetCategorySumFor(period) {
    return sumMoney(data.monthlyBudgets.filter((item) => item.period === period), (item) => item.limit);
  }

  function budgetTotalFor(period) {
    const standalone = monthlyCeilingFor(period);
    return standalone != null ? standalone : budgetCategorySumFor(period);
  }

  function budgetForCategory(period, categoryId) {
    return sumMoney(data.monthlyBudgets.filter((item) => item.period === period && item.categoryId === categoryId), (item) => item.limit);
  }

  function budgetSpend(period, budgets) {
    const ids = new Set(budgets.map(item => item.categoryId));
    return sumMoney(knownPersonalExpenses(period).filter(item => ids.has(item.category) || ids.has(categoryById(item.category).parentId)), analyticsExpenseAmount);
  }

  function categorySpendFor(period, categoryId) {
    return sumMoney(transactionsIn(period).filter((item) => item.type === "expense" && (item.category === categoryId || categoryById(item.category).parentId === categoryId)), analyticsExpenseAmount);
  }

  function forecastFor(period) {
    const summary = summaryFor(period);
    const monthly = commitmentsFor(period);
    const additional = summary.hasBase ? 0 : monthly.projectedPersonal;
    return {
      period, income: summary.income,
      expenses: fromCents(toCents(summary.expenses) + toCents(additional)),
      status: additional ? "projeção" : summary.hasBase || summary.items.length ? summary.status : "sem dados",
      hasData: Boolean(summary.hasBase || summary.items.length || additional),
      installments: monthly.installments,
      budget: budgetTotalFor(period)
    };
  }

  function balanceTotal() {
    return fromCents(toCents(sumMoney(data.balances, (item) => item.amount)) + toCents(sumMoney(data.bankAccounts, (item) => item.amount)));
  }

  function normalizeCardFunction(card) {
    if (cloudBridge.normalizeCardFunction) return cloudBridge.normalizeCardFunction(card);
    const raw = typeof card === "string" ? card : card?.cardFunction;
    return raw === "debit" || raw === "both" || raw === "credit" ? raw : "credit";
  }

  function cardSupportsCredit(card) {
    if (cloudBridge.cardSupportsCredit) return cloudBridge.cardSupportsCredit(card);
    const fn = normalizeCardFunction(card);
    return fn === "credit" || fn === "both";
  }

  function cardSupportsDebit(card) {
    if (cloudBridge.cardSupportsDebit) return cloudBridge.cardSupportsDebit(card);
    const fn = normalizeCardFunction(card);
    return fn === "debit" || fn === "both";
  }

  function cardFunctionLabel(card) {
    if (cloudBridge.cardFunctionLabel) return cloudBridge.cardFunctionLabel(card);
    const fn = normalizeCardFunction(card);
    return fn === "debit" ? "Débito" : fn === "both" ? "Crédito e débito" : "Crédito";
  }

  function creditCards() {
    return data.creditLimits.filter((item) => cardSupportsCredit(item));
  }

  function debitCards() {
    return data.creditLimits.filter((item) => cardSupportsDebit(item));
  }

  function creditTotals() {
    const cards = creditCards();
    return {
      used: sumMoney(cards, (item) => item.used),
      available: sumMoney(cards, (item) => item.available),
      total: sumMoney(cards, (item) => item.total)
    };
  }

  function transactionKind(value) {
    const kind = typeof value === "string" ? value : value?.transactionKind;
    return ["credit", "transfer", "pix", "debit", "cash", "fee", "other"].includes(kind) ? kind : "unknown";
  }

  function transactionKindLabel(kind) {
    return ({ credit: "Crédito", transfer: "Transferência", pix: "Pix", debit: "Débito", cash: "Dinheiro", fee: "Tarifa", other: "Outro", unknown: "Sem tipo" })[kind] || "Sem tipo";
  }

  function bankKey(value) {
    const normalized = String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR");
    if (normalized.includes("nubank") || normalized.includes("nu bank")) return "nubank";
    if (normalized.includes("itau")) return "itau";
    if (normalized.includes("mercado pago")) return "mercado-pago";
    if (normalized.includes("sicoob")) return "sicoob";
    if (normalized === "inter" || normalized.startsWith("inter ") || normalized.startsWith("inter-")) return "inter";
    return normalized.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "sem-conta";
  }

  function bankById(bankId) {
    return data.banks.find((bank) => bank.id === bankId) || null;
  }

  function bankName(bankId, fallback = "") {
    return bankById(bankId)?.name || fallback || "Banco não informado";
  }

  const bankLogoAssets = [
    { match: "itau", label: "Itaú", light: "/assets/aistudio/Itau_6a8795d7.png", dark: "/assets/aistudio/Itau-Fundo_362fe00a.png", lightClass: "is-filled", darkClass: "is-filled is-itau-dark" },
    { match: "mercado-pago", label: "Mercado Pago", light: "/assets/aistudio/Mercado-Pago_dba25260.png", dark: "/assets/aistudio/Mercado-Pago-Fundo_05252cb0.png", lightClass: "is-light-icon", darkClass: "is-filled" },
    { match: "nubank", label: "Nubank", light: "/assets/aistudio/Nubank_eeec09d6.png", dark: "/assets/aistudio/Nubank-Fundo_67062eb3.png", lightClass: "is-light-icon", darkClass: "is-filled" },
    { match: "picpay", label: "PicPay", light: "/assets/aistudio/PicPay_20aa21fc.png", dark: "/assets/aistudio/PicPay-Fundo_3b4a6fce.png", lightClass: "is-light-icon", darkClass: "is-filled" },
    { match: "sicoob", label: "Sicoob", light: "/assets/aistudio/Sicoob_df4690e6.png", dark: "/assets/aistudio/Sicoob-Fundo_acc20591.png", lightClass: "is-light-icon", darkClass: "is-filled" },
    { match: "pierre", label: "Pierre", light: "/assets/aistudio/Pierre_9afc27c3.webp", dark: "/assets/aistudio/Pierre_9afc27c3.webp", lightClass: "is-filled", darkClass: "is-filled" },
    { match: "99", label: "99", light: "/assets/aistudio/99_2d69451e.png", dark: "/assets/aistudio/99_2d69451e.png", lightClass: "is-filled is-99", darkClass: "is-filled is-99" }
  ];

  function bankLogoMarkup(name) {
    const key = bankKey(name);
    const logo = bankLogoAssets.find((item) => key.includes(item.match));
    if (!logo) return `<span class="account-mark bank-logo-mark bank-logo-fallback" aria-hidden="true">${esc(String(name || "B").trim().charAt(0).toLocaleUpperCase("pt-BR") || "B")}</span>`;
    const effectiveTheme = document.documentElement.dataset.theme || (data.theme === "system" && systemThemeQuery?.matches ? "dark" : data.theme === "dark" ? "dark" : "light");
    const isDark = effectiveTheme === "dark";
    const src = isDark ? logo.dark : logo.light;
    const variantClass = isDark ? logo.darkClass : logo.lightClass;
    return `<span class="account-mark bank-logo-mark ${variantClass}"><img class="bank-logo-image" src="${src}" alt="Logo ${esc(logo.label)}" decoding="async"></span>`;
  }

  function bankSelectOptions(selected = "") {
    return data.banks.map((bank) => ({ value: bank.id, label: bank.name }));
  }

  function accountOrCardOptions(item = null, options = {}) {
    const values = [];
    data.bankAccounts.forEach((account) => values.push({ value: `account:${account.id}`, label: `${bankName(account.bankId)} · ${account.name}` }));
    data.creditLimits.forEach((card) => values.push({ value: `card:${card.id}`, label: `${bankName(card.bankId, card.name)} · ${card.cardName || "Cartão"}` }));
    if (options.includeBanks !== false) data.banks.forEach((bank) => values.push({ value: `bank:${bank.id}`, label: `${bank.name} · outro meio` }));
    ["Débito/PIX", "Dinheiro", "Outra conta"].forEach((name) => values.push({ value: `cash:${name}`, label: name }));
    if (item?.account && !values.some((entry) => entry.value.endsWith(`:${item.cardId || item.bankAccountId || ""}`)) && !values.some((entry) => bankKey(entry.label.split(" · ")[0]) === bankKey(item.account))) {
      values.push({ value: `historical:${item.account}`, label: `${item.account} · cadastro antigo` });
    }
    const source = item?.cardId ? `card:${item.cardId}` : item?.bankAccountId ? `account:${item.bankAccountId}` : item?.bankId ? `bank:${item.bankId}` : item?.account && data.banks.some((bank) => bankKey(bank.name) === bankKey(item.account)) ? `bank:${data.banks.find((bank) => bankKey(bank.name) === bankKey(item.account)).id}` : item?.account ? `cash:${item.account}` : "";
    return { options: values, selected: source };
  }

  function cardSelectionOptions(item = null) {
    const eligibleEntries = cardEntries().filter((card) => !card.hasLimit || cardSupportsCredit(card));
    const options = eligibleEntries.map((card) => ({ value: `card:${card.id}`, label: `${card.institution} · ${card.cardName}` }));
    const legacyBank = item?.bankId || data.banks.find((bank) => bankKey(bank.name) === bankKey(item?.account))?.id || "";
    const matched = creditCards().find((card) => card.bankId === legacyBank);
    const selected = item?.cardId ? `card:${item.cardId}` : item?.id && item?.account ? `historical:${item.account}` : matched ? `card:${matched.id}` : item?.account ? `historical:${item.account}` : options[0]?.value || "";
    if (selected.startsWith("historical:") && !options.some((option) => option.value === selected)) options.push({ value: selected, label: `${item.account} · cartão histórico` });
    return { options, selected };
  }

  function resolveAccountOrCard(value) {
    const [kind, ...rest] = String(value || "").split(":");
    const selectedId = rest.join(":");
    if (kind === "card") {
      const card = data.creditLimits.find((entry) => entry.id === selectedId) || cardEntries().find((entry) => entry.id === selectedId);
      if (!card) return { account: "Outra conta", bankId: "", cardId: "", bankAccountId: "" };
      const resolvedBankId = card.bankId || data.banks.find((bank) => bankKey(bank.name) === bankKey(card.institution || card.name))?.id || "";
      return { account: bankName(resolvedBankId, card.institution || card.name), bankId: resolvedBankId, cardId: data.creditLimits.some((entry) => entry.id === card.id) ? card.id : "", bankAccountId: "" };
    }
    if (kind === "account") {
      const account = data.bankAccounts.find((entry) => entry.id === selectedId);
      if (!account) return { account: "Outra conta", bankId: "", cardId: "", bankAccountId: "" };
      return { account: bankName(account.bankId), bankId: account.bankId, cardId: "", bankAccountId: account.id };
    }
    if (kind === "bank") return { account: bankName(selectedId), bankId: selectedId, cardId: "", bankAccountId: "" };
    const name = kind === "cash" || kind === "historical" ? selectedId : String(value || "Outra conta");
    const matchedBank = data.banks.find((bank) => bankKey(bank.name) === bankKey(name));
    return { account: name || "Outra conta", bankId: matchedBank?.id || "", cardId: "", bankAccountId: "" };
  }

  function transactionCardForSource(value, kind) {
    const source = resolveAccountOrCard(value);
    if (kind === "debit" || kind === "pix" || kind === "cash") {
      const debitCard = source.cardId ? data.creditLimits.find((item) => item.id === source.cardId && cardSupportsDebit(item)) || null : null;
      return { source, card: null, debitCard, ambiguous: false, missing: false };
    }
    if (source.cardId) {
      const card = data.creditLimits.find((item) => item.id === source.cardId) || null;
      if (card && !cardSupportsCredit(card)) {
        return { source, card: null, debitCard: card, ambiguous: false, missing: false };
      }
      return { source, card, ambiguous: false, missing: false };
    }
    const cards = kind === "credit" && source.bankId ? creditCards().filter((item) => item.bankId === source.bankId) : [];
    if (cards.length === 1) {
      const card = cards[0];
      return { source: { account: bankName(card.bankId, card.name), bankId: card.bankId, cardId: card.id, bankAccountId: "" }, card, ambiguous: false, missing: false };
    }
    return { source, card: null, ambiguous: cards.length > 1, missing: kind === "credit" && Boolean(source.bankId) && cards.length === 0 };
  }

  function cardAccounts() {
    const configured = data.creditLimits.map((item) => item.name);
    const historicalCards = [...new Set(data.transactions.filter((item) => item.transactionKind === "credit").map((item) => item.account).filter(Boolean))].filter((account) => !configured.some((name) => bankKey(name) === bankKey(account)));
    return [...new Map([...configured, ...historicalCards].map((account) => [bankKey(account), account])).values()];
  }

  function cardEntries() {
    const configured = data.creditLimits.map((item) => ({ ...item, institution: bankName(item.bankId, item.name), hasLimit: true }));
    const historyOnly = cardAccounts().filter((name) => !data.creditLimits.some((item) => bankKey(bankName(item.bankId, item.name)) === bankKey(name))).map((name) => ({ id: `history-${bankKey(name)}`, name, institution: name, cardName: `Cartão ${name}`, total: null, used: null, available: null, hasLimit: false }));
    return [...configured, ...historyOnly];
  }

  function pendingCardUsage(cardId) {
    return sumMoney(data.transactions.filter((item) => {
      if (item.cardUsageAppliedCardId !== cardId || Number(item.cardUsageAppliedAmount || 0) <= 0) return false;
      if (!item.invoicePaymentId) return true;
      const payment = data.payments.find((entry) => entry.id === item.invoicePaymentId);
      return !payment?.paid;
    }), (item) => item.cardUsageAppliedAmount);
  }

  function syncCardUsage(cardId) {
    const card = data.creditLimits.find((item) => item.id === cardId);
    if (!card) return;
    if (card.manualUsedBase == null || !Number.isFinite(Number(card.manualUsedBase))) card.manualUsedBase = Number(card.used || 0);
    card.used = fromCents(toCents(card.manualUsedBase) + toCents(pendingCardUsage(cardId)));
    card.available = fromCents(toCents(card.total || 0) - toCents(card.used));
  }

  function cardInvoicePayment(card, dueDate) {
    const duePeriod = periodOf(dueDate);
    const exact = data.payments.find((item) => item.cardId === card.id && periodOf(item.dueDate) === duePeriod);
    if (exact) return exact;
    const cardsAtBank = data.creditLimits.filter((item) => item.bankId === card.bankId);
    const institution = bankName(card.bankId, card.name);
    const cardLabel = bankKey(card.cardName || "");
    const candidates = data.payments.filter((item) => !item.cardId && !item.autoCardInvoice
      && periodOf(item.dueDate) === duePeriod
      && bankKey(item.account) === bankKey(institution)
      && (/fatura/i.test(item.name || "") || bankKey(item.name) === bankKey(institution)
        || (cardLabel.length > 2 && bankKey(item.name).includes(cardLabel))));
    if (candidates.length !== 1) return null;
    const candidate = candidates[0];
    const isCardSpecific = cardLabel.length > 2 && bankKey(candidate.name).includes(cardLabel);
    return cardsAtBank.length === 1 || isCardSpecific ? candidate : null;
  }

  function linkCardPurchaseToInvoice(item, card, dueDate) {
    let payment = cardInvoicePayment(card, dueDate);
    if (!payment) {
      payment = {
        id: id("pay"), name: `Fatura · ${card.cardName || bankName(card.bankId, card.name)}`,
        dueDate, account: bankName(card.bankId, card.name), bankId: card.bankId, cardId: card.id,
        amount: 0, includedAmount: 0, paid: false,
        note: "Gerada automaticamente pelas compras registradas neste cartão.",
        autoCardInvoice: true, cardInvoiceGenerated: true, autoCardTransactions: []
      };
      data.payments.push(payment);
    } else if (!Array.isArray(payment.autoCardTransactions)) {
      payment.autoCardTransactions = [];
      payment.autoCardInvoice = true;
      payment.autoCardManualFloorCents = toCents(effectivePayment(payment));
      payment.autoCardOriginalAmount = payment.amount;
      payment.autoCardOriginalHadIncludedAmount = Object.prototype.hasOwnProperty.call(payment, "includedAmount");
      payment.autoCardOriginalIncludedAmount = payment.includedAmount;
      payment.autoCardOriginalCardId = payment.cardId || "";
      payment.autoCardOriginalDueDate = payment.dueDate;
      payment.autoCardOriginalPaid = Boolean(payment.paid);
      payment.autoCardOriginalName = payment.name;
      payment.autoCardOriginalAccount = payment.account;
      payment.autoCardOriginalBankId = payment.bankId;
      payment.cardId = card.id;
    } else if (payment.autoCardManualFloorCents == null && !payment.cardInvoiceGenerated) {
      const previousIds = new Set(payment.autoCardTransactions);
      const previousLinkedCents = data.transactions.filter((transaction) => previousIds.has(transaction.id))
        .reduce((sum, transaction) => sum + toCents(transaction.amount), 0);
      payment.autoCardManualFloorCents = Math.max(0, toCents(effectivePayment(payment)) - previousLinkedCents);
      if (payment.autoCardOriginalAmount == null) payment.autoCardOriginalAmount = fromCents(Math.max(0, toCents(payment.amount) - previousLinkedCents));
      if (payment.autoCardOriginalHadIncludedAmount == null) {
        payment.autoCardOriginalHadIncludedAmount = Object.prototype.hasOwnProperty.call(payment, "includedAmount");
        payment.autoCardOriginalIncludedAmount = payment.autoCardOriginalHadIncludedAmount ? fromCents(payment.autoCardManualFloorCents) : undefined;
      }
      if (payment.autoCardOriginalName == null) payment.autoCardOriginalName = payment.name;
      if (payment.autoCardOriginalAccount == null) payment.autoCardOriginalAccount = payment.account;
      if (payment.autoCardOriginalBankId == null) payment.autoCardOriginalBankId = payment.bankId;
    }
    payment.dueDate = dueDate;
    payment.account = bankName(card.bankId, card.name);
    payment.bankId = card.bankId;
    payment.cardId = card.id;
    payment.autoCardTransactions = [...new Set([...(payment.autoCardTransactions || []), item.id])];
    const linkedIds = new Set(payment.autoCardTransactions);
    const linkedCents = data.transactions.filter((transaction) => linkedIds.has(transaction.id))
      .reduce((sum, transaction) => sum + toCents(transaction.amount), 0);
    const totalCents = Math.max(Number(payment.autoCardManualFloorCents || 0), linkedCents);
    payment.amount = fromCents(totalCents);
    payment.includedAmount = fromCents(totalCents);
    payment.paid = false;
    payment.autoCardInvoice = true;
    item.invoiceDueDate = dueDate;
    item.invoicePaymentId = payment.id;
    item.invoiceContribution = Number(item.amount || 0);
    return payment;
  }

  function unlinkCardPurchaseFromInvoice(item) {
    if (!item?.invoicePaymentId) return;
    const payment = data.payments.find((entry) => entry.id === item.invoicePaymentId);
    if (!payment) return;
    payment.autoCardTransactions = (payment.autoCardTransactions || []).filter((transactionId) => transactionId !== item.id);
    if (payment.autoCardTransactions.length) {
      const linkedIds = new Set(payment.autoCardTransactions);
      const linkedCents = data.transactions.filter((transaction) => linkedIds.has(transaction.id))
        .reduce((sum, transaction) => sum + toCents(transaction.amount), 0);
      const totalCents = Math.max(Number(payment.autoCardManualFloorCents || 0), linkedCents);
      payment.amount = fromCents(totalCents);
      payment.includedAmount = fromCents(totalCents);
      return;
    }
    if (payment.cardInvoiceGenerated) {
      data.payments = data.payments.filter((entry) => entry.id !== payment.id);
      return;
    }
    delete payment.autoCardTransactions;
    delete payment.autoCardInvoice;
    payment.amount = payment.autoCardOriginalAmount;
    if (payment.autoCardOriginalHadIncludedAmount) payment.includedAmount = payment.autoCardOriginalIncludedAmount;
    else delete payment.includedAmount;
    payment.cardId = payment.autoCardOriginalCardId || "";
    payment.dueDate = payment.autoCardOriginalDueDate || payment.dueDate;
    payment.paid = Boolean(payment.autoCardOriginalPaid);
    payment.name = payment.autoCardOriginalName ?? payment.name;
    payment.account = payment.autoCardOriginalAccount ?? payment.account;
    if (payment.autoCardOriginalBankId != null) payment.bankId = payment.autoCardOriginalBankId;
    else delete payment.bankId;
    delete payment.autoCardOriginalCardId;
    delete payment.autoCardOriginalDueDate;
    delete payment.autoCardOriginalPaid;
    delete payment.autoCardManualFloorCents;
    delete payment.autoCardOriginalAmount;
    delete payment.autoCardOriginalHadIncludedAmount;
    delete payment.autoCardOriginalIncludedAmount;
    delete payment.autoCardOriginalName;
    delete payment.autoCardOriginalAccount;
    delete payment.autoCardOriginalBankId;
  }

  function applyCardPurchase(item) {
    if (item.type !== "expense" || !item.cardId || item.baseline) return null;
    if (transactionKind(item) === "debit" || transactionKind(item) === "pix" || transactionKind(item) === "cash") return null;
    const card = data.creditLimits.find((entry) => entry.id === item.cardId);
    if (!card || !cardSupportsCredit(card)) return null;
    if (card.manualUsedBase == null || !Number.isFinite(Number(card.manualUsedBase))) card.manualUsedBase = Number(card.used || 0);
    item.cardUsageAppliedCardId = card.id;
    item.cardUsageAppliedAmount = Number(item.amount || 0);
    const cycle = cardInvoiceCycle(card, item.date);
    if (cycle) {
      const payment = linkCardPurchaseToInvoice(item, card, cycle.dueDate);
      view.commitmentMonth = periodOf(cycle.dueDate);
      syncCardUsage(card.id);
      return { card, cycle, payment };
    }
    item.invoiceDueDate = "";
    syncCardUsage(card.id);
    return { card, cycle: null, payment: null };
  }

  function reconcileCardInvoices(cardId) {
    const card = data.creditLimits.find((item) => item.id === cardId);
    if (!card || !cardSupportsCredit(card)) return 0;
    let reconciled = 0;
    data.transactions.filter((item) => item.type === "expense" && item.cardUsageAppliedCardId === cardId).forEach((item) => {
      const previousPayment = item.invoicePaymentId ? data.payments.find((entry) => entry.id === item.invoicePaymentId) : null;
      if (previousPayment?.paid) return;
      const cycle = cardInvoiceCycle(card, item.date);
      if (!cycle) {
        if (item.invoicePaymentId) unlinkCardPurchaseFromInvoice(item);
        delete item.invoiceDueDate;
        delete item.invoicePaymentId;
        delete item.invoiceContribution;
        transactionReceivableIds(item).forEach((recvId) => {
          const receivable = data.receivables.find((entry) => entry.id === recvId);
          if (receivable?.autoInvoiceDueDate) {
            receivable.dueDate = "";
            delete receivable.autoInvoiceDueDate;
          }
        });
        return;
      }
      if (previousPayment?.cardId === cardId && previousPayment.dueDate === cycle.dueDate
        && item.invoiceDueDate === cycle.dueDate && Number(item.invoiceContribution) === Number(item.amount)) return;
      if (item.invoicePaymentId) unlinkCardPurchaseFromInvoice(item);
      delete item.invoiceDueDate;
      delete item.invoicePaymentId;
      delete item.invoiceContribution;
      linkCardPurchaseToInvoice(item, card, cycle.dueDate);
      transactionReceivableIds(item).forEach((recvId) => {
        const receivable = data.receivables.find((entry) => entry.id === recvId);
        if (receivable && (!receivable.dueDate || receivable.autoInvoiceDueDate)) {
          receivable.dueDate = cycle.dueDate;
          receivable.autoInvoiceDueDate = true;
        }
      });
      reconciled += 1;
      view.commitmentMonth = periodOf(cycle.dueDate);
    });
    syncCardUsage(cardId);
    return reconciled;
  }

  function transactionReceivableIds(item) {
    if (cloudBridge.linkedReceivableIdsOf) return cloudBridge.linkedReceivableIdsOf(item);
    const ids = [];
    const push = (value) => {
      const clean = String(value || "").trim();
      if (clean && !ids.includes(clean)) ids.push(clean);
    };
    if (Array.isArray(item?.linkedReceivableIds)) item.linkedReceivableIds.forEach(push);
    push(item?.linkedReceivableId);
    return ids;
  }

  function transactionSplitEntries(item) {
    if (Array.isArray(item?.splitEntries) && item.splitEntries.length) {
      return item.splitEntries.map((entry) => ({
        person: String(entry?.person || "").trim(),
        amountCents: entry?.amountCents != null ? Number(entry.amountCents) : toCents(entry?.amount || 0),
        receivableId: String(entry?.receivableId || "").trim()
      })).filter((entry) => entry.person || entry.amountCents > 0 || entry.receivableId);
    }
    if (normalizedAllocation(item) === "shared" && String(item?.person || "").trim()) {
      const remainingCents = Math.max(0, toCents(item.amount || 0) - toCents(item.personalAmount || 0));
      return [{
        person: String(item.person).trim(),
        amountCents: remainingCents,
        receivableId: String(item.linkedReceivableId || "").trim()
      }];
    }
    return [];
  }

  function transactionDebtorLabel(item) {
    const entries = transactionSplitEntries(item);
    if (!entries.length) return String(item?.person || "").trim();
    if (entries.length === 1) return entries[0].person;
    if (entries.length === 2) return `${entries[0].person}, ${entries[1].person}`;
    return `${entries[0].person} +${entries.length - 1}`;
  }

  function formatCentsInput(cents) {
    const safe = Number(cents || 0);
    if (!Number.isFinite(safe) || safe <= 0) return "";
    return fromCents(Math.round(safe)).toFixed(2).replace(".", ",");
  }

  function parseMoneyInputCents(raw, { allowEmptyZero = false } = {}) {
    const text = String(raw ?? "").trim();
    if (!text) return { cents: allowEmptyZero ? 0 : 0, invalid: false, empty: true };
    const parsed = parseAmount(text);
    if (!Number.isFinite(parsed) || parsed < 0) return { cents: 0, invalid: true, empty: false };
    return { cents: toCents(parsed), invalid: false, empty: false };
  }

  function isEstimatedShare(item) {
    const linkedIds = transactionReceivableIds(item);
    return item.baseline && normalizedAllocation(item) === "unknown" && !(item.personalAmount > 0)
      && !data.receivables.some((entry) => linkedIds.includes(entry.id));
  }

  function analyticsExpenseAmount(item) {
    const allocation = normalizedAllocation(item);
    if (allocation === "other") return 0;
    if (allocation === "shared") return Number(item.personalAmount || 0);
    if (allocation === "me") return Number(item.personalAmount ?? item.amount ?? 0);
    if (item.personalAmount > 0) return Number(item.personalAmount);
    if (item.baseline && item.category && item.category !== "uncategorized") {
      const linkedIds = transactionReceivableIds(item);
      if (linkedIds.length) {
        const linkedTotalCents = data.receivables
          .filter((entry) => linkedIds.includes(entry.id))
          .reduce((sum, entry) => sum + toCents(entry.amount || 0), 0);
        if (linkedTotalCents > 0) return fromCents(Math.max(0, toCents(item.amount) - linkedTotalCents));
      }
      return Number(item.amount || 0);
    }
    return 0;
  }

  function knownPersonalExpenses(period) {
    return transactionsIn(period).filter((item) => item.type === "expense" && analyticsExpenseAmount(item) > 0);
  }

  function completedMonthsBefore(period, count = 3) {
    return data.monthlySummary.filter((item) => item.period < period && item.status === "realizado" && item.salary != null).sort((a, b) => b.period.localeCompare(a.period)).slice(0, count).reverse();
  }

  function average(values) {
    return values.length ? round(sumMoney(values) / values.length) : null;
  }

  function emergencyGoal() {
    return data.goals.find((goal) => goal.kind === "emergency") || null;
  }

  function monthlySavingsGoal() {
    return data.goals.find((goal) => goal.kind === "monthly_savings") || null;
  }

  function emergencyCurrent() {
    return Number(data.balances.find((item) => item.id === "cofrinho")?.amount || 0);
  }

  function goalCurrent(goal) {
    return goal?.kind === "emergency" ? emergencyCurrent() : Number(goal?.current || 0);
  }

  function maxInstallmentEnd(account) {
    const rows = data.installments.filter((item) => bankKey(item.account) === bankKey(account) && Number(item.remainingCount || 0) > 0);
    return rows.map((item) => item.endMonth || (item.firstDueMonth ? addMonths(item.firstDueMonth, Number(item.remainingCount) - 1) : "")).filter(Boolean).sort().at(-1) || "";
  }

  function futurePaymentsForAccount(account, afterPeriod = view.month) {
    const rows = data.payments.filter((item) => !item.paid && bankKey(item.account) === bankKey(account) && periodOf(item.dueDate) > afterPeriod).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    if (!rows.length) return null;
    const firstPeriod = periodOf(rows[0].dueDate);
    return { period: firstPeriod, amount: sumMoney(rows.filter((item) => periodOf(item.dueDate) === firstPeriod), effectivePayment) };
  }

  function futurePaymentsForCard(card, afterPeriod = view.month) {
    const configuredCardsAtBank = data.creditLimits.filter((item) => item.bankId === card.bankId);
    const exact = periodsAvailable().filter(month => month > afterPeriod).flatMap(month => paymentsFor(month)).filter((item) => !item.paid && item.cardId === card.id && periodOf(item.dueDate) > afterPeriod).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    if (exact.length) {
      const period = periodOf(exact[0].dueDate);
      return { period, amount: sumMoney(exact.filter((item) => periodOf(item.dueDate) === period), effectivePayment) };
    }
    const shared = data.payments.filter((item) => !item.paid && !item.cardId && bankKey(item.account) === bankKey(card.institution) && periodOf(item.dueDate) > afterPeriod).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    if (shared.length && configuredCardsAtBank.length > 1) return { unassigned: true };
    if (shared.length) {
      const period = periodOf(shared[0].dueDate);
      return { period, amount: sumMoney(shared.filter((item) => periodOf(item.dueDate) === period), effectivePayment) };
    }
    return null;
  }

  function installmentEndForCard(card) {
    const active = data.installments.filter((item) => Number(item.remainingCount || 0) > 0);
    const exact = active.filter((item) => item.cardId === card.id);
    if (exact.length) return exact.map((item) => item.endMonth || (item.firstDueMonth ? addMonths(item.firstDueMonth, Number(item.remainingCount) - 1) : "")).filter(Boolean).sort().at(-1) || "";
    const bankCards = data.creditLimits.filter((item) => item.bankId === card.bankId);
    if (bankCards.length > 1 && active.some((item) => !item.cardId && bankKey(item.account) === bankKey(card.institution))) return "Cartão não vinculado";
    return maxInstallmentEnd(card.institution);
  }

  function healthStatus(value, labels = {}) {
    const text = labels[value] || ({ good: "Bom", attention: "Atenção", critical: "Crítico", missing: "Sem dados" })[value];
    return `<span class="health-status ${value}">${esc(text)}</span>`;
  }

  function renderFinancialHealth(period) {
    const recent = completedMonthsBefore(period, 3);
    const meanIncome = average(recent.map((item) => item.salary));
    const meanSurplus = average(recent.map((item) => Number(item.salary) - Number(item.expenses)));
    const surplusRatio = meanIncome ? meanSurplus / meanIncome : null;
    const surplusState = surplusRatio == null ? "missing" : surplusRatio < 0 ? "critical" : surplusRatio < .1 ? "attention" : "good";
    const nextMonth = addMonths(period, 1);
    const nextOpenPayments = paymentTotals(nextMonth).open;
    const paymentRatio = meanIncome ? nextOpenPayments / meanIncome : null;
    const paymentState = paymentRatio == null ? "missing" : paymentRatio > .55 ? "critical" : paymentRatio > .3 ? "attention" : "good";
    const credits = creditTotals();
    const creditRatio = credits.total ? credits.used / credits.total : null;
    const creditState = creditRatio == null ? "missing" : creditRatio > .75 ? "critical" : creditRatio > .4 ? "attention" : "good";
    const goal = emergencyGoal();
    const reserve = emergencyCurrent();
    const reservePercent = goal?.target ? Math.min(100, reserve / Number(goal.target) * 100) : null;
    const reserveState = reservePercent == null ? "missing" : reservePercent >= 100 ? "good" : reservePercent >= 25 ? "attention" : "critical";
    const overdraft = data.overdraft || {};
    const overdraftKnown = overdraft.limit != null && overdraft.used != null;
    const overdraftState = !overdraftKnown ? "missing" : Number(overdraft.used) > 0 ? "critical" : "good";
    const rows = [
      { label: "Sobra média (3 meses)", value: meanSurplus == null ? "Renda mensal não informada" : `${money(meanSurplus)} por mês`, detail: recent.length < 3 ? `Calculada com ${recent.length} mês(es) fechado(s) com salário informado.` : "Média de salário menos despesas dos últimos 3 meses fechados.", state: surplusState },
      { label: "Pagamentos cadastrados x renda média", value: paymentRatio == null ? "Sem renda média para comparar" : `${money(nextOpenPayments)} em ${monthText(nextMonth, true)} · ${Math.round(paymentRatio * 100)}% da renda média`, detail: "Considera somente pagamentos em aberto cadastrados para o próximo mês; não representa toda a fatura futura.", state: paymentState },
      { label: "Cheque especial", value: overdraftKnown ? `${money(overdraft.used)} utilizado de ${money(overdraft.limit)}` : "Limite e uso não informados", detail: overdraftKnown && Number(overdraft.used) > 0 ? "Há uso registrado. Consulte seu banco para confirmar juros e prazo." : "Você pode preencher os dados em Contas e cartões.", state: overdraftState, action: "edit-overdraft", actionLabel: overdraftKnown ? "Atualizar" : "Informar" },
      { label: "Limite dos cartões em uso", value: credits.total ? `${money(credits.used)} de ${money(credits.total)} · ${creditRatio.toLocaleString("pt-BR", { style: "percent", maximumFractionDigits: 1 })}` : "Limites não informados", detail: "Percentual calculado a partir dos limites que você cadastrou.", state: creditState },
      { label: "Reserva de emergência", value: goal ? `${money(reserve)} de ${money(goal.target)} · ${reservePercent.toFixed(0)}%` : `${money(reserve)} no Cofrinho · meta não definida`, detail: goal ? "O saldo atual do Cofrinho é comparado à meta definida por você." : "Defina uma meta do tipo Reserva de emergência para acompanhar o progresso.", state: reserveState, action: goal ? "edit-goal" : "add-emergency-goal", actionLabel: goal ? "Ajustar meta" : "Definir meta", id: goal?.id }
    ];
    return `<section class="card health-card"><div class="card-header"><div><h3 class="card-title">Saúde financeira</h3><p class="card-subtitle">Indicadores calculados com os registros disponíveis no app.</p></div></div><div class="health-list">${rows.map((item) => `<div class="health-row"><span class="health-mark ${item.state}" aria-hidden="true">${item.state === "good" ? "✓" : item.state === "missing" ? "–" : "×"}</span><div class="health-copy"><div class="health-heading"><strong>${esc(item.label)}</strong>${healthStatus(item.state)}</div><p>${esc(item.value)}</p><small>${esc(item.detail)}</small></div>${item.action ? `<button class="button button-light health-action" data-action="${item.action}" ${item.id ? `data-id="${esc(item.id)}"` : ""}>${esc(item.actionLabel)}</button>` : ""}</div>`).join("")}</div><p class="soft-note">Faixas simples do app: sobra média negativa e qualquer uso do cheque especial são Crítico; pagamentos futuros acima de 55% da renda e cartões acima de 75% também. Abaixo de 25% da meta de reserva é Crítico. Isto não é avaliação financeira profissional.</p></section>`;
  }

  function renderFinancialInsights(period) {
    const summary = summaryFor(period);
    const actual = completedMonthsBefore(period, 3);
    const meanExpense = average(actual.map((item) => item.expenses));
    const items = transactionsIn(period);
    const top = knownPersonalExpenses(period).sort((a, b) => analyticsExpenseAmount(b) - analyticsExpenseAmount(a))[0];
    const uncategorized = items.filter((item) => item.type === "expense" && (item.category || "uncategorized") === "uncategorized").length;
    const insights = [];
    if (summary.status === "parcial") insights.push(`${monthText(period, true)} está parcial: ${money(summary.expenses)} em gastos pessoais registrados até agora. Ainda não é comparável ao total de meses fechados.`);
    else if (meanExpense != null && meanExpense > 0) {
      const delta = summary.expenses - meanExpense;
      const pct = Math.abs(delta / meanExpense * 100).toFixed(0);
      const prefix = summary.status === "projeção" ? `A previsão para ${monthText(period, true)} fica` : `${monthText(period, true)} ficou`;
      insights.push(`${prefix} ${money(Math.abs(delta))} (${pct}%) ${delta > 0 ? "acima" : "abaixo"} da média de gastos dos ${actual.length} meses fechados anteriores (${money(meanExpense)}).`);
    }
    if (top) {
      const dateNote = top.baseline ? "data exata não disponível na planilha" : dateText(top.date);
      insights.push(`Maior gasto detalhado${isEstimatedShare(top) ? " (estimativa)" : ""} · ${top.description}, ${money(analyticsExpenseAmount(top))} (${dateNote}).`);
    }
    const subscriptionRows = knownPersonalExpenses(period).filter((item) => /assin|subscription/i.test(`${item.category} ${item.description}`));
    if (subscriptionRows.length) insights.push(`Assinaturas identificadas nos detalhes deste mês somam ${money(sumMoney(subscriptionRows, analyticsExpenseAmount))}.`);
    const nextInstallments = installmentMonthlyTotal(addMonths(period, 1));
    if (nextInstallments) insights.push(`Parcelas conhecidas para ${monthText(addMonths(period, 1), true)} somam ${money(nextInstallments)}; ficam separadas das faturas para evitar duplicidade.`);
    const goal = emergencyGoal();
    if (goal?.target) insights.push(`A reserva no Cofrinho está em ${Math.min(100, emergencyCurrent() / Number(goal.target) * 100).toFixed(0)}% da meta que você definiu.`);
    if (uncategorized) insights.push(`${uncategorized} lançamento(s) deste mês estão sem categoria; classificá-los melhora os gráficos por categoria.`);
    if (data.overdraft?.limit == null || data.overdraft?.used == null) insights.push("O app ainda não tem o limite e o uso do cheque especial; esse indicador não entra em estimativas.");
    if (!insights.length) insights.push("Ainda há poucos detalhes para gerar comentários neste período. Continue registrando seus movimentos no app.");
    return `<section class="card insight-card"><div class="card-header"><div><h3 class="card-title">Resumo comentado</h3><p class="card-subtitle">Leituras automáticas de ${esc(monthText(period, true))}, baseadas nos seus registros.</p></div></div><ul class="insight-list">${insights.map((item) => `<li>${esc(item)}</li>`).join("")}</ul></section>`;
  }

  function costOfLivingStats() {
    const today = localToday();
    const expenses = data.transactions.filter((item) => item.type === "expense" && !item.baseline
      && item.source !== "workbook" && item.status !== "forecast" && validISODate(item.date) && item.date <= today
      && ["me", "shared"].includes(normalizedAllocation(item))
      && (normalizedAllocation(item) === "shared" ? Number(item.personalAmount || 0) > 0 : Number(item.personalAmount ?? item.amount ?? 0) > 0));
    const dates = [...new Set(expenses.map((item) => item.date))].sort();
    const totalCents = expenses.reduce((sum, item) => {
      const amount = normalizedAllocation(item) === "shared" ? Number(item.personalAmount || 0) : Number(item.personalAmount ?? item.amount ?? 0);
      return sum + Math.max(0, toCents(amount));
    }, 0);
    const first = dates[0] ? fromISO(dates[0]) : null;
    const todayDate = fromISO(today);
    const spanDays = first && todayDate ? Math.floor((Date.UTC(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate()) - Date.UTC(first.getFullYear(), first.getMonth(), first.getDate())) / 86400000) + 1 : 0;
    const averageDailyCents = spanDays ? totalCents / spanDays : 0;
    const average = days => dates.length >= 30 ? fromCents(Math.round(averageDailyCents * days)) : null;
    return { daily: average(1), weekly: average(7), monthly: average(30.4375), distinctDays: dates.length, remainingDays: Math.max(0, 30 - dates.length), spanDays, totalCents, averageDailyCents };
  }

  function renderCostOfLiving() {
    const stats = costOfLivingStats();
    if (stats.distinctDays < 30) {
      const progress = Math.min(100, stats.distinctDays / 30 * 100);
      return `<section class="card cost-of-living section-gap"><div class="card-header"><div><h3 class="card-title">Custo de vida</h3><p class="card-subtitle">Estimativa baseada apenas em despesas reais e na sua parte dos gastos.</p></div></div><p>Faltam <strong>${stats.remainingDays} ${stats.remainingDays === 1 ? "dia" : "dias"}</strong> de registros para calcular seu custo de vida com precisão.</p><div class="life-progress" role="progressbar" aria-label="Dias com despesas registradas" aria-valuenow="${stats.distinctDays}" aria-valuemin="0" aria-valuemax="30"><span style="width:${progress}%"></span></div><small>${stats.distinctDays} de 30 dias distintos registrados. Projeções e histórico importado não entram nesta contagem.</small></section>`;
    }
    return `<section class="card cost-of-living section-gap"><div class="card-header"><div><h3 class="card-title">Custo de vida</h3><p class="card-subtitle">Médias pessoais a partir de ${stats.spanDays} dias corridos e ${stats.distinctDays} dias com despesas reais.</p></div></div><div class="life-cost-grid"><div><span>Média diária</span><strong>${money(stats.daily)}</strong></div><div><span>Média semanal</span><strong>${money(stats.weekly)}</strong></div><div><span>Média mensal</span><strong>${money(stats.monthly)}</strong></div></div><small>Despesas reais do app até hoje; sem previsões nem valores históricos importados.</small></section>`;
  }

  function recurringOccurrences(item) {
    const start = fromISO(item.startDate);
    if (!start) return [];
    const today = localToday();
    const horizon = addDateMonths(today, 12, fromISO(today).getDate());
    const interval = item.frequency === "annual" ? 12 : 1;
    const output = [];
    for (let offset = 0; offset <= 600; offset += interval) {
      const yearMonth = new Date(start.getFullYear(), start.getMonth() + offset, 1, 12);
      const month = String(yearMonth.getMonth() + 1).padStart(2, "0");
      const day = Math.min(Number(item.chargeDay || start.getDate()), new Date(yearMonth.getFullYear(), yearMonth.getMonth() + 1, 0, 12).getDate());
      const date = `${yearMonth.getFullYear()}-${month}-${String(day).padStart(2, "0")}`;
      if (date >= item.startDate && date >= today && date <= horizon) output.push(date);
    }
    return output;
  }

  function recurringChargeDateForPeriod(item, period) {
    if (!item || item.active === false || !validISODate(item.startDate)) return "";
    const start = fromISO(item.startDate);
    const [year, month] = period.split("-").map(Number);
    const chargeMonth = new Date(year, month - 1, 1, 12);
    if (chargeMonth < new Date(start.getFullYear(), start.getMonth(), 1, 12)) return "";
    if (item.frequency === "annual" && month !== start.getMonth() + 1) return "";
    const day = Math.min(Number(item.chargeDay || start.getDate()), new Date(year, month, 0, 12).getDate());
    const date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    return date >= item.startDate ? date : "";
  }

  function generateDueRecurringExpenses() {
    const today = localToday();
    const period = periodOf(today);
    const due = data.recurringExpenses.flatMap((recurring) => {
      const chargeDate = recurringChargeDateForPeriod(recurring, period);
      const occurrenceKey = `${recurring.id}:${period}`;
      if (!chargeDate || chargeDate > today || (recurring.skippedPeriods || []).includes(period) || data.transactions.some((item) => item.recurringId === recurring.id && item.recurringPeriod === period)) return [];
      const amountCents = Number(recurring.amountCents ?? toCents(recurring.amount));
      if (!Number.isInteger(amountCents) || amountCents <= 0) return [];
      const cardId = recurring.cardId || "";
      return [{
        id: `recurring-${occurrenceKey}`, type: "expense", date: chargeDate, description: recurring.name,
        amount: fromCents(amountCents), account: recurring.account || "Outra conta", bankId: recurring.bankId || "",
        bankAccountId: recurring.bankAccountId || "", cardId, allocation: "me", personalAmount: fromCents(amountCents),
        transactionKind: cardId ? "credit" : "other", category: recurring.category || "subscriptions",
        status: cardId ? "bill" : "paid", person: "", note: "Gerada automaticamente da cobrança recorrente.",
        recurringId: recurring.id, recurringPeriod: period, recurringOccurrenceKey: occurrenceKey,
        createdAt: Date.now()
      }];
    });
    if (!due.length) return 0;
    due.forEach((item) => {
      data.transactions.push(item);
      if (item.cardId) applyCardPurchase(item);
    });
    return due.length;
  }

  function chartNiceMaxCents(maxCents) {
    if (cloudBridge.niceChartMaxCents) return cloudBridge.niceChartMaxCents(maxCents);
    const safe = Math.max(0, Math.round(Number(maxCents) || 0));
    if (safe <= 0) return 10000;
    const reais = safe / 100;
    const mag = Math.pow(10, Math.floor(Math.log10(reais)));
    const norm = reais / mag;
    const factor = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
    return Math.round(factor * mag * 100);
  }

  function chartShares(items) {
    if (cloudBridge.computeShareItems) return cloudBridge.computeShareItems(items);
    const positive = items.filter((item) => Number(item.valueCents || 0) > 0).sort((a, b) => b.valueCents - a.valueCents);
    const totalCents = positive.reduce((sum, item) => sum + item.valueCents, 0);
    return { totalCents, items: positive.map((item) => ({ ...item, percent: totalCents ? Math.round((item.valueCents / totalCents) * 1000) / 10 : 0 })) };
  }

  function chartDonutSegments(items, radius = 58, gapPx = 2.4) {
    if (cloudBridge.computeDonutSegments) return cloudBridge.computeDonutSegments(items, radius, gapPx);
    const { totalCents, items: shares } = chartShares(items);
    const circumference = 2 * Math.PI * radius;
    const gap = shares.length > 1 ? gapPx : 0;
    let offset = 0;
    return {
      totalCents,
      segments: shares.map((item) => {
        const raw = (item.valueCents / Math.max(1, totalCents)) * circumference;
        const vis = Math.max(1.2, raw - gap);
        const seg = { ...item, dashArray: `${vis.toFixed(2)} ${(circumference - vis).toFixed(2)}`, dashOffset: offset === 0 ? "0.00" : (-offset).toFixed(2), circumference };
        offset += raw;
        return seg;
      })
    };
  }

  function chartLineGeom(valuesCents, width, height, maxCents, padX = 8, padY = 10) {
    if (cloudBridge.computeLineChartGeometry) return cloudBridge.computeLineChartGeometry(valuesCents, width, height, maxCents, padX, padY);
    if (!valuesCents.length) return { points: [], linePath: "", areaPath: "" };
    const safeMax = Math.max(1, maxCents);
    const innerW = Math.max(1, width - padX * 2);
    const innerH = Math.max(1, height - padY * 2);
    const stepX = valuesCents.length > 1 ? innerW / (valuesCents.length - 1) : 0;
    const baseY = padY + innerH;
    const points = valuesCents.map((val, idx) => ({
      x: Math.round((valuesCents.length > 1 ? padX + stepX * idx : padX + innerW / 2) * 10) / 10,
      y: Math.round((baseY - Math.min(1, Math.max(0, val) / safeMax) * innerH) * 10) / 10,
      valueCents: Math.round(val),
      index: idx
    }));
    const linePath = points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
    const areaPath = points.length > 1 ? `${linePath} L ${points.at(-1).x} ${baseY} L ${points[0].x} ${baseY} Z` : "";
    return { points, linePath, areaPath };
  }

  function formatAxisMoney(valueReais) {
    if (valueReais >= 1000) return `${(valueReais / 1000).toLocaleString("pt-BR", { maximumFractionDigits: valueReais >= 10000 ? 0 : 1 })} mil`;
    return money(valueReais).replace(",00", "");
  }

  function formatPct(pct) {
    return `${Number(pct || 0).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
  }

  function stackedRatioBarMarkup(segments, ariaLabel = "Composição") {
    const { totalCents, items } = chartShares(segments);
    if (!totalCents || !items.length) return "";
    return `<div class="ratio-bar-track" role="img" aria-label="${esc(ariaLabel)}">${items.map((item) => `<span class="ratio-bar-segment" style="width:${item.percent}%;background:${esc(item.color)}" title="${esc(item.label)}: ${esc(money(fromCents(item.valueCents)))} (${formatPct(item.percent)})"></span>`).join("")}</div>
      <div class="ratio-legend-grid">${items.map((item) => `<div class="ratio-legend-item"><i style="background:${esc(item.color)}" aria-hidden="true"></i><div><strong>${esc(item.label)}</strong><small>${esc(money(fromCents(item.valueCents)))} · ${formatPct(item.percent)}</small></div></div>`).join("")}</div>`;
  }

  function renderRecurringProjectionChart(active) {
    if (!active.length) return "";
    const today = localToday();
    const startMonth = periodOf(today);
    const months = Array.from({ length: 12 }, (_, idx) => addMonths(startMonth, idx));
    const buckets = months.map((period) => {
      let totalCents = 0;
      let hasAnnual = false;
      for (const item of active) {
        const chargeDate = recurringChargeDateForPeriod(item, period);
        if (!chargeDate) continue;
        if ((item.skippedPeriods || []).includes(period)) continue;
        const cents = item.amountCents != null ? Number(item.amountCents) : toCents(item.amount);
        if (cents > 0) {
          totalCents += cents;
          if (item.frequency === "annual") hasAnnual = true;
        }
      }
      return { period, totalCents, hasAnnual };
    });
    const maxRaw = Math.max(0, ...buckets.map((b) => b.totalCents));
    if (maxRaw <= 0) return "";
    const axisMax = chartNiceMaxCents(maxRaw);
    const hasAnyAnnual = buckets.some((b) => b.hasAnnual);
    return `<section class="card section-gap">
      <div class="card-header">
        <div>
          <h3 class="card-title">Projeção mensal de recorrências</h3>
          <p class="card-subtitle">Total previsto para os próximos 12 meses${hasAnyAnnual ? " (meses com cobrança anual em destaque)" : ""}.</p>
        </div>
        ${hasAnyAnnual ? `<div class="forecast-legend"><span><i></i>Mensal</span><span class="annual"><i></i>Inclui anual</span></div>` : ""}
      </div>
      <div class="axis-bar-chart" role="img" aria-label="Projeção mensal de assinaturas e recorrências">
        <div class="axis-bar-y"><span>${esc(formatAxisMoney(fromCents(axisMax)))}</span><span>${esc(formatAxisMoney(fromCents(axisMax / 2)))}</span><span>R$ 0</span></div>
        <div class="axis-bar-grid">
          <div class="axis-gridlines"><i></i><i></i><i></i></div>
          <div class="axis-bar-columns">
            ${buckets.map((b) => {
              const pct = b.totalCents > 0 ? Math.max(4, (b.totalCents / axisMax) * 100) : 0;
              return `<div class="axis-bar-col ${b.period === startMonth ? "is-current" : ""}" tabindex="0" data-chart-tip="${esc(`${monthText(b.period, true)}: ${money(fromCents(b.totalCents))}${b.hasAnnual ? " · inclui anual" : ""}`)}">
                <div class="axis-bar-slot">
                  <span class="axis-bar-fill ${b.hasAnnual ? "is-annual" : ""}" style="height:${pct}%"></span>
                  ${b.totalCents > 0 ? `<em class="axis-bar-val">${esc(formatAxisMoney(fromCents(b.totalCents)))}</em>` : ""}
                </div>
                <small>${esc(shortMonthText(b.period, true))}</small>
              </div>`;
            }).join("")}
          </div>
        </div>
      </div>
    </section>`;
  }

  function renderRecurringExpenses() {
    const active = data.recurringExpenses.filter((item) => item.active !== false);
    const projections = active.flatMap((item) => recurringOccurrences(item).map((date) => ({ item, date })))
      .sort((a, b) => a.date.localeCompare(b.date) || a.item.name.localeCompare(b.item.name, "pt-BR"));
    const totalCents = projections.reduce((sum, projection) => sum + (projection.item.amountCents != null ? Number(projection.item.amountCents) : toCents(projection.item.amount)), 0);
    const rows = data.recurringExpenses.map((item) => `<tr><td><strong>${esc(item.name)}</strong><span class="sub-cell">${esc(categoryLabel(item.category || "uncategorized"))}</span></td><td>${item.frequency === "annual" ? "Anual" : "Mensal"} · dia ${Number(item.chargeDay || 1)}</td><td>${esc(item.cardId ? data.creditLimits.find((card) => card.id === item.cardId)?.cardName || item.account : item.account || "Conta")}</td><td class="amount-cell">${money(fromCents(item.amountCents != null ? Number(item.amountCents) : toCents(item.amount)))}</td><td>${item.active === false ? statusPill("Pausada", "neutral") : statusPill("Ativa", "paid")}</td><td><div class="table-actions"><button class="button button-quiet" data-action="toggle-recurring" data-id="${esc(item.id)}">${item.active === false ? "Ativar" : "Pausar"}</button><button class="small-action" data-action="edit-recurring" data-id="${esc(item.id)}" aria-label="Editar ${esc(item.name)}">${icon("edit")}</button><button class="small-action danger" data-action="delete-recurring" data-id="${esc(item.id)}" aria-label="Excluir ${esc(item.name)}">${icon("trash")}</button></div></td></tr>`).join("");
    const projectionRows = projections.map(({ item, date }) => `<tr><td>${esc(dateText(date))}</td><td><strong>${esc(item.name)}</strong><span class="sub-cell">${item.frequency === "annual" ? "Anual" : "Mensal"} · ${esc(categoryLabel(item.category || "uncategorized"))}</span></td><td>${esc(item.cardId ? data.creditLimits.find((card) => card.id === item.cardId)?.cardName || item.account : item.account || "Conta")}</td><td class="amount-cell">${money(fromCents(item.amountCents != null ? Number(item.amountCents) : toCents(item.amount)))}</td></tr>`).join("");
    const totalText = money(fromCents(totalCents));
    return `<div class="recurring-summary"><div><span>Recorrências ativas</span><strong>${active.length}</strong></div><div><span>Projeção nos próximos 12 meses</span><strong>${totalText}</strong></div></div>${renderRecurringProjectionChart(active)}${collapsibleTableCard({
      key: "recurring-list",
      title: "Assinaturas e cobranças recorrentes",
      subtitle: "Projeções não viram despesas reais nem alteram saldo ou limite até você registrar a cobrança.",
      compactSubtitle: `${data.recurringExpenses.length} cadastrada(s) · ${active.length} ativa(s)`,
      metricLabel: "Ativas",
      metricValue: String(active.length),
      headerAction: `<button class="button button-light" data-action="add-recurring">${icon("plus")} Nova recorrência</button>`,
      bodyHtml: rows ? `<div class="table-wrap"><table><thead><tr><th>Serviço</th><th>Frequência</th><th>Pagamento</th><th>Valor</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty-inline">Nenhuma recorrência cadastrada. Adicione serviços como Spotify, ChatGPT ou internet.</div>`
    })}${collapsibleTableCard({
      key: "recurring-proj",
      title: "Próximas cobranças projetadas",
      subtitle: "Até 12 meses a partir de hoje; cobranças anuais aparecem quando entram no período.",
      compactSubtitle: `${projections.length} ocorrência(s) em 12 meses`,
      metricLabel: "Total 12 meses",
      metricValue: totalText,
      bodyHtml: projectionRows ? `<div class="table-wrap movement-scroll" tabindex="0" aria-label="Próximas cobranças projetadas"><table><thead><tr><th>Data prevista</th><th>Descrição</th><th>Forma de pagamento</th><th>Valor</th></tr></thead><tbody>${projectionRows}</tbody></table></div>` : `<div class="empty-inline">Nenhuma cobrança recorrente prevista nos próximos 12 meses.</div>`
    })}`;
  }

  function renderDebtSummary(period) {
    const nextPeriod = paymentsFor(period).length ? period : addMonths(period, 1);
    const nextPayments = paymentsFor(nextPeriod).filter(item => !item.paid);
    const nextOpen = sumMoney(nextPayments, effectivePayment);
    const futurePayments = periodsAvailable().filter(month => month > nextPeriod)
      .flatMap(month => paymentsFor(month)).filter(item => !item.paid);
    const futureTotal = sumMoney(futurePayments, effectivePayment);
    const lastEnd = data.installments.map(installmentEnd).filter(Boolean).sort().at(-1);
    const overdraft = data.overdraft || {};
    return `<section class="card section-gap"><div class="card-header"><div><h3 class="card-title">Dívidas e compromissos</h3><p class="card-subtitle">Total em aberto a partir de ${esc(monthText(nextPeriod, true))} · ${money(fromCents(toCents(nextOpen) + toCents(futureTotal)))}</p></div></div><div class="debt-grid"><div><span>Curto prazo · ${esc(monthText(nextPeriod, true))}</span><strong>${money(nextOpen)}</strong><small>${nextPayments.length} compromisso(s) em aberto</small></div><div><span>Depois de ${esc(monthText(nextPeriod, true))}</span><strong>${money(futureTotal)}</strong><small>${futurePayments.length} compromisso(s) em aberto</small></div><div><span>Saldo de parcelamentos</span><strong>${money(installmentPersonalTotal())}</strong><small>Somente parcelas sob sua responsabilidade</small></div><div><span>Parcelas até</span><strong>${lastEnd ? esc(monthText(lastEnd, true)) : "—"}</strong><small>Último mês informado entre parcelas ativas</small></div></div><p class="soft-note">Cada período inclui contas, faturas e parcelas previstas em aberto. As parcelas já incluídas em uma fatura contam uma única vez.</p><div class="debt-alert ${overdraft.used > 0 ? "warning" : ""}">${overdraft.limit != null && overdraft.used != null ? `Cheque especial: ${money(overdraft.used)} utilizado de ${money(overdraft.limit)}.` : `Cheque especial não informado.`} <button class="card-link" data-action="edit-overdraft">${overdraft.limit != null ? "Atualizar" : "Informar"} ${icon("arrow")}</button></div></section>`;
  }

  function renderCardForecast(period) {
    const periods = invoiceHistoryPeriods();
    if (!periods.length) return '<section class="card section-gap"><h3 class="card-title">Gastos e compromissos por cartão</h3><div class="empty-inline">Nenhuma fatura ou parcela registrada.</div></section>';
    const labels = new Map(data.creditLimits.map(card => [card.id, bankName(card.bankId, card.name) + " · " + card.cardName]));
    const months = periods.map(month => {
      const invoices = commitmentsFor(month).invoices;
      for (const item of invoices) if (!labels.has(item.cardId)) labels.set(item.cardId, item.account || item.name);
      return { month, invoices };
    });
    if (!labels.has(view.cardFilter)) view.cardFilter = "todos";
    const accounts = [...labels.keys()];
    const filteredAccounts = accounts.filter(key => view.cardFilter === "todos" || key === view.cardFilter);
    const cardAmountForPeriod = (month, key) => sumMoney(commitmentsFor(month).invoices.filter(item => item.cardId === key), effectivePayment);

    const bars = months.map(({ month, invoices }) => {
      const selected = invoices.filter(item => filteredAccounts.includes(item.cardId));
      const byCardMap = new Map();
      let totalCents = 0;
      let anyProjected = false;
      let allPaid = selected.length > 0;
      for (const item of selected) {
        const cents = toCents(effectivePayment(item));
        if (cents <= 0) continue;
        totalCents += cents;
        if (item.projected) anyProjected = true;
        if (!item.paid) allPaid = false;
        const cardLabel = labels.get(item.cardId) || item.account || item.name || "Cartão";
        byCardMap.set(cardLabel, (byCardMap.get(cardLabel) || 0) + cents);
      }
      const breakdown = [...byCardMap.entries()]
        .map(([label, cents]) => ({ label, cents }))
        .sort((a, b) => b.cents - a.cents);
      return {
        month,
        total: fromCents(totalCents),
        cents: totalCents,
        projected: anyProjected,
        paid: selected.length > 0 && allPaid && !anyProjected,
        breakdown
      };
    });

    const maxRaw = Math.max(0, ...bars.map((item) => item.cents));
    const axisMax = chartNiceMaxCents(Math.max(10000, maxRaw));
    const recordedBars = bars.filter((item) => !item.projected && item.cents > 0);
    const futureProjectedCents = bars.filter((item) => item.month > period && item.projected).reduce((sum, item) => sum + item.cents, 0);
    const avgRecordedCents = recordedBars.length
      ? Math.round(recordedBars.reduce((sum, item) => sum + item.cents, 0) / recordedBars.length)
      : 0;
    const peakBar = bars.reduce((best, item) => (!best || item.cents > best.cents ? item : best), null);
    const peakIdx = peakBar && peakBar.cents > 0 ? bars.indexOf(peakBar) : -1;
    const currentIdx = bars.findIndex((item) => item.month === period);
    const defaultIdx = currentIdx >= 0 ? currentIdx : Math.max(0, bars.length - 1);
    const currentBar = bars[defaultIdx] || bars.at(-1);
    const firstProjectedIdx = bars.findIndex((item) => item.projected && item.month > period);

    const readoutHtml = (idx) => {
      const item = bars[idx];
      if (!item) return "";
      const prev = idx > 0 ? bars[idx - 1] : null;
      let statusLabel = "Registrado";
      let statusClass = "is-recorded";
      if (item.month === period) {
        statusLabel = item.projected ? "Mês atual · c/ previsão" : "Mês atual";
        statusClass = item.projected ? "is-projected" : "is-current";
      } else if (item.projected) {
        statusLabel = "Previsto";
        statusClass = "is-projected";
      } else if (item.paid) {
        statusLabel = "Pago / histórico";
        statusClass = "is-recorded";
      }
      const deltaPct = prev && prev.cents > 0 && item.cents > 0
        ? ((item.cents - prev.cents) / prev.cents) * 100
        : null;
      const deltaHtml = deltaPct != null && Math.abs(deltaPct) >= 0.1
        ? `<span class="trend-readout-delta cf-delta-chip ${deltaPct > 0 ? "is-neg" : "is-pos"}">${formatSignedPct(deltaPct)} vs ${esc(shortMonthText(prev.month, true))}</span>`
        : "";
      const topCards = view.cardFilter === "todos" && item.breakdown.length > 0
        ? item.breakdown.slice(0, 4).map((c) => `<span class="cf-card-chip"><b>${esc(c.label)}</b> ${money(fromCents(c.cents))}</span>`).join("")
          + (item.breakdown.length > 4 ? `<span class="cf-card-chip is-more">+${item.breakdown.length - 4} cartão(ões)</span>` : "")
        : "";
      return `<div class="cf-readout-main"><strong>${esc(monthText(item.month, true))}</strong><span class="cf-status-badge ${statusClass}">${esc(statusLabel)}</span><span class="cf-readout-total">${money(item.total)}</span>${deltaHtml}</div>${topCards ? `<div class="cf-readout-cards">${topCards}</div>` : (item.cents === 0 ? `<div class="cf-readout-cards"><span class="cf-empty-note">Sem faturas ou parcelas conhecidas neste mês.</span></div>` : "")}`;
    };

    const avgPct = avgRecordedCents > 0 && axisMax > 0 ? Math.min(100, (avgRecordedCents / axisMax) * 100) : 0;
    const showAvgLine = recordedBars.length >= 2 && avgRecordedCents > 0;
    const barColumns = bars.map((item, idx) => {
      const pct = item.cents > 0 ? Math.max(4, (item.cents / axisMax) * 100) : 0;
      const isSelected = idx === defaultIdx;
      const isCurrent = item.month === period;
      const isPeak = idx === peakIdx && bars.filter((b) => b.cents > 0).length > 1 && Math.abs(idx - defaultIdx) >= 2;
      const isForecastStart = idx === firstProjectedIdx && idx > 0;
      const aria = `${monthText(item.month, true)}: ${money(item.total)}${item.projected ? " (inclui parcelas previstas)" : ""}`;
      return `<button type="button" class="axis-bar-col cf-bar-col ${isCurrent ? "is-current" : ""} ${isSelected ? "is-selected" : ""} ${isPeak ? "is-peak" : ""} ${item.projected ? "is-projected" : ""} ${isForecastStart ? "is-forecast-start" : ""}" data-card-forecast-hit="${idx}" data-card-forecast-readout-html="${esc(readoutHtml(idx))}" aria-label="${esc(aria)}" aria-pressed="${isSelected ? "true" : "false"}">${isForecastStart ? `<span class="cf-forecast-divider-label" aria-hidden="true">Projeção</span>` : ""}<div class="axis-bar-slot cf-bar-slot"><span class="axis-bar-fill cf-bar-fill ${item.projected ? "is-projected" : ""}" style="height:${pct.toFixed(2)}%"></span>${item.cents > 0 ? `<em class="axis-bar-val cf-bar-val" style="bottom:${pct.toFixed(2)}%">${esc(formatAxisMoney(item.total))}</em>` : ""}</div><small>${esc(shortMonthText(item.month, true))}</small></button>`;
    }).join("");

    const summaryStats = `<div class="cf-summary-stats">
      ${currentBar ? `<span class="cf-stat">Atual (${esc(shortMonthText(currentBar.month, true))}) <strong>${money(currentBar.total)}</strong></span>` : ""}
      ${recordedBars.length >= 2 ? `<span class="cf-stat">Média <strong>${money(fromCents(avgRecordedCents))}</strong></span>` : ""}
      ${peakBar && peakBar.cents > 0 ? `<span class="cf-stat">Pico (${esc(shortMonthText(peakBar.month, true))}) <strong>${money(peakBar.total)}</strong></span>` : ""}
      ${futureProjectedCents > 0 ? `<span class="cf-stat is-future">Previsto futuro <strong>${money(fromCents(futureProjectedCents))}</strong></span>` : ""}
    </div>`;

    const table = view.showCardTable ? `<div class="table-wrap card-forecast-table"><table><thead><tr><th>Cartão / mês</th>${bars.map((item) => `<th>${esc(shortMonthText(item.month, true))}</th>`).join("")}</tr></thead><tbody>${filteredAccounts.map((account) => `<tr><td>${esc(labels.get(account))}</td>${bars.map((bar) => { const total = cardAmountForPeriod(bar.month, account); return `<td class="amount-cell">${total ? money(total) : "—"}</td>`; }).join("")}</tr>`).join("")}</tbody></table></div>` : "";
    return `<section class="card section-gap" data-card-forecast-card>
      <div class="card-header">
        <div>
          <h3 class="card-title">Gastos e compromissos por cartão</h3>
          <p class="card-subtitle">Valores registrados e previsões conhecidas, por mês. Passe o mouse ou toque para ver o detalhe por cartão.</p>
        </div>
        <div class="card-header-actions">
          <label class="select-wrap"><select class="select-compact" id="card-filter" aria-label="Filtrar cartão"><option value="todos">Todos</option>${accounts.map((account) => `<option value="${esc(account)}" ${view.cardFilter === account ? "selected" : ""}>${esc(labels.get(account))}</option>`).join("")}</select></label>
          <button class="button button-light" data-action="toggle-card-table">${view.showCardTable ? "Ocultar tabela" : "Ver em tabela"}</button>
        </div>
      </div>
      <div class="cf-toolbar">
        <div class="forecast-legend cf-legend">
          <span><i></i>Registrado</span>
          <span class="projected"><i></i>Com parcelas previstas</span>
          ${showAvgLine ? `<span class="cf-avg-legend"><i></i>Média registrada</span>` : ""}
        </div>
        ${summaryStats}
      </div>
      <div class="axis-bar-chart cf-axis-chart" role="group" aria-label="Gastos e compromissos mensais por cartão">
        <div class="axis-bar-y cf-bar-y"><span>${esc(formatAxisMoney(fromCents(axisMax)))}</span><span>${esc(formatAxisMoney(fromCents(axisMax / 2)))}</span><span>R$ 0</span></div>
        <div class="axis-bar-grid cf-bar-grid">
          <div class="axis-bar-columns cf-bar-columns">
            <div class="cf-grid-layer" aria-hidden="true">
              <div class="axis-gridlines cf-gridlines"><i></i><i></i><i></i></div>
              ${showAvgLine ? `<div class="cf-avg-line" style="bottom:${avgPct.toFixed(2)}%"></div>` : ""}
            </div>
            ${barColumns}
          </div>
        </div>
      </div>
      <div class="trend-readout cf-readout" data-card-forecast-readout aria-live="polite">${readoutHtml(defaultIdx)}</div>
      ${table}
      <p class="soft-note">Cartões sem limite cadastrado ainda aparecem no filtro se houver histórico. Valores futuros dependem dos compromissos conhecidos; confira a fatura no banco.</p>
    </section>`;
  }

  function renderCategoryAnalytics(period, extraClass = "") {
    const rows = knownPersonalExpenses(period);
    const groups = new Map();
    for (const item of rows) {
      const key = categoryById(item.category).parentId || item.category || "uncategorized";
      groups.set(key, (groups.get(key) || 0) + toCents(analyticsExpenseAmount(item)));
    }
    const rawItems = [...groups.entries()].map(([key, valueCents]) => ({
      key,
      label: categoryLabel(key),
      valueCents,
      color: categoryById(key).color || "#7c9b91"
    }));
    const { totalCents, segments } = chartDonutSegments(rawItems, 52, 2.2);
    const maximum = Math.max(1, ...segments.map((item) => item.valueCents));
    const activeKey = segments.some((s) => s.key === view.categoryActiveSlice) ? view.categoryActiveSlice : "";
    const activeSeg = activeKey ? segments.find((s) => s.key === activeKey) : null;
    const defaultLabel = "Total pessoal";
    const defaultValue = money(fromCents(totalCents));
    const defaultSub = `${segments.length} ${segments.length === 1 ? "categoria" : "categorias"}`;
    const centerLabel = activeSeg ? activeSeg.label : defaultLabel;
    const centerValue = activeSeg ? money(fromCents(activeSeg.valueCents)) : defaultValue;
    const centerSub = activeSeg ? `${formatPct(activeSeg.percent)} do total` : defaultSub;
    const donutMarkup = segments.length ? `<div class="cat-donut-layout">
      <div class="cat-donut-stage">
        <svg class="cat-donut-svg" viewBox="0 0 140 140" role="img" aria-label="Distribuição de gastos por categoria">
          <circle class="donut-track" cx="70" cy="70" r="52" fill="none" stroke-width="18" />
          <g transform="rotate(-90 70 70)">
            ${segments.map((seg) => {
              const isAct = activeKey === seg.key;
              const isDim = Boolean(activeKey) && !isAct;
              return `<circle class="donut-slice ${isAct ? "is-active" : ""} ${isDim ? "is-dimmed" : ""}" cx="70" cy="70" r="52" fill="none" stroke="${esc(seg.color)}" stroke-width="${isAct ? 22 : 18}" stroke-dasharray="${seg.dashArray}" stroke-dashoffset="${seg.dashOffset}" data-donut-slice="${esc(seg.key)}" data-donut-label="${esc(seg.label)}" data-donut-value="${esc(money(fromCents(seg.valueCents)))}" data-donut-percent="${esc(formatPct(seg.percent))}" tabindex="0" role="button" aria-label="${esc(seg.label)}: ${esc(money(fromCents(seg.valueCents)))} (${formatPct(seg.percent)})" />`;
            }).join("")}
          </g>
        </svg>
        <div class="cat-donut-center" aria-live="polite">
          <span data-donut-center-label>${esc(centerLabel)}</span>
          <strong data-donut-center-value>${esc(centerValue)}</strong>
          <small data-donut-center-sub>${esc(centerSub)}</small>
        </div>
      </div>
      <div class="cat-donut-list">
        ${segments.map((item) => {
          const isAct = activeKey === item.key;
          return `<button type="button" class="analytics-row cat-row-btn ${isAct ? "is-active" : ""}" data-donut-slice="${esc(item.key)}" data-donut-label="${esc(item.label)}" data-donut-value="${esc(money(fromCents(item.valueCents)))}" data-donut-percent="${esc(formatPct(item.percent))}">
            <div class="cat-row-head"><span class="cat-row-title"><i style="background:${esc(item.color)}" aria-hidden="true"></i><strong>${esc(item.label)}</strong></span><span class="cat-row-val"><b>${formatPct(item.percent)}</b> · ${money(fromCents(item.valueCents))}</span></div>
            <div class="progress-track"><div class="progress-fill" style="width:${(item.valueCents / maximum) * 100}%;background:${esc(item.color)}"></div></div>
          </button>`;
        }).join("")}
      </div>
    </div>` : `<div class="empty-inline">Nenhuma despesa categorizada com valor pessoal conhecido neste mês.</div>`;
    return `<section class="card ${extraClass}" data-donut-chart="category" data-default-label="${esc(defaultLabel)}" data-default-value="${esc(defaultValue)}" data-default-sub="${esc(defaultSub)}"><div class="card-header"><div><h3 class="card-title">Gastos por categoria</h3><p class="card-subtitle">${esc(monthText(period, true))} · despesas pessoais</p></div></div>${donutMarkup}${rows.some(isEstimatedShare) ? `<p class="soft-note">${rows.filter(isEstimatedShare).length} lançamento(s) sem rateio entram pelo valor integral. Ajuste em “Minha parte” na lista de gastos.</p>` : ""}</section>`;
  }

  function fallbackDailyCashflowSeries(input) {
    const period = /^\d{4}-\d{2}$/.test(input.period || "") ? input.period : localToday().slice(0, 7);
    const [yearStr, monthStr] = period.split("-");
    const year = Number(yearStr);
    const month = Number(monthStr);
    const daysInMonth = Number.isFinite(year) && Number.isFinite(month) && month >= 1 && month <= 12
      ? new Date(year, month, 0).getDate()
      : 30;
    const incomeByDay = Array(daysInMonth).fill(0);
    const expenseByDay = Array(daysInMonth).fill(0);
    for (const entry of input.entries || []) {
      if (!entry || !validISODate(entry.date) || periodOf(entry.date) !== period) continue;
      const day = Number(entry.date.slice(8, 10));
      if (!Number.isInteger(day) || day < 1 || day > daysInMonth) continue;
      const cents = Math.max(0, Math.round(Number(entry.amountCents) || 0));
      if (entry.type === "income") incomeByDay[day - 1] += cents;
      else if (entry.type === "expense") expenseByDay[day - 1] += cents;
    }
    let maxExpenseCents = 0;
    let maxIncomeCents = 0;
    let peakIndex = -1;
    let totalIncomeCents = 0;
    let totalExpenseCents = 0;
    let activeDaysCount = 0;
    for (let i = 0; i < daysInMonth; i += 1) {
      totalIncomeCents += incomeByDay[i];
      totalExpenseCents += expenseByDay[i];
      if (incomeByDay[i] > maxIncomeCents) maxIncomeCents = incomeByDay[i];
      if (expenseByDay[i] > maxExpenseCents) { maxExpenseCents = expenseByDay[i]; peakIndex = i; }
      if (incomeByDay[i] > 0 || expenseByDay[i] > 0) activeDaysCount += 1;
    }
    const days = Array.from({ length: daysInMonth }, (_, i) => ({
      day: i + 1,
      date: `${period}-${String(i + 1).padStart(2, "0")}`,
      incomeCents: incomeByDay[i],
      expenseCents: expenseByDay[i],
      netCents: incomeByDay[i] - expenseByDay[i],
      isPeakExpense: i === peakIndex && maxExpenseCents > 0
    }));
    return {
      period,
      daysInMonth,
      days,
      totalIncomeCents,
      totalExpenseCents,
      maxExpenseCents,
      maxIncomeCents,
      peakExpenseDay: peakIndex >= 0 && maxExpenseCents > 0 ? days[peakIndex] : null,
      activeDaysCount
    };
  }

  function renderDailyCashflowMiniChart(period) {
    const items = transactionsIn(period).filter((item) => !item.baseline);
    const entries = [];
    for (const item of items) {
      if (!validISODate(item.date) || periodOf(item.date) !== period) continue;
      if (item.type === "income") {
        entries.push({ date: item.date, type: "income", amountCents: toCents(item.amount || 0) });
      } else if (item.type === "expense") {
        entries.push({ date: item.date, type: "expense", amountCents: toCents(analyticsExpenseAmount(item)) });
      }
    }
    const input = { period, entries };
    const series = cloudBridge.computeDailyCashflowSeries
      ? cloudBridge.computeDailyCashflowSeries(input)
      : fallbackDailyCashflowSeries(input);
    if (series.activeDaysCount === 0) return "";

    const hasIncome = series.maxIncomeCents > 0;
    const hasExpense = series.maxExpenseCents > 0;
    const isDiverging = hasIncome && hasExpense;
    const incMax = hasIncome ? chartNiceMaxCents(Math.max(1000, series.maxIncomeCents)) : 0;
    const expMax = hasExpense ? chartNiceMaxCents(Math.max(1000, series.maxExpenseCents)) : 0;
    const mm = period.slice(5, 7);
    const defaultDay = series.peakExpenseDay
      || [...series.days].reverse().find((d) => d.incomeCents > 0 || d.expenseCents > 0)
      || series.days[0];

    const readoutHtml = (d) => {
      const dayLbl = `Dia ${String(d.day).padStart(2, "0")}/${mm}`;
      const expTxt = money(fromCents(d.expenseCents));
      const incTxt = money(fromCents(d.incomeCents));
      const netPrefix = d.netCents > 0 ? "+" : d.netCents < 0 ? "−" : "";
      const netCls = d.netCents > 0 ? "is-pos" : d.netCents < 0 ? "is-neg" : "";
      const peakTag = d.isPeakExpense ? ` <em class="dcf-peak-tag">Pico</em>` : "";
      return `<strong>${esc(dayLbl)}</strong>${peakTag} · Saídas <b>${esc(expTxt)}</b> · Entradas <b>${esc(incTxt)}</b> · <span class="dcf-net ${netCls}">${netPrefix}${esc(money(fromCents(Math.abs(d.netCents))))}</span>`;
    };

    const cols = series.days.map((d) => {
      const incPct = incMax > 0 && d.incomeCents > 0 ? Math.max(6, Math.min(100, (d.incomeCents / incMax) * 100)) : 0;
      const expPct = expMax > 0 && d.expenseCents > 0 ? Math.max(6, Math.min(100, (d.expenseCents / expMax) * 100)) : 0;
      const isSelected = d.day === defaultDay.day;
      const aria = `Dia ${String(d.day).padStart(2, "0")}/${mm}: saídas ${money(fromCents(d.expenseCents))}, entradas ${money(fromCents(d.incomeCents))}`;
      if (isDiverging) {
        return `<button type="button" class="dcf-col ${isSelected ? "is-selected" : ""} ${d.isPeakExpense ? "is-peak" : ""}" data-daily-cf-hit="${d.day}" data-daily-cf-readout-html="${esc(readoutHtml(d))}" aria-label="${esc(aria)}">
          <span class="dcf-up">${incPct > 0 ? `<i class="dcf-bar is-income" style="height:${incPct.toFixed(1)}%"></i>` : ""}</span>
          <span class="dcf-down">${expPct > 0 ? `<i class="dcf-bar is-expense ${d.isPeakExpense ? "is-peak" : ""}" style="height:${expPct.toFixed(1)}%"></i>` : ""}</span>
        </button>`;
      }
      const singlePct = hasExpense ? expPct : incPct;
      const singleCls = hasExpense ? `is-expense ${d.isPeakExpense ? "is-peak" : ""}` : "is-income";
      return `<button type="button" class="dcf-col is-single ${isSelected ? "is-selected" : ""} ${d.isPeakExpense ? "is-peak" : ""}" data-daily-cf-hit="${d.day}" data-daily-cf-readout-html="${esc(readoutHtml(d))}" aria-label="${esc(aria)}">
        <span class="dcf-single">${singlePct > 0 ? `<i class="dcf-bar ${singleCls}" style="height:${singlePct.toFixed(1)}%"></i>` : ""}</span>
      </button>`;
    }).join("");

    const tickDays = [1, 8, 15, 22, series.daysInMonth];
    const axisTicks = tickDays.map((day) => `<span>${String(day).padStart(2, "0")}</span>`).join("");

    const peakPill = series.peakExpenseDay
      ? `<span class="dcf-peak-pill">Pico: dia ${String(series.peakExpenseDay.day).padStart(2, "0")} · ${esc(money(fromCents(series.peakExpenseDay.expenseCents)))}</span>`
      : "";

    const yLabels = isDiverging
      ? `<div class="dcf-y is-diverging"><span>+${esc(formatAxisMoney(fromCents(incMax)))}</span><span>R$ 0</span><span>−${esc(formatAxisMoney(fromCents(expMax)))}</span></div>`
      : `<div class="dcf-y"><span>${esc(formatAxisMoney(fromCents(hasExpense ? expMax : incMax)))}</span><span>R$ 0</span></div>`;

    return `<section class="card dcf-card section-gap" data-daily-cf-card>
      <div class="dcf-head">
        <div>
          <h3 class="card-title">Fluxo diário de caixa</h3>
          <p class="card-subtitle">Entradas e saídas por dia em ${esc(monthText(period, true))}${isDiverging ? " · escalas separadas para destacar picos." : "."}</p>
        </div>
        ${peakPill}
      </div>
      <div class="dcf-legend">
        ${hasExpense ? `<span><i class="dcf-swatch is-expense"></i>Saídas</span>` : ""}
        ${hasExpense && series.peakExpenseDay ? `<span><i class="dcf-swatch is-peak"></i>Pico do mês</span>` : ""}
        ${hasIncome ? `<span><i class="dcf-swatch is-income"></i>Entradas</span>` : ""}
      </div>
      <div class="dcf-wrap" role="img" aria-label="Minigráfico diário de fluxo de caixa de ${esc(monthText(period, true))}">
        ${yLabels}
        <div class="dcf-main">
          <div class="dcf-plot ${isDiverging ? "is-diverging" : "is-single"}">
            ${isDiverging ? `<span class="dcf-zero-line" aria-hidden="true"></span>` : `<span class="dcf-base-line" aria-hidden="true"></span>`}
            <div class="dcf-cols">${cols}</div>
          </div>
          <div class="dcf-axis" aria-hidden="true">${axisTicks}</div>
        </div>
      </div>
      <div class="dcf-readout" data-daily-cf-readout aria-live="polite">${readoutHtml(defaultDay)}</div>
    </section>`;
  }

  function renderMonthlyCashflowChart(period) {
    const items = transactionsIn(period).filter((item) => !item.baseline);
    const [yearStr, monthStr] = String(period || localToday().slice(0, 7)).split("-");
    const year = Number(yearStr);
    const month = Number(monthStr);
    const daysInMonth = Number.isFinite(year) && Number.isFinite(month) ? new Date(year, month, 0).getDate() : 30;
    const dailyExp = Array(daysInMonth).fill(0);
    const dailyInc = Array(daysInMonth).fill(0);
    for (const item of items) {
      if (!validISODate(item.date) || periodOf(item.date) !== period) continue;
      const dayIdx = Math.min(daysInMonth - 1, Math.max(0, Number(item.date.slice(8, 10)) - 1));
      if (item.type === "income") dailyInc[dayIdx] += toCents(item.amount || 0);
      else if (item.type === "expense") dailyExp[dayIdx] += toCents(analyticsExpenseAmount(item));
    }
    const cumExp = cloudBridge.computeCumulativeSeries ? cloudBridge.computeCumulativeSeries(dailyExp) : dailyExp.reduce((arr, v, i) => { arr.push((arr[i - 1] || 0) + v); return arr; }, []);
    const cumInc = cloudBridge.computeCumulativeSeries ? cloudBridge.computeCumulativeSeries(dailyInc) : dailyInc.reduce((arr, v, i) => { arr.push((arr[i - 1] || 0) + v); return arr; }, []);
    const totalExp = cumExp.at(-1) || 0;
    const totalInc = cumInc.at(-1) || 0;
    if (totalExp <= 0 && totalInc <= 0) return "";
    const today = localToday();
    const isCurrentMonth = period === periodOf(today);
    const todayIdx = isCurrentMonth ? Math.min(daysInMonth - 1, Math.max(0, Number(today.slice(8, 10)) - 1)) : -1;
    const cutoffIdx = isCurrentMonth ? todayIdx : daysInMonth - 1;
    const axisMax = chartNiceMaxCents(Math.max(totalExp, totalInc));
    const W = 520;
    const H = 176;
    const padX = 10;
    const padY = 16;
    const baseY = H - padY;
    const expGeom = chartLineGeom(cumExp, W, H, axisMax, padX, padY);
    const incGeom = totalInc > 0 ? chartLineGeom(cumInc, W, H, axisMax, padX, padY) : null;

    const slicePath = (points, start, end) => points.slice(start, end + 1)
      .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
    const sliceArea = (points, end) => {
      const seg = points.slice(0, end + 1);
      if (seg.length < 2) return "";
      return `${slicePath(points, 0, end)} L ${seg.at(-1).x} ${baseY} L ${seg[0].x} ${baseY} Z`;
    };

    const hasFutureSegment = isCurrentMonth && cutoffIdx < daysInMonth - 1;
    const expRealLine = totalExp > 0 ? slicePath(expGeom.points, 0, cutoffIdx) : "";
    const expRealArea = totalExp > 0 ? sliceArea(expGeom.points, cutoffIdx) : "";
    const expFutureLine = totalExp > 0 && hasFutureSegment ? slicePath(expGeom.points, cutoffIdx, daysInMonth - 1) : "";
    const incRealLine = incGeom ? slicePath(incGeom.points, 0, cutoffIdx) : "";
    const incFutureLine = incGeom && hasFutureSegment ? slicePath(incGeom.points, cutoffIdx, daysInMonth - 1) : "";

    let lastActivityIdx = -1;
    for (let i = 0; i < daysInMonth; i++) {
      if (dailyExp[i] > 0 || dailyInc[i] > 0) lastActivityIdx = i;
    }
    const defaultIdx = isCurrentMonth ? todayIdx : (lastActivityIdx >= 0 ? lastActivityIdx : daysInMonth - 1);
    const todayXPct = isCurrentMonth ? ((expGeom.points[todayIdx].x / W) * 100).toFixed(2) : "";

    const readoutHtml = (idx) => {
      const iso = `${period}-${String(idx + 1).padStart(2, "0")}`;
      const expDay = dailyExp[idx] || 0;
      const incDay = dailyInc[idx] || 0;
      const expCum = cumExp[idx] || 0;
      const incCum = cumInc[idx] || 0;
      const balCents = incCum - expCum;
      const balSign = balCents === 0 ? "" : balCents > 0 ? "+" : "−";
      const balClass = balCents > 0 ? "is-pos" : balCents < 0 ? "is-neg" : "";
      const todayBadge = idx === todayIdx ? ` <span class="pace-today-badge">Hoje</span>` : (isCurrentMonth && idx > todayIdx ? ` <span class="pace-future-badge">Próximo dia</span>` : "");
      const parts = [
        `<strong>${esc(dateText(iso))}</strong>${todayBadge}`,
        `Gastos <b class="pace-exp-text">${money(fromCents(expCum))}</b>${expDay > 0 ? ` <span class="pace-day-delta">(+${money(fromCents(expDay))} no dia)</span>` : ""}`
      ];
      if (totalInc > 0) {
        parts.push(`Receitas <b class="pace-inc-text">${money(fromCents(incCum))}</b>${incDay > 0 ? ` <span class="pace-day-delta">(+${money(fromCents(incDay))} no dia)</span>` : ""}`);
        parts.push(`Saldo <span class="trend-readout-delta ${balClass}">${balSign}${money(fromCents(Math.abs(balCents)))}</span>`);
      }
      return parts.join(" · ");
    };

    const hitWidth = Math.max(2.6, 100 / Math.max(1, daysInMonth));
    const hitsMarkup = expGeom.points.map((pt, idx) => {
      const xPct = (pt.x / W) * 100;
      const expYPct = (pt.y / H) * 100;
      const incYPct = incGeom ? (incGeom.points[idx].y / H) * 100 : 100;
      const isSelected = idx === defaultIdx;
      const hasEvent = dailyExp[idx] > 0 || dailyInc[idx] > 0;
      const iso = `${period}-${String(idx + 1).padStart(2, "0")}`;
      const aria = `${dateText(iso)}: gastos acumulados ${money(fromCents(cumExp[idx] || 0))}${totalInc > 0 ? `, receitas acumuladas ${money(fromCents(cumInc[idx] || 0))}` : ""}`;
      return `<button type="button" class="pace-hit ${isSelected ? "is-selected" : ""} ${hasEvent ? "has-event" : ""}" style="left:${xPct.toFixed(2)}%;width:${hitWidth.toFixed(2)}%" data-pace-hit="${idx}" data-pace-readout-html="${esc(readoutHtml(idx))}" aria-label="${esc(aria)}" aria-pressed="${isSelected ? "true" : "false"}">
        <span class="pace-guide" aria-hidden="true"></span>
        ${totalExp > 0 ? `<span class="pace-dot is-expense" style="top:${expYPct.toFixed(2)}%" aria-hidden="true"></span>` : ""}
        ${incGeom ? `<span class="pace-dot is-income" style="top:${incYPct.toFixed(2)}%" aria-hidden="true"></span>` : ""}
      </button>`;
    }).join("");

    const netTotalCents = totalInc - totalExp;
    const netSign = netTotalCents === 0 ? "" : netTotalCents > 0 ? "+" : "−";
    const netClass = netTotalCents > 0 ? "is-pos" : netTotalCents < 0 ? "is-neg" : "";
    const q1 = Math.max(2, Math.round(daysInMonth * 0.25));
    const midDay = Math.ceil(daysInMonth / 2);
    const q3 = Math.min(daysInMonth - 1, Math.round(daysInMonth * 0.75));
    return `<section class="card section-gap" data-pace-card>
      <div class="card-header pace-header">
        <div>
          <h3 class="card-title">Ritmo acumulado no mês</h3>
          <p class="card-subtitle">Evolução diária de ${esc(monthText(period, true))}. Passe o mouse ou toque para inspecionar cada dia.</p>
        </div>
        <div class="chart-legend compact pace-legend">
          <span class="legend-item"><i class="legend-dot expense-line"></i>Gastos <strong>${money(fromCents(totalExp))}</strong></span>
          ${totalInc > 0 ? `<span class="legend-item"><i class="legend-dash income-line"></i>Receitas <strong>${money(fromCents(totalInc))}</strong></span>` : ""}
          ${totalInc > 0 ? `<span class="legend-item pace-balance-chip ${netClass}">Saldo <strong>${netSign}${money(fromCents(Math.abs(netTotalCents)))}</strong></span>` : ""}
        </div>
      </div>
      <div class="line-chart-wrap pace-wrap" role="group" aria-label="Curva acumulada diária de gastos e receitas do mês">
        <div class="axis-bar-y line-y"><span>${esc(formatAxisMoney(fromCents(axisMax)))}</span><span>${esc(formatAxisMoney(fromCents(axisMax / 2)))}</span><span>R$ 0</span></div>
        <div class="line-chart-stage pace-stage">
          <div class="pace-plot">
            <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="line-chart-svg">
              <defs>
                <linearGradient id="pace-exp-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" class="pace-stop-top" />
                  <stop offset="100%" class="pace-stop-bottom" />
                </linearGradient>
              </defs>
              <line x1="0" y1="${padY}" x2="${W}" y2="${padY}" class="svg-gridline" />
              <line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" class="svg-gridline" />
              <line x1="0" y1="${baseY}" x2="${W}" y2="${baseY}" class="svg-gridline" />
              ${expRealArea ? `<path d="${expRealArea}" class="svg-area-expense pace-exp-area" />` : ""}
              ${expFutureLine ? `<path d="${expFutureLine}" class="svg-line-expense is-future" />` : ""}
              ${expRealLine ? `<path d="${expRealLine}" class="svg-line-expense" />` : ""}
              ${incFutureLine ? `<path d="${incFutureLine}" class="svg-line-income is-future" />` : ""}
              ${incRealLine ? `<path d="${incRealLine}" class="svg-line-income" />` : ""}
            </svg>
            ${hasFutureSegment ? `<div class="pace-today-line ${Number(todayXPct) > 84 ? "is-near-end" : ""}" style="left:${todayXPct}%" aria-hidden="true"><span>Hoje</span></div>` : ""}
            <div class="pace-overlay">${hitsMarkup}</div>
          </div>
          <div class="line-chart-xaxis pace-xaxis">
            <span>Dia 01</span>
            <span class="pace-x-mid">Dia ${String(q1).padStart(2, "0")}</span>
            <span>Dia ${String(midDay).padStart(2, "0")}</span>
            <span class="pace-x-mid">Dia ${String(q3).padStart(2, "0")}</span>
            <span>Dia ${String(daysInMonth).padStart(2, "0")}</span>
          </div>
        </div>
      </div>
      <div class="trend-readout pace-readout" data-pace-readout aria-live="polite">${readoutHtml(defaultIdx)}</div>
    </section>`;
  }

  function renderExpenseNatureAndIncomeCharts(period) {
    const expRows = knownPersonalExpenses(period);
    const natureMap = { essential: 0, lifestyle: 0, other: 0 };
    for (const item of expRows) {
      const cents = toCents(analyticsExpenseAmount(item));
      if (cents <= 0) continue;
      if (item.natureza === "Essencial") natureMap.essential += cents;
      else if (item.natureza === "Estilo de vida") natureMap.lifestyle += cents;
      else {
        const cat = categoryById(item.category);
        const root = cat.parentId ? categoryById(cat.parentId) : cat;
        if (root.group === "essential") natureMap.essential += cents;
        else if (root.group === "lifestyle") natureMap.lifestyle += cents;
        else natureMap.other += cents;
      }
    }
    const natureSegments = [
      { key: "essential", label: "Essencial", valueCents: natureMap.essential, color: "#2c8a7a" },
      { key: "lifestyle", label: "Estilo de vida", valueCents: natureMap.lifestyle, color: "#e5a184" },
      { key: "other", label: "Outros / A classificar", valueCents: natureMap.other, color: "#8c9994" }
    ];
    const hasNature = natureSegments.some((s) => s.valueCents > 0);

    const incRows = transactionsIn(period).filter((item) => item.type === "income");
    const byIncomeKind = new Map();
    for (const item of incRows) {
      const key = item.incomeKind || "other";
      const cur = byIncomeKind.get(key) || { key, label: incomeKindLabel(key), count: 0, valueCents: 0, color: key === "salary" ? "#2c8a7a" : (data.categories.find((c) => c.id === key)?.color || "#5d8fc4") };
      cur.count += 1;
      cur.valueCents += toCents(item.amount || 0);
      byIncomeKind.set(key, cur);
    }
    const incomeShare = chartShares([...byIncomeKind.values()]);
    const incMax = Math.max(1, ...incomeShare.items.map((i) => i.valueCents));

    if (!hasNature && !incomeShare.items.length) return "";
    return `<div class="grid analytics-grid section-gap">
      <section class="card">
        <div class="card-header"><div><h3 class="card-title">Essencial vs. Estilo de vida</h3><p class="card-subtitle">Proporção das despesas pessoais por natureza.</p></div></div>
        ${hasNature ? stackedRatioBarMarkup(natureSegments, "Proporção de despesas essenciais e estilo de vida") : `<div class="empty-inline">Sem despesas classificadas neste mês.</div>`}
      </section>
      <section class="card">
        <div class="card-header"><div><h3 class="card-title">Receitas por origem</h3><p class="card-subtitle">Entradas agrupadas por categoria de receita.</p></div></div>
        ${incomeShare.items.length ? incomeShare.items.map((item) => `<div class="analytics-row"><div><span class="cat-row-title"><i style="background:${esc(item.color)}" aria-hidden="true"></i><strong>${esc(item.label)}</strong></span><span>${item.count} · <b>${formatPct(item.percent)}</b> · ${money(fromCents(item.valueCents))}</span></div><div class="progress-track"><div class="progress-fill" style="width:${(item.valueCents / incMax) * 100}%;background:${esc(item.color)}"></div></div></div>`).join("") : `<div class="empty-inline">Nenhuma receita registrada neste mês.</div>`}
      </section>
    </div>`;
  }

  function renderBankAndKindAnalytics(period) {
    const rows = transactionsIn(period).filter((item) => item.type === "expense");
    const kindPalette = { credit: "#8e7cc3", pix: "#2c8a7a", debit: "#5d8fc4", cash: "#d2a25c", transfer: "#69a891", fee: "#b86e66", other: "#8c9994", unknown: "#a7b0ac" };
    const renderGroup = (title, groups, hint) => {
      const totalCents = groups.reduce((s, item) => s + item.amountCents, 0);
      const max = Math.max(1, ...groups.map((item) => item.amountCents));
      return `<section class="card"><div class="card-header"><div><h3 class="card-title">${title}</h3><p class="card-subtitle">${hint}</p></div></div>${groups.length ? groups.map((item) => {
        const pct = totalCents > 0 ? Math.round((item.amountCents / totalCents) * 1000) / 10 : 0;
        return `<div class="analytics-row"><div><span class="cat-row-title"><i style="background:${esc(item.color)}" aria-hidden="true"></i><strong>${esc(item.label)}</strong></span><span>${item.count} · <b>${formatPct(pct)}</b> · ${money(fromCents(item.amountCents))}</span></div><div class="progress-track"><div class="progress-fill" style="width:${(item.amountCents / max) * 100}%;background:${esc(item.color)}"></div></div></div>`;
      }).join("") : `<div class="empty-inline">Sem dados para este mês.</div>`}</section>`;
    };
    const byBank = new Map();
    const byKind = new Map();
    const bankPalette = ["#2c8a7a", "#5d8fc4", "#8e7cc3", "#e5a184", "#d2a25c", "#69a891", "#d996b0"];
    for (const item of rows) {
      const bank = item.account || "Sem conta";
      const bankRow = byBank.get(bank) || { label: bank, count: 0, amountCents: 0, color: bankPalette[byBank.size % bankPalette.length] };
      bankRow.count += 1;
      bankRow.amountCents += toCents(item.amount || 0);
      byBank.set(bank, bankRow);
      const kind = transactionKind(item);
      const kindRow = byKind.get(kind) || { label: transactionKindLabel(kind), count: 0, amountCents: 0, color: kindPalette[kind] || "#7c9b91" };
      kindRow.count += 1;
      kindRow.amountCents += toCents(item.amount || 0);
      byKind.set(kind, kindRow);
    }
    const bankGroups = [...byBank.values()].sort((a, b) => b.amountCents - a.amountCents || b.count - a.count);
    const kindGroups = [...byKind.values()].sort((a, b) => b.amountCents - a.amountCents || b.count - a.count);
    return `<div class="grid analytics-grid section-gap">${renderGroup("Por banco ou conta", bankGroups, "Participação e valor original antes de reembolsos")}${renderGroup("Por forma de pagamento", kindGroups, "Distribuição por método usado no mês")}</div>`;
  }

  function renderLargestExpenses(period) {
    const largest = knownPersonalExpenses(period).sort((a, b) => analyticsExpenseAmount(b) - analyticsExpenseAmount(a)).slice(0, 8);
    return `<section class="card"><div class="card-header"><div><h3 class="card-title">Maiores gastos</h3><p class="card-subtitle">Os valores estimados usam o total da compra até você informar sua parte.</p></div></div>${largest.length ? `<div class="largest-list">${largest.map((item) => `<div class="largest-row"><div><strong>${esc(item.description)}</strong><small>${esc(item.baseline ? monthText(period, true) : dateText(item.date))}${isEstimatedShare(item) ? " · estimativa" : ""} · ${esc(categoryLabel(item.category))} · ${esc(item.account || "Sem conta")}</small></div><b>${money(analyticsExpenseAmount(item))}</b></div>`).join("")}</div>` : `<div class="empty-inline">Nenhum gasto categorizado com valor conhecido neste mês.</div>`}</section>`;
  }

  function icon(name) {
    return cloudBridge.iconMarkup(name);
  }

  function showToast(message, error = false, duration = 2600) {
    const toast = $("#toast");
    if (!toast) return;
    toast.textContent = message;
    const isWarning = error === "warning";
    toast.classList.toggle("error", error === true);
    toast.classList.toggle("warning", isWarning);
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), duration);
  }

  function statusPill(text, type = "neutral") {
    return `<span class="status-pill ${type}">${esc(text)}</span>`;
  }

  function expenseStatusText(status) {
    return ({ paid: ["Pago", "paid"], bill: ["Na fatura", "projected"], due: ["A pagar", ""], received: ["Recebido", "paid"] })[status] || ["Registrado", "neutral"];
  }

  function dueStatus(item) {
    if (item.projected) return ["Previsto", "projected"];
    if (item.paid) return ["Pago", "paid"];
    if (item.dueDate < localToday()) return ["Vencido", "" ];
    return ["Em aberto", ""];
  }

  function chartPeriods(selectedPeriod) {
    const periods = periodsAvailable();
    const endIndex = periods.indexOf(selectedPeriod);
    return endIndex < 0 ? periods.slice(-12) : periods.slice(Math.max(0, endIndex - 11), endIndex + 1);
  }

  function trendForecastSeries(values) {
    const raw = values.map((item) => ({
      period: item.period,
      expensesCents: Math.max(0, toCents(item.expenses || 0)),
      salaryCents: item.salary == null || toCents(item.salary) <= 0 ? null : toCents(item.salary)
    }));
    if (cloudBridge.computeSalaryForecastSeries) return cloudBridge.computeSalaryForecastSeries(raw);
    const recorded = raw.filter((item) => item.salaryCents != null).map((item) => item.salaryCents);
    const averageSalaryCents = recorded.length ? Math.round(recorded.reduce((s, v) => s + v, 0) / recorded.length) : null;
    let hasForecast = false;
    const points = raw.map((item) => {
      if (item.salaryCents != null) return { ...item, plotSalaryCents: item.salaryCents, isEstimatedSalary: false };
      if (averageSalaryCents != null) {
        hasForecast = true;
        return { ...item, plotSalaryCents: averageSalaryCents, isEstimatedSalary: true };
      }
      return { ...item, plotSalaryCents: null, isEstimatedSalary: false };
    });
    return { averageSalaryCents, recordedCount: recorded.length, hasForecast, points };
  }

  function renderTrendChart(selectedPeriod) {
    const periods = chartPeriods(selectedPeriod);
    const values = periods.map(summaryFor);
    if (!values.length) {
      return `<div class="chart-empty">Sem dados mensais</div>`;
    }
    const forecast = trendForecastSeries(values);
    const pts = forecast.points;
    const maxRawCents = Math.max(
      0,
      ...pts.flatMap((p) => [p.expensesCents, p.plotSalaryCents || 0])
    );
    const axisMaxCents = chartNiceMaxCents(Math.max(10000, maxRawCents));

    const W = 560;
    const H = 180;
    const padX = 12;
    const padY = 14;
    const innerW = W - padX * 2;
    const innerH = H - padY * 2;
    const baseY = padY + innerH;
    const xOf = (idx) => (pts.length > 1 ? padX + (innerW / (pts.length - 1)) * idx : padX + innerW / 2);
    const yOf = (cents) => baseY - Math.min(1, Math.max(0, cents) / axisMaxCents) * innerH;

    const expGeom = chartLineGeom(pts.map((p) => p.expensesCents), W, H, axisMaxCents, padX, padY);
    const solidSalarySegs = [];
    const forecastSalarySegs = [];
    for (let i = 1; i < pts.length; i += 1) {
      const prev = pts[i - 1];
      const curr = pts[i];
      if (prev.plotSalaryCents == null || curr.plotSalaryCents == null) continue;
      const seg = `M ${xOf(i - 1).toFixed(1)} ${yOf(prev.plotSalaryCents).toFixed(1)} L ${xOf(i).toFixed(1)} ${yOf(curr.plotSalaryCents).toFixed(1)}`;
      if (prev.isEstimatedSalary || curr.isEstimatedSalary) forecastSalarySegs.push(seg);
      else solidSalarySegs.push(seg);
    }

    const selectedIdx = Math.max(0, pts.findIndex((p) => p.period === selectedPeriod));
    const selPt = pts[selectedIdx] || pts.at(-1);
    const readoutHtml = (p) => {
      const expText = money(fromCents(p.expensesCents));
      const salText = p.isEstimatedSalary
        ? `Est. ${money(fromCents(p.plotSalaryCents || 0))} (média)`
        : p.salaryCents != null
          ? money(fromCents(p.salaryCents))
          : "Não registrado";
      const deltaCents = p.salaryCents != null ? p.salaryCents - p.expensesCents : null;
      const deltaPart = deltaCents == null
        ? ""
        : ` · <span class="trend-readout-delta ${deltaCents >= 0 ? "is-pos" : "is-neg"}">${deltaCents >= 0 ? "+" : "−"}${money(fromCents(Math.abs(deltaCents)))}</span>`;
      return `<strong>${esc(shortMonthText(p.period, true))}</strong> · Gastos <b>${esc(expText)}</b> · ${p.isEstimatedSalary ? "Salário prev." : "Salário"} <b>${esc(salText)}</b>${deltaPart}`;
    };

    const hits = pts.map((p, idx) => {
      const xPct = (xOf(idx) / W) * 100;
      const expYPct = (yOf(p.expensesCents) / H) * 100;
      const salYPct = p.plotSalaryCents != null ? (yOf(p.plotSalaryCents) / H) * 100 : null;
      const isSelected = p.period === selectedPeriod;
      const label = `${shortMonthText(p.period, true)} — Gastos: ${money(fromCents(p.expensesCents))}${p.isEstimatedSalary ? ` · Salário estimado pela média: ${money(fromCents(p.plotSalaryCents || 0))}` : p.salaryCents != null ? ` · Salário: ${money(fromCents(p.salaryCents))}` : " · Salário sem registro"}`;
      const hitWidth = pts.length > 1 ? Math.max(8, 100 / pts.length) : 100;
      return `<button type="button" class="trend-hit ${isSelected ? "is-selected" : ""}" style="left:${xPct.toFixed(2)}%;width:${hitWidth.toFixed(2)}%" data-trend-idx="${idx}" data-trend-readout-html="${esc(readoutHtml(p))}" aria-label="${esc(label)}">
        <span class="trend-guide" aria-hidden="true"></span>
        ${salYPct != null ? `<i class="trend-dot is-salary ${p.isEstimatedSalary ? "is-forecast" : ""}" style="top:${salYPct.toFixed(2)}%" aria-hidden="true"></i>` : ""}
        <i class="trend-dot is-expense ${isSelected ? "is-current" : ""}" style="top:${expYPct.toFixed(2)}%" aria-hidden="true"></i>
      </button>`;
    }).join("");

    // Show every label on wide screens; on narrow mobile screens thin out when > 6 months so labels never touch
    const xLabels = pts.map((p, idx) => {
      const xPct = (xOf(idx) / W) * 100;
      const isSelected = p.period === selectedPeriod;
      const hideOnMobile = pts.length > 6 && !isSelected && ((pts.length - 1 - idx) % 2 !== 0);
      const edgeClass = idx === 0 && pts.length > 1 ? "is-first" : idx === pts.length - 1 && pts.length > 1 ? "is-last" : "";
      return `<span class="trend-x-label ${isSelected ? "is-selected" : ""} ${hideOnMobile ? "is-mobile-hide" : ""} ${edgeClass}" style="left:${xPct.toFixed(2)}%">${esc(shortMonthText(p.period, true))}</span>`;
    }).join("");

    const legend = `<div class="chart-legend trend-line-legend">
      <span class="legend-item"><i class="legend-line expense"></i>Gastos</span>
      <span class="legend-item"><i class="legend-line salary"></i>Salário</span>
      ${forecast.hasForecast ? `<span class="legend-item"><i class="legend-line forecast"></i>Previsão (média ${esc(money(fromCents(forecast.averageSalaryCents || 0)))})</span>` : ""}
    </div>`;

    return `${legend}
    <div class="trend-line-wrap" data-trend-chart role="img" aria-label="Gráfico de linhas de gastos pessoais e salário mensal com previsão visual pela média">
      <div class="axis-bar-y trend-line-y"><span>${esc(formatAxisMoney(fromCents(axisMaxCents)))}</span><span>${esc(formatAxisMoney(fromCents(axisMaxCents / 2)))}</span><span>R$ 0</span></div>
      <div class="trend-line-main">
        <div class="trend-line-plot">
          <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="trend-line-svg" aria-hidden="true">
            <line x1="0" y1="${padY}" x2="${W}" y2="${padY}" class="svg-gridline" />
            <line x1="0" y1="${padY + innerH / 2}" x2="${W}" y2="${padY + innerH / 2}" class="svg-gridline" />
            <line x1="0" y1="${baseY}" x2="${W}" y2="${baseY}" class="svg-gridline is-base" />
            <path d="${expGeom.areaPath}" class="svg-area-trend-exp" />
            ${solidSalarySegs.map((d) => `<path d="${d}" class="svg-line-trend-sal" />`).join("")}
            ${forecastSalarySegs.map((d) => `<path d="${d}" class="svg-line-trend-forecast" />`).join("")}
            <path d="${expGeom.linePath}" class="svg-line-trend-exp" />
          </svg>
          <div class="trend-line-overlay">${hits}</div>
          <div class="trend-x-axis" aria-hidden="true">${xLabels}</div>
        </div>
      </div>
    </div>
    <div class="trend-readout" data-trend-readout aria-live="polite">${readoutHtml(selPt)}</div>
    ${forecast.hasForecast ? `<p class="soft-note trend-forecast-note">A linha tracejada é apenas visual: usa a média dos ${forecast.recordedCount} ${forecast.recordedCount === 1 ? "mês" : "meses"} com salário registrado, sem alterar seus dados.</p>` : ""}`;
  }

  function renderNetWorthCompositionChart(primaryAccount, otherTotal, invested, { inline = false } = {}) {
    const segs = [
      { key: "primary", label: "Conta principal", valueCents: Math.max(0, toCents(primaryAccount?.amount || 0)), color: "#2c8a7a" },
      { key: "other", label: "Outros saldos", valueCents: Math.max(0, toCents(otherTotal || 0)), color: "#5d8fc4" },
      { key: "invested", label: "Investimentos", valueCents: Math.max(0, toCents(invested || 0)), color: "#8e7cc3" }
    ];
    if (!segs.some((s) => s.valueCents > 0)) return "";
    if (inline) {
      return `<div class="quick-composition">${stackedRatioBarMarkup(segs, "Composição do patrimônio registrado")}</div>`;
    }
    return `<section class="card net-worth-bar-card section-gap">
      <div class="card-header"><div><h3 class="card-title">Composição do patrimônio</h3><p class="card-subtitle">Como seu saldo registrado está distribuído entre liquidez e investimentos.</p></div></div>
      ${stackedRatioBarMarkup(segs, "Composição do patrimônio registrado")}
    </section>`;
  }


  function overviewBalances() {
    const primaryAccount = data.bankAccounts.find(item => item.id === data.primaryBankAccountId) || data.bankAccounts[0] || null;
    const secondaryAccounts = data.bankAccounts.filter((item) => item.id !== primaryAccount?.id);
    const investedBalances = new Set(data.investmentAccounts.map(asset => asset.linkedBalanceId).filter(Boolean));
    const otherBalances = [
      ...secondaryAccounts.map(account => ({ label: bankName(account.bankId) + " · " + account.name, amount: account.amount })),
      ...data.balances.filter(balance => !investedBalances.has(balance.id)).map(balance => ({
        label: balance.id === "account" ? "Conta sem banco" : balance.name, amount: balance.amount
      }))
    ];
    const otherTotal = sumMoney(otherBalances, balance => balance.amount);
    const invested = investmentTotal();
    const netWorth = fromCents(toCents(balanceTotal()) + toCents(sumMoney(data.investmentAccounts.filter((item) => !item.linkedBalanceId), investmentValue)));
    return { primaryAccount, otherBalances, otherTotal, invested, netWorth };
  }

  function renderOverviewDailyExpenseChart(period) {
    const items = transactionsIn(period).filter((item) => !item.baseline && item.type === "expense");
    const entries = [];
    const byDayMeta = new Map();
    let undatedCount = 0;
    let undatedCents = 0;

    for (const item of items) {
      const amountCents = Math.max(0, toCents(analyticsExpenseAmount(item)));
      if (amountCents <= 0) continue;
      const isMonthOnly = item.datePrecision === "month" || item.datePrecision === "cycle";
      if (isMonthOnly || !validISODate(item.date) || periodOf(item.date) !== period) {
        undatedCount += 1;
        undatedCents += amountCents;
        continue;
      }
      entries.push({ date: item.date, type: "expense", amountCents });
      const dayNum = Number(item.date.slice(8, 10));
      const meta = byDayMeta.get(dayNum) || { count: 0, topDesc: "", topCents: 0 };
      meta.count += 1;
      if (amountCents > meta.topCents) {
        meta.topCents = amountCents;
        meta.topDesc = String(item.description || "").trim();
      }
      byDayMeta.set(dayNum, meta);
    }

    const input = { period, entries };
    const series = cloudBridge.computeDailyCashflowSeries
      ? cloudBridge.computeDailyCashflowSeries(input)
      : fallbackDailyCashflowSeries(input);
    const undatedNote = undatedCount > 0
      ? `<p class="ov-daily-note">${icon("info")}<span>${undatedCount} ${undatedCount === 1 ? "despesa" : "despesas"} (${esc(money(fromCents(undatedCents)))}) sem data específica neste mês ${undatedCount === 1 ? "não entra" : "não entram"} nas barras diárias.</span></p>`
      : "";

    if (series.maxExpenseCents <= 0) {
      return `<section class="card ov-daily-card section-gap" data-ov-daily-card>
        <div class="card-header ov-daily-head">
          <div>
            <h3 class="card-title">Distribuição diária dos gastos</h3>
            <p class="card-subtitle">Despesas pessoais dia a dia em ${esc(monthText(period, true))}.</p>
          </div>
        </div>
        <div class="empty-inline">Ainda não há despesas com data específica registrada em ${esc(monthText(period, true))}.</div>
        ${undatedNote}
      </section>`;
    }

    const todayIso = localToday();
    const isCurrentMonth = periodOf(todayIso) === period;
    const todayDay = isCurrentMonth ? Number(todayIso.slice(8, 10)) : -1;
    const activeSpendDays = series.days.filter((d) => d.expenseCents > 0).length;
    const avgActiveCents = activeSpendDays > 0 ? Math.round(series.totalExpenseCents / activeSpendDays) : 0;
    const axisMax = chartNiceMaxCents(Math.max(1000, series.maxExpenseCents));
    const avgPct = avgActiveCents > 0 ? Math.min(98, (avgActiveCents / axisMax) * 100) : 0;
    const mm = period.slice(5, 7);
    const defaultDay = series.peakExpenseDay
      || [...series.days].reverse().find((d) => d.expenseCents > 0)
      || series.days[0];

    const readoutHtml = (d) => {
      const meta = byDayMeta.get(d.day) || { count: 0, topDesc: "", topCents: 0 };
      const dayLbl = `Dia ${String(d.day).padStart(2, "0")}/${mm}`;
      const tags = [];
      if (d.day === todayDay) tags.push(`<em class="ov-daily-tag is-today">Hoje</em>`);
      if (d.isPeakExpense) tags.push(`<em class="ov-daily-tag is-peak">Maior gasto</em>`);
      const sharePct = series.totalExpenseCents > 0 && d.expenseCents > 0
        ? ` (${((d.expenseCents / series.totalExpenseCents) * 100).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}% do mês)`
        : "";
      const countLbl = meta.count === 0
        ? "Sem gastos registrados"
        : `${meta.count} ${meta.count === 1 ? "despesa" : "despesas"}`;
      const topLbl = meta.topDesc ? ` · Maior item: <span>${esc(meta.topDesc)}</span>` : "";
      return `<strong>${esc(dayLbl)}</strong>${tags.length ? ` ${tags.join(" ")}` : ""} · <b>${esc(money(fromCents(d.expenseCents)))}</b>${esc(sharePct)} · <span class="ov-daily-muted">${esc(countLbl)}</span>${topLbl}`;
    };

    const cols = series.days.map((d) => {
      const barPct = d.expenseCents > 0 ? Math.max(5, Math.min(100, (d.expenseCents / axisMax) * 100)) : 0;
      const isSelected = d.day === defaultDay.day;
      const isAboveAvg = !d.isPeakExpense && avgActiveCents > 0 && d.expenseCents > avgActiveCents;
      const isToday = d.day === todayDay;
      const aria = `Dia ${String(d.day).padStart(2, "0")}/${mm}: ${money(fromCents(d.expenseCents))}${d.isPeakExpense ? " (maior gasto do mês)" : ""}${isToday ? " (hoje)" : ""}`;
      const barCls = `ov-daily-bar${d.isPeakExpense ? " is-peak" : isAboveAvg ? " is-high" : ""}`;
      return `<button type="button" class="ov-daily-col${isSelected ? " is-selected" : ""}${isToday ? " is-today" : ""}${d.isPeakExpense ? " is-peak" : ""}" data-ov-daily-hit="${d.day}" data-ov-daily-readout-html="${esc(readoutHtml(d))}" aria-label="${esc(aria)}" aria-pressed="${isSelected ? "true" : "false"}">
        <span class="ov-daily-track">${barPct > 0 ? `<i class="${barCls}" style="height:${barPct.toFixed(1)}%"></i>` : `<i class="ov-daily-zero" aria-hidden="true"></i>`}</span>
        <span class="ov-daily-day-dot" aria-hidden="true"></span>
      </button>`;
    }).join("");

    const candidateTicks = [1, 5, 10, 15, 20, 25, series.daysInMonth];
    const xTicks = candidateTicks.map((day, idx) => {
      const pct = ((day - 0.5) / series.daysInMonth) * 100;
      const align = idx === 0 ? "is-start" : idx === candidateTicks.length - 1 ? "is-end" : "";
      return `<span class="ov-daily-tick ${align}" style="left:${pct.toFixed(2)}%">${String(day).padStart(2, "0")}</span>`;
    }).join("");

    const peakLabel = series.peakExpenseDay
      ? `Dia ${String(series.peakExpenseDay.day).padStart(2, "0")} · ${money(fromCents(series.peakExpenseDay.expenseCents))}`
      : "—";

    return `<section class="card ov-daily-card section-gap" data-ov-daily-card>
      <div class="card-header ov-daily-head">
        <div>
          <h3 class="card-title">Distribuição diária dos gastos</h3>
          <p class="card-subtitle">Despesas pessoais dia a dia em ${esc(monthText(period, true))}. Toque ou passe o mouse nas barras.</p>
        </div>
        <div class="ov-daily-kpis">
          <div class="ov-daily-kpi">
            <span>Total com data</span>
            <strong>${esc(money(fromCents(series.totalExpenseCents)))}</strong>
          </div>
          <div class="ov-daily-kpi">
            <span>Média / dia ativo</span>
            <strong>${esc(money(fromCents(avgActiveCents)))}</strong>
          </div>
          <div class="ov-daily-kpi is-peak">
            <span>Maior gasto</span>
            <strong>${esc(peakLabel)}</strong>
          </div>
        </div>
      </div>
      <div class="ov-daily-legend">
        <span><i class="ov-daily-swatch is-normal"></i>Até a média</span>
        <span><i class="ov-daily-swatch is-high"></i>Acima da média</span>
        <span><i class="ov-daily-swatch is-peak"></i>Maior gasto</span>
        ${avgActiveCents > 0 ? `<span class="ov-daily-legend-avg"><i class="ov-daily-avg-swatch"></i>Média por dia ativo</span>` : ""}
        ${todayDay > 0 ? `<span><i class="ov-daily-today-swatch"></i>Hoje</span>` : ""}
      </div>
      <div class="ov-daily-wrap" role="group" aria-label="Gráfico de barras da distribuição diária dos gastos de ${esc(monthText(period, true))}">
        <div class="ov-daily-y" aria-hidden="true">
          <span>${esc(formatAxisMoney(fromCents(axisMax)))}</span>
          <span>${esc(formatAxisMoney(fromCents(axisMax / 2)))}</span>
          <span>R$ 0</span>
        </div>
        <div class="ov-daily-main">
          <div class="ov-daily-plot">
            <span class="ov-daily-gridline is-top" aria-hidden="true"></span>
            <span class="ov-daily-gridline is-mid" aria-hidden="true"></span>
            <span class="ov-daily-gridline is-base" aria-hidden="true"></span>
            ${avgPct > 0 ? `<span class="ov-daily-avg-line" style="bottom:${avgPct.toFixed(1)}%" aria-hidden="true"></span>` : ""}
            <div class="ov-daily-cols">${cols}</div>
          </div>
          <div class="ov-daily-axis" aria-hidden="true">${xTicks}</div>
        </div>
      </div>
      <div class="trend-readout ov-daily-readout" data-ov-daily-readout aria-live="polite">${readoutHtml(defaultDay)}</div>
      ${undatedNote}
    </section>`;
  }

  function renderOverview() {
    const periods = periodsAvailable();
    if (!periods.includes(view.month)) view.month = view.month < periods[0] ? periods[0] : periods.at(-1);
    const period = view.month;
    const summary = summaryFor(period);
    const nextPeriod = addMonths(period, 1);
    const nextPayments = paymentTotals(nextPeriod);
    const rate = changeRate(period);
    const { primaryAccount, otherBalances, otherTotal, invested, netWorth } = overviewBalances();
    const overviewCards = data.creditLimits;
    const receivable = receiveTotals();
    const payments = paymentsFor(nextPeriod).slice(0, 4);
    const prevLabel = rate == null ? "sem comparação anterior" : `${Math.abs(rate).toFixed(1).replace(".", ",")}% ${rate < 0 ? "abaixo" : "acima"} do mês anterior`;
    const rateType = rate == null ? "" : rate < 0 ? "negative" : "";
    const paymentRows = payments.length ? payments.map((item) => {
      const status = dueStatus(item);
      return `<div class="preview-row">
        <div><div class="preview-name">${esc(item.name)}</div><div class="preview-meta">${esc(item.monthOnly ? shortMonthText(nextPeriod, true) : dateText(item.dueDate))} · ${esc(item.account)}</div></div>
        <span class="preview-amount">${money(effectivePayment(item))}</span>
        ${statusPill(status[0], status[1])}
      </div>`;
    }).join("") : `<div class="empty-inline">Nenhum pagamento previsto para ${esc(monthText(nextPeriod, true))}.</div>`;
    const topReceivables = [...receivable.openItems].sort((a, b) => a.person.localeCompare(b.person, "pt-BR"));
    const grouped = topReceivables.reduce((groups, item) => {
      groups[item.person] = (groups[item.person] || 0) + toCents(item.amount || 0);
      return groups;
    }, {});
    const people = Object.entries(grouped).map(([person, amountCents], index) => `<div class="person-row">
      <span class="avatar ${index ? "rose" : ""}">${esc(person.slice(0, 1).toLocaleUpperCase("pt-BR"))}</span>
      <div class="person-info"><strong>${esc(person)}</strong><small>em aberto</small></div>
      <span class="person-amount">${money(fromCents(amountCents))}</span>
    </div>`).join("") || `<div class="empty-inline">Nenhum valor pendente de reembolso.</div>`;
    const salaryNote = summary.salary == null ? "Renda ainda não registrada" : `Renda ${money(summary.salary)}`;
    const net = summary.income == null ? null : fromCents(toCents(summary.income) - toCents(summary.expenses));
    const monthly = commitmentsFor(period);
    const monthlyCommitment = sumMoney([...monthly.payments, ...monthly.invoices.filter(invoice => invoice.historical)], effectivePayment);
    const orderMap = transactionOrderMap();
    const recentItems = transactionsIn(period).sort((a, b) => Number(Boolean(a.baseline)) - Number(Boolean(b.baseline))
      || compareTransactionsDesc(a, b, orderMap)).slice(0, 6);
    const recentRows = recentItems.map((item) => {
      const isIncome = item.type === "income";
      const amount = item.amount ?? item.personalAmount;
      const splitDebtor = !isIncome && normalizedAllocation(item) === "shared" ? transactionDebtorLabel(item) : "";
      const allocationNote = !isIncome && normalizedAllocation(item) === "other" ? " · de terceiros" : !isIncome && normalizedAllocation(item) === "shared" ? ` · sua parte ${money(item.personalAmount)}${splitDebtor ? ` · ${splitDebtor}` : ""}` : "";
      const categoryText = isIncome ? incomeKindLabel(item.incomeKind) : categoryLabel(item.category || "uncategorized");
      return `<div class="recent-row"><span class="recent-dot ${isIncome ? "income" : ""}"></span><div class="recent-copy"><strong>${esc(item.description)}</strong><small>${esc(item.account || "Sem conta")} · ${esc(categoryText)}${allocationNote}</small></div><span class="recent-amount ${isIncome ? "income" : ""}">${amount == null ? "—" : (isIncome ? "+" : "−") + money(amount)}</span></div>`;
    }).join("") || `<div class="empty-inline">Ainda não há lançamentos detalhados neste mês.</div>`;
    const budgetTotal = budgetTotalFor(period);

    const backupAlertDays = cloudBridge.daysSinceBackup?.(backupMeta.lastBackupAt);
    const showBackupAlert = hasFinancialData() && Boolean(cloudBridge.isBackupOverdueAlert?.(backupMeta.lastBackupAt, true));
    const backupAlertBanner = showBackupAlert
      ? `<div class="backup-reminder-banner section-gap" role="status" aria-live="polite">
          <div class="backup-reminder-copy">
            ${icon("warning")}
            <div>
              <strong>Lembrete de backup: ${esc(cloudBridge.formatLastBackupLabel?.(backupMeta.lastBackupAt) || `Último backup há ${backupAlertDays} dias`)}</strong>
              <span>Salve uma cópia de segurança para manter seus dados protegidos.</span>
            </div>
          </div>
          <div class="backup-reminder-actions">
            <button type="button" class="button button-light" data-action="go-backup-settings">Fazer backup</button>
          </div>
        </div>`
      : "";

    const overviewBudgetAlerts = budgetAlertsFor(period);
    const overviewBudgetTone = overviewBudgetAlerts.overallLevel === "exceeded" ? "is-exceeded" : overviewBudgetAlerts.overallLevel === "warning" ? "is-warning" : "";
    const overviewBudgetLabel = !budgetTotal
      ? "Limite mensal não definido"
      : overviewBudgetAlerts.overallLevel === "exceeded"
        ? (overviewBudgetAlerts.overallReachedExact ? "Limite mensal atingido" : "Limite mensal ultrapassado")
        : overviewBudgetAlerts.overallLevel === "warning"
          ? `Limite mensal · ${overviewBudgetAlerts.totalPercent}% usado`
          : "Limite mensal disponível";
    const overviewBudgetValue = !budgetTotal
      ? "—"
      : overviewBudgetAlerts.overallLevel === "exceeded" && !overviewBudgetAlerts.overallReachedExact
        ? `-${money(fromCents(overviewBudgetAlerts.totalOverCents))}`
        : money(fromCents(overviewBudgetAlerts.totalRemainingCents));

    const overviewBudgetMetricFoot = !budgetTotal
      ? `<span><button class="inline-link" data-page="planning">Definir limite</button></span>`
      : overviewBudgetAlerts.overallLevel === "exceeded"
        ? `<span class="negative">${overviewBudgetAlerts.overallReachedExact ? "Teto atingido" : "Acima do teto"}</span>`
        : overviewBudgetAlerts.overallLevel === "warning"
          ? `<span class="negative">${overviewBudgetAlerts.totalPercent}% usado</span>`
          : `<span>${overviewBudgetAlerts.totalPercent}% usado de ${money(budgetTotal)}</span>`;

    return `<section class="page-intro">
      <div><h2>Seu dinheiro, sem complicação.</h2><p>Resumo de ${esc(monthText(period, true))}, com os próximos passos e os movimentos registrados.</p></div>
      <div class="page-intro-actions">${monthNavigationMarkup(period, "overview", "Mês do resumo")}</div>
    </section>
    ${backupAlertBanner}
    ${renderDueAlertBanner({ compact: true })}
    ${renderBudgetAlertBanner(period, { compact: true })}
    <section class="card quick-overview-card section-gap">
      <div class="quick-overview"><div class="quick-balance"><span class="quick-label">Saldo da conta principal</span><strong>${money(primaryAccount?.amount || 0)}</strong><span class="quick-account-name">${primaryAccount ? `${esc(bankName(primaryAccount.bankId))} · ${esc(primaryAccount.name)}` : "Cadastre uma conta principal em Contas e cartões"}</span></div><div class="quick-details">
        <details class="other-balances"><summary class="quick-detail"><span>Outros saldos</span><strong>${money(otherTotal)}</strong></summary>
          ${otherBalances.length ? otherBalances.map(balance => `<div class="quick-detail"><span>${esc(balance.label)}</span><strong>${money(balance.amount)}</strong></div>`).join("") : '<p class="helper-copy">Nenhum outro saldo cadastrado.</p>'}
        </details>
        <div class="quick-detail"><span>Investimentos e reserva</span><strong>${money(invested)}</strong></div>
        <div class="quick-total"><span>Patrimônio total</span><strong>${money(netWorth)}</strong></div>
      </div></div>
      ${renderNetWorthCompositionChart(primaryAccount, otherTotal, invested, { inline: true })}
    </section>
    ${overviewCards.length ? `<section class="quick-cards-section section-gap"><div class="card-header"><div><h3 class="card-title">Cartões</h3><p class="card-subtitle">Faturas de ${esc(monthText(period, true))} · limites atuais</p></div><button class="card-link" data-page="balances">Gerenciar ${icon("arrow")}</button></div><div class="quick-card-grid">${overviewCards.map((card, index) => { const hasCredit = cardSupportsCredit(card); const fn = normalizeCardFunction(card); const { invoices, total, dueDates } = cardInvoiceSummary(monthly, card.id);
      if (!hasCredit) {
        return `<article class="quick-card is-debit-only"><div class="quick-card-head"><span>${esc(card.cardName || `Cartão ${bankName(card.bankId, card.name)}`)}</span><b class="card-fn-badge is-debit">${esc(cardFunctionLabel(fn))}</b></div><small>${esc(bankName(card.bankId, card.name))}</small><div class="quick-card-available"><strong>Débito</strong><span>Sem fatura nem limite de crédito</span></div><div class="quick-card-meta"><span>Desconta direto na conta</span></div></article>`;
      }
      const dueLabel = invoices.length ? dueDates || "Sem vencimento registrado" : "Sem fatura neste mês";
      return `<article class="quick-card"><button type="button" class="invoice-trigger" data-action="mini-invoice" data-id="${esc(card.id)}" title="Abrir resumo da fatura de ${esc(monthText(period, true))}" aria-haspopup="dialog" aria-label="Resumo da fatura de ${esc(card.cardName || card.name)} em ${esc(monthText(period))}"></button><div class="quick-card-head"><span>${esc(card.cardName || `Cartão ${bankName(card.bankId, card.name)}`)}</span>${index === 0 ? `<b>Principal</b>` : `<b class="card-fn-badge is-${fn}">${esc(cardFunctionLabel(fn))}</b>`}</div><small>${esc(bankName(card.bankId, card.name))}</small><div class="quick-card-available"><strong>${money(total)}</strong><span>Fatura de ${esc(shortMonthText(period, true))}</span></div><div class="quick-card-meta"><span>Disponível ${money(card.available)}</span><span>Usado ${money(card.used)}</span></div><small>${dueDates ? "Vencimento · " : ""}${esc(dueLabel)}</small></article>`; }).join("")}</div></section>` : ""}
    <div class="grid metric-grid section-gap">
      <article class="metric-card"><div class="metric-top"><span class="metric-label">Receitas do mês</span><span class="metric-icon blue">${icon("coins")}</span></div><div class="metric-value">${summary.income == null ? "—" : money(summary.income)}</div><div class="metric-foot"><span>${summary.income == null ? "Informe entradas no app" : "Receitas registradas"}</span></div></article>
      <article class="metric-card"><div class="metric-top"><span class="metric-label">Despesas pessoais</span><span class="metric-icon warm">${icon("receipt")}</span></div><div class="metric-value">${money(summary.expenses)}</div><div class="metric-foot"><span class="${rateType}">${esc(prevLabel)}</span><span class="quiet-badge">${summary.status === "parcial" ? "parcial" : summary.status === "projeção" ? "projeção" : "realizado"}</span></div></article>
      <article class="metric-card"><div class="metric-top"><span class="metric-label">Resultado do mês</span><span class="metric-icon pink">${icon("trend")}</span></div><div class="metric-value">${net == null ? "—" : money(net)}</div><div class="metric-foot"><span>${net == null ? "Sem receita informada" : "Receitas menos despesas"}</span></div></article>
      <article class="metric-card ${overviewBudgetTone}"><div class="metric-top"><span class="metric-label">${esc(overviewBudgetLabel)}</span><span class="metric-icon">${icon("wallet")}</span></div><div class="metric-value">${overviewBudgetValue}</div><div class="metric-foot">${overviewBudgetMetricFoot}</div></article>
    </div>

    <div class="ov-inline-strip" aria-label="Resumo rápido de compromissos">
      <button type="button" class="ov-inline-item" data-page="commitments"><span>A pagar · ${esc(shortMonthText(nextPeriod, true))}</span><strong>${money(nextPayments.open)}</strong></button>
      <button type="button" class="ov-inline-item" data-page="commitments" data-tab="receivables"><span>A receber</span><strong>${money(receivable.open)}</strong></button>
      <button type="button" class="ov-inline-item" data-page="commitments" data-tab="installments"><span>Parcelas em ${esc(shortMonthText(period, true))}</span><strong>${money(monthly.installments)}</strong></button>
      <button type="button" class="ov-inline-item" data-page="balances"><span>Disponível nos cartões</span><strong>${money(creditTotals().available)}</strong></button>
    </div>

    <div class="grid dashboard-grid">
      <section class="card chart-card">
        <div class="card-header"><div><h3 class="card-title">Como seus gastos estão mudando</h3><p class="card-subtitle">Gastos pessoais comparados ao salário registrado.</p></div><span class="ov-meta-text">${esc(salaryNote)}</span></div>
        ${renderTrendChart(period)}
      </section>
      ${renderCategoryAnalytics(period, "category-card")}
    </div>

    ${renderOverviewDailyExpenseChart(period)}

    <div class="grid lower-grid">
      <section class="card">
        <div class="card-header"><div><h3 class="card-title">Pagamentos a caminho</h3><p class="card-subtitle">${esc(monthText(nextPeriod, true))} · previsão líquida, sem duplicidades</p></div><button class="card-link" data-page="commitments">Ver todos ${icon("arrow")}</button></div>
        <div class="payment-preview">${paymentRows}</div>
        ${payments.length ? `<div class="total-line"><span>Total em aberto no mês</span><strong>${money(nextPayments.open)}</strong></div>` : ""}
      </section>
      <section class="card recent-card">
        <div class="card-header"><div><h3 class="card-title">Movimentações recentes</h3><p class="card-subtitle">Últimos movimentos registrados em ${esc(monthText(period, true))}.</p></div><button class="card-link" data-page="expenses">Ver lançamentos ${icon("arrow")}</button></div>
        <div class="recent-list">${recentRows}</div>
      </section>
    </div>

    <details class="card ov-more-details section-gap">
      <summary class="ov-more-summary">
        <div>
          <strong>Análises extras e detalhamento</strong>
          <span>Reembolsos · Parcelas futuras · Custo de vida · Saúde financeira · Faturas · Dívidas</span>
        </div>
        <span class="ov-more-chevron" aria-hidden="true">${icon("chevron-down")}</span>
      </summary>
      <div class="ov-more-body">
        <div class="grid lower-grid">
          <section class="card">
            <div class="card-header"><div><h3 class="card-title">Valores a receber</h3><p class="card-subtitle">Acompanhe reembolsos pendentes.</p></div><button class="card-link" data-page="commitments" data-tab="receivables">Detalhes ${icon("arrow")}</button></div>
            <div class="people-list">${people}</div>
            <div class="total-line"><span>Total em aberto</span><strong>${money(receivable.open)}</strong></div>
            <p class="soft-note">Valores já recebidos ficam no histórico e não entram neste total em aberto.</p>
          </section>
          <section class="card">
            <div class="card-header"><div><h3 class="card-title">Parcelas futuras</h3><p class="card-subtitle">Compromisso mensal e parcelas ainda em aberto.</p></div><button class="card-link" data-page="commitments" data-tab="installments">Ver parcelas ${icon("arrow")}</button></div>
            <div class="ov-compact-facts">
              <div><span>Parcelas restantes no total</span><strong>${money(installmentTotal())}</strong></div>
              <div><span>Compromisso mensal (${esc(shortMonthText(period, true))})</span><strong>${money(monthlyCommitment)}</strong></div>
              <div><span>Parcelas do mês</span><strong>${money(monthly.installments)}</strong></div>
            </div>
          </section>
        </div>
        ${renderCostOfLiving()}
        <div class="grid lower-grid">${renderFinancialHealth(period)}${renderFinancialInsights(period)}</div>
        ${renderCardForecast(period)}
        ${renderDebtSummary(period)}
      </div>
    </details>`;
  }

  function ownershipLabel(item) {
    return ({ income: "Receita", me: "Minha parte", shared: "Dividido", other: "Terceiros", unknown: "A classificar" })[normalizedAllocation(item)];
  }

  function collapsibleTableCard({ key, title, subtitle, compactSubtitle, metricLabel, metricValue, badge, headerAction = "", topContent = "", bodyHtml = "", noteHtml = "", sectionClass = "section-gap", forceOpen = false }) {
    const isOpen = Boolean(forceOpen || (view.openTables && view.openTables[key]));
    const summarySub = compactSubtitle || subtitle || "";
    return `<section class="card table-card collapsible-table-card ${sectionClass} ${isOpen ? "is-open" : ""}" data-table-card="${esc(key)}">
      <button type="button" class="mobile-table-summary" data-table-toggle="${esc(key)}" aria-expanded="${isOpen ? "true" : "false"}">
        <div class="mobile-table-summary-main">
          <strong>${esc(title)}</strong>
          ${summarySub ? `<span>${esc(summarySub)}</span>` : ""}
          ${badge ? `<em class="mobile-table-badge">${esc(badge)}</em>` : ""}
        </div>
        <div class="mobile-table-summary-side">
          ${metricValue ? `<div class="mobile-table-metric">${metricLabel ? `<small>${esc(metricLabel)}</small>` : ""}<b>${esc(metricValue)}</b></div>` : ""}
          <span class="mobile-table-cta">${isOpen ? "Fechar tabela" : "Abrir tabela"}</span>
        </div>
      </button>
      <div class="collapsible-table-content">
        <div class="table-heading">
          <div><h3>${esc(title)}</h3>${subtitle ? `<p>${esc(subtitle)}</p>` : ""}</div>
          <div class="table-heading-actions">
            ${headerAction}
            <button type="button" class="button button-quiet mobile-table-collapse" data-table-toggle="${esc(key)}">Recolher</button>
          </div>
        </div>
        ${topContent}
        ${bodyHtml}
        ${noteHtml}
      </div>
    </section>`;
  }

  let pendingBulkDeleteIds = [];

  function formatSignedMoney(cents) {
    const safe = Math.round(Number(cents || 0));
    if (safe > 0) return `+${money(fromCents(safe))}`;
    if (safe < 0) return `-${money(fromCents(Math.abs(safe)))}`;
    return money(0);
  }

  function formatSignedPct(pct) {
    if (pct == null || !Number.isFinite(pct)) return "";
    const abs = Math.abs(pct).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    if (pct > 0) return `+${abs}%`;
    if (pct < 0) return `-${abs}%`;
    return "0,0%";
  }

  function parseFilterBoundCents(raw) {
    const text = String(raw ?? "").trim();
    if (!text) return null;
    const parsed = parseMoneyInputCents(text, { allowEmptyZero: false });
    if (parsed.empty || parsed.invalid) return null;
    return parsed.cents;
  }

  function buildExpenseFilterCandidates(items) {
    return items.map((item) => {
      const splitNames = transactionSplitEntries(item).map((entry) => entry.person).join(" ");
      const linkedCard = item.cardId ? data.creditLimits.find((card) => card.id === item.cardId) : null;
      const cardText = linkedCard ? `${bankName(linkedCard.bankId, linkedCard.name)} ${linkedCard.cardName}` : "";
      const catId = item.category || "uncategorized";
      const isMonthOnly = item.datePrecision === "month" || item.datePrecision === "cycle";
      return {
        raw: item,
        id: item.id,
        period: transactionPeriod(item),
        date: !isMonthOnly && validISODate(item.date) ? item.date : "",
        type: item.type === "income" ? "income" : "expense",
        allocation: normalizedAllocation(item),
        categoryId: catId,
        parentCategoryId: categoryById(catId).parentId || "",
        bankKey: bankKey(item.account),
        amountCents: toCents(item.amount || 0),
        isEstimated: Boolean(item.baseline || normalizedAllocation(item) === "unknown"),
        searchText: `${item.description || ""} ${item.account || ""} ${cardText} ${item.note || ""} ${item.person || ""} ${splitNames}`
      };
    });
  }

  function expenseFilterState(period) {
    const hasDateRange = Boolean(view.expenseDateFrom || view.expenseDateTo);
    const sourceItems = (view.expenseGlobalSearch || hasDateRange) ? data.transactions : transactionsIn(period);
    const candidates = buildExpenseFilterCandidates(sourceItems);
    const params = {
      period,
      globalSearch: Boolean(view.expenseGlobalSearch),
      dateFrom: view.expenseDateFrom || "",
      dateTo: view.expenseDateTo || "",
      query: view.expenseSearch || "",
      group: view.expenseGroup || "todos",
      category: view.expenseCategory || "todas",
      bank: view.expenseBank || "todos",
      unclassifiedOnly: Boolean(view.expenseUnclassifiedOnly),
      minAmountCents: parseFilterBoundCents(view.expenseMinAmount),
      maxAmountCents: parseFilterBoundCents(view.expenseMaxAmount)
    };
    const result = typeof cloudBridge.filterTransactionsList === "function"
      ? cloudBridge.filterTransactionsList(candidates, params)
      : { items: candidates, hasActiveFilters: false, isInvalidRange: false, isInvalidDateRange: false };
    return {
      sourceItems,
      filtered: result.items.map((candidate) => candidate.raw),
      hasActiveFilters: Boolean(result.hasActiveFilters),
      isInvalidRange: Boolean(result.isInvalidRange),
      isInvalidDateRange: Boolean(result.isInvalidDateRange),
      hasDateRange
    };
  }

  function categoryExpenseTotalsForComparison(period) {
    const rows = knownPersonalExpenses(period);
    const groups = new Map();
    for (const item of rows) {
      const key = categoryById(item.category).parentId || item.category || "uncategorized";
      groups.set(key, (groups.get(key) || 0) + toCents(analyticsExpenseAmount(item)));
    }
    return [...groups.entries()].map(([id, amountCents]) => ({
      id,
      name: categoryLabel(id),
      color: categoryById(id).color || "#7c9b91",
      amountCents
    }));
  }

  function buildMonthComparison(period) {
    const prevPeriod = addMonths(period, -1);
    const currSummary = summaryFor(period);
    const prevSummary = summaryFor(prevPeriod);
    const currentSnap = {
      period,
      expensesCents: toCents(currSummary.expenses || 0),
      incomeCents: currSummary.income == null ? null : toCents(currSummary.income),
      categories: categoryExpenseTotalsForComparison(period)
    };
    const previousSnap = {
      period: prevPeriod,
      expensesCents: toCents(prevSummary.expenses || 0),
      incomeCents: prevSummary.income == null ? null : toCents(prevSummary.income),
      categories: categoryExpenseTotalsForComparison(prevPeriod)
    };
    if (typeof cloudBridge.computeMonthComparison === "function") {
      return cloudBridge.computeMonthComparison(currentSnap, previousSnap);
    }
    return {
      currentPeriod: period,
      previousPeriod: prevPeriod,
      hasPreviousData: false,
      expensesCurrentCents: currentSnap.expensesCents,
      expensesPreviousCents: previousSnap.expensesCents,
      expensesDeltaCents: currentSnap.expensesCents - previousSnap.expensesCents,
      expensesDeltaPct: null,
      incomeCurrentCents: currentSnap.incomeCents,
      incomePreviousCents: previousSnap.incomeCents,
      incomeDeltaCents: null,
      incomeDeltaPct: null,
      netCurrentCents: null,
      netPreviousCents: null,
      netDeltaCents: null,
      categoryDeltas: [],
      topIncreases: [],
      topDecreases: []
    };
  }

  function renderMonthComparisonCard(period) {
    const cmp = buildMonthComparison(period);
    const prevLabel = monthText(cmp.previousPeriod, true);
    const expTone = cmp.expensesDeltaCents < 0 ? "is-good" : cmp.expensesDeltaCents > 0 ? "is-bad" : "is-neutral";
    const incTone = cmp.incomeDeltaCents == null ? "is-neutral" : cmp.incomeDeltaCents > 0 ? "is-good" : cmp.incomeDeltaCents < 0 ? "is-bad" : "is-neutral";
    const netTone = cmp.netDeltaCents == null ? "is-neutral" : cmp.netDeltaCents > 0 ? "is-good" : cmp.netDeltaCents < 0 ? "is-bad" : "is-neutral";

    const renderDeltaChip = (deltaCents, deltaPct, tone, emptyText = "Sem base") => {
      if (deltaCents == null) return `<span class="compare-delta is-neutral">${esc(emptyText)}</span>`;
      const pctText = deltaPct == null ? "" : ` (${formatSignedPct(deltaPct)})`;
      return `<span class="compare-delta ${tone}">${esc(formatSignedMoney(deltaCents))}${esc(pctText)}</span>`;
    };

    const renderCatList = (items, direction) => {
      if (!items.length) return `<p class="compare-cat-empty">${direction === "up" ? "Nenhuma categoria aumentou." : "Nenhuma categoria reduziu."}</p>`;
      return items.map((item) => {
        const badge = item.trend === "new" ? "Novo" : item.deltaPct != null ? formatSignedPct(item.deltaPct) : "";
        const tone = direction === "up" ? "is-bad" : "is-good";
        return `<div class="compare-cat-row">
          <div class="compare-cat-meta">
            <i class="compare-cat-dot" style="background:${esc(item.color)}" aria-hidden="true"></i>
            <div>
              <strong>${esc(item.name)}</strong>
              <small>${esc(money(fromCents(item.previousCents)))} → ${esc(money(fromCents(item.currentCents)))}</small>
            </div>
          </div>
          <div class="compare-cat-delta ${tone}">
            <strong>${esc(formatSignedMoney(item.deltaCents))}</strong>
            ${badge ? `<small>${esc(badge)}</small>` : ""}
          </div>
        </div>`;
      }).join("");
    };

    const categorySection = cmp.hasPreviousData && (cmp.topIncreases.length || cmp.topDecreases.length)
      ? `<div class="compare-cats-grid">
          <div class="compare-cat-group">
            <span class="compare-cat-heading is-bad">Maiores altas</span>
            ${renderCatList(cmp.topIncreases, "up")}
          </div>
          <div class="compare-cat-group">
            <span class="compare-cat-heading is-good">Maiores quedas</span>
            ${renderCatList(cmp.topDecreases, "down")}
          </div>
        </div>`
      : !cmp.hasPreviousData
        ? `<p class="compare-empty-note">Ainda não há registros em ${esc(prevLabel)} para comparar variações por categoria.</p>`
        : `<p class="compare-empty-note">Os gastos por categoria se mantiveram estáveis em relação a ${esc(prevLabel)}.</p>`;

    return `<section class="card month-compare-card section-gap" aria-label="Comparativo com o mês anterior">
      <div class="card-header">
        <div>
          <h3 class="card-title">Comparativo com ${esc(prevLabel)}</h3>
          <p class="card-subtitle">Resumo rápido e maiores variações por categoria</p>
        </div>
        <button type="button" class="button button-light" data-action="goto-prev-expense-month">Ver mês anterior</button>
      </div>
      <div class="compare-kpi-grid">
        <div class="compare-kpi">
          <span class="compare-kpi-label">Gastos pessoais</span>
          <strong class="compare-kpi-val">${esc(money(fromCents(cmp.expensesCurrentCents)))}</strong>
          <div class="compare-kpi-foot">
            <span class="compare-kpi-prev">Antes: ${esc(money(fromCents(cmp.expensesPreviousCents)))}</span>
            ${renderDeltaChip(cmp.expensesDeltaCents, cmp.expensesDeltaPct, expTone)}
          </div>
        </div>
        <div class="compare-kpi">
          <span class="compare-kpi-label">Receitas</span>
          <strong class="compare-kpi-val">${cmp.incomeCurrentCents == null ? "—" : esc(money(fromCents(cmp.incomeCurrentCents)))}</strong>
          <div class="compare-kpi-foot">
            <span class="compare-kpi-prev">Antes: ${cmp.incomePreviousCents == null ? "—" : esc(money(fromCents(cmp.incomePreviousCents)))}</span>
            ${renderDeltaChip(cmp.incomeDeltaCents, cmp.incomeDeltaPct, incTone, "Sem base")}
          </div>
        </div>
        <div class="compare-kpi">
          <span class="compare-kpi-label">Resultado</span>
          <strong class="compare-kpi-val">${cmp.netCurrentCents == null ? "—" : esc(money(fromCents(cmp.netCurrentCents)))}</strong>
          <div class="compare-kpi-foot">
            <span class="compare-kpi-prev">Antes: ${cmp.netPreviousCents == null ? "—" : esc(money(fromCents(cmp.netPreviousCents)))}</span>
            ${renderDeltaChip(cmp.netDeltaCents, null, netTone, "Sem base")}
          </div>
        </div>
      </div>
      ${categorySection}
    </section>`;
  }

  function syncTransactionSelectAllState() {
    const headerCheck = $("#check-all-transactions");
    if (!headerCheck) return;
    const boxes = [...$$("[data-transaction-check]", $("#main-content"))];
    if (!boxes.length) {
      headerCheck.checked = false;
      headerCheck.indeterminate = false;
      return;
    }
    const checkedCount = boxes.filter((input) => input.checked).length;
    headerCheck.checked = checkedCount === boxes.length;
    headerCheck.indeterminate = checkedCount > 0 && checkedCount < boxes.length;
  }

  function openBulkDeleteModal() {
    const { filtered } = expenseFilterState(view.expenseMonth);
    const targets = filtered.filter((item) => view.selectedTransactions.includes(item.id));
    if (!targets.length) return showToast("Selecione ao menos um lançamento visível.", true);
    pendingBulkDeleteIds = targets.map((item) => item.id);
    const totalCents = targets.reduce((sum, item) => sum + toCents(item.amount || 0), 0);
    const recurringCount = targets.filter((item) => item.recurringId).length;
    const cardCount = targets.filter((item) => item.cardUsageAppliedAmount != null).length;
    const receivableCount = targets.filter((item) => transactionReceivableIds(item).length > 0).length;
    const hints = [];
    if (cardCount) hints.push(`${cardCount} compra(s) no cartão terão a fatura e o limite atualizados`);
    if (recurringCount) hints.push(`${recurringCount} cobrança(s) recorrente(s) ficarão puladas neste mês`);
    if (receivableCount) hints.push(`valores a receber pendentes vinculados serão removidos`);
    const hintHtml = hints.length ? `<p class="soft-note">${esc(hints.join("; "))}.</p>` : "";
    $("#modal-root").innerHTML = `<div class="modal-backdrop" data-modal-backdrop><section class="modal" role="alertdialog" aria-modal="true" aria-labelledby="bulk-delete-title"><div class="modal-head"><div><h2 id="bulk-delete-title">Excluir ${targets.length} ${targets.length === 1 ? "lançamento" : "lançamentos"}?</h2><p>Total selecionado: ${esc(money(fromCents(totalCents)))}</p></div><button type="button" class="modal-close" data-action="close-modal" aria-label="Fechar">${icon("close")}</button></div><div class="modal-form"><p>Essa ação remove permanentemente os itens selecionados do seu histórico.</p>${hintHtml}<div class="modal-actions"><button type="button" class="button button-light" data-action="close-modal">Cancelar</button><button type="button" class="button button-danger" data-action="confirm-bulk-delete">${icon("trash")} Confirmar exclusão</button></div></div></section></div>`;
  }

  function confirmBulkDelete() {
    const idSet = new Set(pendingBulkDeleteIds);
    pendingBulkDeleteIds = [];
    if (!idSet.size) { closeModal(); return; }
    const targets = data.transactions.filter((item) => idSet.has(item.id));
    if (!targets.length) { closeModal(); return; }
    const cardsToSync = new Set();
    const receivableIdsToRemove = new Set();
    let totalCents = 0;
    for (const item of targets) {
      totalCents += toCents(item.amount || 0);
      if (item.recurringId) {
        const recurring = data.recurringExpenses.find((entry) => entry.id === item.recurringId);
        if (recurring) recurring.skippedPeriods = [...new Set([...(recurring.skippedPeriods || []), item.recurringPeriod])];
      }
      if (item.cardUsageAppliedAmount != null) {
        unlinkCardPurchaseFromInvoice(item);
        if (item.cardUsageAppliedCardId) cardsToSync.add(item.cardUsageAppliedCardId);
      }
      for (const recId of transactionReceivableIds(item)) {
        if (recId) receivableIdsToRemove.add(recId);
      }
    }
    data.transactions = data.transactions.filter((item) => !idSet.has(item.id));
    for (const cardId of cardsToSync) {
      syncCardUsage(cardId);
    }
    if (receivableIdsToRemove.size) {
      data.receivables = data.receivables.filter((receipt) => !receivableIdsToRemove.has(receipt.id) || receipt.paid);
    }
    view.selectedTransactions = view.selectedTransactions.filter((id) => !idSet.has(id));
    view.bulkCategory = "";
    closeModal();
    persist(`${targets.length} lançamento(s) excluído(s)`, {
      action: "Excluídos",
      entity: "Lançamentos",
      name: `${targets.length} item(ns)`,
      detail: `Total: ${money(fromCents(totalCents))}`
    });
  }

  function refreshExpensesLive(activeId, selectionStart, selectionEnd) {
    const main = $("#main-content");
    if (!main) return;
    const scroll = main.scrollTop;
    main.innerHTML = renderExpenses();
    syncTransactionSelectAllState();
    const input = activeId ? $(`#${activeId}`) : null;
    if (input) {
      input.focus();
      try {
        if (selectionStart != null && selectionEnd != null) {
          input.setSelectionRange(selectionStart, selectionEnd);
        }
      } catch (error) { /* Ignore non-selectable inputs. */ }
    }
    main.scrollTop = scroll;
  }

  function renderTransactionsTable(items, options = {}) {
    const showPeriodHint = Boolean(options.showPeriodHint);
    if (!items.length) {
      return `<div class="empty-state"><span class="empty-art">${icon("receipt")}</span><h3>Nenhum lançamento neste filtro</h3><p>Os registros importados e os novos lançamentos aparecem aqui. Você pode ajustar filtros ou categorias diretamente na lista.</p><button class="button button-primary" data-action="add-transaction">${icon("plus")} Adicionar lançamento</button></div>`;
    }
    const orderMap = transactionOrderMap();
    const rowArray = [...items].sort((a, b) => compareTransactionsDesc(a, b, orderMap));
    const allSelected = rowArray.length > 0 && rowArray.every((item) => view.selectedTransactions.includes(item.id));
    const rows = rowArray.map((item) => {
      const ownership = ownershipLabel(item);
      const status = expenseStatusText(item.status);
      const personal = item.type === "income" ? item.amount : item.personalAmount;
      const imported = Boolean(item.baseline);
      const isMonthOnly = item.datePrecision === "month" || item.datePrecision === "cycle";
      const dateLabel = isMonthOnly ? monthText(transactionPeriod(item), true) : dateText(item.date);
      const periodSub = imported ? '<span class="sub-cell">data mensal</span>' : (showPeriodHint ? `<span class="sub-cell">${esc(shortMonthText(transactionPeriod(item), true))}</span>` : "");
      const linkedCard = item.cardId ? data.creditLimits.find((card) => card.id === item.cardId) : null;
      const accountLabel = linkedCard ? `${bankName(linkedCard.bankId, linkedCard.name)} · ${linkedCard.cardName}` : item.account || "Sem conta";
      return `<tr>
        <td class="check-cell"><label class="transaction-check" title="Selecionar ${esc(item.description)}"><input type="checkbox" data-transaction-check value="${esc(item.id)}" ${view.selectedTransactions.includes(item.id) ? "checked" : ""}><span></span></label></td>
        <td class="payment-date"><span class="date-day">${esc(dateLabel)}</span>${periodSub}</td>
        <td><strong>${esc(item.description)}</strong><span class="sub-cell">${esc(accountLabel)}${imported ? " · planilha" : " · app"}${item.invoiceDueDate ? ` · fatura vence ${esc(dateText(item.invoiceDueDate))}` : ""}</span></td>
        <td>${item.type === "income" ? `<span class="status-pill paid">${esc(incomeKindLabel(item.incomeKind))}</span>` : `<select class="inline-select" data-transaction-category data-id="${esc(item.id)}" aria-label="Categoria de ${esc(item.description)}">${categoryOptions(item.category || "uncategorized")}</select>`}</td>
        <td><span class="ownership-label">${esc(ownership)}</span>${normalizedAllocation(item) === "shared" && transactionDebtorLabel(item) ? `<span class="sub-cell" title="${esc(transactionSplitEntries(item).map((entry) => `${entry.person}: ${money(fromCents(entry.amountCents))}`).join(" · "))}">${esc(transactionDebtorLabel(item))}</span>` : ""}</td>
        <td class="amount-cell">${money(item.amount)}${item.type === "expense" && normalizedAllocation(item) === "unknown" ? '<span class="sub-cell">Parte não informada</span>' : item.type === "expense" && personal !== item.amount ? `<span class="sub-cell">Sua parte ${money(personal)}</span>` : ""}</td>
        <td>${imported ? statusPill(item.status === "forecast" ? "Previsto" : "Histórico", item.status === "forecast" ? "projected" : "neutral") : statusPill(status[0], status[1])}</td>
        <td><div class="table-actions">${imported && item.type === "expense" ? `<button class="card-link" data-action="edit-share" data-id="${esc(item.id)}">Minha parte</button>` : `<button class="small-action" data-action="edit-transaction" data-id="${esc(item.id)}" aria-label="Editar ${esc(item.description)}">${icon("edit")}</button><button class="small-action danger" data-action="delete-transaction" data-id="${esc(item.id)}" aria-label="Excluir ${esc(item.description)}">${icon("trash")}</button>`}</div></td>
      </tr>`;
    }).join("");
    return `<div class="table-wrap"><table><thead><tr><th class="check-cell"><label class="transaction-check" title="Selecionar todos os visíveis"><input type="checkbox" id="check-all-transactions" aria-label="Selecionar todos os lançamentos visíveis" ${allSelected ? "checked" : ""}><span></span></label></th><th>Data</th><th>Descrição</th><th>Categoria</th><th>Quem</th><th>Valor</th><th>Situação</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  function buildExpensesDetailCardHtml(period) {
    const monthAll = transactionsIn(period);
    const { filtered, hasActiveFilters, isInvalidDateRange, hasDateRange } = expenseFilterState(period);
    const unclassifiedCount = monthAll.filter((item) => item.type === "expense" && (item.category || "uncategorized") === "uncategorized").length;
    const selectedItems = filtered.filter((item) => view.selectedTransactions.includes(item.id));
    const selectedVisible = selectedItems.length;
    const selectedTotalCents = selectedItems.reduce((sum, item) => sum + toCents(item.amount || 0), 0);
    const filteredTotalCents = view.expenseGroup === "receitas"
      ? filtered.reduce((sum, item) => sum + toCents(item.amount || 0), 0)
      : filtered.filter((item) => item.type === "expense").reduce((sum, item) => sum + toCents(item.personalAmount ?? item.amount ?? 0), 0);
    const todayIso = localToday();
    const shiftIso = (iso, days) => {
      const dt = fromISO(iso) || new Date();
      dt.setDate(dt.getDate() + days);
      return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
    };
    const monthStartIso = `${period}-01`;
    const monthEndIso = addDateMonths(`${period}-01`, 0, 31);
    const quickDatePresets = [
      { id: "7d", label: "7 dias", from: shiftIso(todayIso, -6), to: todayIso },
      { id: "15d", label: "15 dias", from: shiftIso(todayIso, -14), to: todayIso },
      { id: "30d", label: "30 dias", from: shiftIso(todayIso, -29), to: todayIso },
      { id: "month", label: "Este mês", from: monthStartIso, to: monthEndIso }
    ];
    const formatShortDate = (iso) => validISODate(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "";
    const dateRangeSummary = hasDateRange
      ? (view.expenseDateFrom && view.expenseDateTo
        ? `${formatShortDate(view.expenseDateFrom)} até ${formatShortDate(view.expenseDateTo)}`
        : view.expenseDateFrom
          ? `a partir de ${formatShortDate(view.expenseDateFrom)}`
          : `até ${formatShortDate(view.expenseDateTo)}`)
      : "";
    const tableSubtitle = hasDateRange
      ? `${filtered.length} ${filtered.length === 1 ? "registro" : "registros"} · ${dateRangeSummary}`
      : view.expenseGlobalSearch
        ? `${filtered.length} ${filtered.length === 1 ? "registro" : "registros"} · todos os meses`
        : `${filtered.length} ${filtered.length === 1 ? "registro" : "registros"}${monthAll.length !== filtered.length ? ` · ${monthAll.length} no mês` : ""}`;
    const hasDraftOrActive = Boolean(hasDateRange || view.expenseDateFromDraft || view.expenseDateToDraft || view.expenseDateError);
    const dateErrorMessage = view.expenseDateError || (isInvalidDateRange ? "A data inicial é posterior à data final. Ajuste o período e clique em Aplicar." : "");
    const pendingClassifyCount = monthAll.filter((item) => item.type === "expense" && ((item.category || "uncategorized") === "uncategorized" || item.baseline || normalizedAllocation(item) === "unknown")).length;
    const singleSelectedExpense = selectedVisible === 1 && selectedItems[0]?.type === "expense" ? selectedItems[0] : null;
    const suggestedRuleKw = singleSelectedExpense
      ? (typeof cloudBridge.suggestRuleKeyword === "function" ? cloudBridge.suggestRuleKeyword(singleSelectedExpense.description || "") : (singleSelectedExpense.description || "").trim())
      : "";
    const quickDateBarHtml = `<div class="expense-date-quickbar" role="group" aria-label="Filtro rápido por período personalizado">
      <div class="expense-date-presets">
        ${quickDatePresets.map((preset) => {
          const isAct = view.expenseDateFrom === preset.from && view.expenseDateTo === preset.to;
          return `<button type="button" class="expense-date-chip ${isAct ? "is-active" : ""}" data-expense-date-preset="${esc(preset.id)}" data-date-from="${esc(preset.from)}" data-date-to="${esc(preset.to)}" aria-pressed="${isAct ? "true" : "false"}">${esc(preset.label)}</button>`;
        }).join("")}
        <button type="button" class="expense-date-chip is-unclassified ${view.expenseUnclassifiedOnly ? "is-active" : ""}" data-action="toggle-unclassified-filter" aria-pressed="${view.expenseUnclassifiedOnly ? "true" : "false"}">Sem categoria / estimadas${pendingClassifyCount ? `<span class="chip-count">${pendingClassifyCount}</span>` : ""}</button>
      </div>
      <div class="expense-date-inputs">
        <label class="expense-date-field"><span>De</span><input id="expense-date-from" type="date" min="1900-01-01" max="2100-12-31" value="${esc(view.expenseDateFromDraft || "")}" aria-label="Data inicial"></label>
        <span class="expense-range-sep" aria-hidden="true">–</span>
        <label class="expense-date-field"><span>Até</span><input id="expense-date-to" type="date" min="1900-01-01" max="2100-12-31" value="${esc(view.expenseDateToDraft || "")}" aria-label="Data final"></label>
        <button type="button" class="button button-light expense-date-apply" data-action="apply-expense-date-range">Aplicar</button>
        <button type="button" class="button button-quiet expense-date-clear ${hasDraftOrActive ? "" : "is-hidden"}" data-action="clear-expense-date-range" aria-label="Limpar período personalizado" ${hasDraftOrActive ? "" : "disabled aria-hidden=\"true\" tabindex=\"-1\""}>${icon("close")} Limpar período</button>
      </div>
      ${dateErrorMessage ? `<div class="expense-filter-warning expense-date-error" role="alert">${icon("warning")}<span>${esc(dateErrorMessage)}</span></div>` : ""}
    </div>`;
    const bulkToolbarHtml = selectedVisible
      ? `<div class="bulk-toolbar">
          <div class="bulk-toolbar-summary"><strong>${selectedVisible} selecionado(s)</strong><span class="bulk-total">Total: ${esc(money(fromCents(selectedTotalCents)))}</span></div>
          <div class="toolbar-group bulk-toolbar-controls">
            <div class="select-wrap"><select class="select-compact" id="bulk-category" aria-label="Categoria para os selecionados"><option value="" ${view.bulkCategory ? "" : "selected"}>Manter / escolher categoria</option>${expenseCategories().map((category) => `<option value="${esc(category.id)}" ${category.id === view.bulkCategory ? "selected" : ""}>${esc(categoryLabel(category.id))}</option>`).join("")}</select></div>
            <div class="select-wrap"><select class="select-compact" id="bulk-natureza" aria-label="Natureza para os selecionados"><option value="" ${view.bulkNatureza ? "" : "selected"}>Manter natureza</option><option value="Essencial" ${view.bulkNatureza === "Essencial" ? "selected" : ""}>Essencial</option><option value="Estilo de vida" ${view.bulkNatureza === "Estilo de vida" ? "selected" : ""}>Estilo de vida</option></select></div>
            <label class="bulk-inline-check"><input type="checkbox" id="bulk-personal-100" ${view.bulkPersonal100 ? "checked" : ""}><span>Minha parte 100%</span></label>
            ${suggestedRuleKw ? `<label class="bulk-inline-check" title="Cria regra automática usando “${esc(suggestedRuleKw)}”"><input type="checkbox" id="bulk-save-rule" data-keyword="${esc(suggestedRuleKw)}"><span>Criar regra</span></label>` : ""}
            <button class="button button-primary" data-action="apply-category">Aplicar</button>
            <button class="button button-danger" data-action="open-bulk-delete">${icon("trash")} Excluir</button>
            <button class="button button-quiet" data-action="clear-selection">Limpar</button>
          </div>
        </div>`
      : "";
    return collapsibleTableCard({
      key: "transactions",
      title: "Movimentações detalhadas",
      subtitle: tableSubtitle,
      metricLabel: view.expenseGroup === "receitas" ? "Receitas no filtro" : "Gastos no filtro",
      metricValue: money(fromCents(filteredTotalCents)),
      badge: unclassifiedCount && !view.expenseGlobalSearch && !hasDateRange ? `${unclassifiedCount} sem categoria` : "",
      headerAction: `<button class="button button-light" data-action="add-transaction">${icon("plus")} Adicionar</button>`,
      topContent: `${quickDateBarHtml}${bulkToolbarHtml}`,
      bodyHtml: renderTransactionsTable(filtered, { showPeriodHint: Boolean(view.expenseGlobalSearch || hasDateRange) }),
      forceOpen: hasActiveFilters || selectedVisible > 0
    });
  }

  function refreshExpensesDetailCard() {
    const existing = $('[data-table-card="transactions"]');
    if (!existing) { render(); return; }
    const period = view.expenseMonth;
    const prevTop = existing.getBoundingClientRect().top;
    const wasOpen = existing.classList.contains("is-open");
    if (wasOpen) view.openTables = { ...(view.openTables || {}), transactions: true };
    const template = document.createElement("template");
    template.innerHTML = buildExpensesDetailCardHtml(period).trim();
    const nextCard = template.content.firstElementChild;
    if (!nextCard) { render(); return; }
    existing.replaceWith(nextCard);
    syncTransactionSelectAllState();
    const hasDateRange = Boolean(view.expenseDateFrom || view.expenseDateTo);
    const monthLocked = Boolean(view.expenseGlobalSearch || hasDateRange);
    const monthNav = $(".expense-toolbar .month-navigation");
    if (monthNav) monthNav.classList.toggle("is-disabled", monthLocked);
    const monthSel = $("#expense-month");
    if (monthSel) monthSel.disabled = monthLocked;
    const expPeriods = periodsAvailable();
    const expPeriodIdx = expPeriods.indexOf(period);
    const prevArrow = $('.expense-toolbar [data-period-target="expense"][data-period-step="-1"]');
    const nextArrow = $('.expense-toolbar [data-period-target="expense"][data-period-step="1"]');
    if (prevArrow) prevArrow.disabled = monthLocked || expPeriodIdx <= 0;
    if (nextArrow) nextArrow.disabled = monthLocked || expPeriodIdx < 0 || expPeriodIdx >= expPeriods.length - 1;
    const globalBtn = $('.expense-toolbar [data-action="toggle-global-search"]');
    if (globalBtn) {
      globalBtn.classList.toggle("is-active", Boolean(view.expenseGlobalSearch));
      globalBtn.setAttribute("aria-pressed", view.expenseGlobalSearch ? "true" : "false");
    }
    const searchInput = $("#expense-search");
    if (searchInput) searchInput.placeholder = (view.expenseGlobalSearch || hasDateRange) ? "Buscar no período..." : "Buscar lançamento...";
    const newTop = nextCard.getBoundingClientRect().top;
    if (Math.abs(newTop - prevTop) > 1) {
      window.scrollBy({ top: newTop - prevTop, behavior: "instant" });
    }
  }

  function applyExpenseDateRange() {
    const fromInput = $("#expense-date-from");
    const toInput = $("#expense-date-to");
    const rawFrom = fromInput ? String(fromInput.value || "").trim() : String(view.expenseDateFromDraft || "").trim();
    const rawTo = toInput ? String(toInput.value || "").trim() : String(view.expenseDateToDraft || "").trim();
    view.expenseDateFromDraft = rawFrom;
    view.expenseDateToDraft = rawTo;
    const badDate = (v) => v && (!validISODate(v) || Number(v.slice(0, 4)) < 1900 || Number(v.slice(0, 4)) > 2100);
    if (badDate(rawFrom) || badDate(rawTo)) {
      view.expenseDateError = "Informe datas válidas (ano entre 1900 e 2100) antes de aplicar.";
      refreshExpensesDetailCard();
      return;
    }
    if (rawFrom && rawTo && rawFrom > rawTo) {
      view.expenseDateError = "A data inicial é posterior à data final. Ajuste o período e clique em Aplicar.";
      refreshExpensesDetailCard();
      return;
    }
    view.expenseDateError = "";
    view.expenseDateFrom = rawFrom;
    view.expenseDateTo = rawTo;
    if (rawFrom || rawTo) view.expenseGlobalSearch = false;
    view.selectedTransactions = [];
    refreshExpensesDetailCard();
  }

  function renderExpenses() {
    const period = view.expenseMonth;
    const summary = summaryFor(period);
    const monthAll = transactionsIn(period);
    const bankOptions = [...new Map(data.transactions.filter((item) => item.account).map((item) => [bankKey(item.account), item.account])).values()].sort((a, b) => a.localeCompare(b, "pt-BR"));
    const { filtered, hasActiveFilters, isInvalidRange, hasDateRange } = expenseFilterState(period);
    const net = summary.income == null ? null : fromCents(toCents(summary.income) - toCents(summary.expenses));
    const unclassifiedCount = monthAll.filter((item) => item.type === "expense" && (item.category || "uncategorized") === "uncategorized").length;
    const importedCount = monthAll.filter((item) => item.baseline).length;
    const banner = importedCount ? `<div class="imported-banner section-gap">${icon("info")}<span>Os ${importedCount} registros históricos importados ajudam na consulta e na classificação. Eles não são somados novamente ao total-base; somente lançamentos feitos no app alteram o resumo. ${unclassifiedCount ? `${unclassifiedCount} item(ns) ainda estão sem categoria.` : "Todos os itens deste mês têm categoria."}</span></div>` : "";
    const distinctMonths = view.expenseGlobalSearch ? new Set(filtered.map((item) => transactionPeriod(item))).size : 0;
    const globalBanner = view.expenseGlobalSearch
      ? `<div class="global-search-banner">${icon("search")}<span>Busca global ativa em <strong>todos os meses</strong>: ${filtered.length} ${filtered.length === 1 ? "lançamento encontrado" : "lançamentos encontrados"}${distinctMonths ? ` em ${distinctMonths} ${distinctMonths === 1 ? "mês" : "meses"}` : ""}.</span></div>`
      : "";
    const rangeWarning = isInvalidRange
      ? `<div class="expense-filter-warning" role="alert">${icon("warning")}<span>O valor mínimo é maior que o máximo. Ajuste a faixa para ver os lançamentos.</span></div>`
      : "";
    const monthLocked = Boolean(view.expenseGlobalSearch || hasDateRange);
    const expPeriods = periodsAvailable();
    const expPeriodIdx = expPeriods.indexOf(period);
    return `<section class="page-intro"><div><h2>Gastos, receitas e histórico</h2><p>Registre e consulte os movimentos financeiros do app.</p></div><div class="page-intro-actions">${unclassifiedCount ? `<button class="button button-light" data-action="select-uncategorized">Classificar sem categoria · ${unclassifiedCount}</button>` : ""}<button class="button button-light" data-action="add-category">${icon("plus")} Nova categoria</button><button class="button button-primary" data-action="add-transaction">${icon("plus")} Novo lançamento</button></div></section>
      <div class="expense-toolbar">
        <div class="expense-toolbar-row">
          <div class="toolbar-group">
            <div class="month-navigation ${monthLocked ? "is-disabled" : ""}">
              <button class="month-navigation-arrow" type="button" data-period-step="-1" data-period-target="expense" aria-label="Mês anterior" ${monthLocked || expPeriodIdx <= 0 ? "disabled" : ""}>${icon("chevron-left")}</button>
              <div class="select-wrap"><select class="select-compact" id="expense-month" aria-label="Filtrar mês" ${monthLocked ? "disabled" : ""}>${periodOptions(period, expPeriods)}</select></div>
              <button class="month-navigation-arrow" type="button" data-period-step="1" data-period-target="expense" aria-label="Próximo mês" ${monthLocked || expPeriodIdx < 0 || expPeriodIdx >= expPeriods.length - 1 ? "disabled" : ""}>${icon("chevron-right")}</button>
            </div>
            <button type="button" class="button button-light global-search-toggle ${view.expenseGlobalSearch ? "is-active" : ""}" data-action="toggle-global-search" aria-pressed="${view.expenseGlobalSearch ? "true" : "false"}">${icon("calendar")} Todos os meses</button>
            <div class="select-wrap"><select class="select-compact" id="expense-group" aria-label="Filtrar quem pagou"><option value="todos" ${view.expenseGroup === "todos" ? "selected" : ""}>Todos os responsáveis</option><option value="me" ${view.expenseGroup === "me" ? "selected" : ""}>Minha parte</option><option value="unknown" ${view.expenseGroup === "unknown" ? "selected" : ""}>A classificar</option><option value="shared" ${view.expenseGroup === "shared" ? "selected" : ""}>Divididos</option><option value="other" ${view.expenseGroup === "other" ? "selected" : ""}>Terceiros</option><option value="receitas" ${view.expenseGroup === "receitas" ? "selected" : ""}>Receitas</option></select></div>
            <div class="select-wrap"><select class="select-compact" id="expense-category" aria-label="Filtrar categoria"><option value="todas" ${view.expenseCategory === "todas" ? "selected" : ""}>Todas as categorias</option>${expenseCategories().map((category) => `<option value="${esc(category.id)}" ${view.expenseCategory === category.id ? "selected" : ""}>${esc(categoryLabel(category.id))}</option>`).join("")}</select></div>
            <div class="select-wrap"><select class="select-compact" id="expense-bank" aria-label="Filtrar banco ou conta"><option value="todos">Todos os bancos</option>${bankOptions.map((bank) => `<option value="${esc(bankKey(bank))}" ${view.expenseBank === bankKey(bank) ? "selected" : ""}>${esc(bank)}</option>`).join("")}</select></div>
          </div>
        </div>
        <div class="expense-toolbar-row expense-toolbar-secondary">
          <div class="search-box expense-search-box">${icon("search")}<input class="search-input" id="expense-search" value="${esc(view.expenseSearch)}" placeholder="${view.expenseGlobalSearch || hasDateRange ? "Buscar no período..." : "Buscar lançamento..."}" aria-label="Buscar lançamento"></div>
          <div class="expense-range-group" role="group" aria-label="Filtrar por faixa de valor">
            <label class="expense-range-field"><span>Mín.</span><input id="expense-min-amount" type="text" inputmode="decimal" data-numeric="decimal" value="${esc(view.expenseMinAmount)}" placeholder="0,00" aria-label="Valor mínimo"></label>
            <span class="expense-range-sep" aria-hidden="true">–</span>
            <label class="expense-range-field"><span>Máx.</span><input id="expense-max-amount" type="text" inputmode="decimal" data-numeric="decimal" value="${esc(view.expenseMaxAmount)}" placeholder="Sem limite" aria-label="Valor máximo"></label>
          </div>
          ${hasActiveFilters ? `<button type="button" class="button button-quiet expense-clear-filters" data-action="clear-expense-filters">${icon("close")} Limpar filtros</button>` : ""}
        </div>
      </div>
      ${rangeWarning}
      ${globalBanner}
      <div class="summary-strip metrics-four"><div class="summary-mini"><span>Gastos pessoais</span><strong>${money(summary.expenses)}</strong></div><div class="summary-mini"><span>Receitas</span><strong>${summary.income == null ? "—" : money(summary.income)}</strong></div><div class="summary-mini"><span>Resultado</span><strong>${net == null ? "—" : money(net)}</strong></div><div class="summary-mini"><span>Sem categoria</span><strong>${unclassifiedCount}</strong></div></div>
      ${banner}
      ${renderDailyCashflowMiniChart(period)}
      ${renderMonthlyCashflowChart(period)}
      <div class="grid analytics-grid section-gap">${renderCategoryAnalytics(period)}${renderLargestExpenses(period)}</div>
      <details class="card ov-more-details section-gap">
        <summary class="ov-more-summary">
          <div>
            <strong>Análises complementares do mês</strong>
            <span>Comparativo com mês anterior · Fixos vs. variáveis · Receitas · Bancos e formas de pagamento</span>
          </div>
          <span class="ov-more-chevron" aria-hidden="true">${icon("chevron-down")}</span>
        </summary>
        <div class="ov-more-body">
          ${renderMonthComparisonCard(period)}
          ${renderExpenseNatureAndIncomeCharts(period)}
          ${renderBankAndKindAnalytics(period)}
        </div>
      </details>
      ${buildExpensesDetailCardHtml(period)}`;
  }

  function renderPaymentTable(items) {
    if (!items.length) return `<div class="empty-state"><span class="empty-art">${icon("calendar")}</span><h3>Nenhum pagamento neste mês</h3><p>Cadastre uma conta ou fatura para acompanhar o vencimento e o status de pagamento.</p><button class="button button-primary" data-action="add-payment">${icon("plus")} Adicionar pagamento</button></div>`;
    const rows = items.map((item) => {
      const status = dueStatus(item);
      const raw = Number(item.amount || 0);
      const included = effectivePayment(item);
      if (item.virtual) {
        const isVirtualInvoice = Boolean(item.cardId);
        const pill = isVirtualInvoice && !item.projected ? statusPill("Em aberto", "") : statusPill("Previsto", "projected");
        const link = isVirtualInvoice
          ? `<button class="card-link" data-tab="invoices">Ver faturas</button>`
          : `<button class="card-link" data-tab="installments">Ver parcelas</button>`;
        return `<tr><td>${esc(item.monthOnly ? shortMonthText(periodOf(item.dueDate), true) : dateText(item.dueDate))}</td><td><strong>${esc(item.name)}</strong><span class="sub-cell">${esc(item.account)}</span></td><td class="amount-cell">${money(included)}</td><td>${pill}</td><td class="amount-cell">${link}</td></tr>`;
      }
      const paidFromNote = item.paid && item.paidFromLabel ? `<span class="sub-cell is-paid-from">Paga via ${esc(item.paidFromLabel)}${item.paidAt ? ` · ${esc(dateText(item.paidAt))}` : ""}</span>` : "";
      return `<tr>
        <td class="payment-date"><span class="date-day">${esc(fromISO(item.dueDate)?.toLocaleDateString("pt-BR", { day: "2-digit" }) || "—")}</span><span class="date-month">${esc(dateText(item.dueDate))}</span></td>
        <td><strong>${esc(item.name)}</strong><span class="sub-cell">${esc(item.account || "Sem conta")}</span>${item.autoCardInvoice ? '<span class="sub-cell">Gerada automaticamente pelas compras no cartão</span>' : ""}${paidFromNote}</td>
        <td class="amount-cell"><span class="split-amount"><strong>${money(included)}</strong>${item.projected ? `<small>Inclui parcelas previstas</small>` : raw !== included ? `<small>do original <em>${money(raw)}</em></small>` : ""}</span></td>
        <td>${statusPill(status[0], status[1])}</td>
        <td><div class="table-actions">${item.paid ? `<button class="button button-quiet" data-action="reopen-payment" data-id="${esc(item.id)}">${icon("undo")} Reabrir</button>` : `<button class="button button-quiet is-pay-cta" data-action="open-pay-payment" data-id="${esc(item.id)}">${icon("check")} Pagar</button>`}${item.autoCardInvoice ? "" : `<button class="small-action" data-action="edit-payment" data-id="${esc(item.id)}" aria-label="Editar ${esc(item.name)}">${icon("edit")}</button><button class="small-action danger" data-action="delete-payment" data-id="${esc(item.id)}" aria-label="Excluir ${esc(item.name)}">${icon("trash")}</button>`}</div></td>
      </tr>`;
    }).join("");
    return `<div class="table-wrap"><table><thead><tr><th>Vencimento</th><th>Conta / compromisso</th><th>Valor previsto</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  function cardInvoiceSummary(month, cardId) {
    const invoices = month.invoices.filter(item => item.cardId === cardId);
    const dates = invoices.filter(item => !item.monthOnly && item.dueDate).map(item => dateText(item.dueDate));
    return { invoices, total: sumMoney(invoices, effectivePayment), dueDates: [...new Set(dates)].join(", ") };
  }

  function openMiniInvoice(cardId) {
    const card = data.creditLimits.find(item => item.id === cardId);
    if (!card || !cardSupportsCredit(card)) return;
    const month = commitmentsFor(view.month);
    const { invoices, total, dueDates } = cardInvoiceSummary(month, cardId);
    const group = month.cardGroups.get(cardId);
    const lines = (group?.purchases || []).slice().sort((a,b) => a.date.localeCompare(b.date)).map(item => ({
      name: item.description, amount: item.amount,
      label: item.datePrecision === "month" || item.datePrecision === "cycle" ? "Compra importada" : dateText(item.date)
    }));
    if (!invoices.length || invoices.some(item => !item.paid)) {
      for (const plan of group?.plans || []) lines.push({ name: plan.name, amount: plan.monthlyAmount, label: "Parcela prevista" });
    }
    const adjustment = toCents(total) - toCents(sumMoney(lines, line => line.amount));
    if (adjustment) lines.push({ name: "Diferença para o total registrado", amount: fromCents(adjustment), label: "Conciliação da fatura" });
    $("#mini-invoice-subtitle").textContent = (card.cardName || card.name) + " · " + monthText(view.month, true);
    const openRealInvoice = invoices.find((inv) => !inv.paid && !inv.virtual && !inv.historical && data.payments.some((p) => p.id === inv.id));
    const payActionHtml = openRealInvoice
      ? `<div class="invoice-mini-actions"><button type="button" class="button button-primary" data-action="open-pay-payment" data-id="${esc(openRealInvoice.id)}">${icon("check")} Pagar fatura</button></div>`
      : "";
    $("#mini-invoice-body").innerHTML = `<dl class="invoice-facts"><div><dt>Vencimento</dt><dd>${esc(dueDates || "Sem data registrada")}</dd></div><div><dt>Limite disponível hoje</dt><dd>${money(card.available)}</dd></div><div><dt>Limite utilizado hoje</dt><dd>${money(card.used)}</dd></div></dl>
      <h3>Compras e parcelas</h3>${lines.length ? `<ul class="invoice-lines">${lines.map(line => `<li><div><strong>${esc(line.name)}</strong><small>${esc(line.label)}</small></div><span>${money(line.amount)}</span></li>`).join("")}</ul>` : '<p class="empty-inline">Nenhuma compra ou parcela registrada neste mês.</p>'}
      <div class="quick-total"><span>Total da fatura</span><strong>${money(total)}</strong></div>${payActionHtml}`;
    $("#mini-invoice").showModal();
  }

  function invoiceStatusLabel(item) {
    if (item.historicalPaidOverride) return "Paga";
    return item.projected ? "Com parcelas previstas" : item.historical ? "Histórica importada" : item.paid ? "Paga" : "Em aberto";
  }

  function renderInvoiceHistory() {
    const periods = invoiceHistoryPeriods();

    if (!periods.includes(view.invoiceHistoryMonth)) view.invoiceHistoryMonth = periods.find(month => month >= view.invoiceHistoryMonth) || periods.at(-1) || periodOf(localToday());
    const invoices = commitmentsFor(view.invoiceHistoryMonth).invoices;
    const totalCents = invoices.reduce((sum, item) => sum + toCents(effectivePayment(item)), 0);
    const openCents = invoices.filter((item) => !item.paid).reduce((sum, item) => sum + toCents(effectivePayment(item)), 0);
    const rows = invoices.map((item) => {
      const card = data.creditLimits.find((entry) => entry.id === item.cardId);
      const label = invoiceStatusLabel(item);
      const status = item.historicalPaidOverride ? "paid" : (item.projected || item.historical ? "neutral" : item.paid ? "paid" : "");
      const isRealPayment = Boolean(item.id && !item.virtual && data.payments.some((p) => p.id === item.id));
      const invRef = isRealPayment ? `payment:${item.id}` : `key:${item.invoiceKey || historicalInvoiceKey(item, view.invoiceHistoryMonth)}`;
      const isPaid = Boolean(item.paid && !item.historical) || Boolean(item.historicalPaidOverride);
      const actionBtn = isPaid
        ? `<button type="button" class="button button-quiet invoice-pay-btn is-reopen" data-action="reopen-invoice" data-id="${esc(invRef)}" data-choice-value="${esc(view.invoiceHistoryMonth)}">Reabrir</button>`
        : `<button type="button" class="button button-light invoice-pay-btn" data-action="mark-invoice-paid" data-id="${esc(invRef)}" data-choice-value="${esc(view.invoiceHistoryMonth)}">${icon("check")} Marcar paga</button>`;
      return `<tr><td>${esc(item.monthOnly ? shortMonthText(view.invoiceHistoryMonth, true) : dateText(item.dueDate))}</td><td><strong>${esc(card?.cardName || item.name)}</strong><span class="sub-cell">${esc(bankName(card?.bankId || item.bankId, item.account))}</span></td><td class="amount-cell">${money(fromCents(toCents(effectivePayment(item))))}</td><td>${statusPill(label, status)}</td><td class="invoice-action-cell">${actionBtn}</td></tr>`;
    }).join("");
    return `${invoices.length ? `<div class="toolbar">${monthNavigationMarkup(view.invoiceHistoryMonth, "invoice-history", "Mês do histórico de faturas", periods)}</div>` : ""}${invoices.length ? `<div class="summary-strip"><div class="summary-mini"><span>Faturas no período</span><strong>${invoices.length}</strong></div><div class="summary-mini"><span>Total registrado ou projetado</span><strong>${money(fromCents(totalCents))}</strong></div><div class="summary-mini"><span>Em aberto</span><strong>${money(fromCents(openCents))}</strong></div></div>${collapsibleTableCard({
      key: "invoices",
      title: "Histórico de faturas",
      subtitle: `${monthText(view.invoiceHistoryMonth, true)} · marque faturas antigas ou abertas como pagas em 1 clique.`,
      compactSubtitle: `${invoices.length} ${invoices.length === 1 ? "fatura" : "faturas"} em ${shortMonthText(view.invoiceHistoryMonth, true)}`,
      metricLabel: "Total",
      metricValue: money(fromCents(totalCents)),
      sectionClass: "",
      bodyHtml: `<div class="table-wrap"><table><thead><tr><th>Vencimento</th><th>Cartão</th><th>Valor da fatura</th><th>Status</th><th>Ação</th></tr></thead><tbody>${rows}</tbody></table></div>`
    })}` : `<section class="card empty-state invoice-empty"><span class="empty-art">${icon("calendar")}</span><h3>Nenhum registro de fatura encontrado para este período</h3><p>As faturas serão acumuladas automaticamente a partir das compras registradas em cada cartão.</p></section>`}`;
  }

  function invoiceHistoryPeriods() {
    return periodsAvailable().filter(period => commitmentsFor(period).invoices.length > 0);
  }

  function renderReceivablesCharts(totals) {
    const paidCents = Math.max(0, toCents(totals.all) - toCents(totals.open));
    const openCents = Math.max(0, toCents(totals.open));
    const statusSegs = [
      { key: "paid", label: "Já recebido", valueCents: paidCents, color: "#2c8a7a" },
      { key: "open", label: "Em aberto", valueCents: openCents, color: "#d2a25c" }
    ];
    const byPerson = new Map();
    for (const item of totals.openItems || []) {
      const person = String(item.person || "Sem nome").trim() || "Sem nome";
      byPerson.set(person, (byPerson.get(person) || 0) + toCents(item.amount || 0));
    }
    const debtors = [...byPerson.entries()]
      .map(([label, valueCents]) => ({ label, valueCents }))
      .sort((a, b) => b.valueCents - a.valueCents)
      .slice(0, 6);
    const maxDebtor = Math.max(1, ...debtors.map((d) => d.valueCents));
    return `<div class="grid analytics-grid section-gap">
      <section class="card">
        <div class="card-header"><div><h3 class="card-title">Status dos reembolsos</h3><p class="card-subtitle">Comparação entre valores já recebidos e pendentes.</p></div></div>
        ${paidCents > 0 || openCents > 0 ? stackedRatioBarMarkup(statusSegs, "Status dos valores a receber") : `<div class="empty-inline">Sem valores registrados.</div>`}
      </section>
      <section class="card">
        <div class="card-header"><div><h3 class="card-title">Maiores valores em aberto</h3><p class="card-subtitle">Agrupado por pessoa pendente.</p></div></div>
        ${debtors.length ? debtors.map((d) => `<div class="analytics-row"><div><strong>${esc(d.label)}</strong><span><b>${formatPct(openCents > 0 ? (d.valueCents / openCents) * 100 : 0)}</b> · ${money(fromCents(d.valueCents))}</span></div><div class="progress-track"><div class="progress-fill warm" style="width:${(d.valueCents / maxDebtor) * 100}%"></div></div></div>`).join("") : `<div class="empty-inline">Todos os reembolsos estão quitados.</div>`}
      </section>
    </div>`;
  }

  function renderReceivables() {
    const totals = receiveTotals();
    if (!data.receivables.length) return `<div class="empty-state"><span class="empty-art">${icon("coins")}</span><h3>Nenhum valor a receber</h3><p>Adicione um reembolso ou uma despesa dividida para acompanhar o que falta voltar para você.</p><button class="button button-primary" data-action="add-receivable">${icon("plus")} Adicionar valor</button></div>`;
    const filters = [{ id: "pending", label: "Pendentes" }, { id: "paid", label: "Pagos" }, { id: "all", label: "Todos" }];
    const filteredReceivables = data.receivables.filter((item) => view.receivableFilter === "all"
      || (view.receivableFilter === "paid" ? item.paid : !item.paid));
    const rows = [...filteredReceivables].sort((a, b) => Number(a.paid) - Number(b.paid) || a.person.localeCompare(b.person, "pt-BR")).map((item) => `<tr>
      <td><strong>${esc(item.person)}</strong></td><td>${esc(item.description || "Reembolso")}</td>
      <td class="amount-cell">${money(item.amount)}</td><td>${item.dueDate ? esc(dateText(item.dueDate)) : "<span class='sub-cell'>Sem vencimento</span>"}</td>
      <td>${item.paid ? statusPill("Pago", "paid") : statusPill("Em aberto", "")}</td>
      <td><div class="table-actions"><button class="button button-quiet" data-action="toggle-receivable" data-id="${esc(item.id)}">${item.paid ? icon("undo") : icon("check")} ${item.paid ? "Reabrir" : "Recebido"}</button><button class="small-action" data-action="edit-receivable" data-id="${esc(item.id)}" aria-label="Editar valor a receber">${icon("edit")}</button><button class="small-action danger" data-action="delete-receivable" data-id="${esc(item.id)}" aria-label="Excluir valor a receber">${icon("trash")}</button></div></td>
    </tr>`).join("");
    return `<div class="summary-strip"><div class="summary-mini"><span>Em aberto</span><strong>${money(totals.open)}</strong></div><div class="summary-mini"><span>Total registrado</span><strong>${money(totals.all)}</strong></div><div class="summary-mini"><span>Registros pendentes</span><strong>${totals.openItems.length}</strong></div></div>
      ${renderReceivablesCharts(totals)}
      ${collapsibleTableCard({
        key: "receivables",
        title: "Reembolsos e despesas divididas",
        subtitle: "Valores já recebidos ficam no histórico e saem do total em aberto.",
        compactSubtitle: `${filteredReceivables.length} ${filteredReceivables.length === 1 ? "registro" : "registros"}`,
        metricLabel: "Em aberto",
        metricValue: money(totals.open),
        headerAction: `<button class="button button-light" data-action="add-receivable">${icon("plus")} Adicionar</button>`,
        topContent: `<div class="tabs receivable-filters" role="tablist" aria-label="Filtrar valores a receber">${filters.map((filter) => `<button class="tab-button ${view.receivableFilter === filter.id ? "active" : ""}" type="button" data-receivable-filter="${filter.id}">${filter.label}</button>`).join("")}</div>`,
        bodyHtml: rows ? `<div class="table-wrap"><table><thead><tr><th>Pessoa</th><th>Descrição</th><th>Valor</th><th>Prazo</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty-inline">Nenhum valor ${view.receivableFilter === "paid" ? "pago" : "pendente"} neste filtro.</div>`
      })}
      <div class="note-inline section-gap">${icon("info")}<span>O total registrado é ${money(totals.all)}. Desse valor, ${money(totals.open)} ainda está pendente.</span></div>`;
  }

  function renderInstallments() {
    const active = data.installments.filter((item) => item.remainingCount > 0);
    const period = view.planMonth;
    const monthly = installmentMonthlyTotal(period);
    const rows = data.installments.length ? data.installments.map((item) => {
      const closed = !item.remainingCount;
      return `<tr>
        <td data-label="Compra"><strong>${esc(item.name)}</strong><span class="sub-cell">${esc(item.account || "Sem cartão")}</span></td>
        <td data-label="Restantes" class="amount-cell">${item.remainingCount || 0} ${item.remainingCount === 1 ? "parcela" : "parcelas"}</td>
        <td data-label="Parcela" class="amount-cell">${money(item.monthlyAmount || 0)}</td>
        <td data-label="Saldo restante" class="amount-cell">${money(item.remainingAmount || 0)}</td>
        <td data-label="Responsável">${esc(item.owner || "Eu")}${item.owner && item.owner !== "Eu" ? `<span class="sub-cell">terceiro</span>` : ""}</td>
        <td data-label="Período">${closed ? statusPill("Encerrado", "neutral") : `${esc(monthText(item.firstDueMonth, true))} — ${esc(monthText(item.endMonth, true))}`}</td>
        <td data-label="Ações"><div class="table-actions">${closed ? "" : `<button class="button button-quiet" data-action="pay-installment" data-id="${esc(item.id)}">${icon("check")} Marcar paga</button>`}<button class="small-action" data-action="edit-installment" data-id="${esc(item.id)}" aria-label="Editar parcela">${icon("edit")}</button><button class="small-action danger" data-action="delete-installment" data-id="${esc(item.id)}" aria-label="Excluir parcela">${icon("trash")}</button></div></td>
      </tr>`;
    }).join("") : "";
    const periods = [...new Set([...periodsAvailable(), period])].sort();
    const monthlyValues = periods.filter(month => month >= period).map((item) => ({ period: item, total: installmentMonthlyTotal(item) }));
    const maximum = Math.max(1, ...monthlyValues.map((item) => item.total));
    const projection = monthlyValues.filter((item) => item.total > 0).map((item) => `<div class="month-plan"><span class="month-plan-label">${esc(shortMonthText(item.period, true))}</span><div class="month-plan-track"><div class="month-plan-fill" style="width:${(item.total / maximum) * 100}%"></div></div><span class="month-plan-value">${money(item.total)}</span></div>`).join("") || `<div class="empty-inline">Nenhuma parcela prevista neste intervalo.</div>`;
    const byCard = new Map();
    const cardPalette = ["#8e7cc3", "#2c8a7a", "#5d8fc4", "#d2a25c", "#e5a184", "#69a891"];
    for (const item of active) {
      const card = item.cardId ? data.creditLimits.find((c) => c.id === item.cardId) : null;
      const label = card ? (card.cardName || bankName(card.bankId, card.name)) : (item.account || "Sem cartão vinculado");
      const cur = byCard.get(label) || { label, valueCents: 0, count: 0, color: cardPalette[byCard.size % cardPalette.length] };
      cur.valueCents += toCents(item.remainingAmount || 0);
      cur.count += 1;
      byCard.set(label, cur);
    }
    const cardShares = chartShares([...byCard.values()]);
    const maxCardCents = Math.max(1, ...cardShares.items.map((c) => c.valueCents));
    const cardBreakdown = cardShares.items.length
      ? cardShares.items.map((c) => `<div class="analytics-row"><div><span class="cat-row-title"><i style="background:${esc(c.color)}" aria-hidden="true"></i><strong>${esc(c.label)}</strong></span><span>${c.count} · <b>${formatPct(c.percent)}</b> · ${money(fromCents(c.valueCents))}</span></div><div class="progress-track"><div class="progress-fill" style="width:${(c.valueCents / maxCardCents) * 100}%;background:${esc(c.color)}"></div></div></div>`).join("")
      : `<div class="empty-inline">Nenhum saldo futuro ativo por cartão.</div>`;
    return `<div class="installment-hero"><div class="installment-total"><span class="mini-label">Parcelas restantes listadas</span><strong>${money(installmentTotal())}</strong><small>${active.length} parcelamentos em andamento · ${money(installmentPersonalTotal())} associados a você</small></div><div class="monthly-commitment"><span class="mini-label">Compromisso em ${esc(monthText(period, true))}</span><strong>${money(monthly)}</strong><div class="select-wrap"><select class="select-compact" id="plan-month" aria-label="Mês de projeção">${periods.map((item) => `<option value="${item}" ${item === period ? "selected" : ""}>${esc(monthText(item, true))}</option>`).join("")}</select></div></div></div>
      <div class="grid dashboard-grid"><section class="card"><div class="card-header"><div><h3 class="card-title">Parcelas por mês</h3><p class="card-subtitle">Projeção a partir de ${esc(monthText(period, true))}.</p></div></div>${projection}</section><section class="card"><div class="card-header"><div><h3 class="card-title">Saldo futuro por cartão</h3><p class="card-subtitle">Concentração das parcelas em aberto por cartão.</p></div></div>${cardBreakdown}<div class="callout section-gap"><strong>Não some esse valor às faturas previstas.</strong><br>As parcelas já fazem parte dos valores de cartão.</div></section></div>
      ${collapsibleTableCard({
        key: "installments",
        title: "Parcelamentos",
        subtitle: `${active.length} em andamento${data.installments.length > active.length ? ` · ${data.installments.length - active.length} encerrado(s)` : ""}`,
        metricLabel: "Saldo futuro",
        metricValue: money(installmentTotal()),
        headerAction: `<button class="button button-light" data-action="add-installment">${icon("plus")} Adicionar parcela</button>`,
        sectionClass: "installment-list section-gap",
        bodyHtml: rows ? `<div class="table-wrap"><table><thead><tr><th>Compra</th><th>Restantes</th><th>Por mês</th><th>Valor futuro</th><th>Responsável</th><th>Período</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty-inline" style="padding:24px">Nenhum parcelamento cadastrado.</div>`
      })}`;
  }

  function renderCommitments() {
    const tab = view.commitmentTab;
    const tabAction = (key, label, iconKey) => `<button class="tab-button ${tab === key ? "active" : ""}" data-tab="${key}">${icon(iconKey)}<span>${label}</span></button>`;
    let body = "";
    let action = "";
    if (tab === "payments") {
      const allPeriods = periodsAvailable().filter(month => paymentsFor(month).length);
      if (!allPeriods.includes(view.commitmentMonth) && allPeriods.length) view.commitmentMonth = allPeriods[0];
      const paymentPeriods = allPeriods.length ? allPeriods : [addMonths(periodOf(localToday()), 1)];
      const ambiguousManualInvoices = data.payments.filter((payment) => !payment.cardId && !payment.autoCardInvoice
        && periodOf(payment.dueDate) === view.commitmentMonth
        && data.creditLimits.some((card) => data.creditLimits.filter((other) => other.bankId === card.bankId).length > 1
          && bankKey(payment.account) === bankKey(bankName(card.bankId, card.name))
          && data.payments.some((invoice) => invoice.autoCardInvoice && invoice.cardId === card.id
            && periodOf(invoice.dueDate) === periodOf(payment.dueDate))
          && (/fatura/i.test(payment.name || "") || bankKey(payment.name) === bankKey(bankName(card.bankId, card.name)))));
      const totals = paymentTotals(view.commitmentMonth);
      const payments = paymentsFor(view.commitmentMonth);
      const todayIso = localToday();
      let paidCents = 0;
      let overdueCents = 0;
      let openCents = 0;
      for (const item of payments) {
        const val = Math.max(0, toCents(effectivePayment(item)));
        if (item.paid) paidCents += val;
        else if (!item.virtual && item.dueDate && item.dueDate < todayIso) overdueCents += val;
        else openCents += val;
      }
      const statusSegs = [
        { key: "paid", label: "Pago", valueCents: paidCents, color: "#2c8a7a" },
        { key: "open", label: "Em aberto", valueCents: openCents, color: "#5d8fc4" },
        { key: "overdue", label: "Vencido", valueCents: overdueCents, color: "#c85e54" }
      ];
      const statusChart = (paidCents + openCents + overdueCents) > 0
        ? `<section class="card section-gap"><div class="card-header"><div><h3 class="card-title">Status dos pagamentos do mês</h3><p class="card-subtitle">Proporção quitada, a vencer e em atraso em ${esc(monthText(view.commitmentMonth, true))}.</p></div></div>${stackedRatioBarMarkup(statusSegs, "Status dos pagamentos do mês")}</section>`
        : "";
      action = `<button class="button button-primary" data-action="add-payment">${icon("plus")} Novo pagamento</button>`;
      body = `<div class="toolbar"><div class="toolbar-group"><div class="select-wrap"><select class="select-compact" id="commitment-month" aria-label="Mês de vencimento">${paymentPeriods.map((period) => `<option value="${period}" ${period === view.commitmentMonth ? "selected" : ""}>${esc(monthText(period, true))}</option>`).join("")}</select></div></div></div>
        ${renderDueAlertBanner({ compact: false })}
        <div class="summary-strip"><div class="summary-mini"><span>Previsão líquida do mês</span><strong>${money(totals.planned)}</strong></div><div class="summary-mini"><span>Em aberto</span><strong>${money(totals.open)}</strong></div><div class="summary-mini"><span>Já pagos</span><strong>${money(totals.paid)}</strong></div></div>
        ${statusChart}
        ${ambiguousManualInvoices.length ? `<div class="note-inline section-gap warning">${icon("info")}<span>${ambiguousManualInvoices.length} fatura(s) manual(is) sem cartão coincide(m) com faturas automáticas em um banco com vários cartões. Confira se os registros representam a mesma fatura para não contar o valor duas vezes.</span></div>` : ""}
        ${collapsibleTableCard({
          key: "payments",
          title: "Contas e faturas",
          subtitle: "Ordenadas pela data de vencimento.",
          compactSubtitle: `${payments.length} ${payments.length === 1 ? "item" : "itens"} em ${shortMonthText(view.commitmentMonth, true)}`,
          metricLabel: "Em aberto",
          metricValue: money(totals.open),
          sectionClass: "payment-list section-gap",
          bodyHtml: renderPaymentTable(payments)
        })}`;
    } else if (tab === "calendar") {
      action = `<button class="button button-primary" data-action="add-payment">${icon("plus")} Novo pagamento</button>`;
      body = renderCalendarTab();
    } else if (tab === "invoices") {
      action = "";
      body = renderInvoiceHistory();
    } else if (tab === "recurring") {
      action = `<button class="button button-primary" data-action="add-recurring">${icon("plus")} Nova recorrência</button>`;
      body = renderRecurringExpenses();
    } else if (tab === "receivables") {
      action = `<button class="button button-primary" data-action="add-receivable">${icon("plus")} Novo valor</button>`;
      body = renderReceivables();
    } else {
      action = `<button class="button button-primary" data-action="add-installment">${icon("plus")} Nova parcela</button>`;
      body = renderInstallments();
    }
    return `<section class="page-intro"><div><h2>Compromissos</h2><p>Pagamentos, reembolsos e parcelas futuras em áreas separadas.</p></div><div class="page-intro-actions">${action}</div></section>
      <div class="commitment-head"><div class="tabs" role="tablist" aria-label="Tipo de compromisso">${tabAction("payments", "Pagamentos", "event-note")}${tabAction("calendar", "Calendário", "calendar")}${tabAction("invoices", "Faturas", "receipt")}${tabAction("recurring", "Recorrências", "recurring")}${tabAction("receivables", "A receber", "payments")}${tabAction("installments", "Parcelas", "calendar")}</div></div>
      ${body}`;
  }

  function dueAlertsForNow(windowDays = 7) {
    const todayIso = localToday();
    if (cloudBridge.computeDueAlerts) {
      return cloudBridge.computeDueAlerts({
        payments: data.payments,
        receivables: data.receivables,
        todayIso,
        windowDays
      });
    }
    return { overdue: [], dueSoon: [], receivablesDueSoon: [], overdueCount: 0, dueSoonCount: 0, receivablesDueSoonCount: 0, overdueTotalCents: 0, dueSoonTotalCents: 0, totalAlertCents: 0, receivablesDueSoonCents: 0, hasAlerts: false };
  }

  function renderDueAlertBanner({ compact = false } = {}) {
    const alerts = dueAlertsForNow(7);
    if (!alerts.hasAlerts && !alerts.receivablesDueSoonCount) return "";
    if (!alerts.hasAlerts) {
      return `<div class="due-alert-banner is-receivable section-gap" role="status" aria-live="polite">
        <div class="due-alert-head">
          <div class="due-alert-copy">${icon("coins")}<div><strong>${alerts.receivablesDueSoonCount} reembolso(s) previsto(s) nos próximos 7 dias</strong><span>Total esperado de ${money(fromCents(alerts.receivablesDueSoonCents))}.</span></div></div>
          <div class="due-alert-actions"><button type="button" class="button button-light" data-page="commitments" data-tab="receivables">Ver a receber</button></div>
        </div>
      </div>`;
    }
    const isOverdue = alerts.overdueCount > 0;
    const toneClass = isOverdue ? "is-overdue" : "is-soon";
    const parts = [];
    if (alerts.overdueCount) parts.push(`${alerts.overdueCount} vencida${alerts.overdueCount === 1 ? "" : "s"}`);
    if (alerts.dueSoonCount) parts.push(`${alerts.dueSoonCount} nos próximos 7 dias`);
    const combined = [...alerts.overdue, ...alerts.dueSoon].slice(0, 3);
    const chips = combined.map((item) => {
      const chipTone = item.isOverdue ? "is-overdue" : item.daysDiff === 0 ? "is-today" : "is-soon";
      return `<button type="button" class="due-alert-chip ${chipTone}" data-action="open-pay-payment" data-id="${esc(item.id)}" title="Pagar ${esc(item.name)}">
        <span class="due-chip-main"><strong>${esc(item.name)}</strong><small>${esc(item.relativeLabel)} · ${esc(dateText(item.dueDate))}</small></span>
        <span class="due-chip-val">${money(fromCents(item.amountCents))}</span>
      </button>`;
    }).join("");
    const extraCount = alerts.overdueCount + alerts.dueSoonCount - combined.length;
    const recvNote = alerts.receivablesDueSoonCount
      ? ` · +${alerts.receivablesDueSoonCount} a receber (${money(fromCents(alerts.receivablesDueSoonCents))})`
      : "";
    return `<section class="due-alert-banner ${toneClass} section-gap" role="status" aria-live="polite">
      <div class="due-alert-head">
        <div class="due-alert-copy">
          ${icon(isOverdue ? "warning" : "event-note")}
          <div>
            <strong>${esc(parts.join(" · "))} · ${money(fromCents(alerts.totalAlertCents))}</strong>
            <span>${isOverdue ? "Priorize as contas em atraso para evitar juros." : "Toque em uma conta para registrar o pagamento."}${esc(recvNote)}</span>
          </div>
        </div>
        <div class="due-alert-actions">
          <button type="button" class="button button-light" data-action="go-calendar">${icon("calendar")} Calendário</button>
          ${compact ? `<button type="button" class="button button-light" data-page="commitments" data-tab="payments">Ver todas</button>` : ""}
        </div>
      </div>
      <div class="due-alert-chips">${chips}${extraCount > 0 ? `<button type="button" class="due-alert-more" data-page="commitments" data-tab="payments">+${extraCount} mais</button>` : ""}</div>
    </section>`;
  }

  function calendarPeriodsAvailable() {
    const todayPeriod = periodOf(localToday());
    const set = new Set([
      ...periodsAvailable(),
      addMonths(todayPeriod, -2),
      addMonths(todayPeriod, -1),
      todayPeriod,
      addMonths(todayPeriod, 1),
      addMonths(todayPeriod, 2),
      addMonths(todayPeriod, 3),
      view.calendarMonth
    ]);
    return [...set].filter((p) => /^\d{4}-(0[1-9]|1[0-2])$/.test(p)).sort();
  }

  function moneyCompact(value) {
    const abs = Math.abs(Number(value || 0));
    const sign = Number(value || 0) < 0 ? "−" : "";
    if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(abs >= 10000 ? 0 : 1).replace(".", ",")}k`;
    return `${sign}${Math.round(abs)}`;
  }

  function renderCalendarTab() {
    const todayIso = localToday();
    const periods = calendarPeriodsAvailable();
    if (!periods.includes(view.calendarMonth)) view.calendarMonth = periodOf(todayIso);
    const period = view.calendarMonth;
    const incomes = data.transactions.filter((item) => item.type === "income" && periodOf(item.date) === period);
    const cal = cloudBridge.computeMonthlyCalendar
      ? cloudBridge.computeMonthlyCalendar({
          period,
          todayIso,
          payments: data.payments,
          recurringExpenses: data.recurringExpenses,
          incomes,
          receivables: data.receivables
        })
      : { period, daysInMonth: 30, weeks: [], cells: [], totalPaymentsCents: 0, openPaymentsCents: 0, paidPaymentsCents: 0, overduePaymentsCents: 0, totalRecurringCents: 0, totalIncomeCents: 0, totalReceivableCents: 0, netRealCents: 0, eventDaysCount: 0 };

    if (!view.calendarSelectedDay || periodOf(view.calendarSelectedDay) !== period) {
      const todayCell = cal.cells.find((cell) => cell.isToday);
      const firstEventCell = cal.cells.find((cell) => cell.inMonth && cell.events.length > 0);
      view.calendarSelectedDay = todayCell?.date || firstEventCell?.date || `${period}-01`;
    }
    const selectedCell = cal.cells.find((cell) => cell.inMonth && cell.date === view.calendarSelectedDay) || cal.cells.find((cell) => cell.inMonth) || null;
    const weekdays = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

    const cellsHtml = cal.cells.map((cell) => {
      const isSelected = selectedCell && cell.date === selectedCell.date;
      const dots = [];
      if (cell.hasOverdue) dots.push('<i class="cal-dot is-overdue" title="Vencida"></i>');
      if (cell.hasOpenPayment) dots.push('<i class="cal-dot is-open" title="A pagar"></i>');
      if (cell.hasPaidPayment) dots.push('<i class="cal-dot is-paid" title="Pago"></i>');
      if (cell.hasRecurring) dots.push('<i class="cal-dot is-recurring" title="Recorrência projetada"></i>');
      if (cell.hasIncome) dots.push('<i class="cal-dot is-income" title="Receita"></i>');
      if (cell.hasReceivable) dots.push('<i class="cal-dot is-receivable" title="A receber"></i>');
      const totalOutCents = cell.paymentCents + cell.recurringCents;
      const amountHint = cell.incomeCents > 0 && totalOutCents === 0
        ? `<span class="cal-amt is-income">+${moneyCompact(fromCents(cell.incomeCents))}</span>`
        : totalOutCents > 0
          ? `<span class="cal-amt ${cell.hasOverdue ? "is-overdue" : "is-expense"}">${moneyCompact(fromCents(totalOutCents))}</span>`
          : cell.receivableCents > 0
            ? `<span class="cal-amt is-receivable">+${moneyCompact(fromCents(cell.receivableCents))}</span>`
            : "";
      const classes = [
        "cal-cell",
        cell.inMonth ? "in-month" : "is-outside",
        cell.isToday ? "is-today" : "",
        isSelected ? "is-selected" : "",
        cell.events.length ? "has-events" : ""
      ].filter(Boolean).join(" ");
      if (!cell.inMonth) {
        return `<div class="${classes}" aria-hidden="true"><span class="cal-day">${cell.day}</span></div>`;
      }
      const ariaEvents = cell.events.length ? `${cell.events.length} evento(s)` : "sem eventos";
      return `<button type="button" class="${classes}" data-calendar-day="${cell.date}" aria-label="${esc(dateText(cell.date))}, ${ariaEvents}" aria-pressed="${isSelected ? "true" : "false"}">
        <span class="cal-day">${cell.day}</span>
        ${amountHint}
        ${dots.length ? `<span class="cal-dots" aria-hidden="true">${dots.join("")}</span>` : ""}
      </button>`;
    }).join("");

    const detailItems = selectedCell?.events.length
      ? selectedCell.events.map((ev) => {
          let badge = "";
          let cta = "";
          let tone = "is-open";
          if (ev.kind === "payment") {
            if (ev.status === "paid") {
              badge = statusPill("Pago", "paid");
              tone = "is-paid";
              cta = `<button type="button" class="button button-quiet" data-action="reopen-payment" data-id="${esc(ev.id)}">${icon("undo")} Reabrir</button>`;
            } else {
              badge = statusPill(ev.status === "overdue" ? "Vencido" : "A pagar", "");
              tone = ev.status === "overdue" ? "is-overdue" : "is-open";
              cta = `<button type="button" class="button button-quiet is-pay-cta" data-action="open-pay-payment" data-id="${esc(ev.id)}">${icon("check")} Pagar</button>`;
            }
          } else if (ev.kind === "recurring") {
            badge = statusPill("Recorrência", "projected");
            tone = "is-recurring";
            cta = `<button type="button" class="card-link" data-page="commitments" data-tab="recurring">Ver</button>`;
          } else if (ev.kind === "income") {
            badge = statusPill("Receita", "paid");
            tone = "is-income";
          } else {
            badge = ev.status === "paid" ? statusPill("Recebido", "paid") : statusPill("A receber", "projected");
            tone = "is-receivable";
            cta = ev.status === "paid"
              ? ""
              : `<button type="button" class="button button-quiet" data-action="toggle-receivable" data-id="${esc(ev.id)}">${icon("check")} Recebido</button>`;
          }
          const prefix = ev.kind === "income" || ev.kind === "receivable" ? "+" : "−";
          return `<li class="cal-event-row ${tone}">
            <div class="cal-event-info">
              <div class="cal-event-title"><strong>${esc(ev.title)}</strong>${badge}</div>
              <small>${esc(ev.subtitle)}</small>
            </div>
            <div class="cal-event-right">
              <span class="cal-event-amount ${ev.kind === "income" || ev.kind === "receivable" ? "is-income" : ""}">${prefix}${money(fromCents(ev.amountCents))}</span>
              ${cta}
            </div>
          </li>`;
        }).join("")
      : `<div class="empty-inline cal-empty-day">Nenhum vencimento ou receita nesta data.</div>`;

    return `<div class="toolbar"><div class="toolbar-group">${monthNavigationMarkup(period, "calendar", "Mês do calendário", periods)}</div></div>
      <div class="summary-strip metrics-four">
        <div class="summary-mini"><span>A pagar no mês</span><strong>${money(fromCents(cal.openPaymentsCents))}</strong></div>
        <div class="summary-mini"><span>Já pagos</span><strong>${money(fromCents(cal.paidPaymentsCents))}</strong></div>
        <div class="summary-mini"><span>Receitas registradas</span><strong>${money(fromCents(cal.totalIncomeCents))}</strong></div>
        <div class="summary-mini"><span>Recorrências proj.</span><strong>${money(fromCents(cal.totalRecurringCents))}</strong></div>
      </div>
      <div class="cal-layout section-gap">
        <section class="card cal-card">
          <div class="card-header">
            <div><h3 class="card-title">${esc(monthText(period, true))}</h3><p class="card-subtitle">${cal.eventDaysCount} ${cal.eventDaysCount === 1 ? "dia com movimentação" : "dias com movimentação"} · toque em um dia para ver detalhes.</p></div>
          </div>
          <div class="cal-weekdays" aria-hidden="true">${weekdays.map((w) => `<span>${w}</span>`).join("")}</div>
          <div class="cal-grid" role="grid" aria-label="Calendário de ${esc(monthText(period, true))}">${cellsHtml}</div>
          <div class="cal-legend" aria-label="Legenda do calendário">
            <span><i class="cal-dot is-overdue"></i> Vencida</span>
            <span><i class="cal-dot is-open"></i> A pagar</span>
            <span><i class="cal-dot is-paid"></i> Pago</span>
            <span><i class="cal-dot is-income"></i> Receita</span>
            <span><i class="cal-dot is-recurring"></i> Recorrente (proj.)</span>
            <span><i class="cal-dot is-receivable"></i> A receber</span>
          </div>
        </section>
        <section class="card cal-detail-card">
          <div class="card-header">
            <div><h3 class="card-title">${selectedCell ? esc(dateText(selectedCell.date)) : "Selecione um dia"}</h3><p class="card-subtitle">${selectedCell?.isToday ? "Hoje · " : ""}${selectedCell?.events.length || 0} ${(selectedCell?.events.length || 0) === 1 ? "evento" : "eventos"} neste dia</p></div>
            <button type="button" class="button button-light" data-action="add-payment">${icon("plus")} Conta</button>
          </div>
          <ul class="cal-event-list">${detailItems}</ul>
        </section>
      </div>`;
  }

  function renderCardUtilizationChart() {
    const creditCards = data.creditLimits.filter((c) => cardSupportsCredit(c) && toCents(c.total || 0) > 0);
    if (!creditCards.length) return "";
    const rows = creditCards.map((card) => {
      const totalCents = toCents(card.total || 0);
      const usedCents = Math.max(0, toCents(card.used || 0));
      const pct = Math.min(100, Math.round((usedCents / totalCents) * 1000) / 10);
      const tone = pct >= 80 ? "high" : pct >= 50 ? "mid" : "low";
      const label = card.cardName || bankName(card.bankId, card.name);
      return `<div class="util-bar-row">
        <div class="util-bar-head"><strong>${esc(label)}</strong><span><b class="util-pct is-${tone}">${formatPct(pct)}</b> · ${money(fromCents(usedCents))} de ${money(fromCents(totalCents))}</span></div>
        <div class="util-bar-track"><span class="util-bar-fill is-${tone}" style="width:${pct}%"></span></div>
      </div>`;
    }).join("");
    return `<section class="card section-gap">
      <div class="card-header"><div><h3 class="card-title">Uso dos limites de crédito</h3><p class="card-subtitle">Percentual comprometido em cada cartão ativo.</p></div>
        <div class="forecast-legend util-legend"><span class="util-low"><i></i>Até 50%</span><span class="util-mid"><i></i>50–80%</span><span class="util-high"><i></i>80%+</span></div>
      </div>
      <div class="util-bar-list">${rows}</div>
    </section>`;
  }

  function renderBalances() {
    const credits = creditTotals();
    const accounts = [...data.bankAccounts].sort((a, b) => Number(b.id === data.primaryBankAccountId) - Number(a.id === data.primaryBankAccountId));
    const configuredAccounts = accounts.map((item) => `<article class="account-card ${item.id === data.primaryBankAccountId ? "primary-account" : ""}"><div class="account-card-top">${bankLogoMarkup(bankName(item.bankId))}<div class="account-card-copy"><span>${esc(bankName(item.bankId))}${item.id === data.primaryBankAccountId ? '<span class="primary-tag">Principal</span>' : ""}</span><strong>${esc(item.name)}</strong></div><div class="table-actions"><button class="small-action" data-action="edit-bank-account" data-id="${esc(item.id)}" aria-label="Editar ${esc(item.name)}">${icon("edit")}</button><button class="small-action danger" data-action="delete-bank-account" data-id="${esc(item.id)}" aria-label="Excluir ${esc(item.name)}">${icon("trash")}</button></div></div><div class="account-card-bottom"><strong>${money(item.amount)}</strong>${item.id !== data.primaryBankAccountId ? `<button class="card-link" data-action="set-primary-account" data-id="${esc(item.id)}">Definir como principal</button>` : `<span class="helper-copy">Saldo principal</span>`}</div></article>`).join("");
    const cashBalances = data.balances.filter((item) => item.id !== "account" || Number(item.amount || 0) > 0).map((item) => `<article class="account-card cash-account"><div class="account-card-top"><div class="account-mark">${item.id === "cofrinho" ? icon("savings") : icon("wallet")}</div><div class="account-card-copy"><span>Dinheiro</span><strong>${esc(item.id === "account" ? "Conta sem banco" : item.name)}</strong></div><button class="small-action" data-action="edit-balances" aria-label="Editar saldos">${icon("edit")}</button></div><div class="account-card-bottom"><strong>${money(item.amount)}</strong><span class="helper-copy">Atualizado manualmente</span></div></article>`).join("");
    const balanceCards = configuredAccounts + cashBalances;
    const limitCards = data.creditLimits.map((item, index) => {
      const institution = bankName(item.bankId, item.name);
      const fn = normalizeCardFunction(item);
      const hasCredit = cardSupportsCredit(item);
      const actionsMarkup = `<div class="table-actions account-actions"><button class="small-action" data-action="move-card-up" data-id="${esc(item.id)}" aria-label="Mover ${esc(item.cardName || institution)} para cima" ${index === 0 ? "disabled" : ""}>${icon("arrow-up")}</button><button class="small-action" data-action="move-card-down" data-id="${esc(item.id)}" aria-label="Mover ${esc(item.cardName || institution)} para baixo" ${index === data.creditLimits.length - 1 ? "disabled" : ""}>${icon("arrow-down")}</button><button class="small-action" data-action="edit-card" data-id="${esc(item.id)}" aria-label="Editar ${esc(item.cardName || institution)}">${icon("edit")}</button><button class="small-action danger" data-action="delete-card" data-id="${esc(item.id)}" aria-label="Excluir ${esc(item.cardName || institution)}">${icon("trash")}</button></div>`;
      if (!hasCredit) {
        return `<article class="limit-card is-debit-only"><div class="limit-card-top"><div><span class="card-institution">${esc(institution)} <b class="card-fn-badge is-debit">${esc(cardFunctionLabel(fn))}</b></span><strong>${esc(item.cardName || `Cartão ${institution}`)}</strong></div>${bankLogoMarkup(institution)}</div><div class="debit-card-note">${icon("debit")}<span>Cartão exclusivo de débito. Compras lançadas nele não geram fatura nem alteram o limite de crédito.</span></div>${actionsMarkup}</article>`;
      }
      const percent = item.total ? Math.min(100, Math.max(0, (item.used / item.total) * 100)) : 0;
      const next = futurePaymentsForCard({ ...item, institution }, view.month);
      const unassignedPurchases = data.transactions.filter((entry) => entry.cardUsageAppliedCardId === item.id && !entry.invoicePaymentId).length;
      const end = installmentEndForCard({ ...item, institution });
      const closingDate = item.closingDate ? dateText(item.closingDate) : "Definir data";
      const dueDate = item.dueDate ? dateText(item.dueDate) : "Definir data";
      const invalidCycleDates = Boolean(item.closingDate && item.dueDate && !cardInvoiceDatesValid(item));
      const nextInvoice = next?.unassigned ? "Há pagamentos sem cartão vinculado" : unassignedPurchases ? `${unassignedPurchases} compra(s) aguardando datas da fatura` : next ? `${money(next.amount)} · ${esc(shortMonthText(next.period, true))}` : "Sem fatura automática pendente";
      return `<article class="limit-card"><div class="limit-card-top"><div><span class="card-institution">${esc(institution)} ${index === 0 ? '<b class="primary-tag">Cartão Principal</b>' : ""} <b class="card-fn-badge is-${fn}">${esc(cardFunctionLabel(fn))}</b></span><strong>${esc(item.cardName || `Cartão ${institution}`)}</strong></div>${bankLogoMarkup(institution)}</div><div class="limit-used">Usado ${money(item.used)}</div><div class="limit-value-row"><span>Disponível ${money(item.available)}</span><small>de ${money(item.total)}</small></div><div class="limit-track"><span style="width:${percent}%"></span></div><div class="card-cycle-dates"><div><span>Próximo fechamento</span><strong>${esc(closingDate)}</strong></div><div><span>Próximo vencimento</span><strong>${esc(dueDate)}</strong></div></div><p class="card-cycle-note ${invalidCycleDates ? "warning" : ""}">${invalidCycleDates ? "Essas datas parecem pertencer a ciclos diferentes. Corrija o fechamento ou vencimento para vincular as compras à fatura certa." : "Com as datas preenchidas, compras novas entram na fatura certa e atualizam o limite. Ajuste-as quando o banco alterar o calendário."}</p><div class="card-next-row"><span>Próxima fatura</span><strong>${nextInvoice}</strong></div><div class="card-next-row"><span>Parcelas até</span><strong>${end === "Cartão não vinculado" ? end : end ? esc(monthText(end, true)) : "Sem parcelas futuras"}</strong></div>${actionsMarkup}</article>`;
    }).join("");
    return `<section class="page-intro"><div><h2>Contas e cartões</h2><p>Cadastre bancos, contas e cartões para acompanhar seus saldos e limites juntos.</p></div><div class="page-intro-actions"><button class="button button-light" data-action="add-bank-account">${icon("plus")} Conta + cartão</button><button class="button button-primary" data-action="add-card">${icon("plus")} Só cartão</button></div></section>
      <div class="summary-strip"><div class="summary-mini"><span>Dinheiro registrado</span><strong>${money(balanceTotal())}</strong></div><div class="summary-mini"><span>Limites utilizados</span><strong>${money(credits.used)}</strong></div><div class="summary-mini"><span>Crédito disponível</span><strong>${money(credits.available)}</strong></div></div>
      ${renderCardUtilizationChart()}
      <section class="card section-gap"><div class="card-header"><div><h3 class="card-title">Contas e saldos</h3><p class="card-subtitle">A conta principal aparece primeiro. O cofrinho e a carteira seguem separados.</p></div><button class="card-link" data-action="edit-overdraft">Cheque especial ${icon("arrow")}</button></div><div class="account-grid">${balanceCards || `<div class="empty-inline">Nenhuma conta bancária cadastrada. Adicione uma conta ou atualize os saldos manuais.</div>`}</div><p class="soft-note">Bancos cadastrados: <button class="inline-link" data-page="settings">gerenciar instituições nas Configurações</button>.</p></section>
      <section class="card section-gap"><div class="card-header"><div><h3 class="card-title">Cartões</h3><p class="card-subtitle">Cada cartão pode ter seu próprio limite, fatura e parcelas. Informe o fechamento e o vencimento manualmente, conforme o calendário do banco.</p></div><button class="card-link" data-action="add-card">Adicionar cartão ${icon("plus")}</button></div>${limitCards ? `<div class="limit-grid">${limitCards}</div>` : `<div class="empty-state compact-empty"><h3>Nenhum cartão cadastrado</h3><p>Você pode cadastrar um cartão mesmo sem registrar uma conta bancária.</p><button class="button button-primary" data-action="add-card">${icon("plus")} Adicionar só cartão</button></div>`}<div class="total-line"><span>Total utilizado · ${money(credits.used)} de ${money(credits.total)}</span><strong>${((credits.used / Math.max(credits.total, 1)) * 100).toFixed(1).replace(".", ",")}%</strong></div><p class="soft-note">Faturas e parcelas são ligadas ao cartão escolhido nos novos registros. Compromissos antigos podem precisar de vínculo para separar cartões do mesmo banco.</p></section>
      ${renderDebtSummary(view.month)}
      <section class="card section-gap overdraft-card"><div class="card-header"><div><h3 class="card-title">Cheque especial</h3><p class="card-subtitle">${data.overdraft?.limit == null ? "Limite ainda não informado." : `${money(data.overdraft.used || 0)} utilizados de ${money(data.overdraft.limit)}.`}</p></div><button class="button button-light" data-action="edit-overdraft">${icon("edit")} Atualizar</button></div></section>`;
  }

  function investmentChartMarkup(values) {
    const mode = view.investmentChartMode === "category" ? "category" : "institution";
    const resolveLabel = (item) => {
      if (mode === "category") return String(item.type || "Investimento").trim() || "Investimento";
      const bankId = item.institutionId || data.banks.find((bank) => bankKey(bank.name) === bankKey(item.institution))?.id || "";
      return bankId ? bankName(bankId) : String(item.institution || "Sem banco vinculado").trim() || "Sem banco vinculado";
    };
    const distribution = cloudBridge.computeInvestmentDistribution(
      values,
      mode,
      resolveLabel,
      (item) => toCents(item.value || 0)
    );
    if (!distribution.slices.length || distribution.totalCents <= 0) return "";

    const radius = 78;
    const circumference = 2 * Math.PI * radius;
    const gap = distribution.slices.length > 1 ? 3 : 0;
    let offset = 0;
    const activeKey = distribution.slices.some((s) => s.key === view.investmentActiveSlice)
      ? view.investmentActiveSlice
      : "";
    const activeSlice = activeKey ? distribution.slices.find((s) => s.key === activeKey) : null;

    const arcs = distribution.slices.map((slice) => {
      const segmentLength = (slice.valueCents / distribution.totalCents) * circumference;
      const visibleLength = Math.max(1.5, segmentLength - gap);
      const dashArray = `${visibleLength.toFixed(2)} ${(circumference - visibleLength).toFixed(2)}`;
      const dashOffset = (-offset).toFixed(2);
      offset += segmentLength;
      const isActive = activeKey === slice.key;
      const isDimmed = Boolean(activeKey) && !isActive;
      return `<circle
        class="donut-slice ${isActive ? "is-active" : ""} ${isDimmed ? "is-dimmed" : ""}"
        cx="110" cy="110" r="${radius}"
        fill="none"
        stroke="${slice.color}"
        stroke-width="${isActive ? 31 : 25}"
        stroke-dasharray="${dashArray}"
        stroke-dashoffset="${dashOffset}"
        data-donut-slice="${esc(slice.key)}"
        data-donut-label="${esc(slice.label)}"
        data-donut-value="${esc(money(fromCents(slice.valueCents)))}"
        data-donut-percent="${esc(slice.percent.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }))}%"
        tabindex="0"
        role="button"
        aria-label="${esc(slice.label)}: ${esc(money(fromCents(slice.valueCents)))} (${esc(slice.percent.toLocaleString("pt-BR", { maximumFractionDigits: 1 }))}%)"
      />`;
    }).join("");

    const legend = distribution.slices.map((slice) => {
      const isActive = activeKey === slice.key;
      return `<button type="button" class="donut-legend-item ${isActive ? "is-active" : ""}" data-donut-slice="${esc(slice.key)}" data-donut-label="${esc(slice.label)}" data-donut-value="${esc(money(fromCents(slice.valueCents)))}" data-donut-percent="${esc(slice.percent.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }))}%">
        <span class="donut-legend-swatch" style="background:${slice.color}"></span>
        <span class="donut-legend-copy">
          <strong>${esc(slice.label)}</strong>
          <small>${slice.count} ${slice.count === 1 ? "ativo" : "ativos"}</small>
        </span>
        <span class="donut-legend-metrics">
          <strong>${money(fromCents(slice.valueCents))}</strong>
          <small>${slice.percent.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%</small>
        </span>
      </button>`;
    }).join("");

    const defaultLabel = "Total na carteira";
    const defaultValue = money(fromCents(distribution.totalCents));
    const defaultSub = `${distribution.slices.length} ${distribution.slices.length === 1 ? "fatia" : "fatias"}`;
    const centerLabel = activeSlice ? activeSlice.label : defaultLabel;
    const centerValue = activeSlice ? money(fromCents(activeSlice.valueCents)) : defaultValue;
    const centerSub = activeSlice
      ? `${activeSlice.percent.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}% do total`
      : defaultSub;

    return `<section class="card investment-chart-card section-gap" data-investment-chart data-donut-chart="investment" data-default-label="${esc(defaultLabel)}" data-default-value="${esc(defaultValue)}" data-default-sub="${esc(defaultSub)}">
      <div class="card-header investment-chart-head">
        <div>
          <h3 class="card-title">Distribuição da carteira</h3>
          <p class="card-subtitle">${mode === "institution" ? "Participação de cada instituição financeira no total acompanhado." : "Participação de cada categoria / tipo de ativo no total acompanhado."}</p>
        </div>
        <div class="investment-chart-toggle" role="tablist" aria-label="Agrupar distribuição por">
          <button type="button" role="tab" aria-selected="${mode === "institution"}" class="tab-button ${mode === "institution" ? "active" : ""}" data-investment-chart-mode="institution">Por instituição</button>
          <button type="button" role="tab" aria-selected="${mode === "category"}" class="tab-button ${mode === "category" ? "active" : ""}" data-investment-chart-mode="category">Por categoria</button>
        </div>
      </div>
      <div class="investment-donut-layout">
        <div class="investment-donut-stage">
          <svg class="investment-donut-svg" viewBox="0 0 220 220" role="img" aria-label="Gráfico de distribuição de investimentos">
            <circle class="donut-track" cx="110" cy="110" r="${radius}" fill="none" stroke-width="25" />
            <g transform="rotate(-90 110 110)">${arcs}</g>
          </svg>
          <div class="investment-donut-center" data-donut-center aria-live="polite">
            <span data-donut-center-label>${esc(centerLabel)}</span>
            <strong data-donut-center-value>${esc(centerValue)}</strong>
            <small data-donut-center-sub>${esc(centerSub)}</small>
          </div>
        </div>
        <div class="investment-donut-legend">${legend}</div>
      </div>
    </section>`;
  }

  function renderInvestmentExtraCharts(liquid, nonCash) {
    const liqCents = Math.max(0, toCents(liquid || 0));
    const nonCashCents = Math.max(0, toCents(nonCash || 0));
    const mixSegs = [
      { key: "liquid", label: "Liquidez (contas e carteira)", valueCents: liqCents, color: "#5d8fc4" },
      { key: "assets", label: "Ativos fora dos saldos", valueCents: nonCashCents, color: "#8e7cc3" }
    ];
    const hasMix = liqCents > 0 || nonCashCents > 0;
    const sortedMov = [...(data.investmentHistory || [])]
      .filter((entry) => validISODate(entry.date))
      .sort((a, b) => a.date.localeCompare(b.date));
    const byDate = new Map();
    const entriesByDate = new Map();
    for (const entry of sortedMov) {
      byDate.set(entry.date, (byDate.get(entry.date) || 0) + Number(entry.amountCents || 0));
      const list = entriesByDate.get(entry.date) || [];
      list.push(entry);
      entriesByDate.set(entry.date, list);
    }
    const dates = [...byDate.keys()];
    const rawDeltas = dates.map((d) => byDate.get(d));
    const cumSeries = rawDeltas.reduce((arr, v, idx) => { arr.push(Math.max(0, (arr[idx - 1] || 0) + v)); return arr; }, []);
    const hasEvolution = dates.length >= 2 && cumSeries.some((v) => v > 0);
    const totalDeltaCents = hasEvolution ? (cumSeries.at(-1) || 0) - (cumSeries[0] || 0) : 0;
    const totalDeltaSign = totalDeltaCents === 0 ? "" : totalDeltaCents > 0 ? "+" : "−";
    const totalDeltaClass = totalDeltaCents > 0 ? "is-pos" : totalDeltaCents < 0 ? "is-neg" : "";
    const evoSummaryHtml = hasEvolution
      ? `<div class="inv-evo-summary">
          <span class="inv-evo-stat">Atual <strong>${money(fromCents(cumSeries.at(-1) || 0))}</strong></span>
          <span class="inv-evo-stat-sep" aria-hidden="true">·</span>
          <span class="inv-evo-stat">No período <strong class="inv-evo-delta ${totalDeltaClass}">${totalDeltaSign}${money(fromCents(Math.abs(totalDeltaCents)))}</strong></span>
        </div>`
      : "";
    let evolutionMarkup = `<div class="empty-inline">Registre ao menos 2 movimentações em datas diferentes para acompanhar a evolução.</div>`;
    if (hasEvolution) {
      const W = 460;
      const H = 156;
      const padX = 12;
      const padY = 16;
      const axisMax = chartNiceMaxCents(Math.max(...cumSeries));
      const geom = chartLineGeom(cumSeries, W, H, axisMax, padX, padY);
      const lastIdx = dates.length - 1;
      const firstLabel = dateText(dates[0]);
      const midLabel = dates.length >= 3 ? dateText(dates[Math.floor(lastIdx / 2)]) : "";
      const lastLabel = dateText(dates[lastIdx]);
      const pointData = dates.map((date, idx) => {
        const dayEntries = entriesByDate.get(date) || [];
        const dayDeltaCents = rawDeltas[idx] || 0;
        const assetNames = [...new Set(dayEntries.map((e) => e.assetName).filter(Boolean))];
        const detail = dayEntries.length === 1
          ? [dayEntries[0].assetName, dayEntries[0].type, dayEntries[0].description].filter(Boolean).join(" · ")
          : `${dayEntries.length} movimentações${assetNames.length ? ` · ${assetNames.slice(0, 2).join(", ")}${assetNames.length > 2 ? ` +${assetNames.length - 2}` : ""}` : ""}`;
        return {
          idx,
          date,
          cumCents: cumSeries[idx] || 0,
          dayDeltaCents,
          detail,
          xPct: (geom.points[idx].x / W) * 100,
          yPct: (geom.points[idx].y / H) * 100
        };
      });
      const readoutHtml = (p) => {
        const sign = p.dayDeltaCents === 0 ? "" : p.dayDeltaCents > 0 ? "+" : "−";
        const deltaClass = p.dayDeltaCents > 0 ? "is-pos" : p.dayDeltaCents < 0 ? "is-neg" : "";
        return `<strong>${esc(dateText(p.date))}</strong> · Acumulado <b>${money(fromCents(p.cumCents))}</b> · Dia <span class="trend-readout-delta ${deltaClass}">${sign}${money(fromCents(Math.abs(p.dayDeltaCents)))}</span>${p.detail ? ` · <span class="inv-evo-detail">${esc(p.detail)}</span>` : ""}`;
      };
      const hitWidth = Math.min(28, Math.max(8, 100 / Math.max(1, dates.length)));
      const hitsMarkup = pointData.map((p) => {
        const isSelected = p.idx === lastIdx;
        const posEdge = p.idx === 0 ? "is-first" : p.idx === lastIdx ? "is-last" : "";
        const valText = formatAxisMoney(fromCents(p.cumCents));
        const sign = p.dayDeltaCents === 0 ? "" : p.dayDeltaCents > 0 ? "+" : "−";
        const aria = `${dateText(p.date)}: acumulado ${money(fromCents(p.cumCents))}, movimentação ${sign}${money(fromCents(Math.abs(p.dayDeltaCents)))}${p.detail ? `, ${p.detail}` : ""}`;
        return `<button type="button" class="inv-evo-hit ${isSelected ? "is-selected" : ""} ${posEdge}" style="left:${p.xPct.toFixed(2)}%;width:${hitWidth.toFixed(2)}%" data-inv-evo-hit="${p.idx}" data-inv-evo-readout-html="${esc(readoutHtml(p))}" aria-label="${esc(aria)}" aria-pressed="${isSelected ? "true" : "false"}">
          <span class="inv-evo-guide" aria-hidden="true"></span>
          <span class="inv-evo-dot" style="top:${p.yPct.toFixed(2)}%" aria-hidden="true"></span>
          <em class="inv-evo-val" style="top:${p.yPct.toFixed(2)}%" aria-hidden="true">${esc(valText)}</em>
        </button>`;
      }).join("");
      const defPt = pointData[lastIdx];
      evolutionMarkup = `<div class="line-chart-wrap inv-evo-wrap" role="group" aria-label="Evolução acumulada das movimentações de investimentos">
        <div class="axis-bar-y line-y"><span>${esc(formatAxisMoney(fromCents(axisMax)))}</span><span>${esc(formatAxisMoney(fromCents(axisMax / 2)))}</span><span>R$ 0</span></div>
        <div class="line-chart-stage inv-evo-stage">
          <div class="inv-evo-plot">
            <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="line-chart-svg">
              <defs>
                <linearGradient id="inv-evo-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" class="inv-evo-stop-top" />
                  <stop offset="100%" class="inv-evo-stop-bottom" />
                </linearGradient>
              </defs>
              <line x1="0" y1="${padY}" x2="${W}" y2="${padY}" class="svg-gridline" />
              <line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" class="svg-gridline" />
              <line x1="0" y1="${H - padY}" x2="${W}" y2="${H - padY}" class="svg-gridline" />
              <path d="${geom.areaPath}" class="svg-area-invest inv-evo-area" />
              <path d="${geom.linePath}" class="svg-line-invest" />
            </svg>
            <div class="inv-evo-overlay">${hitsMarkup}</div>
          </div>
          <div class="line-chart-xaxis"><span>${esc(firstLabel)}</span>${midLabel ? `<span>${esc(midLabel)}</span>` : ""}<span>${esc(lastLabel)}</span></div>
        </div>
      </div>
      <div class="trend-readout inv-evo-readout" data-inv-evo-readout aria-live="polite">${readoutHtml(defPt)}</div>`;
    }
    if (!hasMix && !hasEvolution) return "";
    return `<div class="grid analytics-grid section-gap">
      <section class="card">
        <div class="card-header"><div><h3 class="card-title">Liquidez vs. Ativos</h3><p class="card-subtitle">Equilíbrio entre dinheiro em conta e ativos separados.</p></div></div>
        ${hasMix ? stackedRatioBarMarkup(mixSegs, "Proporção entre liquidez e ativos fora dos saldos") : `<div class="empty-inline">Sem saldos ou ativos cadastrados.</div>`}
      </section>
      <section class="card" data-inv-evo-card>
        <div class="card-header inv-evo-header"><div><h3 class="card-title">Evolução das movimentações</h3><p class="card-subtitle">Saldo acumulado com base no histórico lançado. Passe o mouse ou toque para detalhar.</p></div>${evoSummaryHtml}</div>
        ${evolutionMarkup}
      </section>
    </div>`;
  }

  function investmentTypeOptions() {
    const base = Array.isArray(cloudBridge.DEFAULT_INVESTMENT_TYPES) && cloudBridge.DEFAULT_INVESTMENT_TYPES.length
      ? [...cloudBridge.DEFAULT_INVESTMENT_TYPES]
      : ["Investimento", "Reserva", "Poupança", "Renda fixa", "Ações", "Fundo", "Outro"];
    const norm = cloudBridge.normalizeInvestmentTypeKey || ((v) => String(v || "").trim().toLowerCase());
    const seen = new Set(base.map(norm));
    for (const asset of data.investmentAccounts || []) {
      const t = String(asset.type || "").trim();
      if (t && !seen.has(norm(t))) { seen.add(norm(t)); base.push(t); }
    }
    for (const goal of investmentTypeGoals || []) {
      const t = String(goal.type || "").trim();
      if (t && !seen.has(norm(t))) { seen.add(norm(t)); base.push(t); }
    }
    return base;
  }

  function renderInvestmentGrowthLineChart() {
    if (typeof cloudBridge.computeInvestmentGrowthSeries !== "function") return "";
    const currentTotalCents = Math.max(0, toCents(investmentTotal()));
    const movements = data.investmentHistory || [];
    if (currentTotalCents <= 0 && !movements.length) {
      return `<section class="card section-gap inv-growth-card" data-inv-growth-card>
        <div class="card-header">
          <div>
            <h3 class="card-title">Patrimônio acumulado por mês</h3>
            <p class="card-subtitle">Acompanhe a evolução mensal do seu patrimônio investido.</p>
          </div>
        </div>
        <div class="empty-inline">Adicione um ativo e registre movimentações para visualizar a curva de crescimento mensal.</div>
      </section>`;
    }
    const series = cloudBridge.computeInvestmentGrowthSeries({
      currentTotalCents,
      movements,
      todayIso: localToday(),
      maxMonths: 24
    });
    const points = series.points || [];
    if (!points.length) return "";
    const lastIdx = points.length - 1;
    const growthSign = series.totalGrowthCents === 0 ? "" : series.totalGrowthCents > 0 ? "+" : "−";
    const growthClass = series.totalGrowthCents > 0 ? "is-pos" : series.totalGrowthCents < 0 ? "is-neg" : "";
    const growthPctLabel = series.totalGrowthPct != null
      ? ` (${growthSign}${Math.abs(series.totalGrowthPct).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%)`
      : "";
    const W = 680;
    const H = 192;
    const padX = points.length === 1 ? W / 2 : 18;
    const padY = 20;
    const axisMax = chartNiceMaxCents(Math.max(100, series.maxBalanceCents));
    const vals = points.map((p) => p.balanceCents);
    const geom = points.length >= 2
      ? chartLineGeom(vals, W, H, axisMax, padX, padY)
      : {
          points: [{ x: W / 2, y: H - padY - ((vals[0] / Math.max(1, axisMax)) * (H - padY * 2)) }],
          linePath: "",
          areaPath: ""
        };
    const monthReadoutHtml = (p) => {
      const sign = p.deltaCents === 0 ? "" : p.deltaCents > 0 ? "+" : "−";
      const dClass = p.deltaCents > 0 ? "is-pos" : p.deltaCents < 0 ? "is-neg" : "";
      const momText = p.momPct != null
        ? ` (${sign}${Math.abs(p.momPct).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%)`
        : "";
      const movText = p.movementCount === 0
        ? "Sem movimentações no mês"
        : `${p.movementCount} ${p.movementCount === 1 ? "movimentação" : "movimentações"}`;
      return `<strong>${esc(monthText(p.period, true))}</strong> · Saldo acumulado <b>${money(fromCents(p.balanceCents))}</b> · No mês <span class="trend-readout-delta ${dClass}">${sign}${money(fromCents(Math.abs(p.deltaCents)))}${esc(momText)}</span> · <span class="inv-growth-mov-count">${esc(movText)}</span>`;
    };
    const hitWidth = points.length === 1 ? 26 : Math.min(20, Math.max(5.5, 100 / Math.max(1, points.length)));
    const hitsMarkup = points.map((p, idx) => {
      const gp = geom.points[idx];
      const xPct = (gp.x / W) * 100;
      const yPct = (gp.y / H) * 100;
      const isSelected = idx === lastIdx;
      const posEdge = points.length > 1 ? (idx === 0 ? "is-first" : idx === lastIdx ? "is-last" : "") : "";
      const sign = p.deltaCents === 0 ? "" : p.deltaCents > 0 ? "+" : "−";
      const aria = `${monthText(p.period, true)}: patrimônio acumulado ${money(fromCents(p.balanceCents))}, variação mensal ${sign}${money(fromCents(Math.abs(p.deltaCents)))}`;
      return `<button type="button" class="inv-growth-hit ${isSelected ? "is-selected" : ""} ${posEdge}" style="left:${xPct.toFixed(2)}%;width:${hitWidth.toFixed(2)}%" data-inv-growth-hit="${idx}" data-inv-growth-readout-html="${esc(monthReadoutHtml(p))}" aria-label="${esc(aria)}" aria-pressed="${isSelected ? "true" : "false"}">
        <span class="inv-growth-guide" aria-hidden="true"></span>
        <span class="inv-growth-dot" style="top:${yPct.toFixed(2)}%" aria-hidden="true"></span>
        <em class="inv-growth-val" style="top:${yPct.toFixed(2)}%" aria-hidden="true">${esc(formatAxisMoney(fromCents(p.balanceCents)))}</em>
      </button>`;
    }).join("");
    const maxLabels = 7;
    const step = points.length <= maxLabels ? 1 : Math.ceil((points.length - 1) / (maxLabels - 1));
    const labelIndices = new Set([0, lastIdx]);
    for (let i = 0; i < points.length; i += step) labelIndices.add(i);
    const xLabels = points.map((p, idx) => {
      if (!labelIndices.has(idx)) return "";
      const xPct = (geom.points[idx].x / W) * 100;
      const alignClass = points.length > 1 ? (idx === 0 ? "is-start" : idx === lastIdx ? "is-end" : "") : "";
      return `<span class="inv-growth-x-tick ${alignClass}" style="left:${xPct.toFixed(2)}%">${esc(shortMonthText(p.period, points.length > 10 || p.period.slice(0, 4) !== points[lastIdx].period.slice(0, 4)))}</span>`;
    }).join("");
    const defPt = points[lastIdx];
    const singleNote = !series.hasMultipleMonths
      ? `<p class="inv-growth-note">${icon("info")}<span>Até o momento há registros apenas em ${esc(monthText(defPt.period, true))}. Conforme você lançar aportes ou ajustes em outros meses, a linha de crescimento histórico será preenchida automaticamente.</span></p>`
      : "";
    return `<section class="card section-gap inv-growth-card" data-inv-growth-card>
      <div class="card-header inv-growth-header">
        <div>
          <h3 class="card-title">Patrimônio acumulado por mês</h3>
          <p class="card-subtitle">Evolução consolidada dos seus investimentos ao final de cada mês. Toque ou passe o mouse nos pontos.</p>
        </div>
        <div class="inv-growth-summary">
          <div class="inv-growth-kpi">
            <span>Atual</span>
            <strong>${money(fromCents(series.currentTotalCents))}</strong>
          </div>
          ${series.hasMultipleMonths ? `<div class="inv-growth-kpi">
            <span>No período</span>
            <strong class="inv-growth-delta ${growthClass}">${growthSign}${money(fromCents(Math.abs(series.totalGrowthCents)))}${esc(growthPctLabel)}</strong>
          </div>` : ""}
        </div>
      </div>
      <div class="line-chart-wrap inv-growth-wrap" role="group" aria-label="Gráfico interativo do patrimônio acumulado por mês">
        <div class="axis-bar-y line-y">
          <span>${esc(formatAxisMoney(fromCents(axisMax)))}</span>
          <span>${esc(formatAxisMoney(fromCents(axisMax / 2)))}</span>
          <span>R$ 0</span>
        </div>
        <div class="inv-growth-stage">
          <div class="inv-growth-plot">
            <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="line-chart-svg">
              <defs>
                <linearGradient id="inv-growth-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" class="inv-growth-stop-top" />
                  <stop offset="100%" class="inv-growth-stop-bottom" />
                </linearGradient>
              </defs>
              <line x1="0" y1="${padY}" x2="${W}" y2="${padY}" class="svg-gridline" />
              <line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" class="svg-gridline" />
              <line x1="0" y1="${H - padY}" x2="${W}" y2="${H - padY}" class="svg-gridline" />
              ${geom.areaPath ? `<path d="${geom.areaPath}" class="inv-growth-area" />` : ""}
              ${geom.linePath ? `<path d="${geom.linePath}" class="inv-growth-line" />` : ""}
            </svg>
            <div class="inv-growth-overlay">${hitsMarkup}</div>
          </div>
          <div class="inv-growth-xaxis" aria-hidden="true">${xLabels}</div>
        </div>
      </div>
      <div class="trend-readout inv-growth-readout" data-inv-growth-readout aria-live="polite">${monthReadoutHtml(defPt)}</div>
      ${singleNote}
    </section>`;
  }

  function renderInvestmentTypeGoalsSection(values) {
    if (typeof cloudBridge.computeInvestmentTypeGoalsProgress !== "function") return "";
    const progressList = cloudBridge.computeInvestmentTypeGoalsProgress({
      assets: values.map((item) => ({ id: item.id, name: item.name, type: item.type, value: item.value })),
      goals: investmentTypeGoals,
      todayIso: localToday()
    });
    const statusLabel = (s) => s === "reached" ? "Meta atingida" : s === "overdue" ? "Prazo vencido" : s === "on-track" ? "Em andamento" : "Sem prazo";
    const cardsMarkup = progressList.map((g) => {
      const pctText = g.percent.toLocaleString("pt-BR", { minimumFractionDigits: g.percent % 1 === 0 ? 0 : 1, maximumFractionDigits: 1 });
      const dueLabel = g.dueDate ? `Prazo: ${dateText(g.dueDate)}` : "Sem prazo definido";
      const paceText = g.status === "reached"
        ? "Objetivo concluído com o saldo atual."
        : g.status === "overdue"
          ? `Faltam ${money(fromCents(g.remainingCents))} · prazo encerrado.`
          : g.requiredMonthlyCents != null
            ? `Faltam ${money(fromCents(g.remainingCents))} · ritmo sugerido de ${money(fromCents(g.requiredMonthlyCents))}/mês (${g.monthsRemaining} ${g.monthsRemaining === 1 ? "mês" : "meses"}).`
            : `Faltam ${money(fromCents(g.remainingCents))} para atingir o alvo.`;
      return `<article class="inv-goal-card is-${esc(g.status)}">
        <div class="inv-goal-top">
          <div class="inv-goal-heading">
            <div class="inv-goal-title-row">
              <h4>${esc(g.type)}</h4>
              <span class="inv-goal-status is-${esc(g.status)}">${esc(statusLabel(g.status))}</span>
            </div>
            <span class="inv-goal-sub">${g.assetCount} ${g.assetCount === 1 ? "ativo" : "ativos"} · ${esc(dueLabel)}</span>
          </div>
          <div class="inv-goal-actions">
            <button type="button" class="small-action" data-action="edit-investment-type-goal" data-id="${esc(g.typeKey)}" aria-label="Editar meta de ${esc(g.type)}">${icon("edit")}</button>
            <button type="button" class="small-action danger" data-action="delete-investment-type-goal" data-id="${esc(g.typeKey)}" aria-label="Excluir meta de ${esc(g.type)}">${icon("trash")}</button>
          </div>
        </div>
        <div class="inv-goal-values">
          <strong>${money(fromCents(g.currentCents))}</strong>
          <span>de ${money(fromCents(g.targetCents))}</span>
          <em class="inv-goal-pct is-${esc(g.status)}">${esc(pctText)}%</em>
        </div>
        <div class="inv-goal-track" role="progressbar" aria-label="Progresso da meta de ${esc(g.type)}" aria-valuenow="${Math.round(g.barPercent)}" aria-valuemin="0" aria-valuemax="100">
          <span class="inv-goal-fill is-${esc(g.status)}" style="width:${g.barPercent.toFixed(1)}%"></span>
        </div>
        <p class="inv-goal-pace">${esc(paceText)}</p>
        ${g.note ? `<p class="inv-goal-note">${esc(g.note)}</p>` : ""}
      </article>`;
    }).join("");

    const usedTypes = [...new Set(values.map((item) => String(item.type || "Investimento").trim()).filter(Boolean))];
    const quickSuggestions = (usedTypes.length ? usedTypes : ["Reserva", "Renda fixa", "Poupança"]).slice(0, 3);
    const emptyMarkup = `<div class="inv-goals-empty">
      <div class="inv-goals-empty-copy">
        <strong>Defina metas e prazos por tipo de ativo</strong>
        <p>Acompanhe barras de progresso dedicadas para Reserva, Renda fixa, Ações ou outros tipos e veja quanto falta por mês.</p>
      </div>
      <div class="inv-goals-quick">
        ${quickSuggestions.map((t) => `<button type="button" class="button button-light" data-action="add-investment-type-goal" data-id="${esc(t)}">${icon("plus")} ${esc(t)}</button>`).join("")}
      </div>
    </div>`;

    return `<section class="card section-gap inv-goals-section">
      <div class="card-header inv-goals-header">
        <div>
          <h3 class="card-title">Metas e prazos por tipo</h3>
          <p class="card-subtitle">Barras de progresso dedicadas comparando o saldo atual de cada tipo com o valor alvo e prazo desejado.</p>
        </div>
        <button type="button" class="button button-primary" data-action="add-investment-type-goal">${icon("plus")} Definir meta</button>
      </div>
      ${progressList.length ? `<div class="inv-goals-grid">${cardsMarkup}</div>` : emptyMarkup}
    </section>`;
  }

  function renderInvestments() {
    const assets = data.investmentAccounts;
    const movements = [...(data.investmentHistory || [])].reverse().sort((a, b) => b.date.localeCompare(a.date));
    const historyRows = movements.map(entry => `<tr><td>${esc(dateText(entry.date))}</td><td>${esc(entry.assetName)}</td><td>${esc(entry.type)}</td><td>${esc(entry.description)}</td><td class="amount-cell">${money(fromCents(entry.amountCents))}</td></tr>`).join("");
    const values = assets.map((item) => ({ ...item, value: investmentValue(item) }));
    const groups = [...new Set(values.map((item) => item.institutionId || data.banks.find((bank) => bankKey(bank.name) === bankKey(item.institution))?.id || "sem-banco"))].map((bankId) => {
      const groupItems = values.filter((item) => (item.institutionId || data.banks.find((bank) => bankKey(bank.name) === bankKey(item.institution))?.id || "sem-banco") === bankId);
      const label = bankId === "sem-banco" ? "Sem banco vinculado" : bankName(bankId);
      const total = sumMoney(groupItems, (item) => item.value);
      const rows = groupItems.map((item) => `<article class="investment-card"><div class="investment-top"><span class="metric-icon blue">${icon("trend")}</span><div class="investment-actions"><button class="small-action" data-action="edit-investment" data-id="${esc(item.id)}" aria-label="Editar ${esc(item.name)}">${icon("edit")}</button>${item.linkedBalanceId ? "" : `<button class="small-action danger" data-action="delete-investment" data-id="${esc(item.id)}" aria-label="Excluir ${esc(item.name)}">${icon("trash")}</button>`}</div></div><span class="investment-kind">${esc(item.type || "Investimento")}</span><h3>${esc(item.name)}</h3><div class="investment-value">${money(item.value)}</div><div class="investment-meta">${esc(bankId === "sem-banco" ? "Escolha um banco cadastrado" : label)}</div>${item.returnRate != null && item.returnRate !== "" ? `<div class="investment-meta">Taxa informada: ${Number(item.returnRate).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}% ao ano</div>` : "<div class='investment-meta'>Rendimento não informado</div>"}${item.note ? `<p class="soft-note">${esc(item.note)}</p>` : ""}</article>`).join("");
      return `<section class="investment-bank-group"><div class="investment-bank-heading"><div><span class="investment-kind">INSTITUIÇÃO</span><h3>${esc(label)}</h3></div><strong>${money(total)}</strong></div><div class="investment-grid">${rows}</div></section>`;
    }).join("");
    const liquid = balanceTotal();
    const nonCash = sumMoney(assets.filter((item) => !item.linkedBalanceId), investmentValue);
    return `<section class="page-intro"><div><h2>Investimentos e reservas</h2><p>Acompanhe o valor que você informar, metas por tipo e evolução mensal do patrimônio.</p></div><div class="page-intro-actions"><button class="button button-primary" data-action="add-investment">${icon("plus")} Adicionar ativo</button></div></section>
      <div class="grid metric-grid"><article class="metric-card"><div class="metric-top"><span class="metric-label">Total acompanhado</span><span class="metric-icon">${icon("trend")}</span></div><div class="metric-value">${money(investmentTotal())}</div><div class="metric-foot"><span>${assets.length} ativo(s) ou reserva(s)</span></div></article><article class="metric-card"><div class="metric-top"><span class="metric-label">Dinheiro em contas e carteira</span><span class="metric-icon blue">${icon("wallet")}</span></div><div class="metric-value">${money(liquid)}</div><div class="metric-foot"><span>Conforme os saldos registrados</span></div></article><article class="metric-card"><div class="metric-top"><span class="metric-label">Ativos fora dos saldos</span><span class="metric-icon warm">${icon("coins")}</span></div><div class="metric-value">${money(nonCash)}</div><div class="metric-foot"><span>Não inclui a reserva já vinculada</span></div></article><article class="metric-card"><div class="metric-top"><span class="metric-label">Reserva de emergência</span><span class="metric-icon pink">${icon("spark")}</span></div><div class="metric-value">${money(data.balances.find((item) => item.id === "cofrinho")?.amount || 0)}</div><div class="metric-foot"><span>Valor atual do cofrinho</span></div></article></div>
      ${renderInvestmentGrowthLineChart()}
      ${renderInvestmentTypeGoalsSection(values)}
      ${investmentChartMarkup(values)}
      <section class="card section-gap"><div class="card-header"><div><h3 class="card-title">Carteira por instituição</h3><p class="card-subtitle">Selecione um banco cadastrado em cada ativo. O mesmo banco pode concentrar vários investimentos.</p></div></div>${values.length ? `<div class="investment-bank-list">${groups}</div>` : `<div class="empty-state"><span class="empty-art">${icon("trend")}</span><h3>Nenhum ativo cadastrado</h3><p>Adicione o ativo e escolha a instituição que já cadastrou. O valor é sempre informado por você.</p><button class="button button-primary" data-action="add-investment">${icon("plus")} Adicionar ativo</button></div>`}</section>
      <details class="card ov-more-details section-gap">
        <summary class="ov-more-summary">
          <div>
            <strong>Análises complementares e histórico</strong>
            <span>Liquidez vs. investimentos · Histórico de movimentações · Notas</span>
          </div>
          <span class="ov-more-chevron" aria-hidden="true">${icon("chevron-down")}</span>
        </summary>
        <div class="ov-more-body">
          ${renderInvestmentExtraCharts(liquid, nonCash)}
          <section class="card table-card"><div class="table-heading"><h3>Histórico de investimentos</h3>${assets.length ? '<button class="button button-primary" data-action="investment-movement">Registrar movimentação</button>' : ""}</div>${historyRows ? `<div class="table-wrap movement-scroll" tabindex="0" aria-label="Histórico de investimentos"><table><thead><tr><th>Data</th><th>Ativo</th><th>Tipo</th><th>Descrição</th><th>Valor</th></tr></thead><tbody>${historyRows}</tbody></table></div>` : '<div class="empty-inline">Nenhuma movimentação registrada.</div>'}</section>
          <div class="note-inline">${icon("info")}<span>Os valores dos ativos são informados por você. O app não estima rentabilidade e não soma investimentos vinculados a saldos novamente ao patrimônio.</span></div>
        </div>
      </details>`;
  }

  function activityTimeText(value) {
    const date = value ? new Date(value) : null;
    return date && Number.isFinite(date.getTime()) ? activityDateTime.format(date) : "Data não disponível";
  }

  function renderActivityLog() {
    const entries = Array.isArray(data.activityLog) ? data.activityLog.slice(0, 20) : [];
    if (!entries.length) return `<div class="empty-inline activity-empty">Nenhuma ação registrada ainda. As próximas inclusões, alterações e exclusões aparecerão aqui.</div>`;
    return `<div class="activity-list">${entries.map((entry) => `<article class="activity-entry"><div class="activity-entry-heading"><span class="activity-action">${esc(entry.action || "Alteração")}</span><strong>${esc(entry.entity || "Dado")}</strong><time datetime="${esc(entry.at || "")}">${esc(activityTimeText(entry.at))}</time></div><strong class="activity-entry-name">${esc(entry.name || "Item sem nome")}</strong>${entry.detail ? `<small>${esc(entry.detail)}</small>` : ""}</article>`).join("")}</div>`;
  }

  const reportSections = {
    balances: "Patrimônio e saldos", finances: "Receitas, despesas e custo de vida",
    cards: "Cartões, limites e faturas", debts: "Dívidas, parcelamentos e recorrências ativas",
    receivables: "Valores a receber", investments: "Histórico de investimentos"
  };
  const reportPeriods = { month: "Mês atual", year: "Ano atual", last12: "Últimos 12 meses", all: "Todo o histórico", custom: "Período personalizado" };

  function reportInterval(preset, start, end, today) {
    const month = periodOf(today);
    const year = today.slice(0, 4);
    const monthEnd = period => addDateMonths(period + "-01", 0, 31);
    switch (preset) {
      case "month": return [month + "-01", monthEnd(month)];
      case "year": return [year + "-01-01", year + "-12-31"];
      case "last12": return [addMonths(month, -11) + "-01", monthEnd(month)];
      case "all": {
        const months = [...periodsAvailable(), ...(data.investmentHistory || []).map(i => periodOf(i.date)).filter(Boolean)].sort();
        return [months[0] + "-01", monthEnd(months.at(-1))];
      }
      case "custom":
        if (validISODate(start) && validISODate(end) && start <= end) return [start, end];
    }
    throw new Error("Informe uma data inicial e uma data final válida, igual ou posterior à inicial.");
  }

  function reportBalances() {
    const { primaryAccount, otherBalances, otherTotal, invested, netWorth } = overviewBalances();
    return {
      "Posição atual": { "Conta principal": primaryAccount ? bankName(primaryAccount.bankId) + " · " + primaryAccount.name : null,
        "Saldo principal (BRL)": reportMoney(primaryAccount?.amount ?? 0), "Outros saldos (BRL)": otherTotal,
        "Investimentos (BRL)": invested, "Saldo total (BRL)": netWorth },
      "Outras contas e carteira": otherBalances.map(i => ({ Conta: i.label, "Saldo (BRL)": reportMoney(i.amount) }))
    };
  }

  function reportMoney(value) {
    return value == null || value === "" ? null : fromCents(toCents(value));
  }

  function reportShare(item) {
    if (item.type !== "expense") return null;
    const amount = analyticsExpenseAmount(item);
    return !amount && normalizedAllocation(item) === "unknown" && !transactionReceivableIds(item).length ? null : reportMoney(amount);
  }

  function reportNature(item) {
    if (item.type !== "expense") return null;
    if (item.natureza === "Essencial" || item.natureza === "Estilo de vida") return item.natureza;
    const category = categoryById(item.category);
    const root = category.parentId ? categoryById(category.parentId) : category;
    if (root.group === "essential") return "Essencial";
    if (root.group === "lifestyle" || root.id === "other") return "Estilo de vida";
    return "Não classificado";
  }

  function reportPurchaseFields(item) {
    const kind = transactionKind(item);
    if (item.type !== "expense" || kind === "debit" || kind === "pix" || kind === "cash" || !(item.cardId || item.invoiceDueDate || kind === "credit")) return {};
    const date = !["month", "cycle"].includes(item.datePrecision) && validISODate(item.date) ? item.date : null;
    const card = data.creditLimits.find(c => c.id === cardKeyFor(item) && cardSupportsCredit(c));
    if (!card && !item.invoiceDueDate && kind !== "credit") return {};
    const due = validISODate(item.invoiceDueDate) ? item.invoiceDueDate : cardInvoiceCycle(card, date)?.dueDate;
    return { data_compra: date, competencia_fatura: due ? periodOf(due) : null };
  }

  function reportFinances(months, items) {
    const monthly = months.map(({ period, transactions, full }) => {
      const s = summarizeTransactions(period, transactions, full ? monthBase(period) : null);
      return { Competência: period, "Receitas (BRL)": s.income, "Despesas da Visão Geral (BRL)": s.expenses, Origem: s.status };
    });
    const expenses = items.filter(i => i.type === "expense");
    const stats = costOfLivingStats();
    return {
      "Resumo do período": {
        "Receitas (BRL)": monthly.some(i => i["Receitas (BRL)"] != null) ? sumMoney(monthly, i => i["Receitas (BRL)"]) : null,
        "Despesas da Visão Geral (BRL)": sumMoney(monthly, i => i["Despesas da Visão Geral (BRL)"]),
        "Valor integral das despesas detalhadas (BRL)": sumMoney(expenses, i => i.amount),
        "Minha parte nos detalhes classificados ou estimados (BRL)": sumMoney(expenses, analyticsExpenseAmount),
        "Despesas com parte pessoal estimada": expenses.filter(i => isEstimatedShare(i) && analyticsExpenseAmount(i) > 0).length,
        "Despesas sem parte pessoal informada": expenses.filter(i => reportShare(i) == null).length
      },
      "Despesas detalhadas por responsabilidade": [...new Set(expenses.map(ownershipLabel))].map(label => {
        const group = expenses.filter(i => ownershipLabel(i) === label);
        return { Divisão: label, "Valor integral (BRL)": sumMoney(group, i => i.amount),
          "Minha parte (BRL)": group.some(i => reportShare(i) != null) ? sumMoney(group, analyticsExpenseAmount) : null };
      }),
      "Resumo por competência": monthly,
      "Despesas detalhadas por natureza": ["Essencial", "Estilo de vida", "Não classificado"].map(natureza => {
        const group = expenses.filter(item => reportNature(item) === natureza);
        return { Natureza: natureza, Lançamentos: group.length, "Valor integral (BRL)": sumMoney(group, i => i.amount),
          "Minha parte (BRL)": group.length && group.every(i => reportShare(i) == null) ? null : sumMoney(group, analyticsExpenseAmount) };
      }),
      "Custo de vida atual": { "Dias com registros reais": stats.distinctDays, "Dias de registro que faltam": stats.remainingDays,
        "Média diária (BRL)": stats.daily, "Média semanal (BRL)": stats.weekly, "Média mensal (BRL)": stats.monthly }
    };
  }

  function reportCards(invoices, today) {
    const credits = creditTotals();
    const projected = [], recorded = [];
    for (const i of invoices) {
      const card = data.creditLimits.find(c => c.id === i.cardId);
      const status = invoiceStatusLabel(i);
      const row = { Cartão: card?.cardName || i.name, Banco: bankName(card?.bankId || i.bankId, i.account),
        Competência: periodOf(i.dueDate), Vencimento: i.monthOnly ? null : i.dueDate, Situação: status, "Valor (BRL)": effectivePayment(i) };
      const currentCycle = card && cardInvoiceDatesValid(card) ? cardInvoiceCycle(card, today) : null;
      const futureCycle = periodOf(i.dueDate) > periodOf(currentCycle?.dueDate || today);
      if (i.projected || (!i.paid && !i.historical && futureCycle)) projected.push(row);
      else recorded.push(row);
    }
    return {
      "Limites atuais": { "Total (BRL)": credits.total, "Utilizado (BRL)": credits.used, "Disponível (BRL)": credits.available },
      "Cartões por prioridade": data.creditLimits.map(c => ({ Cartão: c.cardName || c.name, Banco: bankName(c.bankId, c.name),
        Função: cardFunctionLabel(c),
        "Limite (BRL)": cardSupportsCredit(c) ? reportMoney(c.total) : null, "Utilizado (BRL)": cardSupportsCredit(c) ? reportMoney(c.used) : null, "Disponível (BRL)": cardSupportsCredit(c) ? reportMoney(c.available) : null })),
      "Totais de faturas no período": { "Registradas sem projeção (BRL)": sumMoney(recorded, r => r["Valor (BRL)"]),
        "Futuras ou com projeção (BRL)": sumMoney(projected, r => r["Valor (BRL)"]), "Total (BRL)": sumMoney(invoices, effectivePayment) },
      "Faturas fechadas e atuais": recorded, "Faturas futuras ou com parcelas previstas": projected
    };
  }

  function reportDebts(payments, startMonth, endMonth) {
    const totals = summarizePayments(payments);
    return {
      "Compromissos por vencimento": { "Previsto (BRL)": totals.planned, "Em aberto (BRL)": totals.open, "Pago (BRL)": totals.paid },
      "Contas e faturas do período": payments.map(i => ({ Nome: i.name, Competência: periodOf(i.dueDate),
        Vencimento: i.monthOnly ? null : i.dueDate, Situação: i.paid ? "Pago" : "Em aberto", "Valor (BRL)": effectivePayment(i) })),
      "Saldo atual dos parcelamentos": { "Restante (BRL)": installmentTotal(), "Sob minha responsabilidade (BRL)": installmentPersonalTotal() },
      "Parcelamentos com parcelas previstas no período": data.installments.filter(i => installmentEnd(i) >= startMonth && i.firstDueMonth <= endMonth)
        .map(i => ({ Nome: i.name, Responsável: i.owner || null, "Primeiro mês restante": i.firstDueMonth,
          "Último mês": installmentEnd(i), "Parcela (BRL)": reportMoney(i.monthlyAmount), "Parcelas restantes hoje": i.remainingCount })),
      "Recorrências ativas hoje": data.recurringExpenses.filter(i => i.active !== false).map(i => ({
        Nome: i.name, Início: i.startDate, Frequência: i.frequency === "annual" ? "Anual" : "Mensal",
        "Dia de cobrança": i.chargeDay, Pagamento: data.creditLimits.find(c => c.id === i.cardId)?.cardName || i.account || null,
        "Valor (BRL)": fromCents(i.amountCents ?? toCents(i.amount)) }))
    };
  }

  function reportReceivables(inRange, all) {
    const items = data.receivables.filter(i => i.dueDate ? inRange(i.dueDate) : all);
    const totals = receiveTotals(items);
    return { "Resumo por vencimento": { "Pendente (BRL)": totals.open, "Quitado (BRL)": fromCents(toCents(totals.all) - toCents(totals.open)),
      "Total (BRL)": totals.all }, "Devedores": items.map(i => ({ Responsável: i.person, Descrição: i.description,
        Vencimento: i.dueDate || null, Situação: i.paid ? "Quitado" : "Pendente", "Valor (BRL)": reportMoney(i.amount) })) };
  }

  function buildFinancialReport({ preset, start, end, sections, details }, today = localToday()) {
    if (!sections.length && !details) throw new Error("Selecione ao menos uma seção ou as movimentações detalhadas.");
    const [first, last] = reportInterval(preset, start, end, today);
    const inRange = date => date >= first && date <= last;
    const months = periodsAvailable().filter(p => p >= periodOf(first) && p <= periodOf(last)).map(period => {
      const full = first <= period + "-01" && last >= addDateMonths(period + "-01", 0, 31);
      const transactions = transactionsIn(period).filter(i => full || (!["month", "cycle"].includes(i.datePrecision) && inRange(i.date)));
      return { period, full, transactions };
    });
    const items = months.flatMap(m => m.transactions);
    const dueInRange = (m, i) => i.monthOnly ? m.full : inRange(i.dueDate);
    const result = { metadados: { geradoEm: new Date().toISOString(), dataLocal: today, moeda: "BRL", período: reportPeriods[preset],
      início: first, fim: last, critérios: "Saldos, limites, recorrências ativas e custo de vida refletem a posição atual. Fluxos seguem a competência ou o vencimento. Meses parciais incluem apenas registros com dia conhecido. Valores a receber sem vencimento entram em Todo o histórico. Parcelas e faturas também aparecem em compromissos e não devem ser somadas às despesas." }, seções: {} };
    for (const key of sections) {
      let section;
      switch (key) {
        case "balances": section = reportBalances(); break;
        case "finances": section = reportFinances(months, items); break;
        case "cards": section = reportCards(months.flatMap(m => commitmentsFor(m.period).invoices.filter(i => dueInRange(m, i))), today); break;
        case "debts": section = reportDebts(months.flatMap(m => paymentsFor(m.period).filter(i => dueInRange(m, i))), periodOf(first), periodOf(last)); break;
        case "receivables": section = reportReceivables(inRange, preset === "all"); break;
        case "investments": section = {
          "Posição dos investimentos hoje": { "Saldo consolidado (BRL)": investmentTotal() },
          "Ativos cadastrados": data.investmentAccounts.map(asset => ({
            Ativo: asset.name, Instituição: bankById(asset.institutionId)?.name || asset.institution || null,
            "Saldo atual (BRL)": reportMoney(investmentValue(asset)),
            "Taxa anual informada (%)": asset.returnRate == null || asset.returnRate === "" ? null : Number(asset.returnRate),
            Liquidez: asset.liquidity || asset.liquidez || null
          })),
          "Movimentações por data": [...(data.investmentHistory || [])].filter(i => inRange(i.date)).sort((a,b) => a.date.localeCompare(b.date))
          .map(i => ({ Data: i.date, Ativo: i.assetName, Tipo: i.type, Descrição: i.description, "Valor (BRL)": fromCents(i.amountCents) })) }; break;
        default: continue;
      }
      result.seções[reportSections[key]] = section;
    }
    if (details) result.seções["Movimentações detalhadas"] = { "Lançamentos do período": items.map(i => ({
      Competência: transactionPeriod(i), Data: ["month","cycle"].includes(i.datePrecision) ? null : i.date,
      ...reportPurchaseFields(i), natureza: reportNature(i),
      Tipo: i.type === "expense" ? "Despesa" : "Receita", Descrição: i.description, Categoria: i.type === "income" ? incomeKindLabel(i.incomeKind) : categoryLabel(i.category),
      Conta: i.account || null, Responsável: i.person || null, Divisão: ownershipLabel(i), "Valor integral (BRL)": reportMoney(i.amount),
      "Minha parte (BRL)": reportShare(i), "Parte estimada": Boolean(isEstimatedShare(i) && analyticsExpenseAmount(i) > 0)
    })) };
    return result;
  }

  function renderReportControls() {
    const today = localToday();
    const options = Object.entries(reportPeriods).map(([id, label]) => `<option value="${id}">${label}</option>`).join("");
    return `<section class="card settings-section report-card" id="financial-report" aria-labelledby="report-title">
      <div class="card-header"><div><h3 class="card-title" id="report-title">Exportar relatório financeiro</h3><p class="card-subtitle">Escolha o período e os dados para baixar ou copiar.</p></div></div>
      <div class="report-options"><label class="field">Período<select id="report-period">${options}</select></label>
      <label class="field">Formato<select id="report-format"><option value="pdf">PDF · relatório consolidado</option><option value="json">JSON · análise de dados</option><option value="md">Markdown · leitura e chat</option></select></label></div>
      <div class="report-options hidden" id="report-dates"><label class="field">Data inicial<input id="report-start" type="date" value="${periodOf(today)}-01" required></label>
      <label class="field">Data final<input id="report-end" type="date" value="${today}" required></label></div>
      <fieldset><legend>Seções do relatório</legend><div class="report-selection"><button class="card-link" type="button" data-action="report-select-all">Marcar todas</button>
      <button class="card-link" type="button" data-action="report-select-none">Desmarcar todas</button></div>
      <div class="report-sections">${Object.entries(reportSections).map(([key, label]) => `<label><input type="checkbox" name="report-section" value="${key}" checked> ${label}</label>`).join("")}</div></fieldset>
      <label class="report-details"><input id="report-details" type="checkbox" checked> Incluir movimentações detalhadas do período</label>
      <div class="toolbar"><button type="button" class="button button-primary" data-action="report-download">${icon("download")} Baixar arquivo</button>
      <button type="button" class="button button-light" data-action="download-month-pdf">${icon("download")} PDF do mês atual</button>
      <button type="button" class="button button-light" data-action="report-copy">${icon("copy")} Copiar para a área de transferência</button></div></section>`;
  }

  function markdownCell(value, key = "") {
    if (value == null) return "—";
    if (typeof value === "boolean") return value ? "Sim" : "Não";
    if (typeof value === "number" && key.endsWith("(BRL)")) return money(value);
    return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/[\\|`*_[\]~]/g, "\\$&").replace(/[\r\n]+/g, " ");
  }

  function reportMarkdown(report) {
    const m = report.metadados;
    const lines = ["# Relatório financeiro", "", `${m.período} · ${m.início} a ${m.fim}`, "",
      `Gerado em ${m.geradoEm} · Valores em ${m.moeda}`, "", m.critérios, ""];
    for (const [section, blocks] of Object.entries(report.seções)) {
      lines.push(`## ${section}`, "");
      for (const [title, block] of Object.entries(blocks)) {
        lines.push(`### ${title}`, "");
        if (Array.isArray(block)) {
          if (!block.length) lines.push("Nenhum registro.", "");
          else {
            const keys = [...new Set(block.flatMap(row => Object.keys(row)))];
            lines.push("| " + keys.join(" | ") + " |", "| " + keys.map(() => "---").join(" | ") + " |");
            for (const row of block) lines.push("| " + keys.map(k => markdownCell(row[k], k)).join(" | ") + " |");
            lines.push("");
          }
        } else {
          lines.push("| Indicador | Valor |", "| --- | --- |");
          for (const [k, v] of Object.entries(block)) lines.push(`| ${k} | ${markdownCell(v, k)} |`);
          lines.push("");
        }
      }
    }
    return lines.join("\n");
  }

  async function copyReportText(payload) {
    try {
      await navigator.clipboard.writeText(payload);
      return;
    } catch {
      const active = document.activeElement;
      const field = document.createElement("textarea");
      field.className = "report-clipboard";
      field.value = payload;
      document.body.appendChild(field);
      try {
        field.select();
        if (!document.execCommand("copy")) throw new Error("A cópia foi bloqueada pelo navegador. Use Baixar arquivo.");
      } finally {
        field.remove();
        active?.focus({ preventScroll: true });
      }
    }
  }

  async function downloadCurrentMonthPdf(period = view.month || periodOf(localToday())) {
    try {
      if (typeof cloudBridge.downloadFinancialReportPdf !== "function") {
        throw new Error("Exportação em PDF indisponível neste navegador.");
      }
      const start = `${period}-01`;
      const end = addDateMonths(start, 0, 31);
      const report = buildFinancialReport({
        preset: "custom",
        start,
        end,
        sections: Object.keys(reportSections),
        details: true
      }, localToday());
      report.metadados.período = monthText(period, true);
      await cloudBridge.downloadFinancialReportPdf(report, period);
      showToast(`Relatório PDF de ${monthText(period, true)} baixado`);
    } catch (error) {
      showToast(error.message || "Não foi possível gerar o PDF.", true);
    }
  }

  async function exportFinancialReport(action) {
    const root = $("#financial-report");
    const preset = $("#report-period", root).value;
    const format = $("#report-format", root).value;
    try {
      const report = buildFinancialReport({ preset, start: $("#report-start", root).value, end: $("#report-end", root).value,
        sections: $$("input[name='report-section']:checked", root).map(i => i.value), details: $("#report-details", root).checked });
      if (format === "pdf") {
        if (action !== "report-download") {
          showToast("O formato PDF está disponível apenas para download. Use Baixar arquivo.", true);
          return;
        }
        if (typeof cloudBridge.downloadFinancialReportPdf !== "function") {
          throw new Error("Exportação em PDF indisponível neste navegador.");
        }
        const slug = preset === "custom" ? `${report.metadados.início}_a_${report.metadados.fim}` : preset === "month" ? periodOf(report.metadados.dataLocal) : report.metadados.dataLocal;
        await cloudBridge.downloadFinancialReportPdf(report, slug);
        showToast("Relatório PDF baixado");
        return;
      }
      const payload = format === "json" ? JSON.stringify(report, null, 2) : reportMarkdown(report);
      if (action === "report-download") {
        downloadText(payload, `Relatorio-Financeiro-${report.metadados.dataLocal}.${format}`, format === "json" ? "application/json" : "text/markdown;charset=utf-8");
        showToast("Relatório baixado");
      } else {
        await copyReportText(payload);
        showToast("Relatório copiado");
      }
    } catch (error) {
      showToast(error.message || "Não foi possível exportar o relatório.", true);
    }
  }

  function categoryUsageCounts(categoryId, kind) {
    if (kind === "income") {
      return {
        transactions: data.transactions.filter((item) => item.type === "income" && item.incomeKind === categoryId).length,
        recurring: 0,
        budgets: 0
      };
    }
    return {
      transactions: data.transactions.filter((item) => item.type === "expense" && item.category === categoryId).length,
      recurring: data.recurringExpenses.filter((item) => item.category === categoryId).length,
      budgets: data.monthlyBudgets.filter((item) => item.categoryId === categoryId).length
    };
  }

  function renderCategorySettingsSection() {
    const activeTab = view.settingsCategoryTab === "income" ? "income" : "expense";
    const customExpense = expenseCategories().filter((item) => isCategoryCustom(item));
    const customIncome = incomeCategories();
    const visibleCustom = activeTab === "income" ? customIncome : customExpense;
    const defaultList = activeTab === "income"
      ? (cloudBridge.DEFAULT_INCOME_CATEGORIES || [{ id: "salary", name: "Salário", color: "#2c8a7a" }, { id: "other", name: "Outra receita", color: "#7f948e" }])
      : expenseCategories().filter((item) => !isCategoryCustom(item));

    const groupLabelOf = (cat) => {
      if (activeTab === "income") return "Receita personalizada";
      if (cat.parentId) return `Subcategoria de ${categoryById(cat.parentId).name}`;
      if (cloudBridge.categoryGroupLabel) return cloudBridge.categoryGroupLabel(cat.group);
      return cat.group === "essential" ? "Essencial" : cat.group === "lifestyle" ? "Estilo de vida" : "Outros";
    };

    const usageTextOf = (cat) => {
      const counts = categoryUsageCounts(cat.id, activeTab);
      const total = counts.transactions + counts.recurring + counts.budgets;
      if (!total) return "Sem vínculos";
      const parts = [];
      if (counts.transactions) parts.push(`${counts.transactions} lançamento(s)`);
      if (counts.recurring) parts.push(`${counts.recurring} recorrência(s)`);
      if (counts.budgets) parts.push(`${counts.budgets} limite(s)`);
      return parts.join(" · ");
    };

    const rows = visibleCustom.map((cat) => {
      const color = cat.color || (activeTab === "income" ? "#2c8a7a" : "#69a891");
      return `<div class="category-directory-row">
        <span class="category-color-dot" style="background:${esc(color)}" aria-hidden="true"></span>
        <div class="category-directory-copy">
          <strong>${esc(cat.name)}</strong>
          <small>${esc(groupLabelOf(cat))} · ${esc(usageTextOf(cat))}</small>
        </div>
        <div class="table-actions">
          <button type="button" class="small-action" data-action="edit-category" data-id="${esc(cat.id)}" aria-label="Editar ${esc(cat.name)}">${icon("edit")}</button>
          <button type="button" class="small-action danger" data-action="delete-category" data-id="${esc(cat.id)}" aria-label="Excluir ${esc(cat.name)}">${icon("trash")}</button>
        </div>
      </div>`;
    }).join("");

    const defaultChips = defaultList.map((cat) => `<span class="category-default-chip"><i style="background:${esc(cat.color || "#8c9994")}" aria-hidden="true"></i>${esc(cat.name)}</span>`).join("");

    return `<section class="card settings-section" id="categories-settings-section">
      <div class="card-header">
        <div>
          <h3 class="card-title">Categorias personalizadas</h3>
          <p class="card-subtitle">Crie, edite ou remova categorias próprias para despesas e receitas.</p>
        </div>
        <button type="button" class="button button-primary" data-action="add-category">${icon("plus")} Nova categoria</button>
      </div>
      <div class="tabs settings-category-tabs" role="tablist" aria-label="Filtrar categorias por tipo">
        <button type="button" role="tab" aria-selected="${activeTab === "expense"}" class="tab-button${activeTab === "expense" ? " active" : ""}" data-settings-category-tab="expense">Despesas (${customExpense.length})</button>
        <button type="button" role="tab" aria-selected="${activeTab === "income"}" class="tab-button${activeTab === "income" ? " active" : ""}" data-settings-category-tab="income">Receitas (${customIncome.length})</button>
      </div>
      <div class="category-directory">${rows || `<div class="empty-inline">Nenhuma categoria personalizada de ${activeTab === "income" ? "receita" : "despesa"} cadastrada ainda.</div>`}</div>
      <details class="category-defaults-details">
        <summary>Categorias padrão do app (${defaultList.length})</summary>
        <div class="category-default-chips">${defaultChips}</div>
      </details>
    </section>`;
  }

  function renderSettings() {
    const banks = data.banks.map((bank) => {
      const accountCount = data.bankAccounts.filter((item) => item.bankId === bank.id).length;
      const cardCount = data.creditLimits.filter((item) => item.bankId === bank.id).length;
      const investmentCount = data.investmentAccounts.filter((item) => item.institutionId === bank.id).length;
      return `<div class="bank-directory-row">${bankLogoMarkup(bank.name)}<div class="bank-directory-copy"><strong>${esc(bank.name)}</strong><small>${accountCount} conta(s) · ${cardCount} cartão(ões) · ${investmentCount} investimento(s)</small></div><div class="table-actions"><button class="small-action" data-action="edit-bank" data-id="${esc(bank.id)}" aria-label="Editar ${esc(bank.name)}">${icon("edit")}</button><button class="small-action danger" data-action="delete-bank" data-id="${esc(bank.id)}" aria-label="Excluir ${esc(bank.name)}">${icon("trash")}</button></div></div>`;
    }).join("");
    const localModeCard = isLocalOnly
      ? `<section class="card settings-section local-settings-card"><div class="card-header"><div><h3 class="card-title">Armazenamento local</h3><p class="card-subtitle">Modo local · Dados salvos apenas neste navegador.</p></div><button class="button button-primary" type="button" data-action="request-login">${icon("login")} Fazer login / Sincronizar na nuvem</button></div><p class="soft-note">Seus dados locais continuam intactos ao abrir a tela de login. Para manter cópias em outros dispositivos, entre com uma conta ou exporte um backup JSON.</p></section>`
      : "";
    const pwaState = cloudBridge.getPWAInstallState?.() || { isInstallable: false, isInstalled: false, isIOS: false };
    const pwaInstallCard = !pwaState.isInstalled && (pwaState.isInstallable || pwaState.isIOS)
      ? `<section class="card settings-section"><div class="card-header"><div><h3 class="card-title">Aplicativo</h3><p class="card-subtitle">Instale o Finanças no seu dispositivo para abrir em tela cheia com experiência nativa.</p></div><button class="button button-light" type="button" data-action="install-pwa">${icon("download")} Instalar aplicativo no dispositivo</button></div></section>`
      : "";
    const dangerTitle = isLocalOnly
      ? "Apagar todos os dados salvos neste navegador"
      : "Apagar todos os dados deste app na nuvem e neste navegador";
    const dangerDesc = isLocalOnly
      ? "Contas, cartões, faturas, recorrências e lançamentos locais serão removidos permanentemente."
      : "Contas, cartões, faturas, recorrências e lançamentos serão removidos de todos os seus dispositivos.";
    const lastBackupLabel = cloudBridge.formatLastBackupLabel?.(backupMeta.lastBackupAt) || "Nenhum backup realizado ainda";
    const lastBackupDateTime = cloudBridge.formatBackupDateTime?.(backupMeta.lastBackupAt) || "";
    const isBackupOverdue = Boolean(cloudBridge.isBackupOverdueAlert?.(backupMeta.lastBackupAt, hasFinancialData()));
    const backupDays = cloudBridge.daysSinceBackup?.(backupMeta.lastBackupAt);
    const backupStatusIcon = isBackupOverdue ? "warning" : backupMeta.lastBackupAt ? "cloud-done" : "schedule";
    const driveAutoDue = !isLocalOnly && Boolean(cloudBridge.isAutoBackupDue?.(backupMeta.autoBackupFrequency, backupMeta.lastBackupAt));
    const driveHasToken = Boolean(cloudBridge.hasDriveToken?.());
    const driveExcessCount = Math.max(0, driveLastBackupFiles.length - 10);
    const driveSectionMarkup = isLocalOnly
      ? `<p class="backup-drive-note">${icon("info")} <span>Para salvar backups no Google Drive ou ativar o backup automático periódico, entre com sua conta Google.</span></p>`
      : `<div class="backup-auto-row">
          <div class="backup-auto-copy">
            <strong>Backup automático no Google Drive</strong>
            <small>${backupMeta.autoBackupFrequency === "off"
              ? "Desativado. Você ainda pode enviar cópias manualmente a qualquer momento."
              : driveAutoDue && !driveHasToken
                ? "Backup periódico vencido. Clique em “Salvar no Google Drive” para autorizar esta sessão e enviar agora."
                : "Quando ativado e conectado com sua conta Google, envia uma cópia em segundo plano ao abrir o app se o prazo estiver vencido."}</small>
          </div>
          <label class="backup-auto-select-wrap" for="auto-backup-frequency">
            <span class="sr-only">Frequência do backup automático no Google Drive</span>
            <select id="auto-backup-frequency" name="auto-backup-frequency">
              <option value="off"${backupMeta.autoBackupFrequency === "off" ? " selected" : ""}>Desativado</option>
              <option value="weekly"${backupMeta.autoBackupFrequency === "weekly" ? " selected" : ""}>Semanal (a cada 7 dias)</option>
              <option value="monthly"${backupMeta.autoBackupFrequency === "monthly" ? " selected" : ""}>Mensal (a cada 30 dias)</option>
            </select>
          </label>
        </div>
        ${driveLastError ? `<p class="backup-drive-error">${icon("warning")} <span>${esc(driveLastError)}</span></p>` : ""}
        ${driveLastBackupFiles.length ? `<div class="backup-drive-files-row">
          <span>${icon("folder")} <strong>Finanças - Backups</strong> · ${driveLastBackupFiles.length} arquivo(s) encontrado(s)</span>
          ${driveExcessCount > 0 ? `<button type="button" class="button button-light" data-action="prune-drive-backups">${icon("trash")} Limpar antigos (manter 10)</button>` : ""}
        </div>` : ""}`;
    const driveButtonMarkup = isLocalOnly
      ? ""
      : `<button type="button" class="button button-primary" data-action="backup-drive"${driveUploading ? " disabled" : ""}>${icon("cloud-upload")} ${driveUploading ? "Enviando ao Drive…" : "Salvar no Google Drive"}</button>`;
    return `<section class="page-intro"><div><h2>Configurações</h2><p>Personalize a aparência e cuide dos seus dados e instituições.</p></div></section>
      ${localModeCard}
      ${pwaInstallCard}
      <section class="card settings-section"><div class="card-header"><div><h3 class="card-title">Aparência</h3><p class="card-subtitle">Escolha como o app será exibido neste navegador.</p></div></div>${themeSegments(data.theme, [["light","Claro"],["dark","Escuro"],["system","Sistema"]])}</section>
      <section class="card settings-section app-activity-section"><div class="card-header"><div><h3 class="card-title">Atividade no app</h3><p class="card-subtitle">A ação mais recente aparece primeiro, com os dados adicionados, alterados ou excluídos.</p></div></div>${renderActivityLog()}</section>
      <section class="card settings-section"><div class="card-header"><div><h3 class="card-title">Bancos e instituições</h3><p class="card-subtitle">Cadastre cada instituição uma vez e escolha-a em contas, cartões e investimentos.</p></div><button class="button button-primary" data-action="add-bank">${icon("plus")} Novo banco</button></div><div class="bank-directory">${banks || `<div class="empty-inline">Nenhuma instituição cadastrada.</div>`}</div></section>
      ${renderCategorySettingsSection()}
      ${renderAlertsAndRulesSettingsSection()}
      <section class="card settings-section" id="backup-settings-section"><div class="card-header"><div><h3 class="card-title">Cópia e restauração</h3><p class="card-subtitle">Exporte seus registros localmente ou envie para uma pasta dedicada no seu Google Drive.</p></div></div>
        <div class="backup-status-row${isBackupOverdue ? " is-overdue" : backupMeta.lastBackupAt ? " is-ok" : ""}">
          ${icon(backupStatusIcon)}
          <div class="backup-status-copy">
            <strong>${esc(lastBackupLabel)}</strong>
            <span>${lastBackupDateTime ? `Data e hora: ${esc(lastBackupDateTime)}${backupDays != null && backupDays >= 15 ? " · Recomendamos fazer uma nova cópia de segurança." : ""}` : "Baixe um arquivo JSON ou salve no Google Drive para começar a acompanhar a frequência."}</span>
          </div>
        </div>
        <div class="toolbar settings-backup-actions"><button class="button button-light" data-action="export-backup">${icon("download")} Baixar backup JSON</button>${driveButtonMarkup}<button class="button button-light" data-action="import-backup">${icon("upload")} Restaurar backup</button></div>
        ${driveSectionMarkup}
        <p class="soft-note">O arquivo preserva as coleções financeiras, as preferências, a ordem dos cartões, os ciclos ignorados e o histórico de atividade.</p>
      </section>
      ${renderReportControls()}
      <section class="card settings-section danger-zone"><div class="card-header"><div><h3 class="card-title">Zona de Perigo</h3><p class="card-subtitle">A exclusão de todos os dados é permanente.</p></div></div><div class="danger-zone-content"><div class="danger-zone-copy"><strong>${dangerTitle}</strong><span>${dangerDesc}</span></div><button class="button button-danger" type="button" data-action="start-delete-confirmation">${icon("trash")} Apagar todos os dados</button></div></section>`;
  }

  function renderAlertsAndRulesSettingsSection() {
    const notifPerm = browserNotificationStatus();
    const notifEnabled = Boolean(budgetAlertSettings.browserNotifications && notifPerm === "granted");
    const notifHint = notifPerm === "unsupported"
      ? "Este navegador não suporta notificações do sistema."
      : notifPerm === "denied"
        ? "Permissão bloqueada no navegador. Libere nas configurações do site para receber avisos."
        : notifEnabled
          ? "Ativadas · avisos enviados quando o teto atingir o alerta ou for ultrapassado."
          : "Desativadas · ative para receber alertas mesmo fora da aba.";
    const thresholdOptions = [50, 60, 70, 75, 80, 85, 90, 95];
    const uncategorizedMatches = typeof cloudBridge.applyRulesToTransactions === "function"
      ? cloudBridge.applyRulesToTransactions(data.transactions, categoryRules, expenseCategoryIdSet()).updatedCount
      : 0;
    const rulesHtml = categoryRules.length
      ? `<div class="settings-rules-list">${categoryRules.map((rule) => `
          <div class="settings-rule-row">
            <div class="settings-rule-copy">
              <strong>${esc(rule.keyword)}</strong>
              <small>${esc(categoryLabel(rule.categoryId))}${rule.natureza ? ` · ${esc(rule.natureza)}` : ""}</small>
            </div>
            <button type="button" class="small-action danger" data-action="delete-category-rule" data-id="${esc(rule.id)}" aria-label="Remover regra ${esc(rule.keyword)}">${icon("trash")}</button>
          </div>`).join("")}</div>`
      : `<div class="empty-inline">Nenhuma regra cadastrada ainda. Adicione palavras-chave como “Uber”, “iFood” ou “Mix Mateus”.</div>`;
    return `<section class="card settings-section" id="alerts-rules-settings-section">
      <div class="card-header">
        <div>
          <h3 class="card-title">Alertas de orçamento</h3>
          <p class="card-subtitle">Defina quando avisar sobre o teto mensal e ative notificações no navegador.</p>
        </div>
      </div>
      <div class="settings-alert-grid">
        <div class="settings-alert-row">
          <div>
            <strong>Percentual de alerta</strong>
            <small>Mostra o aviso visual ao atingir este percentual do teto mensal ou de uma categoria.</small>
          </div>
          <label class="backup-auto-select-wrap" for="budget-alert-threshold">
            <span class="sr-only">Percentual de alerta do teto de gastos</span>
            <select id="budget-alert-threshold" aria-label="Percentual de alerta do teto de gastos">
              ${thresholdOptions.map((pct) => `<option value="${pct}"${budgetAlertSettings.warningThresholdPct === pct ? " selected" : ""}>${pct}%</option>`).join("")}
            </select>
          </label>
        </div>
        <div class="settings-alert-row">
          <div>
            <strong>Notificações do navegador</strong>
            <small>${esc(notifHint)}</small>
          </div>
          <button type="button" class="button ${notifEnabled ? "button-primary" : "button-light"}" data-action="toggle-browser-notifications"${notifPerm === "unsupported" ? " disabled" : ""}>${notifEnabled ? "Ativadas" : notifPerm === "denied" ? "Bloqueadas" : "Ativar avisos"}</button>
        </div>
      </div>
      <div class="settings-rules-divider"></div>
      <div class="card-header settings-rules-head">
        <div>
          <h3 class="card-title">Regras automáticas de categoria</h3>
          <p class="card-subtitle">Classificam nomes repetidos automaticamente em novos lançamentos e em lote.</p>
        </div>
        ${categoryRules.length ? `<button type="button" class="button button-light" data-action="apply-category-rules-now">${icon("spark")} Aplicar regras${uncategorizedMatches ? ` (${uncategorizedMatches})` : ""}</button>` : ""}
      </div>
      <form class="settings-rule-form" data-form="category-rule">
        <input type="text" name="keyword" placeholder="Palavra-chave (ex.: iFood, Uber)" aria-label="Palavra-chave da regra" required>
        <select name="categoryId" aria-label="Categoria da regra" required>
          <option value="">Escolha a categoria</option>
          ${expenseCategories().filter((cat) => cat.id !== "uncategorized").map((cat) => `<option value="${esc(cat.id)}">${esc(categoryLabel(cat.id))}</option>`).join("")}
        </select>
        <select name="natureza" aria-label="Natureza opcional da regra">
          <option value="">Natureza (opcional)</option>
          <option value="Essencial">Essencial</option>
          <option value="Estilo de vida">Estilo de vida</option>
        </select>
        <button type="submit" class="button button-primary">${icon("plus")} Adicionar</button>
      </form>
      ${rulesHtml}
    </section>`;
  }

  function purchaseSimulationMarkup(period, spent, budgetTotal) {
    const amount = view.purchaseAmount.trim() ? parseAmount(view.purchaseAmount) : NaN;
    const installments = Number(view.purchaseInstallments || 1);
    const valid = Number.isFinite(amount) && amount > 0 && Number.isInteger(installments) && installments > 0;
    const monthly = valid ? fromCents(Math.round(toCents(amount) / installments)) : null;
    const available = budgetTotal ? fromCents(toCents(budgetTotal) - toCents(spent)) : null;
    const after = monthly != null && available != null ? fromCents(toCents(available) - toCents(monthly)) : null;
    const ratio = monthly != null && summaryFor(period).income > 0 ? monthly / summaryFor(period).income * 100 : null;
    return `<div class="purchase-result ${valid ? "has-result" : ""}">${valid ? `<div><span>Parcela estimada</span><strong>${money(monthly)}${installments > 1 ? ` × ${installments}` : " à vista"}</strong></div><div><span>Saldo dos limites definidos depois da compra</span><strong>${after == null ? "Defina um limite" : after >= 0 ? `Restariam ${money(after)}` : `Passaria ${money(Math.abs(after))} do limite`}</strong></div><div><span>Parcela sobre a renda registrada</span><strong>${ratio == null ? "Sem renda informada" : `${ratio.toFixed(1).replace(".", ",")}%`}</strong></div>` : `<p>Informe o valor e a quantidade de parcelas para ver uma estimativa. A simulação não cria um lançamento.</p>`}</div>`;
  }

  function planningChartCards(period, budgets, forecastPeriods) {
    const compareRows = budgets.map((item) => {
      const cat = categoryById(item.categoryId);
      const limitCents = Math.max(0, toCents(item.limit || 0));
      const usedCents = Math.max(0, toCents(categorySpendFor(period, item.categoryId)));
      const maxCents = Math.max(1, limitCents, usedCents);
      const over = usedCents > limitCents && limitCents > 0;
      const pct = limitCents > 0 ? Math.round((usedCents / limitCents) * 100) : 0;
      return `<div class="budget-compare-row">
        <div class="budget-compare-head"><strong>${esc(cat.name)}</strong><span class="${over ? "is-over" : ""}">${money(fromCents(usedCents))} / ${money(fromCents(limitCents))} (${pct}%)</span></div>
        <div class="budget-compare-bars">
          <div class="budget-compare-track"><span class="budget-bar-limit" style="width:${(limitCents / maxCents) * 100}%"></span></div>
          <div class="budget-compare-track"><span class="budget-bar-actual ${over ? "is-over" : ""}" style="width:${(usedCents / maxCents) * 100}%"></span></div>
        </div>
      </div>`;
    }).join("");

    const results = forecastPeriods.map((m) => forecastFor(m)).filter((r) => r.income != null).map((r) => ({
      period: r.period,
      incomeCents: toCents(r.income || 0),
      expenseCents: toCents(r.expenses || 0),
      deltaCents: toCents(r.income) - toCents(r.expenses || 0),
      status: r.status
    }));
    const maxAbs = Math.max(0, ...results.map((r) => Math.abs(r.deltaCents)));
    const axisAbs = maxAbs > 0 ? chartNiceMaxCents(maxAbs) : 10000;
    const statusLabelOf = (status) => (status === "projeção" ? "Previsão" : status === "parcial" ? "Parcial" : "Registrado");
    const defaultResult = results.find((r) => r.period === period) || results.at(-1);
    const divergingReadoutHtml = (r) => {
      if (!r) return "";
      const pos = r.deltaCents >= 0;
      const sign = r.deltaCents === 0 ? "" : pos ? "+" : "−";
      const deltaClass = r.deltaCents > 0 ? "is-pos" : r.deltaCents < 0 ? "is-neg" : "";
      return `<strong>${esc(monthText(r.period, true))}</strong> · <span class="trend-readout-delta ${deltaClass}">${sign}${money(fromCents(Math.abs(r.deltaCents)))}</span> · Receitas <b>${money(fromCents(r.incomeCents))}</b> · Despesas <b>${money(fromCents(r.expenseCents))}</b> · <span class="diverging-readout-status">${esc(statusLabelOf(r.status))}</span>`;
    };
    const divergingMarkup = results.length ? `<div class="diverging-chart" role="group" aria-label="Resultado estimado mês a mês">
      <div class="diverging-y"><span>+${esc(formatAxisMoney(fromCents(axisAbs)))}</span><span>R$ 0</span><span>−${esc(formatAxisMoney(fromCents(axisAbs)))}</span></div>
      <div class="diverging-stage">
        <div class="diverging-gridline is-top" aria-hidden="true"></div>
        <div class="diverging-zero" aria-hidden="true"></div>
        <div class="diverging-gridline is-bottom" aria-hidden="true"></div>
        <div class="diverging-cols">
          ${results.map((r) => {
            const pct = r.deltaCents === 0 ? 0 : Math.min(72, Math.max(8, (Math.abs(r.deltaCents) / axisAbs) * 72));
            const pos = r.deltaCents >= 0;
            const sign = r.deltaCents === 0 ? "" : pos ? "+" : "−";
            const compactVal = `${sign}${formatAxisMoney(fromCents(Math.abs(r.deltaCents)))}`;
            const fullDelta = `${sign}${money(fromCents(Math.abs(r.deltaCents)))}`;
            const isSelected = Boolean(defaultResult && r.period === defaultResult.period);
            const aria = `${monthText(r.period, true)}: resultado ${fullDelta}, receitas ${money(fromCents(r.incomeCents))}, despesas ${money(fromCents(r.expenseCents))}, ${statusLabelOf(r.status)}`;
            const barClass = r.deltaCents === 0 ? "is-zero" : pos ? "is-pos" : "is-neg";
            const topContent = pos
              ? `<em class="diverging-val is-pos">${esc(compactVal)}</em><span class="diverging-bar ${barClass}" style="height:${r.deltaCents === 0 ? 3 : pct}%"></span>`
              : "";
            const bottomContent = !pos
              ? `<span class="diverging-bar ${barClass}" style="height:${pct}%"></span><em class="diverging-val is-neg">${esc(compactVal)}</em>`
              : "";
            return `<button type="button" class="diverging-col ${r.period === period ? "is-current" : ""} ${isSelected ? "is-selected" : ""}" data-diverging-hit="${esc(r.period)}" data-diverging-readout-html="${esc(divergingReadoutHtml(r))}" aria-label="${esc(aria)}" aria-pressed="${isSelected ? "true" : "false"}">
              <div class="diverging-half is-top">${topContent}</div>
              <div class="diverging-half is-bottom">${bottomContent}</div>
              <small>${esc(shortMonthText(r.period, true))}</small>
            </button>`;
          }).join("")}
        </div>
      </div>
    </div>
    <div class="trend-readout diverging-readout" data-diverging-readout aria-live="polite">${divergingReadoutHtml(defaultResult)}</div>` : `<div class="empty-inline">Informe receitas nos meses para visualizar o resultado estimado.</div>`;

    const budgetCompareCard = budgets.length ? `<section class="card">
        <div class="card-header"><div><h3 class="card-title">Limites vs. gasto real</h3><p class="card-subtitle">Comparativo por categoria em ${esc(monthText(period, true))}.</p></div><div class="forecast-legend compact"><span class="b-limit"><i></i>Limite</span><span class="b-actual"><i></i>Real</span></div></div>
        <div class="budget-compare-list">${compareRows}</div>
      </section>` : "";

    const divergingCard = results.length ? `<section class="card" data-diverging-card>
        <div class="card-header"><div><h3 class="card-title">Resultado estimado mês a mês</h3><p class="card-subtitle">Saldo positivo acima da linha zero e déficit abaixo. Passe o mouse ou toque para detalhar.</p></div></div>
        ${divergingMarkup}
      </section>` : "";

    return {
      budgetCompareCard,
      divergingCard,
      hasResults: results.length > 0
    };
  }

  function appendGoalHistory(goal, amountCents, type = "snapshot") {
    if (!goal) return;
    const today = localToday();
    const cents = Math.max(0, Math.round(Number(amountCents) || 0));
    const list = Array.isArray(goal.history)
      ? goal.history.filter((entry) => entry && /^\d{4}-\d{2}-\d{2}$/.test(entry.date || ""))
      : [];
    const existingIdx = list.findIndex((entry) => entry.date === today);
    const nextEntry = { date: today, amountCents: cents, type };
    if (existingIdx >= 0) list[existingIdx] = nextEntry;
    else list.push(nextEntry);
    list.sort((a, b) => a.date.localeCompare(b.date));
    goal.history = list;
  }

  function fallbackGoalProgressSeries(input) {
    const currentCents = Math.max(0, Math.round(Number(input.currentCents) || 0));
    const targetCents = Math.max(0, Math.round(Number(input.targetCents) || 0));
    const monthlyCents = Math.max(0, Math.round(Number(input.monthlyContributionCents) || 0));
    const todayIso = /^\d{4}-\d{2}-\d{2}$/.test(input.todayIso || "") ? input.todayIso : localToday();
    const currentPeriod = todayIso.slice(0, 7);
    const duePeriod = input.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(input.dueDate) ? input.dueDate.slice(0, 7) : null;
    const byDate = new Map();
    for (const entry of input.history || []) {
      if (!entry || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date || "")) continue;
      byDate.set(entry.date, Math.max(0, Math.round(Number(entry.amountCents) || 0)));
    }
    const actualPoints = [...byDate.keys()].sort().map((date) => ({
      date,
      period: date.slice(0, 7),
      amountCents: byDate.get(date) || 0,
      isProjected: false
    }));
    if (!actualPoints.length) {
      actualPoints.push({ date: todayIso, period: currentPeriod, amountCents: currentCents, isProjected: false });
    } else {
      const last = actualPoints[actualPoints.length - 1];
      if (last.date === todayIso) last.amountCents = currentCents;
      else if (last.date < todayIso && last.amountCents !== currentCents) {
        actualPoints.push({ date: todayIso, period: currentPeriod, amountCents: currentCents, isProjected: false });
      }
    }
    const projectedPoints = [];
    let reachedTargetPeriod = currentCents >= targetCents && targetCents > 0 ? currentPeriod : null;
    if (monthlyCents > 0 && targetCents > 0 && currentCents < targetCents) {
      let running = currentCents;
      for (let m = 1; m <= 24; m += 1) {
        running = Math.min(targetCents, running + monthlyCents);
        const nextPeriod = addMonths(currentPeriod, m);
        projectedPoints.push({ date: `${nextPeriod}-01`, period: nextPeriod, amountCents: running, isProjected: true });
        if (running >= targetCents) {
          reachedTargetPeriod = nextPeriod;
          break;
        }
      }
    }
    const points = [...actualPoints, ...projectedPoints];
    const peak = Math.max(targetCents, currentCents, ...points.map((p) => p.amountCents));
    return {
      points,
      actualPoints,
      projectedPoints,
      maxCents: peak > 0 ? peak : 10000,
      hasHistory: actualPoints.length >= 2,
      hasProjection: projectedPoints.length > 0,
      reachedTargetPeriod,
      targetCents,
      currentCents,
      duePeriod
    };
  }

  function renderGoalProgressChart(goal, current) {
    const input = {
      currentCents: toCents(current),
      targetCents: toCents(goal.target || 0),
      monthlyContributionCents: toCents(goal.monthlyContribution || 0),
      dueDate: goal.dueDate || "",
      todayIso: localToday(),
      history: Array.isArray(goal.history) ? goal.history : [],
      maxProjectedMonths: 24
    };
    const series = cloudBridge.computeGoalProgressSeries
      ? cloudBridge.computeGoalProgressSeries(input)
      : fallbackGoalProgressSeries(input);
    const pts = series.points;
    if (!pts.length) return "";

    const axisMaxCents = chartNiceMaxCents(Math.max(10000, series.maxCents));
    const W = 480;
    const H = 112;
    const padX = 12;
    const padY = 12;
    const innerW = W - padX * 2;
    const innerH = H - padY * 2;
    const baseY = padY + innerH;
    const xOf = (idx) => (pts.length > 1 ? padX + (innerW / (pts.length - 1)) * idx : padX + innerW / 2);
    const yOf = (cents) => baseY - Math.min(1, Math.max(0, cents) / axisMaxCents) * innerH;

    const actualCount = series.actualPoints.length;
    const lastActualIdx = Math.max(0, actualCount - 1);
    const targetY = series.targetCents > 0 ? yOf(series.targetCents) : null;

    let actualLinePath = "";
    let actualAreaPath = "";
    if (actualCount >= 2) {
      actualLinePath = series.actualPoints
        .map((p, idx) => `${idx === 0 ? "M" : "L"} ${xOf(idx).toFixed(1)} ${yOf(p.amountCents).toFixed(1)}`)
        .join(" ");
      actualAreaPath = `${actualLinePath} L ${xOf(lastActualIdx).toFixed(1)} ${baseY.toFixed(1)} L ${xOf(0).toFixed(1)} ${baseY.toFixed(1)} Z`;
    }

    let projLinePath = "";
    if (series.projectedPoints.length > 0) {
      const startPt = series.actualPoints[lastActualIdx];
      const segs = [`M ${xOf(lastActualIdx).toFixed(1)} ${yOf(startPt.amountCents).toFixed(1)}`];
      series.projectedPoints.forEach((p, idx) => {
        segs.push(`L ${xOf(actualCount + idx).toFixed(1)} ${yOf(p.amountCents).toFixed(1)}`);
      });
      projLinePath = segs.join(" ");
    }

    const readoutHtml = (p, idx) => {
      const valText = money(fromCents(p.amountCents));
      const pct = series.targetCents > 0 ? Math.min(999, Math.round((p.amountCents / series.targetCents) * 100)) : 0;
      const dateLbl = p.isProjected ? shortMonthText(p.period, true) : dateText(p.date);
      const status = p.isProjected
        ? "Projeção sem rendimento"
        : idx === lastActualIdx
          ? "Saldo atual"
          : "Registrado";
      return `<strong>${esc(dateLbl)}</strong> · <b>${esc(valText)}</b> (${pct}%) · <span>${esc(status)}</span>`;
    };

    const hitWidth = pts.length > 1 ? Math.max(4, Math.min(22, 100 / pts.length)) : 100;
    const hits = pts.map((p, idx) => {
      const xPct = (xOf(idx) / W) * 100;
      const yPct = (yOf(p.amountCents) / H) * 100;
      const isCurrent = idx === lastActualIdx;
      const isFirstOrLast = idx === 0 || idx === pts.length - 1;
      const isMinor = p.isProjected && series.projectedPoints.length > 6 && !isFirstOrLast && ((idx - lastActualIdx) % 3 !== 0);
      const aria = `${p.isProjected ? shortMonthText(p.period, true) : dateText(p.date)}: ${money(fromCents(p.amountCents))} (${p.isProjected ? "projeção" : "realizado"})`;
      return `<button type="button" class="goal-hit ${isCurrent ? "is-selected" : ""}" style="left:${xPct.toFixed(2)}%;width:${hitWidth.toFixed(2)}%" data-goal-hit="${idx}" data-goal-readout-html="${esc(readoutHtml(p, idx))}" aria-label="${esc(aria)}">
        <span class="goal-guide" aria-hidden="true"></span>
        <i class="goal-dot ${p.isProjected ? "is-proj" : "is-actual"} ${isCurrent ? "is-current" : ""} ${isMinor ? "is-minor" : ""}" style="top:${yPct.toFixed(2)}%" aria-hidden="true"></i>
      </button>`;
    }).join("");

    // Spaced MM/AA labels (max 3 labels so they never glue or clip on 390px mobile)
    const labelIndices = [];
    if (pts.length === 1) {
      labelIndices.push(0);
    } else if (pts.length === 2) {
      labelIndices.push(0, 1);
    } else {
      labelIndices.push(0);
      const lastActualRatio = lastActualIdx / (pts.length - 1);
      const midIdx = lastActualRatio >= 0.24 && lastActualRatio <= 0.76
        ? lastActualIdx
        : Math.floor((pts.length - 1) / 2);
      if (midIdx > 0 && midIdx < pts.length - 1) labelIndices.push(midIdx);
      labelIndices.push(pts.length - 1);
    }
    const xLabels = labelIndices.map((idx) => {
      const p = pts[idx];
      const xPct = (xOf(idx) / W) * 100;
      const edgeClass = pts.length === 1
        ? ""
        : idx === 0
          ? "is-first"
          : idx === pts.length - 1
            ? "is-last"
            : "";
      const isCurrent = idx === lastActualIdx;
      return `<span class="goal-x-label ${edgeClass} ${isCurrent ? "is-current" : ""}" style="left:${xPct.toFixed(2)}%">${esc(shortMonthText(p.period, true))}</span>`;
    }).join("");

    let trackNote = "";
    if (series.targetCents > 0 && series.currentCents >= series.targetCents) {
      trackNote = `<span class="goal-track-note is-ok">Meta atingida</span>`;
    } else if (series.duePeriod && series.reachedTargetPeriod) {
      const onTrack = series.reachedTargetPeriod <= series.duePeriod;
      trackNote = `<span class="goal-track-note ${onTrack ? "is-ok" : "is-warn"}">${onTrack ? "No prazo" : "Após o prazo"} · ${esc(shortMonthText(series.reachedTargetPeriod, true))}</span>`;
    }

    const hintText = !series.hasHistory && !series.hasProjection
      ? "Use “Guardei” ou defina um aporte mensal para ver a evolução."
      : !series.hasHistory
        ? "O histórico real se forma conforme seus próximos registros."
        : "";

    return `<div class="goal-chart">
      <div class="goal-chart-head">
        <div class="goal-chart-legend">
          <span><i class="goal-leg-line is-actual"></i>Realizado</span>
          ${series.hasProjection ? `<span><i class="goal-leg-line is-proj"></i>Projeção</span>` : ""}
          ${series.targetCents > 0 ? `<span><i class="goal-leg-line is-target"></i>Meta</span>` : ""}
        </div>
        ${trackNote}
      </div>
      <div class="goal-chart-wrap" role="img" aria-label="Evolução temporal da meta ${esc(goal.name)}">
        <div class="goal-chart-y"><span>${esc(formatAxisMoney(fromCents(axisMaxCents)))}</span><span>${esc(formatAxisMoney(fromCents(axisMaxCents / 2)))}</span><span>R$ 0</span></div>
        <div class="goal-chart-main">
          <div class="goal-chart-plot">
            <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="goal-chart-svg" aria-hidden="true">
              <line x1="0" y1="${padY}" x2="${W}" y2="${padY}" class="svg-gridline" />
              <line x1="0" y1="${padY + innerH / 2}" x2="${W}" y2="${padY + innerH / 2}" class="svg-gridline" />
              <line x1="0" y1="${baseY}" x2="${W}" y2="${baseY}" class="svg-gridline is-base" />
              ${targetY != null ? `<line x1="0" y1="${targetY.toFixed(1)}" x2="${W}" y2="${targetY.toFixed(1)}" class="svg-line-goal-target" />` : ""}
              ${actualAreaPath ? `<path d="${actualAreaPath}" class="svg-area-goal-actual" />` : ""}
              ${projLinePath ? `<path d="${projLinePath}" class="svg-line-goal-proj" />` : ""}
              ${actualLinePath ? `<path d="${actualLinePath}" class="svg-line-goal-actual" />` : ""}
            </svg>
            <div class="goal-chart-overlay">${hits}</div>
          </div>
          <div class="goal-x-axis" aria-hidden="true">${xLabels}</div>
        </div>
      </div>
      <div class="goal-readout" data-goal-readout aria-live="polite">${readoutHtml(pts[lastActualIdx], lastActualIdx)}</div>
      ${hintText ? `<p class="goal-chart-hint">${esc(hintText)}</p>` : ""}
    </div>`;
  }

  function buildAiBudgetPayload(period) {
    const candidatePeriods = [addMonths(period, -2), addMonths(period, -1), period];
    const activePeriods = candidatePeriods.filter((p) => {
      const s = summaryFor(p);
      return Number(s.expenses || 0) > 0 || (s.income != null && Number(s.income) > 0);
    });
    const divisor = activePeriods.length || 1;
    const periodsForAvg = activePeriods.length ? activePeriods : [period];

    const rootCategories = expenseCategories().filter((cat) => !cat.parentId && cat.id !== "uncategorized");
    const categories = rootCategories
      .map((cat) => {
        const currentSpent = fromCents(toCents(categorySpendFor(period, cat.id)));
        const avgCents = Math.round(
          periodsForAvg.reduce((sum, p) => sum + toCents(categorySpendFor(p, cat.id)), 0) / divisor
        );
        const currentLimit = fromCents(toCents(budgetForCategory(period, cat.id)));
        const group = cat.group === "essential" || cat.group === "lifestyle" ? cat.group : "other";
        return {
          id: cat.id,
          name: cat.name,
          group,
          currentSpent,
          avgSpent: fromCents(avgCents),
          currentLimit
        };
      })
      .sort((a, b) => Math.max(b.currentSpent, b.avgSpent, b.currentLimit) - Math.max(a.currentSpent, a.avgSpent, a.currentLimit))
      .slice(0, 30);

    const periodSummary = summaryFor(period);
    const monthlyIncome = periodSummary.income != null ? fromCents(Math.max(0, toCents(periodSummary.income))) : 0;
    const incomeMonths = periodsForAvg.map((p) => summaryFor(p).income).filter((v) => v != null && Number(v) > 0);
    const avgIncome = incomeMonths.length
      ? fromCents(Math.round(incomeMonths.reduce((sum, v) => sum + toCents(v), 0) / incomeMonths.length))
      : monthlyIncome;
    const totalSpent = fromCents(Math.max(0, toCents(periodSummary.expenses || 0)));
    const totalBudget = fromCents(Math.max(0, toCents(budgetTotalFor(period))));
    const installmentsMonthly = fromCents(Math.max(0, toCents(installmentMonthlyTotal(period))));
    const emergency = fromCents(Math.max(0, toCents(emergencyCurrent())));
    const goals = data.goals.slice(0, 12).map((goal) => ({
      name: String(goal.name || "Meta"),
      target: fromCents(Math.max(0, toCents(goal.target || 0))),
      current: fromCents(Math.max(0, toCents(goal.kind === "emergency" ? emergency : (goal.current || 0)))),
      monthlyContribution: fromCents(Math.max(0, toCents(goal.monthlyContribution || 0)))
    }));

    return {
      period,
      periodLabel: monthText(period, true),
      monthlyIncome,
      avgIncome,
      totalSpent,
      totalBudget,
      installmentsMonthly,
      emergencyCurrent: emergency,
      monthsAnalyzed: activePeriods.length,
      categories,
      goals
    };
  }

  async function requestAiBudgetRecommendations(period) {
    if (typeof cloudBridge.fetchBudgetRecommendations !== "function") {
      showToast("Serviço de recomendações indisponível neste ambiente.", true);
      return;
    }
    const payload = buildAiBudgetPayload(period);
    if (!payload.categories.length) {
      showToast("Cadastre ao menos uma categoria de despesa para gerar recomendações.", true);
      return;
    }
    view.aiBudgetByPeriod = {
      ...view.aiBudgetByPeriod,
      [period]: { status: "loading", data: view.aiBudgetByPeriod[period]?.data || null, error: "" }
    };
    render();
    try {
      const result = await cloudBridge.fetchBudgetRecommendations(payload);
      if (disposed) return;
      view.aiBudgetByPeriod = {
        ...view.aiBudgetByPeriod,
        [period]: { status: "done", data: result, error: "" }
      };
      render();
    } catch (error) {
      if (disposed) return;
      const message = error instanceof Error && error.message
        ? error.message
        : "Não foi possível gerar recomendações agora. Tente novamente.";
      view.aiBudgetByPeriod = {
        ...view.aiBudgetByPeriod,
        [period]: { status: "error", data: null, error: message }
      };
      render();
    }
  }

  function applyAiBudgetSuggestion(period, categoryId, limitValue) {
    const validCat = expenseCategories().find((cat) => cat.id === categoryId);
    const limit = Number(limitValue);
    if (!validCat || !Number.isFinite(limit) || limit < 0) return;
    const rounded = fromCents(toCents(limit));
    const existing = data.monthlyBudgets.find((item) => item.period === period && item.categoryId === categoryId);
    const item = { id: existing?.id || id("budget"), period, categoryId, limit: rounded };
    data.monthlyBudgets = data.monthlyBudgets.filter((entry) => !(entry.period === period && entry.categoryId === categoryId));
    data.monthlyBudgets.push(item);
    persist(
      existing ? `Limite de ${validCat.name} atualizado` : `Limite de ${validCat.name} aplicado`,
      {
        action: existing ? "Atualizado" : "Adicionado",
        entity: "Limite mensal",
        name: `${validCat.name} · ${monthText(period, true)}`,
        detail: `${money(rounded)} (recomendação IA)`
      }
    );
  }

  function applyAllAiBudgetSuggestions(period) {
    const state = view.aiBudgetByPeriod[period];
    const recs = state?.data?.recomendacoes || [];
    const allowed = new Set(expenseCategories().map((cat) => cat.id));
    let appliedCount = 0;
    for (const rec of recs) {
      if (!allowed.has(rec.categoryId)) continue;
      if (rec.action === "maintain" && rec.currentLimit > 0) continue;
      const rounded = fromCents(Math.max(0, toCents(rec.suggestedLimit)));
      const existing = data.monthlyBudgets.find((item) => item.period === period && item.categoryId === rec.categoryId);
      if (existing && toCents(existing.limit) === toCents(rounded)) continue;
      const next = { id: existing?.id || id("budget"), period, categoryId: rec.categoryId, limit: rounded };
      data.monthlyBudgets = data.monthlyBudgets.filter((entry) => !(entry.period === period && entry.categoryId === rec.categoryId));
      data.monthlyBudgets.push(next);
      appliedCount += 1;
    }
    if (!appliedCount) {
      showToast("Todos os limites sugeridos já estão aplicados.");
      return;
    }
    persist(
      `${appliedCount} ${appliedCount === 1 ? "limite aplicado" : "limites aplicados"} em ${monthText(period, true)}`,
      {
        action: "Aplicados",
        entity: "Limites mensais",
        name: `Recomendações IA · ${monthText(period, true)}`,
        detail: `${appliedCount} categorias atualizadas`
      }
    );
  }

  function renderAiBudgetPanel(period) {
    const state = view.aiBudgetByPeriod[period] || { status: "idle", data: null, error: "" };
    const isLoading = state.status === "loading";
    const result = state.data;
    const actionLabels = {
      create: ["Criar limite", "is-create"],
      reduce: ["Reduzir", "is-reduce"],
      increase: ["Ajustar", "is-increase"],
      maintain: ["Manter", "is-maintain"]
    };

    const pendingApplyCount = (result?.recomendacoes || []).filter((rec) => {
      if (rec.action === "maintain" && rec.currentLimit > 0) return false;
      const existing = data.monthlyBudgets.find((item) => item.period === period && item.categoryId === rec.categoryId);
      return !existing || toCents(existing.limit) !== toCents(rec.suggestedLimit);
    }).length;

    const headerActions = isLoading
      ? `<button type="button" class="button button-primary ai-budget-btn" disabled aria-busy="true">${icon("spark")} Analisando…</button>`
      : result
        ? `<div class="ai-budget-header-actions">${pendingApplyCount > 0 ? `<button type="button" class="button button-light ai-budget-btn" data-action="apply-all-ai-budgets">${icon("check")} Aplicar todos (${pendingApplyCount})</button>` : ""}<button type="button" class="button button-primary ai-budget-btn" data-action="generate-ai-budget">${icon("spark")} Atualizar análise</button></div>`
        : `<button type="button" class="button button-primary ai-budget-btn" data-action="generate-ai-budget">${icon("spark")} Gerar recomendações</button>`;

    let bodyHtml = "";
    if (isLoading) {
      bodyHtml = `<div class="ai-budget-loading" role="status" aria-live="polite"><span class="ai-budget-pulse" aria-hidden="true"></span><div><strong>Analisando seus gastos de ${esc(monthText(period, true))}…</strong><small>Considerando categorias recentes, renda registrada, parcelas e metas.</small></div></div>`;
    } else if (state.status === "error") {
      bodyHtml = `<div class="ai-budget-error" role="alert"><div><strong>Não foi possível gerar a análise</strong><p>${esc(state.error)}</p></div><button type="button" class="button button-light" data-action="generate-ai-budget">Tentar novamente</button></div>`;
    } else if (result) {
      const recsHtml = (result.recomendacoes || []).map((rec) => {
        const [label, tone] = actionLabels[rec.action] || actionLabels.create;
        const existing = data.monthlyBudgets.find((item) => item.period === period && item.categoryId === rec.categoryId);
        const alreadyApplied = Boolean(existing && toCents(existing.limit) === toCents(rec.suggestedLimit));
        const limitLine = rec.currentLimit > 0
          ? `<span>Atual <b>${money(rec.currentLimit)}</b></span><span class="ai-budget-arrow" aria-hidden="true">→</span><span class="ai-budget-suggested">Sugerido <b>${money(rec.suggestedLimit)}</b></span>`
          : `<span class="ai-budget-suggested">Sugerido <b>${money(rec.suggestedLimit)}</b></span>`;
        return `<article class="ai-budget-item ${tone}">
          <div class="ai-budget-item-top">
            <div>
              <strong>${esc(rec.categoryName)}</strong>
              <span class="ai-budget-action-tag ${tone}">${esc(label)}</span>
            </div>
            <button type="button" class="button ${alreadyApplied ? "button-quiet is-applied" : "button-light"} ai-budget-apply" data-action="apply-ai-budget" data-category-id="${esc(rec.categoryId)}" data-limit="${Number(rec.suggestedLimit).toFixed(2)}" ${alreadyApplied ? "disabled" : ""}>${alreadyApplied ? `${icon("check")} Aplicado` : "Aplicar"}</button>
          </div>
          <div class="ai-budget-metrics">
            <span>Gasto no mês <b>${money(rec.currentSpent)}</b></span>
            <span>Média <b>${money(rec.avgSpent)}</b></span>
            <span class="ai-budget-limit-shift">${limitLine}</span>
          </div>
          <p class="ai-budget-reason">${esc(rec.reason)}</p>
        </article>`;
      }).join("");

      const tipsHtml = (result.dicasGerais || []).length
        ? `<div class="ai-budget-tips"><h4>Dicas práticas</h4><ul>${result.dicasGerais.map((tip) => `<li>${esc(tip)}</li>`).join("")}</ul></div>`
        : "";

      bodyHtml = `<div class="ai-budget-summary">
        <p>${esc(result.resumo)}</p>
        ${result.taxaPoupancaAlvoPct > 0 ? `<div class="ai-budget-savings"><span>Meta de poupança</span><strong>${esc(String(result.taxaPoupancaAlvoPct))}%</strong></div>` : ""}
      </div>
      ${recsHtml ? `<div class="ai-budget-grid">${recsHtml}</div>` : `<div class="empty-inline">Nenhuma alteração necessária nas categorias analisadas.</div>`}
      ${tipsHtml}
      <p class="ai-budget-footnote">Análise baseada apenas nos totais por categoria, renda, parcelas e metas (sem enviar descrições ou nomes de terceiros).</p>`;
    }

    return `<section class="card ai-budget-card ${result ? "has-results" : ""}" aria-labelledby="ai-budget-title">
      <div class="card-header ai-budget-header">
        <div class="ai-budget-title-wrap">
          <span class="ai-budget-icon" aria-hidden="true">${icon("spark")}</span>
          <div>
            <h3 class="card-title" id="ai-budget-title">Recomendações de orçamento com IA</h3>
            <p class="card-subtitle">Sugestões personalizadas para ${esc(monthText(period, true))} com base no seu histórico recente, renda e metas.</p>
          </div>
        </div>
        ${headerActions}
      </div>
      ${bodyHtml}
    </section>`;
  }

  function renderMonthlySavingsGoalCard(period) {
    const goal = monthlySavingsGoal();
    if (!goal) {
      return `<section class="card monthly-savings-card section-gap">
        <div class="card-header">
          <div>
            <h3 class="card-title">Meta de economia mensal</h3>
            <p class="card-subtitle">Defina quanto deseja guardar por mês e acompanhe sua evolução automaticamente ou por aportes.</p>
          </div>
          <button type="button" class="button button-light" data-action="add-monthly-savings-goal">${icon("plus")} Definir meta mensal</button>
        </div>
        <div class="monthly-savings-empty">
          <span class="monthly-savings-empty-icon" aria-hidden="true">${icon("savings")}</span>
          <div>
            <strong>Comece com um alvo mensal realista</strong>
            <p>Você pode comparar automaticamente receitas menos despesas do mês ou registrar manualmente cada valor guardado.</p>
          </div>
        </div>
      </section>`;
    }

    const computeProgress = cloudBridge.computeMonthlySavingsProgress;
    const computeHistory = cloudBridge.computeMonthlySavingsHistory;
    const computeTargetPct = cloudBridge.computeMonthlySavingsTargetLinePct;
    const progress = computeProgress
      ? computeProgress(goal, period, summaryFor(period))
      : {
          period,
          mode: goal.savingsMode === "manual" ? "manual" : "auto",
          targetCents: Math.max(0, toCents(goal.target || 0)),
          savedCents: Math.max(0, toCents(goal.monthlyDeposits?.[period] || 0)),
          rawSurplusCents: 0,
          remainingCents: Math.max(0, toCents(goal.target || 0)),
          surplusOverTargetCents: 0,
          percent: 0,
          barPercent: 0,
          status: "progress"
        };

    const allPeriods = periodsAvailable();
    const selIdx = allPeriods.indexOf(period);
    const endIdx = selIdx >= 0 && allPeriods.length - selIdx <= 6
      ? allPeriods.length
      : selIdx >= 0
        ? Math.min(allPeriods.length, selIdx + 1)
        : allPeriods.length;
    const historyPeriods = allPeriods.slice(Math.max(0, endIdx - 6), endIdx);
    const history = computeHistory
      ? computeHistory(goal, historyPeriods, (p) => summaryFor(p), 6)
      : [];
    const targetLinePct = computeTargetPct ? computeTargetPct(history, progress.targetCents) : 0;

    const modeLabel = progress.mode === "manual" ? "Manual" : "Automática";
    const statusBadge =
      progress.status === "met"
        ? `<span class="monthly-savings-badge is-met">Meta atingida</span>`
        : progress.status === "deficit"
          ? `<span class="monthly-savings-badge is-deficit">No negativo</span>`
          : progress.status === "no_income"
            ? `<span class="monthly-savings-badge is-muted">Sem receita</span>`
            : `<span class="monthly-savings-badge is-progress">Em andamento</span>`;

    const statusMessage =
      progress.status === "met"
        ? progress.surplusOverTargetCents > 0
          ? `Você superou sua meta mensal em ${money(fromCents(progress.surplusOverTargetCents))}.`
          : "Parabéns! Você atingiu exatamente a sua meta de economia neste mês."
        : progress.status === "deficit"
          ? `Suas despesas superaram as receitas em ${money(fromCents(Math.abs(progress.rawSurplusCents || 0)))} neste mês.`
          : progress.status === "no_income"
            ? "Registre suas receitas deste mês para acompanhar a sobra automaticamente."
            : `Faltam ${money(fromCents(progress.remainingCents))} para atingir sua meta em ${monthText(period, true)}.`;

    const historyMarkup = history.length > 0
      ? `<div class="monthly-savings-history">
          <div class="monthly-savings-history-head">
            <span>Histórico recente</span>
            <small>Alvo: ${money(fromCents(progress.targetCents))}/mês</small>
          </div>
          <div class="monthly-savings-bars" role="list" aria-label="Progresso da meta de economia nos últimos meses">
            ${targetLinePct > 0 ? `<div class="monthly-savings-target-line" style="bottom:calc(24px + (100% - 24px) * ${(Math.min(100, targetLinePct) / 100).toFixed(4)})" aria-hidden="true"></div>` : ""}
            ${history.map((point) => {
              const isSelected = point.period === period;
              const barClass = point.status === "met" ? "is-met" : point.status === "deficit" ? "is-deficit" : "";
              const shortLabel = shortMonthText(point.period, true);
              return `<button type="button" role="listitem" class="monthly-savings-bar-col ${isSelected ? "is-selected" : ""}" data-savings-period="${esc(point.period)}" title="${esc(monthText(point.period, true))}: ${esc(money(fromCents(point.savedCents)))} (${point.percent}%)">
                <span class="monthly-savings-bar-track">
                  <span class="monthly-savings-bar-fill ${barClass}" style="height:${Math.max(point.savedCents > 0 ? 4 : 0, point.barPercent).toFixed(2)}%"></span>
                </span>
                <small>${esc(shortLabel)}</small>
              </button>`;
            }).join("")}
          </div>
        </div>`
      : "";

    const fillClass =
      progress.status === "met" ? "is-met" : progress.status === "deficit" ? "is-deficit" : "";

    return `<section class="card monthly-savings-card section-gap">
      <div class="card-header">
        <div class="monthly-savings-heading">
          <div class="monthly-savings-title-line">
            <h3 class="card-title">${esc(goal.name || "Meta de economia mensal")}</h3>
            <span class="goal-tag">${modeLabel}</span>
            ${statusBadge}
          </div>
          <p class="card-subtitle">${esc(monthText(period, true))} · ${progress.mode === "manual" ? "Aportes registrados manualmente neste mês" : "Calculado automaticamente por receitas menos despesas"}</p>
        </div>
        <div class="monthly-savings-actions">
          ${progress.mode === "manual" ? `<button type="button" class="button button-primary monthly-savings-deposit-btn" data-action="contribute-goal" data-id="${esc(goal.id)}">${icon("plus")} Guardei neste mês</button>` : ""}
          <button type="button" class="small-action" data-action="edit-goal" data-id="${esc(goal.id)}" aria-label="Editar meta de economia mensal">${icon("edit")}</button>
          <button type="button" class="small-action danger" data-action="delete-goal" data-id="${esc(goal.id)}" aria-label="Excluir meta de economia mensal">${icon("trash")}</button>
        </div>
      </div>
      <div class="monthly-savings-body">
        <div class="monthly-savings-main">
          <div class="monthly-savings-kpi">
            <strong>${money(fromCents(progress.savedCents))}</strong>
            <span>de ${money(fromCents(progress.targetCents))}</span>
            <b class="monthly-savings-pct ${fillClass}">${progress.percent}%</b>
          </div>
          <div class="progress-track monthly-savings-track" role="progressbar" aria-valuenow="${Math.min(100, Math.max(0, progress.percent))}" aria-valuemin="0" aria-valuemax="100" aria-label="Progresso da meta de economia mensal">
            <div class="progress-fill monthly-savings-fill ${fillClass}" style="width:${progress.barPercent.toFixed(2)}%"></div>
          </div>
          <p class="monthly-savings-status">${esc(statusMessage)}</p>
        </div>
        ${historyMarkup}
      </div>
    </section>`;
  }

  function budgetAlertsFor(period) {
    const budgets = data.monthlyBudgets.filter((item) => item.period === period);
    const totalLimitCents = Math.max(0, toCents(budgetTotalFor(period)));
    const totalSpentCents = Math.max(0, toCents(budgetSpend(period, budgets)));
    const categories = budgets.map((item) => ({
      budgetId: item.id,
      categoryId: item.categoryId,
      categoryName: categoryById(item.categoryId).name,
      limitCents: Math.max(0, toCents(item.limit || 0)),
      spentCents: Math.max(0, toCents(categorySpendFor(period, item.categoryId) || 0))
    }));
    if (cloudBridge.evaluateBudgetAlerts) {
      return cloudBridge.evaluateBudgetAlerts({
        period,
        totalLimitCents,
        totalSpentCents,
        categories,
        warningThresholdPct: budgetAlertSettings.warningThresholdPct
      });
    }
    return {
      period,
      totalLimitCents,
      totalSpentCents,
      totalRemainingCents: Math.max(0, totalLimitCents - totalSpentCents),
      totalOverCents: Math.max(0, totalSpentCents - totalLimitCents),
      totalPercent: totalLimitCents > 0 ? Math.round((totalSpentCents / totalLimitCents) * 100) : 0,
      totalBarPercent: totalLimitCents > 0 ? Math.min(100, (totalSpentCents / totalLimitCents) * 100) : 0,
      overallLevel: "ok",
      overallReachedExact: false,
      categories: [],
      alertCategories: [],
      exceededCount: 0,
      warningCount: 0,
      alertCount: 0,
      hasAlerts: false,
      highestLevel: "ok",
      signature: `${period}|overall:ok:open`
    };
  }

  function consumeBudgetAlertEscalation(period) {
    if (!cloudBridge.formatBudgetAlertNotification) return null;
    const report = budgetAlertsFor(period);
    const previousLevels = { ...(budgetAlertState.levels || {}) };
    const result = cloudBridge.formatBudgetAlertNotification(
      report,
      previousLevels,
      (cents) => money(fromCents(cents)),
      monthText(period, true)
    );
    const mergedLevels = { ...previousLevels };
    Object.keys(mergedLevels).forEach((key) => {
      if (key.startsWith(`${period}:`)) delete mergedLevels[key];
    });
    mergedLevels[`${period}:overall`] = report.overallLevel;
    report.categories.forEach((cat) => {
      mergedLevels[`${period}:cat:${cat.categoryId}`] = cat.level;
    });
    budgetAlertState.levels = mergedLevels;
    if (!report.hasAlerts && budgetAlertState.dismissed[period]) {
      delete budgetAlertState.dismissed[period];
    }
    saveBudgetAlertState();
    return result ? { message: result.message, level: result.level } : null;
  }

  function renderBudgetAlertBanner(period, { compact = false } = {}) {
    const report = budgetAlertsFor(period);
    if (!report.hasAlerts) return "";
    if (budgetAlertState.dismissed?.[period] === report.signature) return "";
    const isExceeded = report.highestLevel === "exceeded";
    const toneClass = isExceeded ? "is-exceeded" : "is-warning";
    const headline = report.overallLevel === "exceeded"
      ? (report.overallReachedExact
          ? `Teto mensal atingido em ${monthText(period, true)}`
          : `Teto mensal ultrapassado em ${monthText(period, true)}`)
      : report.overallLevel === "warning"
        ? `Você atingiu ${report.totalPercent}% do teto mensal de ${monthText(period, true)}`
        : report.exceededCount > 0
          ? `${report.exceededCount} categoria(s) no limite ou acima do teto em ${monthText(period, true)}`
          : `${report.warningCount} categoria(s) perto do limite em ${monthText(period, true)}`;
    const subline = report.overallLevel === "exceeded"
      ? (report.overallReachedExact
          ? `Gasto total de ${money(fromCents(report.totalSpentCents))} de ${money(fromCents(report.totalLimitCents))} previstos.`
          : `${money(fromCents(report.totalOverCents))} acima do teto de ${money(fromCents(report.totalLimitCents))}. Revise os limites ou os lançamentos.`)
      : report.overallLevel === "warning"
        ? `Restam ${money(fromCents(report.totalRemainingCents))} do teto de ${money(fromCents(report.totalLimitCents))}.`
        : compact
          ? "Confira os limites por categoria no Planejamento."
          : "Toque em uma categoria abaixo para revisar ou ajustar o limite.";
    const chips = report.alertCategories.slice(0, 4).map((cat) => {
      const chipTone = cat.level === "exceeded" ? "is-exceeded" : "is-warning";
      const statusText = cat.level === "exceeded"
        ? (cat.reachedExact ? "100% usado" : `+${money(fromCents(cat.overCents))} acima`)
        : `Restam ${money(fromCents(cat.remainingCents))}`;
      return `<button type="button" class="budget-alert-chip ${chipTone}" data-action="edit-budget" data-id="${esc(cat.budgetId)}" title="Ajustar limite de ${esc(cat.categoryName)}">
        <span><strong>${esc(cat.categoryName)}</strong><small>${money(fromCents(cat.spentCents))} de ${money(fromCents(cat.limitCents))} · ${esc(statusText)}</small></span>
        <span class="budget-alert-chip-pct">${cat.percent}%</span>
      </button>`;
    }).join("");
    const extraCount = report.alertCategories.length - Math.min(4, report.alertCategories.length);
    return `<section class="budget-alert-banner ${toneClass} section-gap" role="alert" aria-live="polite">
      <div class="due-alert-head">
        <div class="due-alert-copy">
          ${icon("warning")}
          <div>
            <strong>${esc(headline)}</strong>
            <span>${esc(subline)}</span>
          </div>
        </div>
        <div class="due-alert-actions">
          ${compact ? `<button type="button" class="button button-light" data-action="go-planning-budgets" data-id="${esc(period)}">Ver limites</button>` : ""}
          <button type="button" class="budget-alert-dismiss" data-action="dismiss-budget-alert" data-id="${esc(period)}" data-choice-value="${esc(report.signature)}" aria-label="Dispensar alerta de teto">${icon("close")}</button>
        </div>
      </div>
      ${chips ? `<div class="due-alert-chips">${chips}${extraCount > 0 ? `<button type="button" class="due-alert-more" data-action="go-planning-budgets" data-id="${esc(period)}">+${extraCount} categoria(s)</button>` : ""}</div>` : ""}
    </section>`;
  }

  function renderPlanning() {
    const period = view.planMonth;
    const budgets = data.monthlyBudgets.filter((item) => item.period === period);
    const budgetTotal = budgetTotalFor(period);
    const spent = budgetSpend(period, budgets);
    const remaining = fromCents(toCents(budgetTotal) - toCents(spent));
    const budgetAlerts = budgetAlertsFor(period);
    const totalToneClass = budgetAlerts.overallLevel === "exceeded" ? "is-exceeded" : budgetAlerts.overallLevel === "warning" ? "is-warning" : "";
    const budgetRows = budgets.map((item) => {
      const category = categoryById(item.categoryId);
      const used = categorySpendFor(period, item.categoryId);
      const evaluated = budgetAlerts.categories.find((entry) => entry.budgetId === item.id);
      const level = evaluated?.level || "ok";
      const pctDisplay = evaluated?.percent ?? (Number(item.limit) ? Math.round((used / item.limit) * 100) : 0);
      const barPct = evaluated?.barPercent ?? (Number(item.limit) ? Math.min(100, Math.max(0, (used / item.limit) * 100)) : 0);
      const fillClass = level === "exceeded" ? "is-exceeded" : level === "warning" ? "is-warning" : "";
      const badgeMarkup = level === "exceeded"
        ? `<span class="budget-row-badge is-exceeded">${evaluated?.reachedExact ? "Atingido · 100%" : `Ultrapassado · ${pctDisplay}%`}</span>`
        : level === "warning"
          ? `<span class="budget-row-badge">Perto · ${pctDisplay}%</span>`
          : "";
      const detailText = level === "exceeded" && !evaluated?.reachedExact
        ? `${money(used)} de ${money(item.limit)} · acima em ${money(fromCents(evaluated.overCents))}`
        : `${money(used)} de ${money(item.limit)}`;
      return `<div class="budget-row"><div class="budget-row-info"><div class="budget-row-title-line"><strong>${esc(category.name)}</strong>${badgeMarkup}</div><small class="${level === "exceeded" ? "is-exceeded" : ""}">${detailText}</small></div><div class="progress-track"><div class="progress-fill ${fillClass}" style="width:${barPct.toFixed(2)}%"></div></div><div class="table-actions"><button class="small-action" data-action="edit-budget" data-id="${esc(item.id)}" aria-label="Editar limite de ${esc(category.name)}">${icon("edit")}</button><button class="small-action danger" data-action="delete-budget" data-id="${esc(item.id)}" aria-label="Remover limite de ${esc(category.name)}">${icon("trash")}</button></div></div>`;
    }).join("");
    const cumulativeGoals = data.goals.filter((goal) => goal.kind !== "monthly_savings");
    const goals = cumulativeGoals.map((goal) => {
      const current = goal.kind === "emergency" ? emergencyCurrent() : Number(goal.current || 0);
      const progress = Number(goal.target) > 0 ? Math.min(100, Math.max(0, current / Number(goal.target) * 100)) : 0;
      const remainingToGoal = Math.max(0, Number(goal.target || 0) - current);
      const monthsToGoal = Number(goal.monthlyContribution || 0) > 0 ? Math.ceil(remainingToGoal / Number(goal.monthlyContribution)) : null;
      const estimatedMonth = monthsToGoal != null ? monthText(addMonths(periodOf(localToday()), monthsToGoal), true) : "Sem aporte mensal";
      return `<article class="goal-card"><div class="goal-card-top"><span class="goal-mark">✦</span><div class="table-actions"><button class="small-action" data-action="edit-goal" data-id="${esc(goal.id)}" aria-label="Editar meta ${esc(goal.name)}">${icon("edit")}</button><button class="small-action danger" data-action="delete-goal" data-id="${esc(goal.id)}" aria-label="Excluir meta ${esc(goal.name)}">${icon("trash")}</button></div></div><h3>${esc(goal.name)}${goal.kind === "emergency" ? '<span class="goal-tag">Reserva</span>' : ""}</h3><div class="goal-amounts"><strong>${money(current)}</strong><span>de ${money(goal.target)}</span></div><div class="progress-track goal-progress"><div class="progress-fill" style="width:${progress}%"></div><i style="left:50%"></i></div><div class="goal-foot"><span>${progress.toFixed(0)}% concluída · ${esc(estimatedMonth)}</span><span>${goal.dueDate ? `Prazo desejado: ${esc(dateText(goal.dueDate))}` : ""}</span></div>${goal.monthlyContribution ? `<p class="goal-contribution">Aporte desejado: ${money(goal.monthlyContribution)}/mês · estimativa sem rendimento</p>` : `<p class="goal-contribution">Defina um aporte mensal para estimar o prazo.</p>`}${renderGoalProgressChart(goal, current)}<button class="button button-light goal-save-button" data-action="contribute-goal" data-id="${esc(goal.id)}">${icon("plus")} Guardei</button></article>`;
    }).join("");
    const currentPeriod = periodOf(localToday());
    const available = periodsAvailable();
    const firstInstallment = available.find(month => installmentMonthlyTotal(month) > 0);
    const firstPeriod = [period, currentPeriod, firstInstallment].filter(Boolean).sort()[0];
    const forecastPeriods = periodRange(firstPeriod, [currentPeriod, period, available.at(-1)].sort().at(-1));
    const forecastRows = forecastPeriods.map((month) => forecastFor(month)).map((item) => {
      const budget = item.budget;
      const statusLabel = item.status === "sem dados" ? "Sem dados" : item.status === "projeção" ? "Previsão" : item.status === "parcial" ? "Parcial" : "Registrado";
      return `<tr><td><strong>${esc(monthText(item.period, true))}</strong></td><td class="amount-cell">${item.income == null ? "—" : money(item.income)}</td><td class="amount-cell">${item.hasData ? money(item.expenses) : "—"}</td><td class="amount-cell">${item.installments ? money(item.installments) : "—"}</td><td class="amount-cell">${budget ? money(budget) : "—"}</td><td>${item.income == null ? statusPill(statusLabel, "neutral") : money(item.income - item.expenses)}</td></tr>`;
    }).join("");
    const { budgetCompareCard, divergingCard, hasResults } = planningChartCards(period, budgets, forecastPeriods);
    const pairDivergingLeft = !budgetCompareCard && hasResults && cumulativeGoals.length > 0;
    const leftExtras = budgetCompareCard || (pairDivergingLeft ? divergingCard : "");
    const belowPlanningCard = divergingCard && !pairDivergingLeft
      ? `<div class="planning-below section-gap">${divergingCard}</div>`
      : "";
    const standaloneCeiling = monthlyCeilingFor(period);
    const categoryBudgetSum = budgetCategorySumFor(period);
    const ceilingBadge = standaloneCeiling != null
      ? `<span class="ceiling-source-tag is-custom">Teto total independente</span>`
      : categoryBudgetSum > 0
        ? `<span class="ceiling-source-tag">Soma das categorias</span>`
        : "";
    const ceilingActions = `<div class="ceiling-editor-row">${ceilingBadge}<button type="button" class="card-link" data-action="open-monthly-ceiling" data-id="${esc(period)}">${standaloneCeiling != null ? "Editar teto total" : "Definir teto total"}</button>${standaloneCeiling != null ? `<button type="button" class="card-link is-muted" data-action="clear-monthly-ceiling" data-id="${esc(period)}">Usar soma</button>` : ""}</div>`;
    const budgetTotalBlock = budgetTotal
      ? `<div class="budget-total-wrap"><div class="budget-total"><strong>${money(budgetTotal)}</strong><span>usado ${money(spent)} · ${remaining >= 0 ? `restam ${money(remaining)}` : `acima em ${money(Math.abs(remaining))}`}</span><b class="budget-total-head-pct ${totalToneClass}">${budgetAlerts.totalPercent}%</b></div><div class="progress-track budget-total-bar"><div class="progress-fill ${totalToneClass}" style="width:${budgetAlerts.totalBarPercent.toFixed(2)}%"></div></div>${ceilingActions}</div>`
      : `<div class="budget-total"><strong>—</strong><span>Defina um limite para acompanhar o mês.</span></div>${ceilingActions}`;
    return `<section class="page-intro"><div><h2>Metas, limites e previsões</h2><p>Planeje com os valores registrados e identifique meses sem informação suficiente.</p></div><div class="page-intro-actions">${monthNavigationMarkup(period, "plan", "Mês de planejamento", available)}<button class="button button-primary" data-action="add-goal">${icon("plus")} Nova meta</button></div></section>
      ${renderMonthlySavingsGoalCard(period)}
      ${renderAiBudgetPanel(period)}
      ${renderBudgetAlertBanner(period, { compact: false })}
      <div class="grid planning-top section-gap"><div class="planning-col"><section class="card budget-panel"><div class="card-header"><div><h3 class="card-title">Limite de ${esc(monthText(period, true))}</h3><p class="card-subtitle">Alerta configurado em ${budgetAlertSettings.warningThresholdPct}% · uso pelos lançamentos classificados.</p></div><button class="card-link" data-action="add-budget">Adicionar categoria ${icon("plus")}</button></div>${budgetTotalBlock}${budgetRows || `<div class="empty-inline">Nenhum limite configurado para este mês.</div>`}</section>${leftExtras}</div><section class="card"><div class="card-header"><div><h3 class="card-title">Metas e objetivos</h3><p class="card-subtitle">Acompanhe o progresso informado por você.</p></div><button class="card-link" data-action="add-goal">Nova meta ${icon("plus")}</button></div>${goals ? `<div class="goal-grid">${goals}</div>` : `<div class="empty-state compact-empty"><span class="empty-art">${icon("spark")}</span><h3>Escolha uma meta para acompanhar</h3><p>Registre o valor alvo, o que já guardou e, se quiser, uma data desejada.</p><button class="button button-light" data-action="add-goal">Criar meta</button></div>`}</section></div>
      ${belowPlanningCard}
      ${collapsibleTableCard({
        key: "forecast",
        title: "Previsão mês a mês",
        subtitle: "Consulte os totais mensais registrados e as parcelas informadas para os próximos meses.",
        compactSubtitle: `${forecastPeriods.length} meses listados`,
        metricLabel: "Mês ref.",
        metricValue: shortMonthText(period, true),
        bodyHtml: `<div class="table-wrap"><table class="forecast-table"><thead><tr><th>Mês</th><th>Receitas informadas</th><th>Despesas previstas</th><th>Parcelas conhecidas</th><th>Limite definido</th><th>Resultado estimado</th></tr></thead><tbody>${forecastRows}</tbody></table></div>`,
        noteHtml: `<div class="note-inline">${icon("info")}<span>Traços indicam dados não informados. Parcelas conhecidas incluem as de terceiros. Sem resumo importado, a previsão acrescenta apenas suas parcelas ainda não lançadas.</span></div>`
      })}
      <details class="card ov-more-details section-gap purchase-card-details">
        <summary class="ov-more-summary">
          <div>
            <strong>Simulador: antes de comprar</strong>
            <span>Veja o impacto de uma compra à vista ou parcelada nos limites mensais</span>
          </div>
          <span class="ov-more-chevron" aria-hidden="true">${icon("chevron-down")}</span>
        </summary>
        <div class="ov-more-body purchase-card">
          <div class="purchase-fields"><label class="field"><span>Valor total</span><input id="purchase-amount" type="text" inputmode="decimal" data-numeric="decimal" value="${esc(view.purchaseAmount)}" placeholder="0,00"></label><label class="field"><span>Parcelas</span><select id="purchase-installments">${[1, 2, 3, 6, 10, 12, 18, 24].map((number) => `<option value="${number}" ${Number(view.purchaseInstallments) === number ? "selected" : ""}>${number === 1 ? "À vista" : `${number}x`}</option>`).join("")}</select></label></div>
          <div id="purchase-result">${purchaseSimulationMarkup(period, spent, budgetTotal)}</div>
          <p class="soft-note">Conta simples, sem juros e baseada apenas nos limites por categoria configurados. O app não registra a compra nem confirma aprovação de crédito.</p>
        </div>
      </details>`;
  }

  function render() {
    monthlyProjections.clear();
    applyTheme();
    const [eyebrow, title] = pageInfo[view.page] || pageInfo.overview;
    $("#page-eyebrow").textContent = eyebrow;
    $("#page-title").textContent = title;
    $$(".nav-item").forEach((button) => button.classList.toggle("active", button.dataset.page === view.page));
    $$(".mobile-nav-item").forEach((button) => {
      const isActive = button.dataset.page === view.page;
      button.classList.toggle("active", isActive);
      if (isActive) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    const mobileAccountBtn = $(".mobile-top-account");
    if (mobileAccountBtn) mobileAccountBtn.classList.toggle("is-on-settings", view.page === "settings");
    const count = paymentTotals(view.commitmentMonth).count;
    $("#nav-payment-count").textContent = count ? String(count) : "";
    $("#nav-payment-count").classList.toggle("hidden", !count);
    const mobilePaymentBadge = $('[data-mobile-badge="commitments"]');
    if (mobilePaymentBadge) {
      mobilePaymentBadge.textContent = count ? (count > 9 ? "9+" : String(count)) : "";
      mobilePaymentBadge.classList.toggle("hidden", !count);
    }
    const navBudgetBadge = $("#nav-budget-alert-count");
    const mobileBudgetBadge = $('[data-mobile-badge="planning"]');
    if (navBudgetBadge || mobileBudgetBadge) {
      const currentBudgetAlerts = budgetAlertsFor(periodOf(localToday()));
      if (navBudgetBadge) {
        navBudgetBadge.textContent = currentBudgetAlerts.alertCount ? String(currentBudgetAlerts.alertCount) : "";
        navBudgetBadge.classList.toggle("hidden", !currentBudgetAlerts.alertCount);
        navBudgetBadge.classList.toggle("is-exceeded", currentBudgetAlerts.highestLevel === "exceeded");
        navBudgetBadge.classList.toggle("is-warning", currentBudgetAlerts.highestLevel === "warning");
        navBudgetBadge.title = currentBudgetAlerts.alertCount
          ? (currentBudgetAlerts.highestLevel === "exceeded" ? "Teto de gastos atingido ou ultrapassado" : "Perto de atingir o teto de gastos")
          : "";
      }
      if (mobileBudgetBadge) {
        mobileBudgetBadge.textContent = currentBudgetAlerts.alertCount ? (currentBudgetAlerts.alertCount > 9 ? "9+" : String(currentBudgetAlerts.alertCount)) : "";
        mobileBudgetBadge.classList.toggle("hidden", !currentBudgetAlerts.alertCount);
        mobileBudgetBadge.classList.toggle("is-exceeded", currentBudgetAlerts.highestLevel === "exceeded");
        mobileBudgetBadge.classList.toggle("is-warning", currentBudgetAlerts.highestLevel === "warning");
      }
    }
    const main = $("#main-content");
    if (view.page === "expenses") {
      main.innerHTML = renderExpenses();
      syncTransactionSelectAllState();
    }
    else if (view.page === "investments") main.innerHTML = renderInvestments();
    else if (view.page === "planning") main.innerHTML = renderPlanning();
    else if (view.page === "commitments") main.innerHTML = renderCommitments();
    else if (view.page === "balances") main.innerHTML = renderBalances();
    else if (view.page === "settings") main.innerHTML = renderSettings();
    else {
      main.innerHTML = renderOverview();
      const chart = $(".cf-bar-grid", main);
      const selected = chart?.querySelector(".cf-bar-col.is-current");
      if (selected && chart.scrollWidth > chart.clientWidth) {
        const offset = selected.getBoundingClientRect().left - chart.getBoundingClientRect().left + chart.scrollLeft;
        chart.scrollLeft = Math.max(0, offset - (chart.clientWidth - selected.clientWidth) / 2);
      }
    }
    const activePeriodForPage =
      view.page === "overview" ? view.month
      : view.page === "expenses" ? view.expenseMonth
      : view.page === "planning" ? view.planMonth
      : view.page === "commitments" ? (view.commitmentTab === "calendar" ? view.calendarMonth : view.commitmentTab === "invoices" ? view.invoiceHistoryMonth : view.commitmentMonth)
      : "";
    const prevPageMonth = lastRenderedMonthByPage[view.page] || "";
    const isPageSwitch = Boolean(lastRenderedPage && lastRenderedPage !== view.page);
    const isSubtabSwitch = Boolean(!isPageSwitch && view.page === "commitments" && lastRenderedCommitmentTab && lastRenderedCommitmentTab !== view.commitmentTab);
    const isMonthSwitch = Boolean(!isPageSwitch && !isSubtabSwitch && lastRenderedPage === view.page && activePeriodForPage && prevPageMonth && prevPageMonth !== activePeriodForPage);
    const pageDir = (() => {
      if (!isPageSwitch) return "next";
      const prevIdx = pageOrder.indexOf(lastRenderedPage);
      const nextIdx = pageOrder.indexOf(view.page);
      if (prevIdx >= 0 && nextIdx >= 0) return nextIdx < prevIdx ? "prev" : "next";
      return "next";
    })();
    const subtabDir = (() => {
      if (!isSubtabSwitch) return "next";
      const prevIdx = commitmentTabOrder.indexOf(lastRenderedCommitmentTab);
      const nextIdx = commitmentTabOrder.indexOf(view.commitmentTab);
      if (prevIdx >= 0 && nextIdx >= 0) return nextIdx < prevIdx ? "prev" : "next";
      return "next";
    })();
    const monthDir = pendingMonthDirection || (prevPageMonth && activePeriodForPage && activePeriodForPage < prevPageMonth ? "prev" : "next");
    pendingMonthDirection = "";
    if (activePeriodForPage) lastRenderedMonthByPage[view.page] = activePeriodForPage;

    clearTimeout(pageEnterTimer);
    pageEnterTimer = 0;
    main.classList.remove("is-page-entering", "is-subtab-switching", "is-month-switching", "is-dir-prev", "is-dir-next");
    const topTitleEl = $(".topbar-title");
    if (isPageSwitch) {
      if (topTitleEl) {
        topTitleEl.classList.remove("is-title-entering");
        void topTitleEl.offsetWidth;
        topTitleEl.classList.add("is-title-entering");
      }
      void main.offsetWidth;
      main.classList.add("is-page-entering", pageDir === "prev" ? "is-dir-prev" : "is-dir-next");
      pageEnterTimer = setTimeout(() => {
        if (!disposed) {
          main.classList.remove("is-page-entering", "is-dir-prev", "is-dir-next");
          topTitleEl?.classList.remove("is-title-entering");
        }
        pageEnterTimer = 0;
      }, 580);
    } else if (isSubtabSwitch) {
      void main.offsetWidth;
      main.classList.add("is-subtab-switching", subtabDir === "prev" ? "is-dir-prev" : "is-dir-next");
      pageEnterTimer = setTimeout(() => {
        if (!disposed) main.classList.remove("is-subtab-switching", "is-dir-prev", "is-dir-next");
        pageEnterTimer = 0;
      }, 420);
    } else if (isMonthSwitch) {
      void main.offsetWidth;
      main.classList.add("is-month-switching", monthDir === "prev" ? "is-dir-prev" : "is-dir-next");
      pageEnterTimer = setTimeout(() => {
        if (!disposed) main.classList.remove("is-month-switching", "is-dir-prev", "is-dir-next");
        pageEnterTimer = 0;
      }, 320);
    }

    const shouldAnimateCharts = !hasPlayedInitialChartAnim || isPageSwitch || isSubtabSwitch || isMonthSwitch;
    if (shouldAnimateCharts) {
      hasPlayedInitialChartAnim = true;
      clearTimeout(chartAnimTimer);
      main.classList.remove("is-chart-animating");
      void main.offsetWidth;
      main.classList.add("is-chart-animating");
      chartAnimTimer = setTimeout(() => {
        if (!disposed) main.classList.remove("is-chart-animating");
        chartAnimTimer = 0;
      }, 920);
    }
    lastRenderedPage = view.page;
    lastRenderedCommitmentTab = view.page === "commitments" ? view.commitmentTab : "";
  }

  async function reconcileWithRemote(remote, { fromManualSync = false, showToastOnUpdate = false } = {}) {
    if (disposed) return "noop";
    remoteDocExists = Boolean(remote);
    const remoteStamp = remote ? cloudBridge.extractRemoteTimestampMs(remote) : 0;
    const remoteResetAt = Number(remote?.resetAt || 0);
    const decision = cloudBridge.detectSyncConflict({
      localExists: lastStorageTimestamp > 0 || hasFinancialData(data),
      localHasData: hasFinancialData(data),
      localDirty,
      localUpdatedAt: lastStorageTimestamp,
      lastSyncedRemoteStamp,
      lastSavedClientUpdatedAt,
      remoteExists: Boolean(remote),
      remoteHasData: remote ? cloudBridge.hasFinancialDataContent(remote) : false,
      remoteStamp,
      remoteClientUpdatedAt: Number(remote?.clientUpdatedAt || 0),
      remoteResetAt
    });

    if (decision.reason === "own-write-echo" && remoteStamp) {
      setLastSyncedRemoteStamp(Math.max(lastSyncedRemoteStamp, remoteStamp));
      setLastSyncedAt(Date.now());
      cloudWriteGateOpen = true;
      setSyncLabel("synced", "Sincronizado");
      return "noop";
    }

    if (decision.action === "conflict" && remote) {
      cloudWriteGateOpen = false;
      emitConflict(remote, remoteStamp, remoteResetAt);
      if (fromManualSync) showToast("Conflito detectado: escolha qual versão manter.", true);
      return "conflict";
    }

    if (decision.action === "apply-remote" && remote) {
      const remoteData = cloudBridge.extractFinanceDataFromRemote(remote);
      data = mergeSavedData(remoteData);
      if (remoteResetAt > localResetTimestamp) localResetTimestamp = remoteResetAt;
      lastStorageTimestamp = Math.max(lastStorageTimestamp, remoteStamp);
      setLocalDirty(false);
      setLastSyncedRemoteStamp(remoteStamp);
      setLastSavedClientUpdatedAt(Number(remote.clientUpdatedAt || 0));
      setLastSyncedAt(Date.now());
      pendingRemoteConflict = null;
      cloudBridge.onConflictChange?.(null);
      cloudWriteGateOpen = true;
      await writeLocalCacheOnly(data, lastStorageTimestamp);
      if (disposed) return "apply-remote";
      applyTheme();
      if (!hasFinancialData(data)) {
        render();
        if (!$("#modal-root .onboarding-modal")) openOnboardingModal();
        setSyncLabel("synced", "Sincronizado");
        return "apply-remote";
      }
      if ($("#modal-root .onboarding-modal")) closeModal();
      render();
      setSyncLabel("synced", "Sincronizado");
      if (showToastOnUpdate || fromManualSync) showToast("Dados atualizados da nuvem");
      return "apply-remote";
    }

    if (decision.action === "push-local") {
      pendingRemoteConflict = null;
      cloudBridge.onConflictChange?.(null);
      cloudWriteGateOpen = true;
      await persist(fromManualSync ? "Alterações enviadas para a nuvem" : "", null, {
        resetAt: localResetTimestamp,
        forceCloud: true
      });
      return "push-local";
    }

    pendingRemoteConflict = null;
    cloudBridge.onConflictChange?.(null);
    cloudWriteGateOpen = true;
    if (remoteStamp) setLastSyncedRemoteStamp(remoteStamp);
    setLastSyncedAt(Date.now());
    setSyncLabel("synced", "Sincronizado");
    if (fromManualSync) showToast("Tudo já está sincronizado");
    return decision.action;
  }

  async function applyRemoteSnapshot(remote, showToastOnUpdate = false) {
    if (disposed || !remote) return;
    await reconcileWithRemote(remote, { showToastOnUpdate });
  }

  async function runManualSync({ silent = false } = {}) {
    if (isLocalOnly || disposed) return;
    if (!silent) setSyncLabel("syncing", "Sincronizando…");
    try {
      lastCloudRefreshMs = Date.now();
      const remote = await cloudBridge.fetchRemote();
      if (disposed) return;
      await reconcileWithRemote(remote, { fromManualSync: !silent, showToastOnUpdate: silent });
    } catch (error) {
      if (isOfflineSyncError(error)) {
        console.warn("Manual sync deferred (offline):", error.message || error);
      } else {
        console.error("Manual sync failed:", error);
      }
      setSyncLabel("offline", "Offline / Pendente");
      if (!silent) {
        showToast("Sem conexão com a nuvem agora. Seus dados continuam seguros neste navegador.", true);
      }
    }
  }

  function refreshFromCloudThrottled() {
    if (isLocalOnly || disposed) return;
    const now = Date.now();
    if (now - lastCloudRefreshMs < 2500) return;
    void runManualSync({ silent: true });
  }

  function attachRealtimeListener() {
    if (isLocalOnly || disposed) return;
    clearTimeout(realtimeRetryTimer);
    realtimeRetryTimer = 0;
    if (typeof unsubscribeRemote === "function") {
      unsubscribeRemote();
      unsubscribeRemote = null;
    }
    unsubscribeRemote = cloudBridge.subscribeRemote(
      (snapData, hasPendingWrites, fromCache) => {
        if (disposed || hasPendingWrites || fromCache) return;
        realtimeRetryAttempt = 0;
        if (snapData) {
          void applyRemoteSnapshot(snapData, cloudWriteGateOpen);
        } else if (!cloudWriteGateOpen && !pendingRemoteConflict) {
          void reconcileWithRemote(null, { fromManualSync: false });
        }
      },
      (error) => {
        if (isOfflineSyncError(error)) {
          console.warn("Realtime listener paused (offline); waiting to reconnect.");
        } else {
          console.error("Realtime listener error:", error);
        }
        setSyncLabel("offline", "Offline / Pendente");
        if (disposed) return;
        const delay = Math.min(30000, 5000 * Math.pow(2, realtimeRetryAttempt));
        realtimeRetryAttempt = Math.min(3, realtimeRetryAttempt + 1);
        clearTimeout(realtimeRetryTimer);
        realtimeRetryTimer = setTimeout(() => {
          realtimeRetryTimer = 0;
          if (!disposed && navigator.onLine !== false) {
            attachRealtimeListener();
            refreshFromCloudThrottled();
          }
        }, delay);
      }
    );
  }

  async function resolveConflictUseCloud() {
    if (!pendingRemoteConflict || disposed) return;
    const { remoteData, remoteStamp, remoteResetAt } = pendingRemoteConflict;
    data = clone(remoteData);
    if (remoteResetAt > localResetTimestamp) localResetTimestamp = remoteResetAt;
    lastStorageTimestamp = Math.max(lastStorageTimestamp, remoteStamp);
    setLocalDirty(false);
    setLastSyncedRemoteStamp(remoteStamp);
    setLastSyncedAt(Date.now());
    pendingRemoteConflict = null;
    cloudWriteGateOpen = true;
    cloudBridge.onConflictChange?.(null);
    await writeLocalCacheOnly(data, lastStorageTimestamp);
    if (disposed) return;
    applyTheme();
    if ($("#modal-root .onboarding-modal")) closeModal();
    render();
    setSyncLabel("synced", "Sincronizado");
    showToast("Versão da nuvem aplicada neste dispositivo");
  }

  async function resolveConflictUseLocal() {
    if (!pendingRemoteConflict || disposed) return;
    pendingRemoteConflict = null;
    cloudBridge.onConflictChange?.(null);
    cloudWriteGateOpen = true;
    await persist("Versão deste dispositivo enviada para a nuvem", null, {
      resetAt: localResetTimestamp,
      forceCloud: true
    });
  }

  cloudBridge.onRegisterSyncActions?.({
    syncNow: runManualSync,
    useCloudVersion: resolveConflictUseCloud,
    useLocalVersion: resolveConflictUseLocal,
    downloadLocalBackup: () => exportBackup()
  });

  async function initializeApp() {
    setSyncLabel(isLocalOnly ? "local" : "syncing", isLocalOnly ? "Carregando dados locais…" : "Sincronizando…");
    let localCache = { restored: clone(seed), hasLocal: false, stamp: 0 };
    try {
      localCache = await loadLocalCache();
    } catch (error) {
      localCache = { restored: clone(seed), hasLocal: false, stamp: 0 };
    }
    if (disposed) return;
    data = localCache.restored;
    lastStorageTimestamp = Math.max(lastStorageTimestamp, localCache.stamp || 0);
    appReady = true;

    if (isLocalOnly) {
      setSyncLabel("local", "Modo local · Este navegador");
      if (!hasFinancialData()) {
        render();
        openOnboardingModal();
        return;
      }
      const generatedRecurringCount = generateDueRecurringExpenses();
      if (generatedRecurringCount) {
        await persist(`${generatedRecurringCount} cobrança(s) recorrente(s) lançada(s) automaticamente`, { action: "Geradas automaticamente", entity: "Despesas recorrentes", name: `${generatedRecurringCount} cobrança(s)`, detail: `Competência ${periodOf(localToday())}` });
      } else {
        render();
      }
      return;
    }

    // Show local cache immediately for fast reading, while cloud writes stay blocked.
    cloudWriteGateOpen = false;
    if (localCache.hasLocal && hasFinancialData(data)) {
      render();
    }

    let remote = null;
    let remoteAvailable = true;
    try {
      remote = await cloudBridge.fetchRemote();
      remoteDocExists = Boolean(remote);
    } catch (error) {
      remoteAvailable = false;
      if (isOfflineSyncError(error)) {
        console.warn("Initial Firestore fetch deferred (offline); listening for reconnection.");
      } else {
        console.error("Initial Firestore server fetch failed:", error);
      }
    }
    if (disposed) return;

    let initialAction = "offline";
    if (remoteAvailable) {
      initialAction = await reconcileWithRemote(remote, { fromManualSync: false });
    } else {
      setSyncLabel("offline", localCache.hasLocal ? "Offline / Pendente" : "Offline / Sem cache");
    }

    if (disposed) return;

    // Subscribe to real-time updates across devices with automatic backoff reconnection.
    attachRealtimeListener();

    if (initialAction === "conflict") {
      render();
      return;
    }

    if (!hasFinancialData()) {
      render();
      openOnboardingModal();
      return;
    }
    const generatedRecurringCount = generateDueRecurringExpenses();
    if (generatedRecurringCount) {
      await persist(`${generatedRecurringCount} cobrança(s) recorrente(s) lançada(s) automaticamente`, { action: "Geradas automaticamente", entity: "Despesas recorrentes", name: `${generatedRecurringCount} cobrança(s)`, detail: `Competência ${periodOf(localToday())}` });
    } else {
      render();
    }
    maybeRunAutoDriveBackup();
  }

  function setSidebarOpen(open) {
    const sidebar = $("#sidebar");
    const backdrop = $("#sidebar-backdrop");
    const toggle = $("#menu-toggle");
    if (!sidebar) return;
    sidebar.classList.toggle("open", Boolean(open));
    backdrop?.classList.toggle("is-open", Boolean(open));
    toggle?.setAttribute("aria-expanded", String(Boolean(open)));
  }

  function changePage(page, tab) {
    if (!page || !pageInfo[page]) return;
    const previousPage = view.page;
    view.page = page;
    if (page === "expenses" && previousPage === "overview") { view.expenseMonth = view.month; view.selectedTransactions = []; }
    if (page === "commitments" && previousPage === "overview") {
      view.invoiceHistoryMonth = view.month;
      view.commitmentMonth = addMonths(view.month, 1);
      if (tab === "installments") view.planMonth = view.month;
    }
    if (page === "commitments" && tab) view.commitmentTab = tab;
    setSidebarOpen(false);
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function modalFrame(title, description, formContent, formType, recordId = "") {
    const root = $("#modal-root");
    root.innerHTML = `<div class="modal-backdrop" data-modal-backdrop><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-head"><div><h2 id="modal-title">${esc(title)}</h2><p>${esc(description)}</p></div><button class="modal-close" data-action="close-modal" aria-label="Fechar">${icon("close")}</button></div><form class="modal-form" data-form="${esc(formType)}" data-id="${esc(recordId)}"><div class="form-grid">${formContent}</div><div class="modal-actions"><button type="button" class="button button-light" data-action="close-modal">Cancelar</button><button type="submit" class="button button-primary">Salvar</button></div></form></section></div>`;
    const focus = $("input, select, textarea", root);
    if (focus) setTimeout(() => focus.focus(), 20);
  }

  function closeModal() {
    $("#modal-root").innerHTML = "";
  }

  function hasFinancialData(source = data) {
    const collections = ["monthlySummary", "transactions", "investmentHistory", "monthlyBudgets", "goals", "investmentAccounts", "bankAccounts", "payments", "receivables", "recurringExpenses", "installments", "creditLimits"];
    if (collections.some((key) => Array.isArray(source[key]) && source[key].length)) return true;
    if ((source.balances || []).some((item) => Number(item.amount || 0) !== 0)) return true;
    return source.overdraft?.limit != null || source.overdraft?.used != null;
  }

  function openOnboardingModal() {
    onboardingStep = 1;
    onboardingValues = { theme: ["light", "dark", "system"].includes(data.theme) ? data.theme : "system" };
    renderOnboardingStep();
  }

  function saveOnboardingFields(form) {
    if (!form) return;
    new FormData(form).forEach((value, key) => { onboardingValues[key] = String(value); });
  }

  function themeSegments(selected, options) {
    const icons = { light: "sun", dark: "moon", system: "desktop" };
    return `<div class="theme-options" role="group" aria-label="Tema da aplicação">${options.map(([value, label]) => `<button type="button" class="button theme-option ${selected === value ? "is-selected" : ""}" data-action="set-theme" data-theme-choice="${value}" aria-pressed="${selected === value}">${icon(icons[value])}<span>${label}</span></button>`).join("")}</div>`;
  }

  function updateThemeButtons(scope, selected) {
    if (!scope) return;
    $$("[data-theme-choice]", scope).forEach((button) => {
      const active = button.dataset.themeChoice === selected;
      button.classList.toggle("is-selected", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }

  function onboardingChoice(name, selected) {
    return `<div class="onboarding-choice" role="group" aria-label="${esc(name === "extraBalances" ? "Adicionar outros saldos" : "Cadastrar cartões")}"><button type="button" class="${selected === "no" ? "is-selected" : ""}" data-action="onboarding-choice" data-choice-name="${name}" data-choice-value="no" aria-pressed="${selected === "no"}">Não</button><button type="button" class="${selected === "yes" ? "is-selected" : ""}" data-action="onboarding-choice" data-choice-name="${name}" data-choice-value="yes" aria-pressed="${selected === "yes"}">Sim</button></div>`;
  }

  function onboardingRepeatCard(title, index, body, removeAction, canRemove = index > 0) {
    return `<div class="onboarding-repeat-item"><div class="onboarding-repeat-heading"><strong>${esc(title)}</strong>${canRemove ? `<button type="button" class="onboarding-remove" data-action="${removeAction}" data-index="${index}" aria-label="Remover ${esc(title)}">Remover</button>` : ""}</div><div class="onboarding-repeat-fields">${body}</div></div>`;
  }

  function renderOnboardingStep() {
    const root = $("#modal-root");
    if (!$("[data-onboarding-content]", root)) root.innerHTML = `<div class="modal-backdrop"><section class="modal onboarding-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-head"><div><h2 id="modal-title">Bem-vindo ao Finanças</h2><p>Vamos preparar seu espaço financeiro em alguns passos simples.</p></div></div><div data-onboarding-content></div></section></div>`;
    const contentRoot = $("[data-onboarding-content]", root);
    if (onboardingStep === 1) {
      contentRoot.innerHTML = `<div class="modal-form"><div class="onboarding-step"><span>Passo 1 de 3</span><h3>Boas-vindas. Vamos deixar tudo pronto para você.</h3><p>Escolha como prefere ver o app. Você poderá alterar o tema depois nas Configurações.</p>${themeSegments(onboardingValues.theme, [["light","Modo Claro"],["dark","Modo Escuro"],["system","Seguir o Sistema"]])}</div><div class="onboarding-backup-box"><strong>Já usava o Finanças antes?</strong><span>${isLocalOnly ? "Importe seu backup JSON local agora para restaurar seu histórico neste navegador." : "Importe seu backup JSON local agora para enviar todo o seu histórico para a nuvem."}</span><button type="button" class="button button-light" data-action="import-backup">${icon("upload")} Restaurar backup JSON local</button></div><div class="modal-actions"><span></span><button type="button" class="button button-primary" data-action="onboarding-next">Continuar</button></div></div>`;
      return;
    }
    if (onboardingStep === 2) {
      const banks = bankSelectOptions();
      const optionalBanks = [{ value: "", label: "Escolha um banco" }, ...banks];
      const wantsExtras = onboardingValues.extraBalances === "yes";
      const extraAccountCount = Math.max(1, Number(onboardingValues.extraAccountCount || 1));
      const extraAccounts = wantsExtras ? Array.from({ length: extraAccountCount }, (_, index) => onboardingRepeatCard(`Conta adicional ${index + 1}`, index,
        `${selectField("Banco", `extraAccountBank${index}`, optionalBanks, onboardingValues[`extraAccountBank${index}`] || "", true)}${field("Nome da conta", `extraAccountName${index}`, onboardingValues[`extraAccountName${index}`] || "", { full: true, placeholder: "Ex.: Poupança" })}${field("Saldo inicial", `extraAccountAmount${index}`, onboardingValues[`extraAccountAmount${index}`] || "", { placeholder: "0,00", numeric: "decimal" })}`,
        "onboarding-remove-account", extraAccountCount > 1)).join("") : "";
      const extraFields = wantsExtras ? `<div class="field full onboarding-repeat-list">${extraAccounts}<button type="button" class="button button-light onboarding-add" data-action="onboarding-add-account">${icon("plus")} Adicionar outra conta</button></div>${field("Dinheiro em carteira", "walletAmount", onboardingValues.walletAmount || "", { placeholder: "0,00", numeric: "decimal" })}${field("Nome do investimento", "investmentName", onboardingValues.investmentName || "", { placeholder: "Ex.: CDB, Reserva" })}${field("Valor atual do investimento", "investmentAmount", onboardingValues.investmentAmount || "", { placeholder: "0,00", numeric: "decimal" })}` : "";
      const form = `<div class="form-grid"><p class="onboarding-step-note full">Passo 2 de 3 · cadastre sua conta bancária principal.</p><div class="field full"><strong>Conta bancária principal</strong></div>${selectField("Banco", "primaryBankId", banks, onboardingValues.primaryBankId || data.banks[0]?.id || "", true, "required")}${field("Nome da conta", "primaryAccountName", onboardingValues.primaryAccountName || "", { required: true, placeholder: "Ex.: Conta corrente" })}${field("Saldo inicial", "primaryAccountAmount", onboardingValues.primaryAccountAmount || "0,00", { required: true, placeholder: "0,00", numeric: "decimal" })}<div class="onboarding-extra-question"><div><strong>Deseja adicionar outros saldos (outras contas, carteira ou investimentos)?</strong></div>${onboardingChoice("extraBalances", onboardingValues.extraBalances || "no")}</div>${extraFields}</div><div class="modal-actions"><button type="button" class="button button-light" data-action="onboarding-back">Voltar</button><button type="submit" class="button button-primary">Continuar</button></div>`;
      contentRoot.innerHTML = `<form class="modal-form" data-form="onboarding-step-2">${form}</form>`;
      return;
    }
    const cardBanks = [{ value: "", label: "Escolha um banco" }, ...bankSelectOptions()];
    const cardFnOptions = [{ value: "credit", label: "Crédito" }, { value: "debit", label: "Débito" }, { value: "both", label: "Crédito e débito" }];
    const wantsCards = onboardingValues.wantsCards === "yes";
    const cardCount = Math.max(1, Number(onboardingValues.cardCount || 1));
    const cards = wantsCards ? Array.from({ length: cardCount }, (_, index) => {
      const fn = normalizeCardFunction(onboardingValues[`cardFunction${index}`] || "credit");
      const isDebitOnly = fn === "debit";
      const creditFields = isDebitOnly ? "" : `${field("Limite total", `cardTotal${index}`, onboardingValues[`cardTotal${index}`] || "", { placeholder: "0,00", required: true, numeric: "decimal" })}${field("Limite utilizado", `cardUsed${index}`, onboardingValues[`cardUsed${index}`] || "", { placeholder: "0,00", required: true, numeric: "decimal" })}${field("Próximo fechamento", `cardClosingDate${index}`, onboardingValues[`cardClosingDate${index}`] || "", { type: "date", required: true })}${field("Próximo vencimento", `cardDueDate${index}`, onboardingValues[`cardDueDate${index}`] || "", { type: "date", required: true })}`;
      return onboardingRepeatCard(`Cartão ${index + 1}`, index,
        `${selectField("Banco", `cardBankId${index}`, cardBanks, onboardingValues[`cardBankId${index}`] || "", true, "required")}${selectField("Função do cartão", `cardFunction${index}`, cardFnOptions, fn, true, `data-onboarding-card-fn="${index}"`)}${field("Nome do cartão", `cardName${index}`, onboardingValues[`cardName${index}`] || "", { full: true, placeholder: "Ex.: Gold, Platinum", required: true })}${creditFields}`,
        "onboarding-remove-card", cardCount > 1);
    }).join("") : "";
    const cardFields = wantsCards ? `<div class="field full onboarding-repeat-list">${cards}<button type="button" class="button button-light onboarding-add" data-action="onboarding-add-card">${icon("plus")} Adicionar outro cartão</button></div>` : "";
    const form = `<div class="form-grid"><p class="onboarding-step-note full">Passo 3 de 3 · defina os cartões que deseja acompanhar agora.</p><div class="onboarding-extra-question"><div><strong>Deseja cadastrar algum cartão agora?</strong><span>Escolha se é de crédito, débito ou ambos. Você também pode gerenciá-los depois.</span></div>${onboardingChoice("wantsCards", onboardingValues.wantsCards || "no")}</div>${cardFields}</div><div class="modal-actions"><button type="button" class="button button-light" data-action="onboarding-back">Voltar</button><button type="submit" class="button button-primary">Concluir</button></div>`;
    contentRoot.innerHTML = `<form class="modal-form" data-form="onboarding-step-3">${form}</form>`;
    $$("[data-onboarding-card-fn]", contentRoot).forEach((sel) => {
      sel.addEventListener("change", () => {
        saveOnboardingFields($("form[data-form='onboarding-step-3']", contentRoot));
        renderOnboardingStep();
      });
    });
  }

  function resetViewToCurrentMonth() {
    const current = periodOf(localToday());
    view = { ...view, page: "overview", month: current, expenseMonth: current, expenseGlobalSearch: false, expenseDateFrom: "", expenseDateTo: "", expenseDateFromDraft: "", expenseDateToDraft: "", expenseDateError: "", expenseSearch: "", expenseGroup: "todos", expenseCategory: "todas", expenseBank: "todos", expenseMinAmount: "", expenseMaxAmount: "", selectedTransactions: [], bulkCategory: "", commitmentTab: "payments", commitmentMonth: addMonths(current, 1), calendarMonth: current, calendarSelectedDay: localToday(), invoiceHistoryMonth: current, receivableFilter: "pending", planMonth: addMonths(current, 1), cardFilter: "todos", showCardTable: false, openTables: {}, purchaseAmount: "", purchaseInstallments: "1", aiBudgetByPeriod: {} };
  }

  function recordInitialSetup() {
    if (hasFinancialData()) return showToast("A configuração inicial exige um estado financeiro vazio. Limpe os dados atuais primeiro.", true);
    const primaryBank = bankById(onboardingValues.primaryBankId);
    const primaryName = String(onboardingValues.primaryAccountName || "").trim();
    const primaryAmount = parseAmount(onboardingValues.primaryAccountAmount || "0");
    const addExtras = onboardingValues.extraBalances === "yes";
    const extraAccounts = [];
    if (addExtras) {
      const count = Math.max(1, Number(onboardingValues.extraAccountCount || 1));
      for (let index = 0; index < count; index += 1) {
        const bankId = onboardingValues[`extraAccountBank${index}`] || "";
        const name = String(onboardingValues[`extraAccountName${index}`] || "").trim();
        const amountText = String(onboardingValues[`extraAccountAmount${index}`] || "").trim();
        const hasEntry = Boolean(bankId || name || amountText);
        if (!hasEntry) continue;
        const amount = amountText ? parseAmount(amountText) : NaN;
        if (!bankById(bankId) || !name || !Number.isFinite(amount) || amount < 0) return showToast(`Confira banco, nome e saldo da conta adicional ${index + 1}.`, true);
        extraAccounts.push({ id: id("account"), bankId, name, type: "checking", amount, isPrimary: false });
      }
    }
    const walletAmount = addExtras ? parseAmount(onboardingValues.walletAmount || "0") : 0;
    const investmentName = addExtras ? String(onboardingValues.investmentName || "").trim() : "";
    const investmentAmountText = addExtras ? String(onboardingValues.investmentAmount || "").trim() : "";
    const investmentAmount = investmentAmountText ? parseAmount(investmentAmountText) : 0;
    const cardRecords = [];
    if (onboardingValues.wantsCards === "yes") {
      const count = Math.max(1, Number(onboardingValues.cardCount || 1));
      for (let index = 0; index < count; index += 1) {
        const bankId = onboardingValues[`cardBankId${index}`] || "";
        const cardFunction = normalizeCardFunction(onboardingValues[`cardFunction${index}`] || "credit");
        const isDebitOnly = cardFunction === "debit";
        const cardName = String(onboardingValues[`cardName${index}`] || "").trim();
        const bank = bankById(bankId);
        if (!bank || !cardName) return showToast(`Confira o banco e o nome do cartão ${index + 1}.`, true);
        if (cardRecords.some((card) => card.bankId === bank.id && card.cardName.toLocaleLowerCase("pt-BR") === cardName.toLocaleLowerCase("pt-BR"))) return showToast(`O cartão ${cardName} está repetido para o mesmo banco.`, true);
        if (isDebitOnly) {
          cardRecords.push({ id: id("card"), bankId: bank.id, name: bank.name, cardName, cardFunction, total: 0, used: 0, manualUsedBase: 0, available: 0, closingDate: "", dueDate: "" });
          continue;
        }
        const totalText = String(onboardingValues[`cardTotal${index}`] || "").trim();
        const usedText = String(onboardingValues[`cardUsed${index}`] || "").trim();
        const closingDate = onboardingValues[`cardClosingDate${index}`] || "";
        const dueDate = onboardingValues[`cardDueDate${index}`] || "";
        const total = totalText ? parseAmount(totalText) : NaN;
        const used = usedText ? parseAmount(usedText) : 0;
        if (!Number.isFinite(total) || !Number.isFinite(used) || total < 0 || used < 0 || used > total) return showToast(`Confira o banco, nome e limites do cartão ${index + 1}.`, true);
        if (!validISODate(closingDate) || !validISODate(dueDate) || !cardInvoiceDatesValid({ closingDate, dueDate })) return showToast(`Confira as datas do cartão ${index + 1}: vencimento após o fechamento, no mesmo ciclo ou no seguinte.`, true);
        cardRecords.push({ id: id("card"), bankId: bank.id, name: bank.name, cardName, cardFunction, total, used, manualUsedBase: used, available: fromCents(toCents(total) - toCents(used)), closingDate, dueDate });
      }
    }
    if (!primaryBank || !primaryName || !Number.isFinite(primaryAmount) || primaryAmount < 0) return showToast("Informe o banco, o nome e um saldo válido para a conta principal.", true);
    if (!Number.isFinite(walletAmount) || walletAmount < 0) return showToast("Confira o saldo em carteira.", true);
    if (Boolean(investmentName) !== Boolean(investmentAmountText) || !Number.isFinite(investmentAmount) || investmentAmount < 0) return showToast("Informe o nome e o valor do investimento, ou deixe ambos em branco.", true);
    if (addExtras && investmentName && (!Number.isFinite(investmentAmount) || investmentAmount < 0)) return showToast("Confira o valor do investimento.", true);
    if (onboardingValues.wantsCards === "yes" && !cardRecords.length) return showToast("Cadastre pelo menos um cartão ou selecione Não.", true);

    const accountId = id("account");
    data.theme = ["light", "dark", "system"].includes(onboardingValues.theme) ? onboardingValues.theme : "system";
    data.bankAccounts = [{ id: accountId, bankId: primaryBank.id, name: primaryName, type: "checking", amount: primaryAmount, isPrimary: true }, ...extraAccounts];
    data.primaryBankAccountId = accountId;
    data.balances = addExtras ? [{ id: "wallet", name: "Carteira física", amount: walletAmount }] : [];
    data.investmentAccounts = addExtras && investmentName ? [{ id: id("investment"), name: investmentName, type: "Investimento", institution: "", institutionId: "", currentValue: investmentAmount, linkedBalanceId: "", returnRate: null, note: "" }] : [];
    if (data.investmentAccounts.length) logInvestment(data.investmentAccounts[0], "Saldo inicial", toCents(investmentAmount), localToday(), "Configuração inicial");
    data.creditLimits = cardRecords;
    closeModal();
    resetViewToCurrentMonth();
    persist("Configuração inicial concluída", { action: "Configurado", entity: "Dados iniciais", name: `${primaryBank.name} · ${primaryName}`, detail: `Saldo ${money(primaryAmount)} · ${extraAccounts.length} conta(s) adicional(is) · ${cardRecords.length} cartão(ões)` });
  }

  function openDeleteWordModal() {
    $("#modal-root").innerHTML = `<div class="modal-backdrop"><section class="modal danger-confirm-modal" role="dialog" aria-modal="true" aria-labelledby="danger-word-title"><div class="modal-head"><div><h2 id="danger-word-title">Confirme a exclusão</h2><p>Digite a palavra abaixo exatamente como aparece para continuar.</p></div><button class="modal-close" data-action="close-modal" aria-label="Fechar">${icon("close")}</button></div><div class="modal-form"><label class="danger-word-label" for="danger-delete-word">Digite APAGAR</label><input class="danger-word-input" id="danger-delete-word" type="text" autocomplete="off" spellcheck="false" aria-label="Digite APAGAR"><div class="modal-actions"><button class="button button-light" data-action="close-modal">Cancelar</button><button class="button button-danger" type="button" data-action="continue-delete-confirmation" disabled>Continuar</button></div></div></section></div>`;
  }

  function openDeleteConfirmationModal() {
    $("#modal-root").innerHTML = `<div class="modal-backdrop"><section class="modal danger-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="danger-confirm-title"><div class="modal-head"><div><h2 id="danger-confirm-title">Apagar todos os dados?</h2><p>Esta ação é permanente e não pode ser desfeita.</p></div><button class="modal-close" data-action="close-modal" aria-label="Fechar">${icon("close")}</button></div><div class="modal-form"><p>Contas, cartões, faturas, recorrências, lançamentos, saldos e histórico serão apagados irreversivelmente. Baixe um backup JSON antes, se quiser guardar uma cópia.</p><div class="modal-actions"><button class="button button-light" data-action="close-modal">Cancelar</button><button class="button button-danger" data-action="confirm-delete-all">Sim, apagar tudo</button></div></div></section></div>`;
  }

  async function deleteStoredDatabaseKey() {
    if (!window.indexedDB) return;
    const db = await openLocalDatabase();
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(DATABASE_STORE, "readwrite");
      transaction.objectStore(DATABASE_STORE).delete(DATABASE_KEY);
      transaction.oncomplete = () => { db.close(); resolve(); };
      transaction.onerror = () => { const error = transaction.error; db.close(); reject(error || new Error("Não consegui apagar o banco local.")); };
      transaction.onabort = () => { db.close(); reject(transaction.error || new Error("Exclusão cancelada")); };
    });
  }

  async function resetFinancialData() {
    try {
      await saveQueue;
      await deleteStoredDatabaseKey().catch(() => {});
      localStorage.removeItem(STORAGE_KEY);
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(CATEGORY_MIGRATION_BACKUP_KEY + "-")) localStorage.removeItem(key);
      }
    } catch (error) {
      showToast(error.message || "Não consegui apagar todos os dados armazenados.", true);
      return;
    }
    data = clone(seed);
    data.theme = "system";
    data.interfaceSize = "enlarged";
    storageMode = "indexeddb";
    const resetStamp = nextStorageTimestamp();
    localResetTimestamp = resetStamp;
    resetViewToCurrentMonth();
    applyTheme();
    await writeLocalCacheOnly(data, resetStamp);
    if (isLocalOnly) {
      setSyncLabel("local", "Dados locais apagados");
      showToast("Todos os dados locais foram apagados deste navegador.");
    } else {
      setSyncLabel("syncing", "Apagando na nuvem…");
      try {
        await cloudBridge.saveRemote(clone(data), resetStamp, { isCreate: !remoteDocExists, resetAt: resetStamp });
        remoteDocExists = true;
        setSyncLabel("synced", "Dados apagados na nuvem");
        showToast("Todos os dados foram apagados na nuvem e neste dispositivo.");
      } catch (cloudError) {
        console.error("Failed to reset Firestore document:", cloudError);
        setSyncLabel("error", "Erro ao apagar na nuvem");
        showToast("Os dados locais foram apagados, mas não foi possível atualizar a nuvem agora.", true);
      }
    }
    render();
    openOnboardingModal();
  }

  function sanitizeNumericValue(raw, kind) {
    if (cloudBridge.sanitizeNumericByKind) return cloudBridge.sanitizeNumericByKind(raw, kind);
    if (kind === "integer") return String(raw ?? "").replace(/\D+/g, "");
    const allowNegative = kind === "signed-decimal";
    let result = "";
    let seenComma = false;
    for (const ch of String(raw ?? "")) {
      if (ch >= "0" && ch <= "9") result += ch;
      else if (ch === "-" && allowNegative && !result.length) result += ch;
      else if (ch === "," && !seenComma) { seenComma = true; result += ch; }
      else if (ch === ".") result += ch;
    }
    return result;
  }

  function field(label, name, value = "", options = {}) {
    const { type = "text", required = false, placeholder = "", hint = "", full = false, min, max, step, numeric = "", extra = "" } = options;
    const effectiveType = numeric ? "text" : type;
    const zeroMoney = effectiveType === "text" && /^0[,.]00$/.test(String(value));
    const requiredAttr = required && !zeroMoney ? "required" : "";
    const bounds = `${min != null ? `min="${min}"` : ""} ${max != null ? `max="${max}"` : ""} ${step != null ? `step="${step}"` : ""}`;
    const numericAttr = numeric
      ? `inputmode="${numeric === "integer" ? "numeric" : "decimal"}" data-numeric="${esc(numeric)}" autocomplete="off"`
      : "";
    const valueAttr = value == null || zeroMoney ? "" : `value="${esc(value)}"`;
    return `<div class="field ${full ? "full" : ""}"><label for="field-${esc(name)}">${esc(label)}</label><input id="field-${esc(name)}" name="${esc(name)}" type="${esc(effectiveType)}" ${valueAttr} placeholder="${esc(zeroMoney ? "0,00" : placeholder)}" ${zeroMoney ? 'data-default-zero="true"' : ""} ${requiredAttr} ${bounds} ${numericAttr} ${extra}>${hint ? `<span class="hint">${esc(hint)}</span>` : ""}</div>`;
  }

  function selectField(label, name, options, selected, full = false, extra = "") {
    const optionsHtml = options.map((option) => `<option value="${esc(option.value)}" ${option.value === selected ? "selected" : ""}>${esc(option.label)}</option>`).join("");
    return `<div class="field ${full ? "full" : ""}"><label for="field-${esc(name)}">${esc(label)}</label><select id="field-${esc(name)}" name="${esc(name)}" ${extra}>${optionsHtml}</select></div>`;
  }

  function knownPeopleMarkup() {
    const transactionPeople = data.transactions.flatMap((item) => {
      const entries = transactionSplitEntries(item);
      return entries.length ? entries.map((entry) => entry.person) : [item.person];
    });
    const names = [...new Set([
      "Eu",
      ...(data.people || []),
      ...data.receivables.map((item) => item.person),
      ...transactionPeople,
      ...data.installments.map((item) => item.owner)
    ].map((name) => String(name || "").trim()).filter(Boolean))];
    return `<datalist id="known-people">${names.map((name) => `<option value="${esc(name)}"></option>`).join("")}</datalist>`;
  }

  function natureSelect(selected) {
    return selectField("Natureza do gasto", "natureza", [
      { value: "", label: "Automático (pela categoria)" },
      { value: "Essencial", label: "Essencial" },
      { value: "Estilo de vida", label: "Estilo de vida" }
    ], selected || "");
  }

  function paymentMethodIconName(method) {
    return ({ credit: "card", pix: "pix", debit: "debit", cash: "payments" })[method] || "payments";
  }

  function paymentMethodDisplayLabel(method) {
    if (cloudBridge.paymentMethodLabel) return cloudBridge.paymentMethodLabel(method);
    return ({ credit: "Cartão de crédito", pix: "Pix", debit: "Cartão de débito", cash: "Dinheiro" })[method] || "Outro";
  }

  function allowedMethodsFor(type) {
    if (cloudBridge.allowedPaymentMethodsForType) return cloudBridge.allowedPaymentMethodsForType(type);
    return type === "income" ? ["pix", "cash"] : ["credit", "pix", "debit", "cash"];
  }

  function bankChipOptions(includeRecord = null) {
    const options = [];
    const eligible = cloudBridge.filterPixEligibleAccounts
      ? cloudBridge.filterPixEligibleAccounts(data.bankAccounts, includeRecord?.bankAccountId)
      : data.bankAccounts.filter((account) => {
          const t = String(account.type || "").trim().toLowerCase();
          return !t || t === "checking" || t === "payment" || (includeRecord?.bankAccountId && account.id === includeRecord.bankAccountId);
        });
    const accountsByBank = new Map();
    eligible.forEach((account) => {
      const list = accountsByBank.get(account.bankId) || [];
      list.push(account);
      accountsByBank.set(account.bankId, list);
    });
    eligible.forEach((account) => {
      const bName = bankName(account.bankId);
      const count = (accountsByBank.get(account.bankId) || []).length;
      const label = cloudBridge.formatBankChipLabel
        ? cloudBridge.formatBankChipLabel(bName, account.name, count)
        : (count > 1 && account.name ? `${bName} · ${account.name}` : bName);
      options.push({
        value: `account:${account.id}`,
        label,
        bankName: bName,
        isPrimary: account.id === data.primaryBankAccountId
      });
    });
    if (
      includeRecord
      && includeRecord.bankId
      && !includeRecord.bankAccountId
      && !eligible.some((account) => account.bankId === includeRecord.bankId)
    ) {
      const legacyBank = bankById(includeRecord.bankId);
      if (legacyBank) {
        options.push({
          value: `bank:${legacyBank.id}`,
          label: legacyBank.name,
          bankName: legacyBank.name,
          isPrimary: false
        });
      }
    }
    return options.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
  }

  function cardChipOptions(capability) {
    const list = capability === "debit" ? debitCards() : creditCards();
    return list.map((card) => {
      const inst = bankName(card.bankId, card.name);
      return {
        value: `card:${card.id}`,
        label: card.cardName || `Cartão ${inst}`,
        bankName: inst
      };
    });
  }

  function cardFunctionControl(name, selected = "credit", extraAttrs = "") {
    const normalized = normalizeCardFunction(selected);
    const choices = [
      { value: "credit", label: "Crédito" },
      { value: "debit", label: "Débito" },
      { value: "both", label: "Crédito e débito" }
    ];
    return `<div class="field full card-fn-field">
      <label>Função do cartão</label>
      <input type="hidden" name="${esc(name)}" value="${esc(normalized)}" data-card-fn-input="${esc(name)}">
      <div class="card-fn-switch" role="radiogroup" aria-label="Função do cartão" ${extraAttrs}>
        ${choices.map((choice) => `<button type="button" role="radio" aria-checked="${choice.value === normalized}" class="card-fn-option${choice.value === normalized ? " is-active" : ""}" data-card-fn-target="${esc(name)}" data-card-fn-value="${choice.value}">${choice.label}</button>`).join("")}
      </div>
    </div>`;
  }

  function openTransactionModal(record = null, initialType = "expense") {
    const primary = data.bankAccounts.find((account) => account.id === data.primaryBankAccountId);
    const creditList = creditCards();
    const debitList = debitCards();
    const bankChips = bankChipOptions(record);
    const item = record || {
      type: initialType,
      date: localToday(),
      description: "",
      amount: "",
      account: primary ? bankName(primary.bankId) : "",
      bankId: primary?.bankId || "",
      bankAccountId: primary?.id || "",
      transactionKind: initialType === "income" ? "pix" : (creditList.length ? "credit" : "pix"),
      allocation: "me",
      category: "uncategorized",
      personalAmount: "",
      status: initialType === "income" ? "received" : (creditList.length ? "bill" : "paid"),
      person: "",
      note: ""
    };
    const itemAllocation = normalizedAllocation(item);
    const itemCategory = item.category || (["essential", "lifestyle"].includes(item.allocation) ? item.allocation : "uncategorized");
    const incomeOptions = incomeKindOptions();
    const allocationOptions = [
      { value: "me", label: "Só minha parte" }, { value: "shared", label: "Dividido" },
      { value: "other", label: "De terceiros" }, { value: "unknown", label: "A classificar" }
    ];
    const initialMethod = cloudBridge.inferTransactionPaymentMethod
      ? cloudBridge.inferTransactionPaymentMethod(item, {
          hasCreditCards: creditList.length > 0,
          hasDebitCards: debitList.length > 0,
          hasBanks: bankChips.length > 0
        })
      : (item.type === "income" ? (bankChips.length ? "pix" : "cash") : (creditList.length ? "credit" : "pix"));
    const legacySourceInfo = accountOrCardOptions(item);
    const initialSource = initialMethod === "cash" ? "cash:Dinheiro" : (legacySourceInfo.selected || "");
    const statusOptions = item.type === "income"
      ? [{ value: "received", label: "Recebido" }, { value: "due", label: "A receber" }]
      : initialMethod === "credit"
        ? [{ value: "bill", label: "Na fatura" }]
        : [{ value: "paid", label: "Pago" }, { value: "due", label: "A pagar" }];
    const initialSplitEntries = transactionSplitEntries(item);
    const seedDebtors = initialSplitEntries.length ? initialSplitEntries : [{ person: "", amountCents: 0, receivableId: "" }];
    const typeSwitch = `<div class="field full txn-type-switch-field">
      <input type="hidden" id="field-type" name="type" value="${esc(item.type)}">
      <div class="txn-type-switch" role="tablist" aria-label="Tipo de lançamento">
        <button type="button" role="tab" class="txn-type-option is-expense${item.type !== "income" ? " is-active" : ""}" data-txn-type="expense" aria-selected="${item.type !== "income"}">${icon("arrow-down")} <span>Despesa</span></button>
        <button type="button" role="tab" class="txn-type-option is-income${item.type === "income" ? " is-active" : ""}" data-txn-type="income" aria-selected="${item.type === "income"}">${icon("arrow-up")} <span>Receita</span></button>
      </div>
    </div>`;
    const paymentSection = `<div class="field full txn-method-field">
      <label>Forma de pagamento</label>
      <input type="hidden" id="field-paymentMethod" name="paymentMethod" value="${esc(initialMethod)}">
      <input type="hidden" id="field-source" name="source" value="${esc(initialSource)}">
      <input type="hidden" id="field-transactionKind" name="transactionKind" value="${esc(initialMethod)}">
      <div class="txn-method-chips" data-method-chips role="radiogroup" aria-label="Forma de pagamento"></div>
      <div class="txn-secondary-wrap hidden" data-secondary-wrap>
        <span class="txn-secondary-label" data-secondary-label></span>
        <div class="txn-secondary-chips" data-secondary-chips role="radiogroup"></div>
      </div>
    </div>`;
    const renderSplitDebtorRow = (entry = { person: "", amountCents: 0, receivableId: "" }, index = 0, totalRows = 1) => `
      <div class="split-debtor-row" data-split-row data-split-receivable-id="${esc(entry.receivableId || "")}">
        <div class="field">
          <label for="split-person-${index}">Devedor ${index + 1}</label>
          <input id="split-person-${index}" type="text" data-split-person list="known-people" value="${esc(entry.person || "")}" placeholder="Selecione ou digite um nome" autocomplete="off">
        </div>
        <div class="field">
          <label for="split-amount-${index}">Valor (R$)</label>
          <input id="split-amount-${index}" type="text" data-split-amount data-numeric="decimal" inputmode="decimal" autocomplete="off" value="${esc(formatCentsInput(entry.amountCents))}" placeholder="0,00">
        </div>
        <button type="button" class="small-action danger split-remove-btn" data-split-remove aria-label="Remover devedor ${index + 1}" title="Remover devedor" ${totalRows <= 1 ? "disabled" : ""}>${icon("trash")}</button>
      </div>`;
    const form = `${typeSwitch}
      ${field("Data", "date", item.date || localToday(), { type: "date", required: true })}
      ${field("Valor total", "amount", item.amount === "" ? "" : Number(item.amount).toFixed(2).replace(".", ","), { required: true, placeholder: "0,00", numeric: "decimal", hint: "Use vírgula ou ponto para centavos." })}
      ${field("Descrição", "description", item.description, { required: true, full: true, placeholder: "Ex.: mercado, salário, internet" })}
      ${paymentSection}
      <div id="card-purchase-preview" class="form-warning hidden" aria-live="polite"></div>
      <div id="legacy-card-reconcile" class="form-warning hidden"><label><input id="field-reconcileCardPurchase" name="reconcileCardPurchase" type="checkbox"> O limite utilizado atual já inclui esta compra. Vincule-a à fatura sem descontar o limite novamente.</label></div>
      <div class="field full income-kind-field ${item.type === "income" ? "" : "hidden"}"><label for="field-incomeKind">Tipo de receita</label><select id="field-incomeKind" name="incomeKind">${incomeOptions.map((option) => `<option value="${option.value}" ${option.value === (item.incomeKind || "salary") ? "selected" : ""}>${option.label}</option>`).join("")}</select></div>
      <div class="form-divider"></div>
      <div class="field full allocation-field"><label for="field-allocation">Responsável pela despesa</label><select id="field-allocation" name="allocation">${allocationOptions.map((option) => `<option value="${option.value}" ${option.value === itemAllocation ? "selected" : ""}>${option.label}</option>`).join("")}</select><span class="hint">Despesas divididas entram só pela sua parte. Valores de terceiros não entram nos gastos pessoais.</span></div>
      <div class="field category-field"><label for="field-category">Categoria</label><select id="field-category" name="category">${categoryOptions(itemCategory)}</select><span class="cat-suggest-hint hidden" data-txn-cat-suggest></span></div>
      <div class="nature-field">${natureSelect(item.natureza)}</div>
      <section class="split-panel shared-field ${itemAllocation === "shared" ? "" : "hidden"}" data-split-panel>
        <div class="split-panel-head">
          <div>
            <strong>Divisão da despesa</strong>
            <small>A conta só pode ser salva quando sua parte somada aos devedores bater exatamente com o valor total.</small>
          </div>
          <span class="split-count-badge" data-split-count>${seedDebtors.length} ${seedDebtors.length === 1 ? "devedor" : "devedores"}</span>
        </div>
        <div class="split-personal-row">
          <div class="field">
            <label for="field-personalAmount">Sua parte (R$)</label>
            <input id="field-personalAmount" name="personalAmount" type="text" data-numeric="decimal" inputmode="decimal" autocomplete="off" value="${!Number(item.personalAmount) ? "" : Number(item.personalAmount).toFixed(2).replace(".", ",")}" placeholder="0,00">
            <span class="hint">Deixe 0,00 se toda a despesa for reembolsada por terceiros.</span>
          </div>
        </div>
        <div class="split-debtor-list" data-split-list>
          ${seedDebtors.map((entry, index) => renderSplitDebtorRow(entry, index, seedDebtors.length)).join("")}
        </div>
        <div class="split-actions">
          <button type="button" class="button button-light" data-split-add>${icon("plus")} <span>Adicionar devedor</span></button>
          <button type="button" class="button button-quiet" data-split-equal title="Divide o valor total igualmente entre você e todos os devedores">${icon("payments")} <span>Dividir igualmente</span></button>
        </div>
        <div class="split-summary" data-split-summary aria-live="polite"></div>
      </section>
      ${knownPeopleMarkup()}
      ${selectField("Situação", "status", statusOptions, item.status || (item.type === "income" ? "received" : "bill"))}
      <div class="field full"><label for="field-note">Observação</label><input id="field-note" name="note" value="${esc(item.note || "")}" placeholder="Opcional"></div>
      <div class="form-warning">Registros importados servem para consulta e classificação. Somente este novo registro será somado ao total-base do mês.</div>`;
    modalFrame(record ? "Editar lançamento" : "Novo lançamento", "Registre sua parte e deixe o app atualizar o resumo mensal.", form, "transaction", record?.id || "");
    const modalRoot = $("#modal-root");
    const typeSelect = $("#field-type", modalRoot);
    const allocationSelect = $("#field-allocation", modalRoot);
    const sourceSelect = $("#field-source", modalRoot);
    const statusSelect = $("#field-status", modalRoot);
    const transactionKindSelect = $("#field-transactionKind", modalRoot);
    const amountInput = $("#field-amount", modalRoot);
    const personalInput = $("#field-personalAmount", modalRoot);
    const splitList = $("[data-split-list]", modalRoot);
    const splitCountBadge = $("[data-split-count]", modalRoot);
    const splitSummary = $("[data-split-summary]", modalRoot);
    const submitButton = $('button[type="submit"]', modalRoot);

    const readSplitValidation = () => {
      const totalParsed = parseMoneyInputCents(amountInput.value, { allowEmptyZero: false });
      const personalParsed = parseMoneyInputCents(personalInput.value, { allowEmptyZero: true });
      const rows = $$("[data-split-row]", splitList);
      const debtors = rows.map((row) => {
        const personVal = $("[data-split-person]", row)?.value || "";
        const amountParsed = parseMoneyInputCents($("[data-split-amount]", row)?.value || "", { allowEmptyZero: true });
        return {
          person: personVal,
          amountCents: amountParsed.cents,
          invalidAmount: amountParsed.invalid
        };
      });
      return cloudBridge.validateExpenseSplit({
        totalCents: totalParsed.invalid ? 0 : totalParsed.cents,
        personalCents: personalParsed.cents,
        personalInvalid: personalParsed.invalid,
        debtors
      });
    };

    const renumberSplitRows = () => {
      const rows = $$("[data-split-row]", splitList);
      rows.forEach((row, index) => {
        const personInput = $("[data-split-person]", row);
        const amountField = $("[data-split-amount]", row);
        const labels = $$("label", row);
        const removeBtn = $("[data-split-remove]", row);
        if (personInput) {
          personInput.id = `split-person-${index}`;
          if (labels[0]) {
            labels[0].setAttribute("for", `split-person-${index}`);
            labels[0].textContent = `Devedor ${index + 1}`;
          }
        }
        if (amountField) {
          amountField.id = `split-amount-${index}`;
          if (labels[1]) labels[1].setAttribute("for", `split-amount-${index}`);
        }
        if (removeBtn) {
          removeBtn.disabled = rows.length <= 1;
          removeBtn.setAttribute("aria-label", `Remover devedor ${index + 1}`);
        }
      });
      if (splitCountBadge) {
        splitCountBadge.textContent = `${rows.length} ${rows.length === 1 ? "devedor" : "devedores"}`;
      }
    };

    const updateSplitUI = () => {
      const isSharedExpense = typeSelect.value === "expense" && allocationSelect.value === "shared";
      if (!isSharedExpense) {
        if (submitButton) {
          submitButton.disabled = false;
          submitButton.title = "";
        }
        return;
      }
      renumberSplitRows();
      const validation = readSplitValidation();
      const diffLabel = validation.diffCents === 0
        ? "Diferença: R$ 0,00"
        : validation.diffCents > 0
          ? `Faltam ${money(fromCents(validation.diffCents))}`
          : `Excedeu ${money(fromCents(Math.abs(validation.diffCents)))}`;
      const statusIcon = validation.valid ? icon("check") : icon("info");
      const statusText = validation.valid ? "Conta fechada! Tudo bate com o valor total." : validation.error;
      if (splitSummary) {
        splitSummary.className = `split-summary ${validation.valid ? "is-valid" : "is-invalid"}`;
        splitSummary.innerHTML = `
          <div class="split-summary-metrics">
            <div><span>Total</span><strong>${money(fromCents(validation.totalCents))}</strong></div>
            <div><span>Atribuído</span><strong>${money(fromCents(validation.assignedCents))}</strong></div>
            <div><span>${validation.diffCents === 0 ? "Saldo" : validation.diffCents > 0 ? "Falta atribuir" : "Excedente"}</span><strong>${validation.diffCents === 0 ? money(0) : money(fromCents(Math.abs(validation.diffCents)))}</strong></div>
          </div>
          <div class="split-summary-status">${statusIcon}<span>${esc(statusText)}${validation.valid || validation.diffCents === 0 || validation.totalCents <= 0 ? "" : ` (${esc(diffLabel)})`}</span></div>`;
      }
      if (submitButton) {
        submitButton.disabled = !validation.valid;
        submitButton.title = validation.valid ? "" : validation.error;
      }
    };

    const methodInput = $("#field-paymentMethod", modalRoot);
    const methodChipsEl = $("[data-method-chips]", modalRoot);
    const secondaryWrap = $("[data-secondary-wrap]", modalRoot);
    const secondaryLabel = $("[data-secondary-label]", modalRoot);
    const secondaryChipsEl = $("[data-secondary-chips]", modalRoot);
    const lastSelectedByMethod = {
      credit: "",
      debit: "",
      pix: "",
      cash: "cash:Dinheiro"
    };
    if (initialSource && initialMethod !== "cash") {
      lastSelectedByMethod[initialMethod] = initialSource;
    }

    const secondaryOptionsFor = (method) => {
      if (method === "credit") return cardChipOptions("credit");
      if (method === "debit") return cardChipOptions("debit");
      if (method === "pix") return bankChipOptions(record);
      return [];
    };

    const renderPaymentChips = () => {
      const isIncome = typeSelect.value === "income";
      const allowed = allowedMethodsFor(isIncome ? "income" : "expense");
      if (!allowed.includes(methodInput.value)) {
        methodInput.value = allowed.includes("pix") && bankChipOptions(record).length ? "pix" : allowed[0];
      }
      const method = methodInput.value;
      transactionKindSelect.value = method;

      methodChipsEl.innerHTML = allowed.map((m) => {
        const active = m === method;
        return `<button type="button" role="radio" aria-checked="${active}" class="txn-method-chip${active ? " is-active" : ""}" data-method-chip="${m}">${icon(paymentMethodIconName(m))}<span>${esc(paymentMethodDisplayLabel(m))}</span></button>`;
      }).join("");

      if (method === "cash") {
        sourceSelect.value = "cash:Dinheiro";
        secondaryWrap.classList.add("hidden");
        secondaryChipsEl.innerHTML = "";
        return;
      }

      const secOpts = secondaryOptionsFor(method);
      const headingText = method === "credit"
        ? "Qual cartão de crédito?"
        : method === "debit"
          ? "Qual cartão de débito?"
          : isIncome
            ? "Em qual banco recebeu o Pix?"
            : "De qual banco saiu o Pix?";
      secondaryLabel.textContent = headingText;
      secondaryWrap.classList.remove("hidden");

      if (!secOpts.length) {
        sourceSelect.value = "";
        const emptyMsg = method === "credit"
          ? "Nenhum cartão de crédito cadastrado. Adicione um em Contas e cartões."
          : method === "debit"
            ? "Nenhum cartão de débito cadastrado. Adicione ou edite um cartão em Contas e cartões."
            : "Nenhuma conta corrente ou de pagamento cadastrada. Adicione uma em Contas e cartões.";
        secondaryChipsEl.innerHTML = `<p class="txn-secondary-empty">${esc(emptyMsg)}</p>`;
        return;
      }

      const preferred = lastSelectedByMethod[method] || sourceSelect.value;
      const validMatch = secOpts.find((opt) => opt.value === preferred)
        || (record && method === "pix" && record.bankId ? secOpts.find((opt) => opt.value === `bank:${record.bankId}` || data.bankAccounts.some((acc) => `account:${acc.id}` === opt.value && acc.bankId === record.bankId)) : null)
        || secOpts[0];
      const chosenValue = validMatch.value;
      sourceSelect.value = chosenValue;
      lastSelectedByMethod[method] = chosenValue;

      secondaryChipsEl.setAttribute("aria-label", headingText);
      secondaryChipsEl.innerHTML = secOpts.map((opt) => {
        const active = opt.value === chosenValue;
        const sub = opt.sublabel && opt.sublabel.toLocaleLowerCase("pt-BR") !== opt.label.toLocaleLowerCase("pt-BR")
          ? `<small>${esc(opt.sublabel)}</small>`
          : "";
        return `<button type="button" role="radio" aria-checked="${active}" class="txn-secondary-chip${active ? " is-active" : ""}" data-source-chip="${esc(opt.value)}">${bankLogoMarkup(opt.bankName)}<span class="txn-secondary-chip-copy"><strong>${esc(opt.label)}</strong>${sub}</span></button>`;
      }).join("");
    };

    let updateCardPurchase = () => {};
    const update = () => {
      const isIncome = typeSelect.value === "income";
      renderPaymentChips();
      const method = methodInput.value;
      $(".allocation-field", modalRoot).classList.toggle("hidden", isIncome);
      $(".category-field", modalRoot).classList.toggle("hidden", isIncome);
      $(".nature-field", modalRoot).classList.toggle("hidden", isIncome);
      $(".income-kind-field", modalRoot).classList.toggle("hidden", !isIncome);
      $$(".shared-field", modalRoot).forEach((element) => element.classList.toggle("hidden", isIncome || allocationSelect.value !== "shared"));
      const wanted = isIncome
        ? [{ value: "received", label: "Recebido" }, { value: "due", label: "A receber" }]
        : method === "credit"
          ? [{ value: "bill", label: "Na fatura" }]
          : [{ value: "paid", label: "Pago" }, { value: "due", label: "A pagar" }];
      const current = statusSelect.value;
      statusSelect.innerHTML = wanted.map((option) => `<option value="${option.value}" ${option.value === current ? "selected" : ""}>${option.label}</option>`).join("");
      if (!wanted.some((option) => option.value === current)) statusSelect.value = wanted[0].value;
      statusSelect.disabled = !isIncome && method === "credit";
      updateCardPurchase();
      updateSplitUI();
    };
    updateCardPurchase = () => {
      const preview = $("#card-purchase-preview", modalRoot);
      const reconcileBox = $("#legacy-card-reconcile", modalRoot);
      const reconcileInput = $("#field-reconcileCardPurchase", modalRoot);
      const method = methodInput.value;
      const isCreditExpense = typeSelect.value === "expense" && method === "credit";
      if (!isCreditExpense || !sourceSelect.value) {
        preview.classList.add("hidden");
        preview.textContent = "";
        reconcileBox.classList.add("hidden");
        reconcileInput.checked = false;
        return;
      }
      const cardSelection = transactionCardForSource(sourceSelect.value, "credit");
      const card = cardSelection.card;
      if (!card) {
        preview.classList.add("hidden");
        preview.textContent = "";
        reconcileBox.classList.add("hidden");
        reconcileInput.checked = false;
        return;
      }
      statusSelect.value = "bill";
      transactionKindSelect.value = "credit";
      const date = $("#field-date", modalRoot).value;
      const amountText = amountInput.value;
      const amount = amountText ? parseAmount(amountText) : 0;
      const isLegacyCardPurchase = Boolean(record && record.type === "expense" && record.cardUsageAppliedAmount == null && !record.baseline);
      const canReconcileLegacy = Boolean(isLegacyCardPurchase
        && (!record.cardId || record.cardId === card.id) && (!record.bankId || record.bankId === card.bankId));
      reconcileBox.classList.toggle("hidden", !canReconcileLegacy);
      if (!canReconcileLegacy) reconcileInput.checked = false;
      if (isLegacyCardPurchase) {
        preview.classList.remove("hidden");
        preview.textContent = !canReconcileLegacy
          ? "Este lançamento está associado a outro banco ou cartão. Para evitar alterar o limite errado, confira o cartão antes de vincular."
          : reconcileInput.checked
            ? "O lançamento será vinculado à fatura; o limite atual será preservado e só a diferença de valor será aplicada."
            : "Este lançamento é anterior à automação. Se você já incluiu o valor no limite, marque a caixa abaixo para vinculá-lo à fatura sem duplicar o limite.";
        return;
      }
      const oldPayment = record?.invoicePaymentId ? data.payments.find((entry) => entry.id === record.invoicePaymentId) : null;
      const oldUsage = record?.cardUsageAppliedCardId === card.id && !oldPayment?.paid ? Number(record.cardUsageAppliedAmount || 0) : 0;
      const projectedAvailable = fromCents(toCents(card.total || 0) - toCents(card.used || 0) + toCents(oldUsage) - (Number.isFinite(amount) ? toCents(amount) : 0));
      const cycle = cardInvoiceCycle(card, date);
      preview.classList.remove("hidden");
      preview.textContent = cycle
        ? `Compra no cartão: limite atualizado automaticamente. Fatura com vencimento em ${dateText(cycle.dueDate)}${cycle.projected ? " (ciclo estimado a partir das datas cadastradas)" : ""}. Crédito disponível após salvar: ${money(projectedAvailable)}.`
        : card.closingDate && card.dueDate
          ? "O limite será atualizado, mas fechamento e vencimento parecem pertencer a ciclos diferentes. Revise as datas do cartão antes de salvar."
          : "O limite será atualizado automaticamente. Para gerar a fatura correta, informe o próximo fechamento e vencimento deste cartão em Contas e cartões.";
    };
    const typeSwitchButtons = $$("[data-txn-type]", modalRoot);
    typeSwitchButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextType = btn.dataset.txnType === "income" ? "income" : "expense";
        if (typeSelect.value === nextType) return;
        typeSelect.value = nextType;
        typeSwitchButtons.forEach((option) => {
          const active = option.dataset.txnType === nextType;
          option.classList.toggle("is-active", active);
          option.setAttribute("aria-selected", String(active));
        });
        update();
      });
    });
    methodChipsEl.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-method-chip]");
      if (!btn) return;
      const nextMethod = btn.dataset.methodChip;
      if (!nextMethod || methodInput.value === nextMethod) return;
      methodInput.value = nextMethod;
      update();
    });
    secondaryChipsEl.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-source-chip]");
      if (!btn) return;
      const nextSource = btn.dataset.sourceChip;
      if (!nextSource) return;
      sourceSelect.value = nextSource;
      lastSelectedByMethod[methodInput.value] = nextSource;
      $$("[data-source-chip]", secondaryChipsEl).forEach((chip) => {
        const active = chip.dataset.sourceChip === nextSource;
        chip.classList.toggle("is-active", active);
        chip.setAttribute("aria-checked", String(active));
      });
      updateCardPurchase();
    });
    allocationSelect.addEventListener("change", update);
    $("#field-reconcileCardPurchase", modalRoot).addEventListener("change", updateCardPurchase);
    $("#field-date", modalRoot).addEventListener("input", updateCardPurchase);
    amountInput.addEventListener("input", () => {
      updateCardPurchase();
      updateSplitUI();
    });
    personalInput.addEventListener("input", updateSplitUI);
    splitList.addEventListener("input", updateSplitUI);
    splitList.addEventListener("click", (event) => {
      const removeBtn = event.target.closest("[data-split-remove]");
      if (!removeBtn) return;
      const rows = $$("[data-split-row]", splitList);
      if (rows.length <= 1) return;
      removeBtn.closest("[data-split-row]")?.remove();
      updateSplitUI();
    });
    $("[data-split-add]", modalRoot)?.addEventListener("click", () => {
      const index = $$("[data-split-row]", splitList).length;
      const wrapper = document.createElement("div");
      wrapper.innerHTML = renderSplitDebtorRow({ person: "", amountCents: 0, receivableId: "" }, index, index + 1);
      const newRow = wrapper.firstElementChild;
      if (newRow) {
        splitList.appendChild(newRow);
        updateSplitUI();
        $("[data-split-person]", newRow)?.focus();
      }
    });
    $("[data-split-equal]", modalRoot)?.addEventListener("click", () => {
      const totalParsed = parseMoneyInputCents(amountInput.value, { allowEmptyZero: false });
      if (totalParsed.invalid || totalParsed.cents <= 0) {
        showToast("Informe um valor total maior que zero antes de dividir igualmente.", true);
        amountInput.focus();
        return;
      }
      const rows = $$("[data-split-row]", splitList);
      const shares = cloudBridge.splitEvenlyCents(totalParsed.cents, 1 + rows.length);
      personalInput.value = formatCentsInput(shares[0]);
      rows.forEach((row, index) => {
        const input = $("[data-split-amount]", row);
        if (input) input.value = formatCentsInput(shares[index + 1]);
      });
      updateSplitUI();
    });
    update();
    if (!record) {
      const descEl = $("#field-description", modalRoot);
      const catEl = $("#field-category", modalRoot);
      const natEl = $("#field-natureza", modalRoot);
      const hintEl = $("[data-txn-cat-suggest]", modalRoot);
      let userTouchedCat = false;
      catEl?.addEventListener("change", () => { userTouchedCat = true; });
      descEl?.addEventListener("input", () => {
        if (typeSelect?.value === "income" || !hintEl || !catEl) return;
        const suggestion = findCategorySuggestion(descEl.value);
        if (!suggestion) { hintEl.classList.add("hidden"); hintEl.textContent = ""; return; }
        hintEl.classList.remove("hidden");
        hintEl.innerHTML = `${esc(suggestion.label)} → <strong>${esc(categoryLabel(suggestion.categoryId))}</strong>`;
        if (!userTouchedCat && (catEl.value === "uncategorized" || !catEl.value)) {
          catEl.value = suggestion.categoryId;
          if (natEl && suggestion.natureza && !natEl.value) natEl.value = suggestion.natureza;
        }
      });
    }
  }

  function openQuickExpenseModal() {
    const primary = data.bankAccounts.find((account) => account.id === data.primaryBankAccountId);
    const defaultCat = view.lastQuickCategory && expenseCategoryIdSet().has(view.lastQuickCategory) ? view.lastQuickCategory : "uncategorized";
    const defaultSourceLabel = primary ? bankName(primary.bankId) : "Pix / Débito";
    const form = `
      <div class="field full">
        <label for="quick-amount">Valor (R$)</label>
        <input id="quick-amount" name="amount" type="text" data-numeric="decimal" inputmode="decimal" placeholder="0,00" required autocomplete="off">
      </div>
      <div class="field full">
        <label for="quick-description">Descrição</label>
        <input id="quick-description" name="description" type="text" placeholder="Ex.: Uber, iFood, padaria" required autocomplete="off">
        <span class="cat-suggest-hint hidden" data-quick-cat-suggest aria-live="polite"></span>
      </div>
      <div class="field full">
        <label for="quick-category">Categoria</label>
        <select id="quick-category" name="category">${categoryOptions(defaultCat)}</select>
      </div>
      <div class="field full quick-meta-row">
        <label class="bulk-inline-check"><input type="checkbox" name="saveRule"><span>Lembrar regra para nomes parecidos</span></label>
        <span class="quick-source-hint">Data: hoje · ${esc(defaultSourceLabel)}</span>
      </div>`;
    modalFrame("Gasto rápido", "Registre em segundos com sugestão automática de categoria.", form, "quick-expense", "");
    const modalRoot = $("#modal-root");
    const descInput = $("#quick-description", modalRoot);
    const catSelect = $("#quick-category", modalRoot);
    const hintEl = $("[data-quick-cat-suggest]", modalRoot);
    let userChangedCat = false;
    catSelect?.addEventListener("change", () => { userChangedCat = true; });
    descInput?.addEventListener("input", () => {
      if (!hintEl || !catSelect) return;
      const suggestion = findCategorySuggestion(descInput.value);
      if (!suggestion) {
        hintEl.classList.add("hidden");
        hintEl.textContent = "";
        return;
      }
      hintEl.classList.remove("hidden");
      hintEl.innerHTML = `Sugestão: <strong>${esc(categoryLabel(suggestion.categoryId))}</strong> (${esc(suggestion.label)})`;
      if (!userChangedCat) catSelect.value = suggestion.categoryId;
    });
  }

  function recordQuickExpense(form) {
    const amount = parseAmount(getFormValue(form, "amount"));
    const description = getFormValue(form, "description").trim();
    if (!description || !Number.isFinite(amount) || amount <= 0) {
      return showToast("Informe o valor e a descrição do gasto.", true);
    }
    const category = getFormValue(form, "category") || "uncategorized";
    const matched = findCategorySuggestion(description);
    const primary = data.bankAccounts.find((account) => account.id === data.primaryBankAccountId);
    const date = localToday();
    const saveRule = Boolean(form.elements.namedItem("saveRule")?.checked);
    const item = {
      id: id("txn"),
      type: "expense",
      date,
      description,
      amount,
      account: primary ? bankName(primary.bankId) : "Pix",
      bankId: primary?.bankId || "",
      bankAccountId: primary?.id || "",
      cardId: "",
      allocation: "me",
      paymentMethod: primary ? "pix" : "cash",
      transactionKind: primary ? "pix" : "cash",
      category,
      natureza: matched?.natureza || "",
      incomeKind: "",
      personalAmount: amount,
      status: "paid",
      person: "",
      note: "",
      linkedReceivableId: "",
      linkedReceivableIds: [],
      createdAt: Date.now()
    };
    data.transactions.push(item);
    if (category && category !== "uncategorized") {
      view.lastQuickCategory = category;
      if (saveRule && typeof cloudBridge.upsertCategoryRule === "function") {
        const kw = typeof cloudBridge.suggestRuleKeyword === "function" ? cloudBridge.suggestRuleKeyword(description) : description;
        categoryRules = cloudBridge.upsertCategoryRule(categoryRules, { keyword: kw, categoryId: category, natureza: item.natureza });
        saveCategoryRules();
      }
    }
    closeModal();
    view.expenseMonth = periodOf(date);
    const budgetAlertNotice = consumeBudgetAlertEscalation(periodOf(date));
    persist(
      `Gasto rápido registrado · ${money(amount)}`,
      { action: "Adicionado", entity: "Gasto rápido", name: description, detail: `${money(amount)} · ${categoryLabel(category)}` },
      budgetAlertNotice ? { budgetAlertNotice } : {}
    );
  }

  function openMonthlyCeilingModal(period) {
    const existing = monthlyCeilingOverrides.byPeriod?.[period] ?? monthlyCeilingOverrides.defaultLimit ?? "";
    const catSum = budgetCategorySumFor(period);
    const form = `
      <div class="field full">
        <label for="ceiling-amount">Teto total para ${esc(monthText(period, true))} (R$)</label>
        <input id="ceiling-amount" name="limit" type="text" data-numeric="decimal" inputmode="decimal" value="${existing ? Number(existing).toFixed(2).replace(".", ",") : ""}" placeholder="Ex.: 2.500,00" required>
        <span class="hint">${catSum > 0 ? `Soma atual das categorias: ${money(catSum)}. O teto total substitui a soma nos alertas sem alterar os limites individuais.` : "Independente dos limites por categoria."}</span>
      </div>
      <div class="field full">
        <label class="bulk-inline-check"><input type="checkbox" name="applyDefault"><span>Usar também como padrão para os próximos meses sem teto próprio</span></label>
      </div>`;
    modalFrame("Teto total do mês", "Defina um limite geral independente das categorias.", form, "monthly-ceiling", period);
  }

  function recordMonthlyCeiling(form) {
    const period = form.dataset.id || view.planMonth;
    const limit = parseAmount(getFormValue(form, "limit"));
    if (!Number.isFinite(limit) || limit <= 0) return showToast("Informe um teto maior que zero.", true);
    const rounded = round(limit);
    monthlyCeilingOverrides.byPeriod = { ...(monthlyCeilingOverrides.byPeriod || {}), [period]: rounded };
    if (form.elements.namedItem("applyDefault")?.checked) {
      monthlyCeilingOverrides.defaultLimit = rounded;
    }
    saveMonthlyCeilingOverrides();
    closeModal();
    const notice = consumeBudgetAlertEscalation(period);
    if (notice) showToast(notice.message, notice.level === "exceeded" ? true : "warning", 4600);
    else showToast(`Teto total definido em ${money(rounded)}.`);
    render();
  }

  function recordCategoryRule(form) {
    if (typeof cloudBridge.upsertCategoryRule !== "function") return;
    const keyword = getFormValue(form, "keyword").trim();
    const categoryId = getFormValue(form, "categoryId");
    const natureza = getFormValue(form, "natureza");
    if (keyword.length < 2 || !categoryId) return showToast("Informe a palavra-chave e a categoria.", true);
    categoryRules = cloudBridge.upsertCategoryRule(categoryRules, { keyword, categoryId, natureza });
    saveCategoryRules();
    showToast(`Regra salva para “${keyword}”.`);
    render();
  }

  function openPaymentModal(item = null) {
    const primary = data.bankAccounts.find((account) => account.id === data.primaryBankAccountId);
    const record = item || { name: "", dueDate: localToday(), amount: "", includedAmount: "", account: primary ? bankName(primary.bankId) : "Sem conta", bankId: primary?.bankId || "", bankAccountId: primary?.id || "", paid: false, note: "" };
    const source = accountOrCardOptions(record);
    const paidOptions = [{ value: "false", label: "Em aberto" }, { value: "true", label: "Pago" }];
    const form = `${field("Nome do pagamento", "name", record.name, { required: true, full: true, placeholder: "Ex.: aluguel, fatura do cartão" })}
      ${field("Vencimento", "dueDate", record.dueDate || localToday(), { type: "date", required: true })}
      ${selectField("Conta ou cartão", "source", source.options, source.selected || source.options[0]?.value)}
      ${field("Valor original", "amount", Number(record.amount || 0).toFixed(2), { required: true, placeholder: "0,00", numeric: "decimal" })}
      ${field("Valor que entra no total", "includedAmount", Number(record.includedAmount ?? record.amount ?? 0).toFixed(2), { required: true, numeric: "decimal", hint: "Pode ser menor se houver ajuste para não contar duas vezes." })}
      ${selectField("Situação", "paid", paidOptions, String(Boolean(record.paid)))}
      <div class="field full"><label for="field-note">Observação</label><input id="field-note" name="note" value="${esc(record.note || "")}" placeholder="Opcional"></div>`;
    modalFrame(item ? "Editar pagamento" : "Novo pagamento", "O valor previsto pode ser ajustado para evitar duplicidades.", form, "payment", item?.id || "");
  }

  function paymentFundingOptions(item) {
    const options = [];
    data.bankAccounts.forEach((account) => {
      options.push({
        value: `bank:${account.id}`,
        label: `${bankName(account.bankId)} · ${account.name} (${money(account.amount || 0)})`,
        amountCents: toCents(account.amount || 0),
        shortLabel: `${bankName(account.bankId)} · ${account.name}`
      });
    });
    data.balances.forEach((bal) => {
      options.push({
        value: `balance:${bal.id}`,
        label: `${bal.name} (${money(bal.amount || 0)})`,
        amountCents: toCents(bal.amount || 0),
        shortLabel: bal.name
      });
    });
    options.push({
      value: "none:",
      label: "Não descontar de saldo (apenas marcar paga)",
      amountCents: null,
      shortLabel: ""
    });
    let selected = "none:";
    if (item?.bankAccountId && data.bankAccounts.some((a) => a.id === item.bankAccountId)) {
      selected = `bank:${item.bankAccountId}`;
    } else if (data.primaryBankAccountId && data.bankAccounts.some((a) => a.id === data.primaryBankAccountId)) {
      selected = `bank:${data.primaryBankAccountId}`;
    } else if (data.bankAccounts.length) {
      selected = `bank:${data.bankAccounts[0].id}`;
    } else if (data.balances.length) {
      selected = `balance:${data.balances[0].id}`;
    }
    return { options, selected };
  }

  function openPayPaymentModal(item) {
    if (!item || item.paid) return;
    const dueLabel = item.dueDate ? dateText(item.dueDate) : "Sem data";
    const defaultAmount = fromCents(Math.max(0, toCents(effectivePayment(item))));
    const funding = paymentFundingOptions(item);
    const selectOpts = funding.options.map((o) => `<option value="${esc(o.value)}" ${o.value === funding.selected ? "selected" : ""}>${esc(o.label)}</option>`).join("");
    const cardNotice = item.cardId
      ? `<p class="soft-note">Ao confirmar o pagamento desta fatura, o limite utilizado do cartão será liberado automaticamente.</p>`
      : "";
    const form = `<div class="pay-summary-box">
        <div><span>Compromisso</span><strong>${esc(item.name)}</strong></div>
        <div><span>Vencimento</span><strong>${esc(dueLabel)}</strong></div>
      </div>
      ${field("Valor pago", "paidAmount", defaultAmount.toFixed(2), { required: true, placeholder: "0,00", numeric: "decimal" })}
      ${field("Data do pagamento", "paidAt", localToday(), { type: "date", required: true })}
      <div class="field full"><label for="field-fundingSource">Descontar de qual conta?</label><select id="field-fundingSource" name="fundingSource">${selectOpts}</select></div>
      <div class="pay-balance-preview" id="pay-balance-preview" aria-live="polite"></div>
      ${cardNotice}`;
    const root = $("#modal-root");
    root.innerHTML = `<div class="modal-backdrop" data-modal-backdrop><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-head"><div><h2 id="modal-title">Registrar pagamento</h2><p>Escolha a conta para abater o valor direto no saldo.</p></div><button type="button" class="modal-close" data-action="close-modal" aria-label="Fechar">${icon("close")}</button></div><form class="modal-form" data-form="pay-payment" data-id="${esc(item.id)}"><div class="form-grid">${form}</div><div class="modal-actions"><button type="button" class="button button-light" data-action="close-modal">Cancelar</button><button type="submit" class="button button-primary">${icon("check")} Confirmar pagamento</button></div></form></section></div>`;
    const formEl = $("form[data-form='pay-payment']", root);
    const updatePreview = () => updatePayBalancePreview(formEl);
    formEl?.addEventListener("input", updatePreview);
    formEl?.addEventListener("change", updatePreview);
    updatePreview();
  }

  function updatePayBalancePreview(form) {
    const preview = $("#pay-balance-preview", form);
    if (!preview) return;
    const rawSource = getFormValue(form, "fundingSource");
    const [kind, idPart] = String(rawSource || "").split(":");
    const amountCents = Math.max(0, toCents(parseAmount(getFormValue(form, "paidAmount")) || 0));
    if (kind === "none") {
      preview.className = "pay-balance-preview is-neutral";
      preview.innerHTML = `<span>Nenhum saldo será alterado. O compromisso ficará apenas marcado como pago.</span>`;
      return;
    }
    const account = kind === "bank"
      ? data.bankAccounts.find((a) => a.id === idPart)
      : data.balances.find((b) => b.id === idPart);
    if (!account) {
      preview.innerHTML = "";
      return;
    }
    const beforeCents = toCents(account.amount || 0);
    const afterCents = beforeCents - amountCents;
    const isNeg = afterCents < 0;
    preview.className = `pay-balance-preview ${isNeg ? "is-warning" : "is-ok"}`;
    preview.innerHTML = `<div><span>Saldo atual</span><strong>${money(fromCents(beforeCents))}</strong></div>
      <span class="pay-preview-arrow" aria-hidden="true">→</span>
      <div><span>Novo saldo estimado</span><strong>${money(fromCents(afterCents))}</strong></div>
      ${isNeg ? `<small class="pay-preview-warn">A conta ficará negativa após este pagamento.</small>` : ""}`;
  }

  function confirmPayPayment(form) {
    const recordId = form.dataset.id;
    const item = data.payments.find((payment) => payment.id === recordId);
    if (!item) return;
    const paidAmount = parseAmount(getFormValue(form, "paidAmount"));
    if (!Number.isFinite(paidAmount) || paidAmount < 0) return showToast("Informe um valor válido para o pagamento.", true);
    const paidAmountCents = toCents(paidAmount);
    const paidAt = validISODate(getFormValue(form, "paidAt")) ? getFormValue(form, "paidAt") : localToday();
    const [kind, ...rest] = String(getFormValue(form, "fundingSource") || "none:").split(":");
    const sourceId = rest.join(":");
    let paidFromAccountKind = "none";
    let paidFromAccountId = "";
    let paidFromLabel = "";
    let deductedAmountCents = 0;
    let balanceDetail = "";
    if (kind === "bank" && sourceId) {
      const account = data.bankAccounts.find((a) => a.id === sourceId);
      if (!account) return showToast("Conta selecionada não encontrada.", true);
      const beforeCents = toCents(account.amount || 0);
      const afterCents = beforeCents - paidAmountCents;
      account.amount = fromCents(afterCents);
      paidFromAccountKind = "bank";
      paidFromAccountId = account.id;
      paidFromLabel = `${bankName(account.bankId)} · ${account.name}`;
      deductedAmountCents = paidAmountCents;
      balanceDetail = ` · descontado de ${paidFromLabel} (${money(fromCents(beforeCents))} → ${money(fromCents(afterCents))})`;
    } else if (kind === "balance" && sourceId) {
      const bal = data.balances.find((b) => b.id === sourceId);
      if (!bal) return showToast("Saldo selecionado não encontrado.", true);
      const beforeCents = toCents(bal.amount || 0);
      const afterCents = beforeCents - paidAmountCents;
      bal.amount = fromCents(afterCents);
      paidFromAccountKind = "balance";
      paidFromAccountId = bal.id;
      paidFromLabel = bal.name;
      deductedAmountCents = paidAmountCents;
      balanceDetail = ` · descontado de ${paidFromLabel} (${money(fromCents(beforeCents))} → ${money(fromCents(afterCents))})`;
    }
    item.paid = true;
    item.paidAt = paidAt;
    item.paidAmountCents = paidAmountCents;
    item.paidFromAccountKind = paidFromAccountKind;
    item.paidFromAccountId = paidFromAccountId;
    item.paidFromLabel = paidFromLabel;
    item.deductedAmountCents = deductedAmountCents;
    if (item.cardId) syncCardUsage(item.cardId);
    closeModal();
    persist(
      paidFromLabel ? `Pago via ${paidFromLabel}` : "Pagamento marcado como pago",
      { action: "Pago", entity: "Pagamento", name: item.name, detail: `${money(fromCents(paidAmountCents))} · vencimento ${dateText(item.dueDate)}${balanceDetail}` }
    );
  }

  function openReopenPaymentModal(item) {
    if (!item) return;
    const hasDeduction = Number(item.deductedAmountCents || 0) > 0 && item.paidFromAccountId && item.paidFromAccountKind !== "none";
    if (!hasDeduction) {
      item.paid = false;
      item.paidAt = "";
      item.paidFromAccountKind = "";
      item.paidFromAccountId = "";
      item.paidFromLabel = "";
      item.deductedAmountCents = 0;
      if (item.cardId) syncCardUsage(item.cardId);
      persist("Pagamento reaberto", { action: "Reaberto", entity: "Pagamento", name: item.name, detail: `${money(effectivePayment(item))} · vencimento ${dateText(item.dueDate)}` });
      return;
    }
    $("#modal-root").innerHTML = `<div class="modal-backdrop" data-modal-backdrop><section class="modal" role="alertdialog" aria-modal="true" aria-labelledby="reopen-pay-title"><div class="modal-head"><div><h2 id="reopen-pay-title">Reabrir pagamento?</h2><p>${esc(item.name)}</p></div><button type="button" class="modal-close" data-action="close-modal" aria-label="Fechar">${icon("close")}</button></div><div class="modal-form"><p>Este pagamento descontou <strong>${money(fromCents(item.deductedAmountCents))}</strong> de <strong>${esc(item.paidFromLabel || "sua conta")}</strong>. Deseja devolver esse valor ao saldo ao reabrir?</p><div class="modal-actions"><button type="button" class="button button-light" data-action="confirm-reopen-no-refund" data-id="${esc(item.id)}">Só reabrir</button><button type="button" class="button button-primary" data-action="confirm-reopen-refund" data-id="${esc(item.id)}">${icon("undo")} Reabrir e estornar</button></div></div></section></div>`;
  }

  function confirmReopenPayment(recordId, refund) {
    const item = data.payments.find((payment) => payment.id === recordId);
    if (!item) return;
    let refundDetail = "";
    const deducted = Math.max(0, Math.round(Number(item.deductedAmountCents || 0)));
    if (refund && deducted > 0 && item.paidFromAccountId) {
      const target = item.paidFromAccountKind === "bank"
        ? data.bankAccounts.find((a) => a.id === item.paidFromAccountId)
        : item.paidFromAccountKind === "balance"
          ? data.balances.find((b) => b.id === item.paidFromAccountId)
          : null;
      if (target) {
        target.amount = fromCents(toCents(target.amount || 0) + deducted);
        refundDetail = ` · estornado ${money(fromCents(deducted))} para ${item.paidFromLabel}`;
      }
    }
    item.paid = false;
    item.paidAt = "";
    item.paidFromAccountKind = "";
    item.paidFromAccountId = "";
    item.paidFromLabel = "";
    item.deductedAmountCents = 0;
    item.paidAmountCents = 0;
    if (item.cardId) syncCardUsage(item.cardId);
    closeModal();
    persist(refundDetail ? "Pagamento reaberto e valor estornado" : "Pagamento reaberto", {
      action: "Reaberto",
      entity: "Pagamento",
      name: item.name,
      detail: `${money(effectivePayment(item))} · vencimento ${dateText(item.dueDate)}${refundDetail}`
    });
  }

  function openRecurringModal(item = null) {
    const primary = data.bankAccounts.find((account) => account.id === data.primaryBankAccountId);
    const fallbackCard = data.creditLimits[0];
    const record = item || { name: "", amountCents: 0, chargeDay: 1, frequency: "monthly", startDate: localToday(), category: "subscriptions", active: true, account: primary ? bankName(primary.bankId) : fallbackCard ? bankName(fallbackCard.bankId, fallbackCard.name) : "", bankId: primary?.bankId || fallbackCard?.bankId || "", bankAccountId: primary?.id || "", cardId: "" };
    const source = accountOrCardOptions(record);
    const frequencyOptions = [{ value: "monthly", label: "Mensal" }, { value: "annual", label: "Anual" }];
    const categories = expenseCategories().map((category) => ({ value: category.id, label: categoryLabel(category.id) }));
    const form = `${field("Assinatura ou cobrança", "name", record.name || "", { required: true, full: true, placeholder: "Ex.: Spotify, ChatGPT, Internet" })}${field("Valor", "amount", record.amountCents != null ? fromCents(record.amountCents).toFixed(2) : Number(record.amount || 0).toFixed(2), { required: true, placeholder: "0,00", numeric: "decimal" })}${selectField("Frequência", "frequency", frequencyOptions, record.frequency || "monthly")}${field("Dia da cobrança", "chargeDay", record.chargeDay || 1, { numeric: "integer", min: 1, max: 31, step: 1, required: true, hint: "Em meses mais curtos, será usado o último dia do mês." })}${field("Primeira cobrança", "startDate", record.startDate || localToday(), { type: "date", required: true })}${selectField("Forma de pagamento", "source", source.options, source.selected || source.options[0]?.value, true)}${selectField("Categoria", "category", categories, record.category || "subscriptions")}<div class="form-warning">As cobranças ficam como projeções. Elas não alteram saldos, limite ou despesas realizadas até você registrar o pagamento.</div>`;
    modalFrame(item ? "Editar recorrência" : "Nova assinatura ou cobrança", "Cadastre o valor e as datas para acompanhar as próximas cobranças.", form, "recurring", item?.id || "");
  }

  function openReceivableModal(item = null) {
    const record = item || { person: "", description: "", amount: "", dueDate: "", paid: false };
    const paidOptions = [{ value: "false", label: "Em aberto" }, { value: "true", label: "Pago" }];
    const form = `${field("Pessoa", "person", record.person, { required: true, placeholder: "Nome" })}
      ${field("Valor", "amount", record.amount === "" ? "" : Number(record.amount).toFixed(2), { required: true, placeholder: "0,00", numeric: "decimal" })}
      ${field("Descrição", "description", record.description, { required: true, full: true, placeholder: "Ex.: compra dividida" })}
      ${field("Prazo combinado", "dueDate", record.dueDate || "", { type: "date" })}
      ${selectField("Situação", "paid", paidOptions, String(Boolean(record.paid)))}`;
    modalFrame(item ? "Editar valor a receber" : "Novo valor a receber", "Acompanhe o valor e marque quando o reembolso chegar.", form, "receivable", item?.id || "");
  }

  function openInstallmentModal(item = null) {
    const defaultCard = data.creditLimits.find((card) => bankKey(bankName(card.bankId, card.name)) === bankKey("Mercado Pago")) || data.creditLimits[0];
    const nextPeriod = addMonths(periodOf(localToday()), 1);
    const record = item || { name: "", account: defaultCard ? bankName(defaultCard.bankId, defaultCard.name) : "", bankId: defaultCard?.bankId || "", cardId: defaultCard?.id || "", monthlyAmount: "", remainingCount: 1, firstDueMonth: nextPeriod, owner: "" };
    const cardSource = cardSelectionOptions(record);
    const form = `${field("Compra", "name", record.name, { required: true, full: true, placeholder: "Ex.: monitor, celular" })}
      ${field("Valor por parcela", "monthlyAmount", record.monthlyAmount === "" ? "" : Number(record.monthlyAmount).toFixed(2), { required: true, placeholder: "0,00", numeric: "decimal" })}
      ${field("Parcelas restantes", "remainingCount", record.remainingCount, { numeric: "integer", min: 1, step: 1, required: true })}
      ${field("Primeira parcela", "firstDueMonth", record.firstDueMonth || nextPeriod, { type: "month", required: true })}
      ${selectField("Cartão", "source", cardSource.options, cardSource.selected, true)}
      <div class="field"><label for="field-owner">Responsável pela despesa</label><input id="field-owner" name="owner" list="known-people" value="${esc(record.owner || "")}" placeholder="Selecione ou digite um nome" required></div>
      ${knownPeopleMarkup()}
      <div class="form-warning">O app calcula o valor futuro multiplicando a parcela mensal pela quantidade restante.</div>`;
    modalFrame(item ? "Editar parcelamento" : "Novo parcelamento", "Controle o saldo futuro e a previsão mensal separadamente das faturas.", form, "installment", item?.id || "");
  }

  function openBalancesModal() {
    const defaults = [{ id: "account", name: "Conta sem banco", amount: 0 }, { id: "wallet", name: "Carteira", amount: 0 }, { id: "cofrinho", name: "Cofrinho", amount: 0 }];
    const editableBalances = [...defaults.map((base) => data.balances.find((item) => item.id === base.id) || base), ...data.balances.filter((item) => !defaults.some((base) => base.id === item.id))];
    const form = editableBalances.map((item) => field(item.id === "account" ? "Conta sem banco" : item.name, item.id, Number(item.amount || 0).toFixed(2), { required: true, placeholder: "0,00", numeric: "decimal" })).join("") + `<div class="form-warning">Use Conta sem banco apenas para um saldo sem instituição vinculada. Para acompanhar uma conta bancária, adicione-a em Contas e cartões.</div>`;
    modalFrame("Editar saldos", "Atualize os valores que você tem disponíveis.", form, "balances");
  }

  function openBankModal(item = null) {
    const form = `${field("Nome do banco ou instituição", "name", item?.name || "", { required: true, full: true, placeholder: "Ex.: Banco do Brasil" })}<div class="form-warning">Cadastre o banco uma vez. Depois você poderá vinculá-lo a várias contas, cartões e investimentos.</div>`;
    modalFrame(item ? "Editar instituição" : "Cadastrar instituição", "Bancos cadastrados aparecem nos formulários de contas, cartões e investimentos.", form, "bank", item?.id || "");
  }

  function bindCardFunctionToggle(root, targetName, onChange) {
    const input = $(`[data-card-fn-input="${targetName}"]`, root);
    const buttons = $$(`[data-card-fn-target="${targetName}"]`, root);
    if (!input || !buttons.length) return;
    buttons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextValue = btn.dataset.cardFnValue || "credit";
        input.value = nextValue;
        buttons.forEach((option) => {
          const active = option.dataset.cardFnValue === nextValue;
          option.classList.toggle("is-active", active);
          option.setAttribute("aria-checked", String(active));
        });
        if (onChange) onChange(nextValue);
      });
    });
  }

  function openBankAccountModal(item = null) {
    const record = item || { bankId: data.banks[0]?.id || "", name: "", type: "checking", amount: "" };
    const accountTypes = [{ value: "checking", label: "Conta corrente" }, { value: "savings", label: "Poupança" }, { value: "payment", label: "Conta de pagamento" }, { value: "other", label: "Outra conta" }];
    const primaryOptions = [{ value: "true", label: "Sim, deixar como principal" }, { value: "false", label: "Não" }];
    const isPrimary = String((item && item.id === data.primaryBankAccountId) || (!item && !data.primaryBankAccountId));
    const optionalCard = item ? "" : `<div class="form-divider"></div><div class="field full"><label>Cartão neste banco <span class="optional-label">opcional</span></label><span class="hint">Você pode cadastrar a conta e um cartão do mesmo banco de uma só vez.</span></div>${field("Nome do cartão", "cardName", "", { placeholder: "Ex.: Gold, Platinum", full: true })}${cardFunctionControl("cardFunction", "credit")}<div class="form-grid-span card-credit-fields" data-bank-card-credit>${field("Limite total", "cardTotal", "", { placeholder: "0,00", numeric: "decimal" })}${field("Limite utilizado", "cardUsed", "", { placeholder: "0,00", numeric: "decimal" })}${field("Próximo fechamento", "cardClosingDate", "", { type: "date", hint: "Informe a data indicada pelo banco." })}${field("Próximo vencimento", "cardDueDate", "", { type: "date", hint: "Pode variar em fins de semana e feriados." })}</div>`;
    const form = `${selectField("Banco", "bankId", bankSelectOptions(), record.bankId, true, "required")}${field("Nome da conta", "name", record.name || "", { required: true, placeholder: "Ex.: Conta corrente", full: true })}${selectField("Tipo de conta", "type", accountTypes, record.type || "checking")}${field("Saldo atual", "amount", record.amount === "" ? "" : Number(record.amount || 0).toFixed(2), { required: true, placeholder: "0,00", numeric: "decimal" })}${selectField("Conta principal", "isPrimary", primaryOptions, isPrimary, true)}${optionalCard}<div class="form-warning">A conta principal aparece primeiro em Contas e cartões. O saldo é somado ao dinheiro registrado. Para incluir apenas um cartão, use “Só cartão”.</div>`;
    modalFrame(item ? "Editar conta bancária" : "Adicionar conta e cartão", "Escolha um banco cadastrado e informe o saldo. Se quiser, inclua também um cartão.", form, "bank-account", item?.id || "");
    if (!item) {
      const modalRoot = $("#modal-root");
      const creditBox = $("[data-bank-card-credit]", modalRoot);
      bindCardFunctionToggle(modalRoot, "cardFunction", (fn) => {
        if (creditBox) creditBox.classList.toggle("hidden", fn === "debit");
      });
    }
  }

  function openCardModal(item = null) {
    const record = item || { bankId: data.banks[0]?.id || "", cardName: "", cardFunction: "credit", total: "", used: "", closingDate: "", dueDate: "" };
    const fn = normalizeCardFunction(record);
    const isDebitOnly = fn === "debit";
    const form = `${selectField("Banco", "bankId", bankSelectOptions(), record.bankId, true, "required")}${field("Nome do cartão", "cardName", record.cardName || "", { required: true, full: true, placeholder: "Ex.: Gold, Platinum, Cartão virtual" })}${cardFunctionControl("cardFunction", fn)}<div class="form-grid-span card-credit-fields${isDebitOnly ? " hidden" : ""}" data-card-credit-fields>${field("Limite total", "total", record.total == null || record.total === "" ? "" : Number(record.total).toFixed(2), { required: !isDebitOnly, placeholder: "0,00", numeric: "decimal" })}${field("Limite utilizado", "used", record.used == null || record.used === "" ? "" : Number(record.used).toFixed(2), { required: !isDebitOnly, placeholder: "0,00", numeric: "decimal" })}${field("Próximo fechamento", "closingDate", record.closingDate || "", { type: "date", required: !isDebitOnly, hint: "Data informada pelo banco para a próxima fatura." })}${field("Próximo vencimento", "dueDate", record.dueDate || "", { type: "date", required: !isDebitOnly, hint: "Atualize manualmente se o calendário mudar." })}</div><div class="form-warning" data-card-fn-hint>${isDebitOnly ? "Cartão exclusivo de débito: não exige limite nem datas de fatura e compras lançadas nele não alteram o crédito." : "Um banco pode ter vários cartões. O app não calcula as datas por dia fixo; informe as datas exibidas pelo banco e atualize a cada ciclo."}</div>`;
    modalFrame(item ? "Editar cartão" : "Adicionar cartão", "Selecione a instituição, a função e as informações do cartão.", form, "card", item?.id || "");
    const modalRoot = $("#modal-root");
    const creditBox = $("[data-card-credit-fields]", modalRoot);
    const hintBox = $("[data-card-fn-hint]", modalRoot);
    bindCardFunctionToggle(modalRoot, "cardFunction", (nextFn) => {
      const debitOnly = nextFn === "debit";
      if (creditBox) creditBox.classList.toggle("hidden", debitOnly);
      ["total", "used", "closingDate", "dueDate"].forEach((fieldName) => {
        const input = $(`#field-${fieldName}`, modalRoot);
        if (input) {
          input.required = !debitOnly;
          if (debitOnly) input.setCustomValidity("");
        }
      });
      if (hintBox) {
        hintBox.textContent = debitOnly
          ? "Cartão exclusivo de débito: não exige limite nem datas de fatura e compras lançadas nele não alteram o crédito."
          : "Um banco pode ter vários cartões. O app não calcula as datas por dia fixo; informe as datas exibidas pelo banco e atualize a cada ciclo.";
      }
    });
  }

  function openCreditModal() {
    const form = data.creditLimits.map((item, index) => {
      const fn = normalizeCardFunction(item);
      const isDebitOnly = fn === "debit";
      return `<div class="form-divider"></div><div class="field full"><label>${esc(bankName(item.bankId, item.name))}</label><span class="hint">Informe o nome, a função e, se tiver crédito, os limites.</span></div>${field("Nome do cartão", `cardName-${index}`, item.cardName || "", { required: true, full: true, placeholder: "Ex.: Gold, Platinum" })}${cardFunctionControl(`cardFunction-${index}`, fn)}<div class="form-grid-span card-credit-fields${isDebitOnly ? " hidden" : ""}" data-credit-fields-${index}>${field("Limite total", `total-${index}`, Number(item.total || 0).toFixed(2), { required: !isDebitOnly, numeric: "decimal" })}${field("Utilizado", `used-${index}`, Number(item.used || 0).toFixed(2), { required: !isDebitOnly, numeric: "decimal" })}</div>`;
    }).join("") + `<div class="form-warning">O crédito disponível é calculado pela diferença entre o limite total e o utilizado nos cartões com função crédito.</div>`;
    modalFrame("Editar cartões", "Ajuste os nomes, funções e valores informados para cada cartão.", form, "credit");
    const modalRoot = $("#modal-root");
    data.creditLimits.forEach((_, index) => {
      const creditBox = $(`[data-credit-fields-${index}]`, modalRoot);
      bindCardFunctionToggle(modalRoot, `cardFunction-${index}`, (nextFn) => {
        const debitOnly = nextFn === "debit";
        if (creditBox) creditBox.classList.toggle("hidden", debitOnly);
        [`total-${index}`, `used-${index}`].forEach((fieldName) => {
          const input = $(`#field-${fieldName}`, modalRoot);
          if (input) input.required = !debitOnly;
        });
      });
    });
  }

  function openOverdraftModal() {
    const record = data.overdraft || { limit: null, used: null };
    const form = `${field("Limite do cheque especial", "limit", record.limit == null ? "" : Number(record.limit).toFixed(2), { placeholder: "Não informado", numeric: "decimal" })}${field("Valor utilizado", "used", record.used == null ? "" : Number(record.used).toFixed(2), { placeholder: "Não informado", numeric: "decimal" })}<div class="form-warning">Deixe em branco quando não tiver a informação. O app não estima juros, tarifas nem saldo bancário.</div>`;
    modalFrame("Cheque especial", "Informe os valores que aparecem no seu banco.", form, "overdraft");
  }

  function openCategoryModal(item = null, initialKind = null) {
    const editing = Boolean(item);
    const kind = editing
      ? categoryKindOf(item)
      : (initialKind === "income" || (initialKind == null && view.page === "settings" && view.settingsCategoryTab === "income") ? "income" : "expense");
    const colorOptions = cloudBridge.CATEGORY_COLOR_OPTIONS || [
      "#2c8a7a", "#69a891", "#5d8fc4", "#8e7cc3", "#d996b0", "#e5a184", "#d2a25c", "#b86e66", "#6b9c94", "#8c9994"
    ];
    const selectedColor = item?.color || (cloudBridge.defaultCategoryColor ? cloudBridge.defaultCategoryColor(kind) : (kind === "income" ? "#2c8a7a" : "#69a891"));
    const defaultRoots = seed.categories.filter((cat) => cat.id !== "uncategorized");
    const groupOptions = cloudBridge.EXPENSE_GROUP_OPTIONS || [
      { value: "essential", label: "Essencial" },
      { value: "lifestyle", label: "Estilo de vida" },
      { value: "other", label: "Outros" }
    ];
    const selectedOrg = item
      ? (item.parentId ? `parent:${item.parentId}` : `group:${["essential", "lifestyle", "other"].includes(item.group) ? item.group : "other"}`)
      : "group:essential";
    const orgSelectHtml = `<div class="field full category-org-field${kind === "income" ? " hidden" : ""}">
      <label for="field-categoryOrg">Organização / categoria principal</label>
      <select id="field-categoryOrg" name="categoryOrg">
        <optgroup label="Categoria própria (por natureza)">
          ${groupOptions.map((opt) => `<option value="group:${esc(opt.value)}" ${selectedOrg === `group:${opt.value}` ? "selected" : ""}>${esc(opt.label)}</option>`).join("")}
        </optgroup>
        <optgroup label="Subcategoria de...">
          ${defaultRoots.map((root) => `<option value="parent:${esc(root.id)}" ${selectedOrg === `parent:${root.id}` ? "selected" : ""}>${esc(root.name)}</option>`).join("")}
        </optgroup>
      </select>
      <span class="hint">Categorias próprias aparecem com seu próprio nome; subcategorias ficam agrupadas dentro de uma categoria padrão.</span>
    </div>`;

    const kindSwitch = `<div class="field full txn-type-switch-field">
      <label>Tipo de categoria</label>
      <input type="hidden" id="field-categoryKind" name="kind" value="${esc(kind)}">
      <div class="txn-type-switch category-kind-switch" role="radiogroup" aria-label="Tipo de categoria">
        <button type="button" role="radio" aria-checked="${kind === "expense"}" class="txn-type-option is-expense${kind === "expense" ? " is-active" : ""}" data-cat-kind="expense"${editing ? " disabled" : ""}>${icon("arrow-down")} <span>Despesa</span></button>
        <button type="button" role="radio" aria-checked="${kind === "income"}" class="txn-type-option is-income${kind === "income" ? " is-active" : ""}" data-cat-kind="income"${editing ? " disabled" : ""}>${icon("arrow-up")} <span>Receita</span></button>
      </div>
      ${editing ? '<span class="hint">Para manter o histórico íntegro, o tipo não pode ser alterado após criar a categoria.</span>' : ""}
    </div>`;

    const colorPicker = `<div class="field full category-color-field">
      <label>Cor de identificação</label>
      <input type="hidden" id="field-categoryColor" name="color" value="${esc(selectedColor)}">
      <div class="category-color-swatches" role="radiogroup" aria-label="Cor da categoria">
        ${colorOptions.map((hex) => `<button type="button" role="radio" aria-checked="${hex.toLowerCase() === selectedColor.toLowerCase()}" class="category-color-swatch${hex.toLowerCase() === selectedColor.toLowerCase() ? " is-active" : ""}" style="background:${esc(hex)}" data-cat-color="${esc(hex)}" aria-label="Selecionar cor ${esc(hex)}" title="${esc(hex)}"></button>`).join("")}
      </div>
    </div>`;

    const nameHint = kind === "income" ? "Ex.: Freelance, Dividendos, Aluguel recebido" : "Ex.: Pets, Academia, Supermercado";
    const form = kindSwitch
      + `<div class="field full"><label for="field-name">Nome da categoria</label><input id="field-name" name="name" type="text" maxlength="40" required value="${esc(item?.name || "")}" placeholder="${esc(nameHint)}"></div>`
      + orgSelectHtml
      + colorPicker;

    modalFrame(
      editing ? "Editar categoria" : "Nova categoria",
      editing ? "Atualize o nome, cor ou organização desta categoria." : "Organize suas despesas e receitas com categorias próprias.",
      form,
      "category",
      item?.id || ""
    );

    const modalRoot = $("#modal-root");
    const kindInput = $("#field-categoryKind", modalRoot);
    const colorInput = $("#field-categoryColor", modalRoot);
    const orgField = $(".category-org-field", modalRoot);
    const nameInput = $("#field-name", modalRoot);
    const kindButtons = $$("[data-cat-kind]", modalRoot);
    kindButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        if (editing) return;
        const nextKind = btn.dataset.catKind === "income" ? "income" : "expense";
        kindInput.value = nextKind;
        kindButtons.forEach((option) => {
          const active = option.dataset.catKind === nextKind;
          option.classList.toggle("is-active", active);
          option.setAttribute("aria-checked", String(active));
        });
        orgField?.classList.toggle("hidden", nextKind === "income");
        if (nameInput) nameInput.placeholder = nextKind === "income" ? "Ex.: Freelance, Dividendos, Aluguel recebido" : "Ex.: Pets, Academia, Supermercado";
      });
    });
    const swatches = $$("[data-cat-color]", modalRoot);
    swatches.forEach((swatch) => {
      swatch.addEventListener("click", () => {
        const hex = swatch.dataset.catColor;
        if (!hex) return;
        colorInput.value = hex;
        swatches.forEach((s) => {
          const active = s.dataset.catColor === hex;
          s.classList.toggle("is-active", active);
          s.setAttribute("aria-checked", String(active));
        });
      });
    });
  }

  function openDeleteCategoryConfirm(categoryId) {
    const category = data.categories.find((item) => item.id === categoryId);
    if (!category || !isCategoryCustom(category)) {
      return showToast("As categorias padrão do app não podem ser excluídas.", true);
    }
    const kind = categoryKindOf(category);
    const counts = categoryUsageCounts(categoryId, kind);
    const impacts = [];
    if (counts.transactions) impacts.push(`${counts.transactions} lançamento(s) serão movidos para "${kind === "income" ? "Outra receita" : "Sem categoria"}"`);
    if (counts.recurring) impacts.push(`${counts.recurring} recorrência(s) serão movidas para "Sem categoria"`);
    if (counts.budgets) impacts.push(`${counts.budgets} limite(s) mensal(is) desta categoria serão removidos`);
    const impactHtml = impacts.length
      ? `<div class="form-warning">${impacts.map((line) => esc(line)).join(". ")}.</div>`
      : `<p class="soft-note">Esta categoria não possui vínculos com lançamentos, recorrências ou limites.</p>`;
    $("#modal-root").innerHTML = `<div class="modal-backdrop" data-modal-backdrop>
      <section class="modal" role="dialog" aria-modal="true" aria-labelledby="delete-cat-title">
        <div class="modal-head">
          <div>
            <h2 id="delete-cat-title">Excluir categoria “${esc(category.name)}”?</h2>
            <p>${kind === "income" ? "Categoria personalizada de receita" : "Categoria personalizada de despesa"}</p>
          </div>
          <button type="button" class="modal-close" data-action="close-modal" aria-label="Fechar">${icon("close")}</button>
        </div>
        <div class="modal-form">
          ${impactHtml}
          <div class="modal-actions">
            <button type="button" class="button button-light" data-action="close-modal">Cancelar</button>
            <button type="button" class="button button-danger" data-action="confirm-delete-category" data-id="${esc(category.id)}">${icon("trash")} Excluir categoria</button>
          </div>
        </div>
      </section>
    </div>`;
  }

  function deleteCategoryConfirmed(categoryId) {
    const category = data.categories.find((item) => item.id === categoryId);
    if (!category || !isCategoryCustom(category)) return closeModal();
    const kind = categoryKindOf(category);
    const counts = categoryUsageCounts(categoryId, kind);
    if (kind === "income") {
      data.transactions.forEach((item) => {
        if (item.type === "income" && item.incomeKind === categoryId) item.incomeKind = "other";
      });
    } else {
      data.transactions.forEach((item) => {
        if (item.type === "expense" && item.category === categoryId) item.category = "uncategorized";
      });
      data.recurringExpenses.forEach((item) => {
        if (item.category === categoryId) item.category = "uncategorized";
      });
      data.monthlyBudgets = data.monthlyBudgets.filter((item) => item.categoryId !== categoryId);
      if (view.expenseCategory === categoryId) view.expenseCategory = "todas";
      if (view.bulkCategory === categoryId) view.bulkCategory = "";
    }
    data.categories = data.categories.filter((item) => item.id !== categoryId);
    closeModal();
    const totalAffected = counts.transactions + counts.recurring + counts.budgets;
    persist(
      `Categoria “${category.name}” excluída`,
      {
        action: "Excluída",
        entity: kind === "income" ? "Categoria de receita" : "Categoria de despesa",
        name: category.name,
        detail: totalAffected ? `${totalAffected} vínculo(s) ajustado(s)` : "Sem vínculos"
      }
    );
  }

  function openBudgetModal(item = null) {
    const expCats = expenseCategories();
    const record = item || { period: view.planMonth, categoryId: expCats[0]?.id || "food", limit: "" };
    const periods = [...new Set([...periodsAvailable(), record.period].filter(Boolean))].sort();
    const form = `${selectField("Mês", "period", periods.map((period) => ({ value: period, label: monthText(period, true) })), record.period, true)}${selectField("Categoria", "categoryId", expCats.map((category) => ({ value: category.id, label: categoryLabel(category.id) })), record.categoryId, true)}${field("Limite para este mês", "limit", record.limit === "" ? "" : Number(record.limit).toFixed(2), { required: true, placeholder: "0,00", numeric: "decimal", full: true })}<div class="form-warning">O limite serve para comparação visual. Ele não altera seus lançamentos nem cria uma despesa.</div>`;
    modalFrame(item ? "Editar limite mensal" : "Definir limite mensal", "Escolha a categoria e o valor que deseja acompanhar.", form, "budget", item?.id || "");
  }

  function openGoalModal(item = null, presetKind = "") {
    const record = item || {
      name: presetKind === "monthly_savings" ? "Economia mensal" : "",
      target: "",
      current: presetKind === "emergency" ? emergencyCurrent() : "",
      dueDate: "",
      kind: presetKind || "savings",
      savingsMode: "auto",
      monthlyContribution: ""
    };
    const kindOptions = [
      { value: "savings", label: "Meta pessoal" },
      { value: "emergency", label: "Reserva de emergência" },
      { value: "monthly_savings", label: "Meta de economia mensal" }
    ];
    const modeOptions = [
      { value: "auto", label: "Automática (Receitas − Despesas do mês)" },
      { value: "manual", label: "Manual (registrar aportes no mês)" }
    ];
    const isEmergencyInit = record.kind === "emergency";
    const isMonthlyInit = record.kind === "monthly_savings";
    const current = isEmergencyInit ? emergencyCurrent() : record.current;
    const currentField = field(isEmergencyInit ? "Saldo atual do Cofrinho" : "Já guardado", "current", current === "" ? "" : Number(current || 0).toFixed(2), { required: !isMonthlyInit, placeholder: "0,00", numeric: "decimal", extra: isEmergencyInit ? "readonly" : "" });
    const modeField = selectField("Acompanhamento mensal", "savingsMode", modeOptions, record.savingsMode || "auto", true);
    const form = `${field("Nome da meta", "name", record.name, { required: true, full: true, placeholder: isMonthlyInit ? "Ex.: Economia mensal" : "Ex.: Reserva de emergência" })}${selectField("Tipo", "kind", kindOptions, record.kind || "savings", true)}${field("Valor desejado", "target", record.target === "" ? "" : Number(record.target).toFixed(2), { required: true, placeholder: "0,00", numeric: "decimal" })}<div class="goal-mode-wrap ${isMonthlyInit ? "" : "hidden"}" style="grid-column:1/-1">${modeField}</div><div class="goal-cum-wrap ${isMonthlyInit ? "hidden" : ""}" style="display:contents">${currentField}${field("Aporte mensal desejado", "monthlyContribution", record.monthlyContribution === "" ? "" : Number(record.monthlyContribution || 0).toFixed(2), { placeholder: "Opcional", numeric: "decimal" })}${field("Data desejada", "dueDate", record.dueDate || "", { type: "date" })}</div><div class="form-warning" id="goal-kind-hint">${isMonthlyInit ? "Na meta de economia mensal, o acompanhamento é renovado todo mês e comparado ao seu resultado ou aos aportes manuais." : "Em metas comuns, o progresso é informado por você. Na reserva de emergência, o valor atual acompanha o saldo do Cofrinho. A previsão mensal é uma estimativa simples, sem rendimento."}</div>`;
    modalFrame(item?.id ? "Editar meta" : isMonthlyInit ? "Definir meta de economia mensal" : "Nova meta", isMonthlyInit ? "Defina o quanto deseja economizar por mês." : "Acompanhe o objetivo no painel de planejamento.", form, "goal", item?.id || "");
    const kindSelect = $("#field-kind", $("#modal-root"));
    const currentInput = $("#field-current", $("#modal-root"));
    const currentLabel = $("label[for='field-current']", $("#modal-root"));
    const targetLabel = $("label[for='field-target']", $("#modal-root"));
    const modeWrap = $(".goal-mode-wrap", $("#modal-root"));
    const cumWrap = $(".goal-cum-wrap", $("#modal-root"));
    const hint = $("#goal-kind-hint", $("#modal-root"));
    const syncKindUI = () => {
      const kind = kindSelect.value;
      const isEmergency = kind === "emergency";
      const isMonthly = kind === "monthly_savings";
      modeWrap?.classList.toggle("hidden", !isMonthly);
      if (cumWrap) cumWrap.style.display = isMonthly ? "none" : "contents";
      if (currentInput) {
        currentInput.required = !isMonthly;
        currentInput.readOnly = isEmergency;
        if (isEmergency) currentInput.value = emergencyCurrent() ? emergencyCurrent().toFixed(2) : "";
      }
      if (currentLabel) currentLabel.textContent = isEmergency ? "Saldo atual do Cofrinho" : "Já guardado";
      if (targetLabel) targetLabel.textContent = isMonthly ? "Quanto economizar por mês" : "Valor desejado";
      if (hint) {
        hint.textContent = isMonthly
          ? "Na meta de economia mensal, o acompanhamento é renovado todo mês e comparado ao seu resultado ou aos aportes manuais."
          : "Em metas comuns, o progresso é informado por você. Na reserva de emergência, o valor atual acompanha o saldo do Cofrinho. A previsão mensal é uma estimativa simples, sem rendimento.";
      }
    };
    syncKindUI();
    kindSelect.addEventListener("change", syncKindUI);
  }

  function openContributionModal(goal) {
    const isEmergency = goal.kind === "emergency";
    const isMonthly = goal.kind === "monthly_savings";
    const sources = data.balances.filter((item) => item.id !== "cofrinho");
    const sourceOptions = [
      ...data.bankAccounts.map((item) => ({ value: `account:${item.id}`, label: `${bankName(item.bankId)} · ${item.name} · ${money(item.amount)}` })),
      ...sources.map((item) => ({ value: `balance:${item.id}`, label: `${item.name} · ${money(item.amount)}` }))
    ];
    const firstSource = sourceOptions.find((option) => Number(data.bankAccounts.find((account) => `account:${account.id}` === option.value)?.amount ?? sources.find((balance) => `balance:${balance.id}` === option.value)?.amount ?? 0) > 0)?.value || sourceOptions[0]?.value || "";
    const hintText = isEmergency
      ? "O valor será transferido do saldo escolhido para o Cofrinho, atualizando os dois saldos."
      : isMonthly
        ? `Este registro soma no progresso de ${monthText(view.planMonth, true)} e não movimenta os saldos.`
        : "Este registro atualiza apenas o progresso da meta e não movimenta os saldos.";
    const form = `${field("Valor guardado", "amount", "", { required: true, placeholder: "0,00", numeric: "decimal", full: true })}${isEmergency ? selectField("Sai de", "source", sourceOptions, firstSource, true) : ""}<div class="form-warning">${esc(hintText)}</div>`;
    modalFrame(isMonthly ? `Guardei em ${monthText(view.planMonth, true)}` : "Registrar valor guardado", `Meta: ${goal.name}.`, form, "contribution", goal.id);
  }

  function openInvestmentModal(item = null) {
    const record = item || { name: "", type: "Investimento", institution: "", institutionId: "", currentValue: "", returnRate: "", note: "" };
    const types = ["Investimento", "Reserva", "Poupança", "Renda fixa", "Ações", "Fundo", "Outro"].map((name) => ({ value: name, label: name }));
    const institutionId = record.institutionId || data.banks.find((bank) => bankKey(bank.name) === bankKey(record.institution))?.id || "";
    const institutionOptions = [{ value: "", label: "Sem banco vinculado" }, ...bankSelectOptions()];
    const form = `${field("Nome do ativo", "name", record.name, { required: true, full: true, placeholder: "Ex.: CDB, reserva, fundo" })}${selectField("Tipo", "type", types, record.type || "Investimento")}${selectField("Banco", "institutionId", institutionOptions, institutionId)}${field("Valor atual", "currentValue", Number(investmentValue(record) || 0).toFixed(2), { required: true, placeholder: "0,00", numeric: "decimal" })}${field("Taxa anual informada (%)", "returnRate", record.returnRate == null ? "" : String(record.returnRate).replace(".", ","), { placeholder: "Opcional", numeric: "decimal", hint: "Informativa; o app não calcula rendimento." })}${field("Observação", "note", record.note || "", { full: true, placeholder: "Opcional" })}${record.linkedBalanceId ? '<div class="form-warning">Este ativo está vinculado a um saldo. Alterar o valor também atualiza o saldo correspondente.</div>' : ""}`;
    modalFrame(item ? "Editar ativo" : "Adicionar ativo", "Informe o valor atual que deseja acompanhar.", form, "investment", item?.id || "");
  }

  function openInvestmentTypeGoalModal(typeOrKey = "") {
    const norm = cloudBridge.normalizeInvestmentTypeKey || ((v) => String(v || "").trim().toLowerCase());
    const existing = typeOrKey
      ? investmentTypeGoals.find((g) => norm(g.type) === norm(typeOrKey))
      : null;
    const initialType = existing?.type || (typeOrKey ? String(typeOrKey).trim() : "Reserva");
    const typeChoices = investmentTypeOptions().map((name) => ({ value: name, label: name }));
    const targetText = existing ? fromCents(existing.targetCents).toFixed(2).replace(".", ",") : "";
    const form = `${selectField("Tipo de investimento", "type", typeChoices, initialType, true, "required")}`
      + `${field("Valor alvo", "target", targetText, { required: true, placeholder: "0,00", numeric: "decimal", hint: "Soma atual de todos os ativos desse tipo." })}`
      + `${field("Prazo desejado", "dueDate", existing?.dueDate || "", { type: "date", hint: "Opcional. Usado para calcular o aporte mensal sugerido." })}`
      + `${field("Observação", "note", existing?.note || "", { full: true, placeholder: "Ex.: Cobrir 6 meses de gastos ou meta do ano" })}`;
    modalFrame(existing ? `Editar meta · ${existing.type}` : "Definir meta por tipo", "Acompanhe o progresso consolidado de cada tipo de investimento.", form, "investment-type-goal", existing ? norm(existing.type) : "");
  }

  function recordInvestmentTypeGoal(form) {
    const type = getFormValue(form, "type").trim();
    const targetParsed = parseMoneyInputCents(getFormValue(form, "target"), { allowEmptyZero: false });
    const dueDate = getFormValue(form, "dueDate").trim();
    const note = getFormValue(form, "note").trim();
    if (!type || targetParsed.invalid || targetParsed.cents <= 0) {
      return showToast("Escolha o tipo e informe um valor alvo maior que zero.", true);
    }
    if (dueDate && !validISODate(dueDate)) {
      return showToast("Informe um prazo válido.", true);
    }
    if (typeof cloudBridge.upsertInvestmentTypeGoal === "function") {
      investmentTypeGoals = cloudBridge.upsertInvestmentTypeGoal(investmentTypeGoals, {
        type,
        targetCents: targetParsed.cents,
        dueDate,
        note,
        nowMs: Date.now()
      });
    }
    saveInvestmentTypeGoals();
    closeModal();
    showToast(`Meta de ${type} salva.`);
    render();
  }

  function getFormValue(form, name) {
    const input = form.elements.namedItem(name);
    return input?.value || (input?.dataset.defaultZero ? "0" : "");
  }

  function recordTransaction(form) {
    const recordId = form.dataset.id;
    const old = recordId ? data.transactions.find((item) => item.id === recordId) : null;
    const type = getFormValue(form, "type");
    const amountParsed = parseMoneyInputCents(getFormValue(form, "amount"), { allowEmptyZero: false });
    const amount = fromCents(amountParsed.cents);
    const description = getFormValue(form, "description").trim();
    if (!description || amountParsed.invalid || amountParsed.cents <= 0) return showToast("Confira a descrição e informe um valor maior que zero.", true);
    const allocation = type === "income" ? "income" : getFormValue(form, "allocation");
    const isSharedExpense = type === "expense" && allocation === "shared";

    let personalAmount = type === "income" ? 0 : allocation === "other" || allocation === "unknown" ? 0 : amount;
    let splitRows = [];
    let splitValidation = null;
    if (isSharedExpense) {
      const personalParsed = parseMoneyInputCents(getFormValue(form, "personalAmount"), { allowEmptyZero: true });
      splitRows = $$("[data-split-row]", form).map((row) => {
        const personVal = $("[data-split-person]", row)?.value || "";
        const valueParsed = parseMoneyInputCents($("[data-split-amount]", row)?.value || "", { allowEmptyZero: true });
        return {
          person: personVal,
          amountCents: valueParsed.cents,
          invalidAmount: valueParsed.invalid,
          receivableId: String(row.dataset.splitReceivableId || "").trim()
        };
      });
      splitValidation = cloudBridge.validateExpenseSplit({
        totalCents: amountParsed.cents,
        personalCents: personalParsed.cents,
        personalInvalid: personalParsed.invalid,
        debtors: splitRows.map(({ person, amountCents, invalidAmount }) => ({ person, amountCents, invalidAmount }))
      });
      if (!splitValidation.valid) {
        return showToast(splitValidation.error || "A soma das partes precisa bater exatamente com o valor total.", true);
      }
      personalAmount = fromCents(splitValidation.personalCents);
    }

    const rawMethod = getFormValue(form, "paymentMethod") || getFormValue(form, "transactionKind") || (type === "income" ? "pix" : "credit");
    const allowedMethods = allowedMethodsFor(type === "income" ? "income" : "expense");
    const method = allowedMethods.includes(rawMethod) ? rawMethod : allowedMethods[0];
    const enteredKind = method;
    const rawSource = method === "cash" ? "cash:Dinheiro" : String(getFormValue(form, "source") || "").trim();
    if (method !== "cash" && !rawSource) {
      const missingLabel = method === "credit"
        ? "Selecione um cartão de crédito (ou cadastre um em Contas e cartões)."
        : method === "debit"
          ? "Selecione um cartão de débito (ou cadastre um em Contas e cartões)."
          : "Selecione o banco do Pix (ou cadastre um banco em Configurações).";
      return showToast(missingLabel, true);
    }
    const cardSelection = transactionCardForSource(rawSource, enteredKind);
    if (type === "expense" && cardSelection.ambiguous) return showToast("Este banco tem mais de um cartão. Selecione o cartão específico para registrar a compra.", true);
    const source = method === "cash"
      ? { account: "Dinheiro", bankId: "", cardId: "", bankAccountId: "" }
      : cardSelection.source;
    const isCreditCardExpense = type === "expense" && method === "credit" && Boolean(cardSelection.card);
    const date = getFormValue(form, "date");
    const previousReceivableIds = transactionReceivableIds(old);
    const summaryPerson = isSharedExpense
      ? splitValidation.normalizedDebtors.map((entry) => entry.person).join(", ")
      : "";

    const item = {
      id: old?.id || id("txn"), type, date, description,
      amount, ...source, allocation,
      paymentMethod: method,
      transactionKind: enteredKind,
      category: type === "income" ? "" : getFormValue(form, "category") || "uncategorized",
      natureza: type === "expense" && ["Essencial", "Estilo de vida"].includes(getFormValue(form, "natureza")) ? getFormValue(form, "natureza") : "",
      incomeKind: type === "income" ? (getFormValue(form, "incomeKind") || "other") : "",
      personalAmount,
      status: isCreditCardExpense ? "bill" : (getFormValue(form, "status") || (type === "income" ? "received" : "paid")),
      person: summaryPerson,
      note: getFormValue(form, "note").trim(),
      linkedReceivableId: old?.linkedReceivableId || "",
      linkedReceivableIds: [...previousReceivableIds],
      ...(old ? (old.createdAt ? { createdAt: old.createdAt } : {}) : { createdAt: Date.now() })
    };
    if (isSharedExpense) {
      data.people = [...new Set([...(data.people || []), ...splitValidation.normalizedDebtors.map((entry) => entry.person)])];
    }
    if (old?.recurringId) {
      item.recurringId = old.recurringId;
      item.recurringPeriod = old.recurringPeriod;
      item.recurringOccurrenceKey = old.recurringOccurrenceKey;
    }
    if (type === "income") item.status = getFormValue(form, "status") || "received";
    const oldHasCardTracking = old?.cardUsageAppliedAmount != null;
    const reconcileLegacyCard = Boolean(old && !oldHasCardTracking && !old.baseline && isCreditCardExpense
      && form.elements.namedItem("reconcileCardPurchase")?.checked);
    const preserveCardBilling = oldHasCardTracking && old.type === "expense" && isCreditCardExpense
      && old.cardUsageAppliedCardId === source.cardId && old.amount === amount && old.date === date;
    const legacyCardRecord = Boolean(old && !oldHasCardTracking && isCreditCardExpense && !reconcileLegacyCard);
    if (reconcileLegacyCard) {
      const card = data.creditLimits.find((entry) => entry.id === source.cardId);
      const previousPending = card ? pendingCardUsage(card.id) : 0;
      const currentManualBase = card ? fromCents(toCents(card.used || 0) - toCents(previousPending)) : 0;
      const previouslyIncluded = Number(old.amount || 0);
      if (!card || currentManualBase + 0.001 < previouslyIncluded) return showToast("O limite utilizado atual não cobre esta compra. Confira o cartão antes de vinculá-la.", true);
      card.manualUsedBase = fromCents(toCents(currentManualBase) - toCents(previouslyIncluded));
    }
    if (preserveCardBilling) {
      ["cardUsageAppliedAmount", "cardUsageAppliedCardId", "invoiceDueDate", "invoicePaymentId", "invoiceContribution"].forEach((key) => { item[key] = old[key]; });
    } else if (oldHasCardTracking) {
      unlinkCardPurchaseFromInvoice(old);
    }
    if (old) data.transactions = data.transactions.map((transaction) => transaction.id === old.id ? item : transaction);
    else data.transactions.push(item);
    if (oldHasCardTracking && !preserveCardBilling) syncCardUsage(old.cardUsageAppliedCardId);

    if (!isSharedExpense) {
      if (previousReceivableIds.length) {
        data.receivables = data.receivables.filter((receipt) => !previousReceivableIds.includes(receipt.id) || receipt.paid);
      }
      item.linkedReceivableId = "";
      item.linkedReceivableIds = [];
      item.splitEntries = [];
    } else {
      const usedReceivableIds = new Set();
      const newLinkedIds = [];
      const savedSplitEntries = [];
      const otherLinkedIds = new Set(
        data.transactions
          .filter((entry) => entry.id !== item.id)
          .flatMap((entry) => transactionReceivableIds(entry))
      );

      splitValidation.normalizedDebtors.forEach((debtor, index) => {
        const requestedId = splitRows[index]?.receivableId || "";
        const debtorAmount = fromCents(debtor.amountCents);
        const debtorKey = debtor.person.toLocaleLowerCase("pt-BR");
        let existing = null;

        if (requestedId && previousReceivableIds.includes(requestedId) && !usedReceivableIds.has(requestedId)) {
          existing = data.receivables.find((receipt) => receipt.id === requestedId) || null;
        }
        if (!existing) {
          existing = data.receivables.find((receipt) =>
            previousReceivableIds.includes(receipt.id)
            && !usedReceivableIds.has(receipt.id)
            && String(receipt.person || "").trim().toLocaleLowerCase("pt-BR") === debtorKey
          ) || null;
        }
        if (!existing && reconcileLegacyCard && splitValidation.normalizedDebtors.length === 1) {
          const matchingReceivables = data.receivables.filter((entry) =>
            !otherLinkedIds.has(entry.id)
            && !usedReceivableIds.has(entry.id)
            && String(entry.person || "").trim().toLocaleLowerCase("pt-BR") === debtorKey
            && toCents(entry.amount || 0) === debtor.amountCents
            && String(entry.description || "").trim().toLocaleLowerCase("pt-BR") === item.description.toLocaleLowerCase("pt-BR")
          );
          if (matchingReceivables.length === 1) existing = matchingReceivables[0];
        }

        if (existing) {
          const changed = String(existing.person || "").trim() !== debtor.person || toCents(existing.amount || 0) !== debtor.amountCents;
          existing.person = debtor.person;
          existing.description = item.description;
          existing.amount = debtorAmount;
          if (changed) existing.paid = false;
        } else {
          existing = { id: id("recv"), person: debtor.person, description: item.description, amount: debtorAmount, dueDate: "", paid: false };
          data.receivables.push(existing);
        }

        usedReceivableIds.add(existing.id);
        newLinkedIds.push(existing.id);
        savedSplitEntries.push({
          person: debtor.person,
          amount: debtorAmount,
          receivableId: existing.id
        });
      });

      const removedIds = previousReceivableIds.filter((prevId) => !usedReceivableIds.has(prevId));
      if (removedIds.length) {
        data.receivables = data.receivables.filter((receipt) => !removedIds.includes(receipt.id) || receipt.paid);
      }

      item.splitEntries = savedSplitEntries;
      item.linkedReceivableIds = newLinkedIds;
      item.linkedReceivableId = newLinkedIds[0] || "";
      item.person = savedSplitEntries.length === 1
        ? savedSplitEntries[0].person
        : savedSplitEntries.map((entry) => entry.person).join(", ");
    }

    const cardEffect = preserveCardBilling || legacyCardRecord ? null : applyCardPurchase(item);
    const cardInvoiceDueDate = cardEffect?.cycle?.dueDate || (preserveCardBilling ? old.invoiceDueDate : "");
    transactionReceivableIds(item).forEach((recvId) => {
      const receivable = data.receivables.find((entry) => entry.id === recvId);
      if (receivable?.autoInvoiceDueDate && !cardInvoiceDueDate) {
        receivable.dueDate = "";
        delete receivable.autoInvoiceDueDate;
      } else if (receivable && cardInvoiceDueDate && (!receivable.dueDate || receivable.autoInvoiceDueDate)) {
        receivable.dueDate = cardInvoiceDueDate;
        receivable.autoInvoiceDueDate = true;
      }
    });
    closeModal();
    view.expenseMonth = periodOf(item.date);
    view.page = "expenses";
    const openLinkedReceivables = transactionReceivableIds(item)
      .map((recvId) => data.receivables.find((entry) => entry.id === recvId && !entry.paid))
      .filter(Boolean);
    const receivableNote = openLinkedReceivables.length === 1
      ? ` · ${money(openLinkedReceivables[0].amount)} a receber de ${openLinkedReceivables[0].person}`
      : openLinkedReceivables.length > 1
        ? ` · ${money(sumMoney(openLinkedReceivables, (entry) => entry.amount))} a receber (${openLinkedReceivables.length} pessoas)`
        : "";
    const cardDatesInvalid = Boolean(cardEffect?.card.closingDate && cardEffect?.card.dueDate && !cardInvoiceDatesValid(cardEffect.card));
    const cardNote = cardEffect?.cycle ? ` · fatura ${dateText(cardEffect.cycle.dueDate)}` : cardEffect ? cardDatesInvalid ? " · revisar datas da fatura" : " · fechamento e vencimento pendentes" : "";
    const unregisteredCard = item.type === "expense" && enteredKind === "credit" && source.bankId && !source.cardId;
    const message = cardEffect?.cycle ? `Compra registrada · fatura vence ${dateText(cardEffect.cycle.dueDate)}${receivableNote}` : cardEffect ? cardDatesInvalid ? `Compra registrada e limite atualizado; revise as datas do cartão para definir a fatura${receivableNote}` : `Compra registrada; limite atualizado e fatura será vinculada quando as duas datas forem cadastradas${receivableNote}` : unregisteredCard ? "Compra registrada; cadastre o cartão para acompanhar limite e fatura" : old ? `Lançamento atualizado${receivableNote}` : `Lançamento adicionado${receivableNote}`;
    const budgetAlertNotice = item.type === "expense" ? consumeBudgetAlertEscalation(periodOf(item.date)) : null;
    persist(message, { action: old ? "Atualizado" : "Adicionado", entity: item.type === "income" ? "Receita" : "Lançamento", name: item.description, detail: `${money(item.amount)} · ${item.account || "Sem conta"}${item.cardId ? ` · ${data.creditLimits.find((card) => card.id === item.cardId)?.cardName || "Cartão"}${item.invoiceDueDate ? ` · fatura vence ${dateText(item.invoiceDueDate)}` : ""}` : ""}${receivableNote} · ${item.type === "income" ? incomeKindLabel(item.incomeKind) : categoryLabel(item.category || "uncategorized")}${cardNote}` }, budgetAlertNotice ? { budgetAlertNotice } : {});
  }

  function recordPayment(form) {
    const recordId = form.dataset.id;
    const old = recordId ? data.payments.find((item) => item.id === recordId) : null;
    const amount = parseAmount(getFormValue(form, "amount"));
    const includedAmount = parseAmount(getFormValue(form, "includedAmount"));
    const name = getFormValue(form, "name").trim();
    if (!name || !Number.isFinite(amount) || !Number.isFinite(includedAmount) || amount < 0 || includedAmount < 0) return showToast("Confira o nome e os valores do pagamento.", true);
    const source = resolveAccountOrCard(getFormValue(form, "source"));
    const isPaid = getFormValue(form, "paid") === "true";
    const preservePaidMeta = old && old.paid && isPaid
      ? {
          paidAt: old.paidAt || "",
          paidAmountCents: old.paidAmountCents || 0,
          paidFromAccountKind: old.paidFromAccountKind || "",
          paidFromAccountId: old.paidFromAccountId || "",
          paidFromLabel: old.paidFromLabel || "",
          deductedAmountCents: old.deductedAmountCents || 0
        }
      : {};
    const item = { id: old?.id || id("pay"), name, dueDate: getFormValue(form, "dueDate"), amount, includedAmount, ...source, paid: isPaid, note: getFormValue(form, "note").trim(), ...preservePaidMeta };
    if (old) data.payments = data.payments.map((payment) => payment.id === old.id ? item : payment);
    else data.payments.push(item);
    new Set([old?.cardId, item.cardId].filter(Boolean)).forEach(syncCardUsage);
    view.commitmentMonth = periodOf(item.dueDate);
    closeModal();
    persist(old ? "Pagamento atualizado" : "Pagamento adicionado", { action: old ? "Atualizado" : "Adicionado", entity: "Pagamento", name: item.name, detail: `${money(item.amount)} · vence ${dateText(item.dueDate)}` });
  }

  function recordRecurringExpense(form) {
    const recordId = form.dataset.id;
    const old = recordId ? data.recurringExpenses.find((item) => item.id === recordId) : null;
    const name = getFormValue(form, "name").trim();
    const amountCents = toCents(parseAmount(getFormValue(form, "amount")));
    const chargeDay = Number(getFormValue(form, "chargeDay"));
    const frequency = getFormValue(form, "frequency");
    const startDate = getFormValue(form, "startDate");
    if (!name || amountCents <= 0 || !Number.isInteger(chargeDay) || chargeDay < 1 || chargeDay > 31 || !["monthly", "annual"].includes(frequency) || !validISODate(startDate)) return showToast("Confira o nome, valor, dia, frequência e data da primeira cobrança.", true);
    const source = resolveAccountOrCard(getFormValue(form, "source"));
    const item = { ...old, id: old?.id || id("recurring"), name, amountCents, chargeDay, frequency, startDate, category: getFormValue(form, "category"), ...source, active: old?.active !== false };
    if (old) data.recurringExpenses = data.recurringExpenses.map((entry) => entry.id === old.id ? item : entry);
    else data.recurringExpenses.push(item);
    const generated = generateDueRecurringExpenses();
    closeModal();
    persist(generated ? `Recorrência salva · ${generated} cobrança(s) lançada(s)` : old ? "Recorrência atualizada" : "Recorrência cadastrada", { action: old ? "Atualizada" : "Adicionada", entity: "Recorrência", name, detail: `${money(fromCents(amountCents))} · ${frequency === "annual" ? "anual" : "mensal"} · dia ${chargeDay}${generated ? ` · ${generated} cobrança(s) efetivada(s)` : ""}` });
  }

  function recordReceivable(form) {
    const recordId = form.dataset.id;
    const old = recordId ? data.receivables.find((item) => item.id === recordId) : null;
    const amount = parseAmount(getFormValue(form, "amount"));
    const person = getFormValue(form, "person").trim();
    const description = getFormValue(form, "description").trim();
    if (!person || !description || !Number.isFinite(amount) || amount <= 0) return showToast("Informe pessoa, descrição e valor válido.", true);
    const item = { id: old?.id || id("recv"), person, description, amount, dueDate: getFormValue(form, "dueDate"), paid: getFormValue(form, "paid") === "true" };
    data.people = [...new Set([...(data.people || []), person])];
    if (old) data.receivables = data.receivables.map((receipt) => receipt.id === old.id ? item : receipt);
    else data.receivables.push(item);
    closeModal();
    persist(old ? "Valor a receber atualizado" : "Valor a receber adicionado", { action: old ? "Atualizado" : "Adicionado", entity: "Valor a receber", name: item.description, detail: `${money(item.amount)} · ${item.person}` });
  }

  function recordInstallment(form) {
    const recordId = form.dataset.id;
    const old = recordId ? data.installments.find((item) => item.id === recordId) : null;
    const monthlyAmount = parseAmount(getFormValue(form, "monthlyAmount"));
    const remainingCount = Number(getFormValue(form, "remainingCount"));
    const name = getFormValue(form, "name").trim();
    const firstDueMonth = getFormValue(form, "firstDueMonth");
    if (!name || !Number.isFinite(monthlyAmount) || monthlyAmount <= 0 || !Number.isInteger(remainingCount) || remainingCount < 1 || !firstDueMonth) return showToast("Confira a compra, a parcela e a quantidade restante.", true);
    const item = {
      id: old?.id || id("inst"), name, ...resolveAccountOrCard(getFormValue(form, "source")), monthlyAmount,
      remainingCount, remainingAmount: fromCents(toCents(monthlyAmount) * remainingCount), firstDueMonth,
      endMonth: addMonths(firstDueMonth, remainingCount - 1), owner: getFormValue(form, "owner") || "Eu"
    };
    if (item.owner) data.people = [...new Set([...(data.people || []), item.owner])];
    if (old) data.installments = data.installments.map((plan) => plan.id === old.id ? item : plan);
    else data.installments.push(item);
    view.planMonth = item.firstDueMonth;
    closeModal();
    persist(old ? "Parcelamento atualizado" : "Parcelamento adicionado", { action: old ? "Atualizado" : "Adicionado", entity: "Parcelamento", name: item.name, detail: `${item.remainingCount}x de ${money(item.monthlyAmount)} · ${bankName(item.bankId, item.account)}` });
  }

  function recordCategory(form) {
    const editingId = form.dataset.id || "";
    const old = editingId ? data.categories.find((item) => item.id === editingId) : null;
    if (editingId && (!old || !isCategoryCustom(old))) {
      return showToast("As categorias padrão do app não podem ser alteradas.", true);
    }
    const kind = old ? categoryKindOf(old) : (getFormValue(form, "kind") === "income" ? "income" : "expense");
    const rawName = getFormValue(form, "name");
    const validation = cloudBridge.validateCustomCategoryName
      ? cloudBridge.validateCustomCategoryName(rawName, kind, data.categories, { editingId: old?.id || "" })
      : (() => {
          const clean = rawName.trim().replace(/\s+/g, " ");
          if (!clean) return { valid: false, name: "", error: "Informe um nome para a categoria." };
          const dup = data.categories.some((item) => categoryKindOf(item) === kind && item.id !== old?.id && normalizedText(item.name) === normalizedText(clean));
          return dup ? { valid: false, name: clean, error: "Já existe uma categoria com esse nome." } : { valid: true, name: clean, error: "" };
        })();
    if (!validation.valid) return showToast(validation.error, true);

    const color = getFormValue(form, "color") || (kind === "income" ? "#2c8a7a" : "#69a891");
    let group = "income";
    let parentId = "";
    let detailLabel = "Receita";

    if (kind === "expense") {
      if (legacyGroup(validation.name)) return showToast("Informe um nome específico para a categoria.", true);
      const org = getFormValue(form, "categoryOrg") || "group:essential";
      if (org.startsWith("parent:")) {
        const parent = seed.categories.find((item) => item.id === org.slice(7) && item.id !== "uncategorized");
        if (!parent) return showToast("Escolha uma categoria principal válida.", true);
        parentId = parent.id;
        group = parent.group;
        detailLabel = `Subcategoria de ${parent.name}`;
      } else {
        const chosenGroup = org.startsWith("group:") ? org.slice(6) : "other";
        group = ["essential", "lifestyle", "other"].includes(chosenGroup) ? chosenGroup : "other";
        detailLabel = cloudBridge.categoryGroupLabel ? cloudBridge.categoryGroupLabel(group) : (group === "essential" ? "Essencial" : group === "lifestyle" ? "Estilo de vida" : "Outros");
      }
    }

    if (old) {
      const updated = {
        ...old,
        name: validation.name,
        kind,
        custom: true,
        color,
        group
      };
      if (parentId) updated.parentId = parentId;
      else delete updated.parentId;
      data.categories = data.categories.map((item) => (item.id === old.id ? updated : item));
      closeModal();
      persist("Categoria atualizada", { action: "Atualizada", entity: kind === "income" ? "Categoria de receita" : "Categoria de despesa", name: updated.name, detail: detailLabel });
      return;
    }

    const category = {
      id: id("category"),
      name: validation.name,
      kind,
      custom: true,
      group,
      color,
      ...(parentId ? { parentId } : {})
    };
    if (parentId) {
      const index = data.categories.findLastIndex((item) => item.id === parentId || item.parentId === parentId);
      data.categories.splice(index >= 0 ? index + 1 : data.categories.length, 0, category);
    } else {
      data.categories.push(category);
    }
    view.settingsCategoryTab = kind;
    closeModal();
    persist("Categoria adicionada", { action: "Adicionada", entity: kind === "income" ? "Categoria de receita" : "Categoria de despesa", name: category.name, detail: detailLabel });
  }

  function recordBudget(form) {
    const recordId = form.dataset.id;
    const old = recordId ? data.monthlyBudgets.find((item) => item.id === recordId) : null;
    const period = getFormValue(form, "period");
    const categoryId = getFormValue(form, "categoryId");
    const limit = parseAmount(getFormValue(form, "limit"));
    if (!period || !expenseCategories().some((category) => category.id === categoryId) || !Number.isFinite(limit) || limit < 0) return showToast("Confira o mês, a categoria e o valor do limite.", true);
    const existing = data.monthlyBudgets.find((item) => item.period === period && item.categoryId === categoryId && item.id !== old?.id);
    const item = { id: old?.id || existing?.id || id("budget"), period, categoryId, limit };
    data.monthlyBudgets = data.monthlyBudgets.filter((entry) => entry.id !== old?.id && entry.id !== existing?.id);
    data.monthlyBudgets.push(item);
    view.planMonth = period;
    const budgetAlertNotice = consumeBudgetAlertEscalation(period);
    closeModal(); persist(old || existing ? "Limite atualizado" : "Limite mensal definido", { action: old || existing ? "Atualizado" : "Adicionado", entity: "Limite mensal", name: `${categoryById(categoryId).name} · ${monthText(period, true)}`, detail: money(limit) }, budgetAlertNotice ? { budgetAlertNotice } : {});
  }

  function recordGoal(form) {
    const recordId = form.dataset.id;
    const old = recordId ? data.goals.find((item) => item.id === recordId) : null;
    const name = getFormValue(form, "name").trim();
    const target = parseAmount(getFormValue(form, "target"));
    const rawKind = getFormValue(form, "kind");
    const kind = rawKind === "emergency" ? "emergency" : rawKind === "monthly_savings" ? "monthly_savings" : "savings";
    if (kind === "monthly_savings") {
      if (!name || !Number.isFinite(target) || target <= 0) return showToast("Informe o nome e uma meta mensal maior que zero.", true);
      const savingsMode = getFormValue(form, "savingsMode") === "manual" ? "manual" : "auto";
      const existingDeposits = old && old.monthlyDeposits && typeof old.monthlyDeposits === "object" ? clone(old.monthlyDeposits) : {};
      const item = { id: old?.id || id("goal"), name, target, current: 0, dueDate: "", kind: "monthly_savings", savingsMode, monthlyDeposits: existingDeposits, monthlyContribution: 0, history: [] };
      const otherGoals = data.goals.filter((goal) => goal.id !== old?.id && goal.kind !== "monthly_savings");
      data.goals = [...otherGoals, item];
      closeModal();
      persist(old ? "Meta mensal atualizada" : "Meta mensal definida", { action: old ? "Atualizada" : "Adicionada", entity: "Meta mensal", name: item.name, detail: `${money(item.target)}/mês · ${savingsMode === "manual" ? "Manual" : "Automática"}` });
      return;
    }
    const current = parseAmount(getFormValue(form, "current"));
    const contributionText = getFormValue(form, "monthlyContribution").trim();
    const monthlyContribution = contributionText ? parseAmount(contributionText) : 0;
    if (!name || !Number.isFinite(target) || target <= 0 || !Number.isFinite(current) || current < 0 || !Number.isFinite(monthlyContribution) || monthlyContribution < 0) return showToast("Informe o nome e um valor-alvo válido; confira também o aporte mensal.", true);
    const nextCurrent = kind === "emergency" ? emergencyCurrent() : current;
    const prevHistory = old && Array.isArray(old.history) ? old.history.map((entry) => ({ ...entry })) : [];
    const item = { id: old?.id || id("goal"), name, target, current: nextCurrent, dueDate: getFormValue(form, "dueDate"), kind, monthlyContribution, history: prevHistory };
    if (!old) {
      appendGoalHistory(item, toCents(nextCurrent), "initial");
    } else if (toCents(old.current || 0) !== toCents(nextCurrent) || !prevHistory.length) {
      appendGoalHistory(item, toCents(nextCurrent), "snapshot");
    }
    if (old) data.goals = data.goals.map((goal) => goal.id === old.id ? item : goal);
    else data.goals.push(item);
    closeModal(); persist(old ? "Meta atualizada" : "Meta adicionada", { action: old ? "Atualizada" : "Adicionada", entity: "Meta", name: item.name, detail: `Objetivo ${money(item.target)} · atual ${money(item.current)}` });
  }

  function recordContribution(form) {
    const goal = data.goals.find((item) => item.id === form.dataset.id);
    const amount = parseAmount(getFormValue(form, "amount"));
    if (!goal || !Number.isFinite(amount) || amount <= 0) return showToast("Informe um valor guardado maior que zero.", true);
    if (goal.kind === "monthly_savings") {
      const period = view.planMonth || periodOf(localToday());
      if (typeof cloudBridge.addMonthlyDeposit === "function") {
        goal.monthlyDeposits = cloudBridge.addMonthlyDeposit(goal.monthlyDeposits, period, toCents(amount));
      } else {
        const currentDeposits = goal.monthlyDeposits && typeof goal.monthlyDeposits === "object" ? { ...goal.monthlyDeposits } : {};
        currentDeposits[period] = fromCents(toCents(currentDeposits[period] || 0) + toCents(amount));
        goal.monthlyDeposits = currentDeposits;
      }
      closeModal();
      persist("Economia registrada no mês", { action: "Economia registrada", entity: "Meta mensal", name: `${goal.name} · ${monthText(period, true)}`, detail: money(amount) });
      return;
    }
    if (goal.kind === "emergency") {
      const [sourceType, sourceId] = getFormValue(form, "source").split(":");
      const source = sourceType === "account" ? data.bankAccounts.find((item) => item.id === sourceId) : data.balances.find((item) => item.id === sourceId);
      const target = data.balances.find((item) => item.id === "cofrinho");
      if (!source || !target || Number(source.amount) < amount) return showToast("O saldo de origem não tem esse valor. Atualize os saldos ou escolha outra origem.", true);
      source.amount = fromCents(toCents(source.amount) - toCents(amount));
      target.amount = fromCents(toCents(target.amount) + toCents(amount));
      logInvestment(data.investmentAccounts.find(asset => asset.linkedBalanceId === target.id), "Aporte", toCents(amount), localToday(), goal.name);
      goal.current = target.amount;
    } else goal.current = fromCents(toCents(goal.current || 0) + toCents(amount));
    appendGoalHistory(goal, toCents(goal.current), "contribution");
    closeModal(); persist("Valor guardado registrado", { action: "Aporte registrado", entity: "Meta", name: goal.name, detail: money(amount) });
  }

  function logInvestment(asset, type, cents, date, description) {
    if (!asset || !cents) return;
    (data.investmentHistory ||= []).push({ id: id("mov"), assetId: asset.id, assetName: asset.name, type, date, description, amountCents: cents });
  }

  function openMovement(assetId) {
    const choices = data.investmentAccounts.map(asset => ({ value: asset.id, label: asset.name }));
    if (!choices.length) return;
    const types = ["Aporte", "Resgate", "Rendimento"].map(label => ({ value: label, label }));
    const form = selectField("Ativo", "assetId", choices, assetId || choices[0].value, true, "required")
      + selectField("Movimentação", "kind", types, "Aporte")
      + field("Data", "date", localToday(), { type: "date", required: true })
      + field("Descrição", "description", "", { full: true, placeholder: "Ex.: Aporte mensal", required: true })
      + field("Valor", "amount", "", { full: true, placeholder: "0,00", numeric: "signed-decimal", required: true, hint: "Para rendimento negativo, inclua o sinal de menos." });
    modalFrame("Registrar movimentação", "O valor será aplicado ao saldo do ativo.", form, "investment-movement");
  }

  function recordMovement(form) {
    const asset = data.investmentAccounts.find(entry => entry.id === getFormValue(form, "assetId"));
    const date = getFormValue(form, "date");
    const description = getFormValue(form, "description").trim();
    const type = getFormValue(form, "kind");
    const amount = parseAmount(getFormValue(form, "amount"));
    if (!asset || !validISODate(date) || date > localToday() || !description || !Number.isFinite(amount) || !amount || (type !== "Rendimento" && amount < 0)) return showToast("Confira o valor, a descrição e a data da movimentação até hoje.", true);
    const cents = toCents(amount) * (type === "Resgate" ? -1 : 1);
    const balance = data.balances.find(entry => entry.id === asset.linkedBalanceId);
    const after = toCents(investmentValue(asset)) + cents;
    if (after < 0 || (asset.linkedBalanceId && !balance)) return showToast("Confira o saldo disponível no ativo.", true);
    asset.currentValue = fromCents(after);
    if (balance) balance.amount = asset.currentValue;
    logInvestment(asset, type, cents, date, description);
    closeModal();
    persist("Movimentação registrada", { action: type, entity: "Investimento", name: asset.name, detail: description });
  }

  function recordInvestment(form) {
    const recordId = form.dataset.id;
    const old = recordId ? data.investmentAccounts.find((item) => item.id === recordId) : null;
    const name = getFormValue(form, "name").trim();
    const currentValue = parseAmount(getFormValue(form, "currentValue"));
    const rateText = getFormValue(form, "returnRate").trim();
    const returnRate = rateText ? parseAmount(rateText) : null;
    if (!name || !Number.isFinite(currentValue) || currentValue < 0 || (rateText && (!Number.isFinite(returnRate) || returnRate < 0))) return showToast("Confira o nome, o valor atual e a taxa informada.", true);
    const institutionId = getFormValue(form, "institutionId");
    const item = { id: old?.id || id("asset"), name, type: getFormValue(form, "type"), institutionId, institution: institutionId ? bankName(institutionId) : "", currentValue, linkedBalanceId: old?.linkedBalanceId || "", returnRate, note: getFormValue(form, "note").trim() };
    logInvestment(item, old ? "Ajuste" : "Saldo inicial", toCents(currentValue) - (old ? toCents(investmentValue(old)) : 0), localToday(), old ? "Atualização do saldo" : "Cadastro do ativo");
    if (item.linkedBalanceId) data.balances = data.balances.map((balance) => balance.id === item.linkedBalanceId ? { ...balance, amount: currentValue } : balance);
    if (old) data.investmentAccounts = data.investmentAccounts.map((asset) => asset.id === old.id ? item : asset);
    else data.investmentAccounts.push(item);
    closeModal(); persist(old ? "Ativo atualizado" : "Ativo adicionado", { action: old ? "Atualizado" : "Adicionado", entity: "Investimento", name: item.name, detail: `${money(item.currentValue)} · ${item.institution || "Sem instituição"}` });
  }

  function recordBank(form) {
    const recordId = form.dataset.id;
    const old = recordId ? data.banks.find((item) => item.id === recordId) : null;
    const name = getFormValue(form, "name").trim();
    if (!name) return showToast("Informe o nome do banco ou instituição.", true);
    if (data.banks.some((bank) => bank.id !== old?.id && bankKey(bank.name) === bankKey(name))) return showToast("Essa instituição já está cadastrada.", true);
    const item = { id: old?.id || id("bank"), name };
    data.banks = old ? data.banks.map((bank) => bank.id === old.id ? item : bank) : [...data.banks, item];
    if (old && old.name !== name) {
      data.creditLimits.forEach((card) => { if (card.bankId === item.id) card.name = name; });
      data.transactions.forEach((entry) => { if (entry.bankId === item.id) entry.account = name; });
      data.payments.forEach((entry) => { if (entry.bankId === item.id) entry.account = name; });
      data.installments.forEach((entry) => { if (entry.bankId === item.id) entry.account = name; });
      data.investmentAccounts.forEach((entry) => { if (entry.institutionId === item.id) entry.institution = name; });
    }
    closeModal(); persist(old ? "Instituição atualizada" : "Instituição cadastrada", { action: old ? "Renomeado" : "Adicionado", entity: "Banco ou instituição", name: item.name, detail: old && old.name !== name ? `Nome anterior: ${old.name}` : "" });
  }

  function recordBankAccount(form) {
    const recordId = form.dataset.id;
    const old = recordId ? data.bankAccounts.find((item) => item.id === recordId) : null;
    const bankId = getFormValue(form, "bankId");
    const name = getFormValue(form, "name").trim();
    const amount = parseAmount(getFormValue(form, "amount"));
    const isPrimary = getFormValue(form, "isPrimary") === "true";
    const cardName = getFormValue(form, "cardName").trim();
    const cardFunction = normalizeCardFunction(getFormValue(form, "cardFunction") || "credit");
    const cardIsDebitOnly = cardFunction === "debit";
    const cardTotalText = cardIsDebitOnly ? "" : getFormValue(form, "cardTotal").trim();
    const cardUsedText = cardIsDebitOnly ? "" : getFormValue(form, "cardUsed").trim();
    const cardClosingDate = cardIsDebitOnly ? "" : getFormValue(form, "cardClosingDate");
    const cardDueDate = cardIsDebitOnly ? "" : getFormValue(form, "cardDueDate");
    const addCard = Boolean(cardName || cardTotalText || cardUsedText || cardClosingDate || cardDueDate);
    const cardTotal = cardIsDebitOnly ? 0 : (cardTotalText ? parseAmount(cardTotalText) : NaN);
    const cardUsed = cardIsDebitOnly ? 0 : (cardUsedText ? parseAmount(cardUsedText) : NaN);
    if (!bankById(bankId) || !name || !Number.isFinite(amount) || amount < 0) return showToast("Escolha um banco e confira o nome e saldo da conta.", true);
    if (addCard && !cardName) return showToast("Para incluir o cartão, informe o nome.", true);
    if (addCard && !cardIsDebitOnly && (!Number.isFinite(cardTotal) || !Number.isFinite(cardUsed) || cardTotal < 0 || cardUsed < 0)) return showToast("Para incluir o cartão, informe o nome, o limite total e o valor utilizado.", true);
    if (addCard && !cardIsDebitOnly && Boolean(cardClosingDate) !== Boolean(cardDueDate)) return showToast("Informe fechamento e vencimento juntos, ou deixe as duas datas para definir depois.", true);
    if (addCard && !cardIsDebitOnly && cardClosingDate && cardDueDate && cardDueDate < cardClosingDate) return showToast("O vencimento da fatura deve ser no mesmo dia ou depois do fechamento.", true);
    if (addCard && data.creditLimits.some((card) => card.bankId === bankId && card.cardName.toLocaleLowerCase("pt-BR") === cardName.toLocaleLowerCase("pt-BR"))) return showToast("Esse nome de cartão já existe neste banco.", true);
    if (data.bankAccounts.some((account) => account.id !== old?.id && account.bankId === bankId && account.name.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR"))) return showToast("Essa conta já existe neste banco.", true);
    const accountId = old?.id || id("account");
    const makePrimary = isPrimary || !data.primaryBankAccountId;
    const item = { id: accountId, bankId, name, type: getFormValue(form, "type") || "checking", amount, isPrimary: makePrimary };
    data.bankAccounts = old ? data.bankAccounts.map((account) => account.id === old.id ? item : { ...account, isPrimary: makePrimary ? false : account.isPrimary }) : [...data.bankAccounts.map((account) => ({ ...account, isPrimary: makePrimary ? false : account.isPrimary })), item];
    if (makePrimary) data.primaryBankAccountId = accountId;
    else if (data.primaryBankAccountId === accountId) {
      data.primaryBankAccountId = data.bankAccounts.find((account) => account.id !== accountId)?.id || "";
      data.bankAccounts = data.bankAccounts.map((account) => ({ ...account, isPrimary: account.id === data.primaryBankAccountId }));
    }
    if (addCard) {
      const bank = bankById(bankId);
      const newCard = { id: id("card"), bankId, name: bank.name, cardName, cardFunction, total: cardTotal, used: cardUsed, manualUsedBase: cardUsed, available: fromCents(toCents(cardTotal) - toCents(cardUsed)), closingDate: cardClosingDate, dueDate: cardDueDate };
      data.creditLimits.push(newCard);
    }
    const cardDetail = addCard
      ? (cardIsDebitOnly ? ` · ${cardFunctionLabel(cardFunction)}` : ` · ${cardFunctionLabel(cardFunction)} · limite ${money(cardTotal)} · fechamento ${cardClosingDate ? dateText(cardClosingDate) : "não definido"} · vencimento ${cardDueDate ? dateText(cardDueDate) : "não definido"}`)
      : "";
    closeModal(); persist(addCard ? "Conta e cartão adicionados" : old ? "Conta bancária atualizada" : "Conta bancária adicionada", { action: old ? "Atualizada" : "Adicionada", entity: addCard ? "Conta e cartão" : "Conta bancária", name: `${bankName(bankId)} · ${name}${addCard ? ` · ${cardName}` : ""}`, detail: `Saldo ${money(amount)}${cardDetail}` });
  }

  function recordCard(form) {
    const recordId = form.dataset.id;
    const old = recordId ? data.creditLimits.find((item) => item.id === recordId) : null;
    const bankId = getFormValue(form, "bankId");
    const cardName = getFormValue(form, "cardName").trim();
    const cardFunction = normalizeCardFunction(getFormValue(form, "cardFunction") || old?.cardFunction || "credit");
    const isDebitOnly = cardFunction === "debit";
    const total = isDebitOnly ? 0 : parseAmount(getFormValue(form, "total"));
    const used = isDebitOnly ? 0 : parseAmount(getFormValue(form, "used"));
    const closingDate = isDebitOnly ? "" : getFormValue(form, "closingDate");
    const dueDate = isDebitOnly ? "" : getFormValue(form, "dueDate");
    const bank = bankById(bankId);
    if (!bank || !cardName) return showToast("Escolha um banco e informe o nome do cartão.", true);
    if (!isDebitOnly && (!Number.isFinite(total) || !Number.isFinite(used) || total < 0 || used < 0)) return showToast("Escolha um banco e informe limites válidos.", true);
    if (!isDebitOnly && Boolean(closingDate) !== Boolean(dueDate)) return showToast("Informe fechamento e vencimento juntos, ou deixe as duas datas em branco.", true);
    if (!isDebitOnly && closingDate && dueDate && dueDate < closingDate) return showToast("O vencimento da fatura deve ser no mesmo dia ou depois do fechamento.", true);
    if (data.creditLimits.some((card) => card.id !== old?.id && card.bankId === bankId && card.cardName.toLocaleLowerCase("pt-BR") === cardName.toLocaleLowerCase("pt-BR"))) return showToast("Esse nome de cartão já existe neste banco.", true);
    const item = { ...old, id: old?.id || id("card"), bankId, name: bank.name, cardName, cardFunction, total, used, manualUsedBase: isDebitOnly ? 0 : fromCents(toCents(used) - toCents(pendingCardUsage(old?.id || ""))), available: isDebitOnly ? 0 : fromCents(toCents(total) - toCents(used)), closingDate, dueDate };
    data.creditLimits = old ? data.creditLimits.map((card) => card.id === old.id ? item : card) : [...data.creditLimits, item];
    const reconciled = isDebitOnly ? 0 : reconcileCardInvoices(item.id);
    const message = reconciled ? `${reconciled} compra(s) vinculada(s) à(s) fatura(s) atualizada(s)` : old ? "Cartão atualizado" : "Cartão cadastrado";
    const detail = isDebitOnly
      ? `${cardFunctionLabel(cardFunction)}`
      : `${cardFunctionLabel(cardFunction)} · Limite ${money(total)} · usado ${money(used)} · fechamento ${closingDate ? dateText(closingDate) : "não definido"} · vencimento ${dueDate ? dateText(dueDate) : "não definido"}${reconciled ? ` · ${reconciled} compra(s) atualizada(s) na fatura` : ""}`;
    closeModal(); persist(message, { action: old ? "Atualizado" : "Adicionado", entity: "Cartão", name: `${bank.name} · ${cardName}`, detail });
  }

  function requireFormFields(form, names, message = "Preencha este campo para continuar.") {
    for (const name of names) {
      const control = form.elements.namedItem(name);
      if (!control) continue;
      if (!String(getFormValue(form, name)).trim()) {
        control.setCustomValidity(message);
        control.reportValidity();
        control.focus();
        showToast(message, true);
        return false;
      }
      control.setCustomValidity("");
    }
    return true;
  }

  function validateOnboardingForm(form, type) {
    if (type === "onboarding-step-2") {
      const primaryFields = ["primaryBankId", "primaryAccountName", "primaryAccountAmount"];
      if (!requireFormFields(form, primaryFields, "Informe o banco, o nome e o saldo da conta principal.")) return false;
      if (onboardingValues.extraBalances === "yes") {
        const count = Math.max(1, Number(onboardingValues.extraAccountCount || 1));
        for (let index = 0; index < count; index += 1) {
          const names = [`extraAccountBank${index}`, `extraAccountName${index}`, `extraAccountAmount${index}`];
          if (names.some((name) => String(form.elements.namedItem(name)?.value || "").trim())
            && !requireFormFields(form, names, `Complete o banco, o nome e o saldo da conta adicional ${index + 1}.`)) return false;
        }
      }
      return true;
    }
    if (type === "onboarding-step-3" && onboardingValues.wantsCards === "yes") {
      const count = Math.max(1, Number(onboardingValues.cardCount || 1));
      for (let index = 0; index < count; index += 1) {
        const fn = normalizeCardFunction(getFormValue(form, `cardFunction${index}`) || onboardingValues[`cardFunction${index}`] || "credit");
        const names = fn === "debit"
          ? [`cardBankId${index}`, `cardName${index}`]
          : [`cardBankId${index}`, `cardName${index}`, `cardTotal${index}`, `cardUsed${index}`, `cardClosingDate${index}`, `cardDueDate${index}`];
        if (!requireFormFields(form, names, fn === "debit" ? `Preencha banco e nome do cartão ${index + 1}.` : `Preencha banco, nome, limites e datas do cartão ${index + 1}.`)) return false;
      }
    }
    return true;
  }

  function handleSubmit(event) {
    const form = event.target.closest("form[data-form]");
    if (!form) return;
    event.preventDefault();
    const type = form.dataset.form;
    if (type.startsWith("onboarding-step-") && !validateOnboardingForm(form, type)) return;
    if (type === "bank" && !requireFormFields(form, ["name"], "Informe o nome do banco ou instituição.")) return;
    if (type === "bank-account" && !requireFormFields(form, ["bankId", "name", "amount"], "Escolha o banco e informe o nome e saldo da conta.")) return;
    if (type === "bank-account") {
      const cardFn = normalizeCardFunction(getFormValue(form, "cardFunction") || "credit");
      if (cardFn !== "debit") {
        const cardFields = ["cardName", "cardTotal", "cardUsed", "cardClosingDate", "cardDueDate"];
        if (cardFields.some((name) => String(form.elements.namedItem(name)?.value || "").trim())
          && !requireFormFields(form, cardFields, "Para incluir um cartão, preencha nome, limites, fechamento e vencimento.")) return;
      }
    }
    if (type === "card") {
      const cardFn = normalizeCardFunction(getFormValue(form, "cardFunction") || "credit");
      const reqFields = cardFn === "debit"
        ? ["bankId", "cardName"]
        : ["bankId", "cardName", "total", "used", "closingDate", "dueDate"];
      if (!requireFormFields(form, reqFields, cardFn === "debit" ? "Preencha banco e nome do cartão." : "Preencha banco, nome, limites, fechamento e vencimento do cartão.")) return;
    }
    if (type === "onboarding-step-2") {
      saveOnboardingFields(form);
      onboardingStep = 3;
      renderOnboardingStep();
      return;
    }
    if (type === "onboarding-step-3") {
      saveOnboardingFields(form);
      return recordInitialSetup();
    }
    if (type === "share") {
      const item = data.transactions.find(entry => entry.id === form.dataset.id && entry.baseline && entry.type === "expense");
      const value = getFormValue(form, "share").trim();
      const amount = parseAmount(value);
      if (!item || !value || !Number.isFinite(amount) || amount < 0 || toCents(amount) > toCents(item.amount)) {
        return showToast("Informe um valor entre zero e o total do lançamento.", true);
      }
      item.personalAmount = amount;
      item.natureza = ["Essencial", "Estilo de vida"].includes(getFormValue(form, "natureza")) ? getFormValue(form, "natureza") : "";
      item.allocation = !amount ? "other" : toCents(amount) === toCents(item.amount) ? "me" : "shared";
      closeModal();
      return persist("Parte pessoal atualizada", { action: "Atualizado", entity: "Rateio", name: item.description, detail: money(amount) });
    }
    if (type === "transaction") return recordTransaction(form);
    if (type === "quick-expense") return recordQuickExpense(form);
    if (type === "monthly-ceiling") return recordMonthlyCeiling(form);
    if (type === "category-rule") return recordCategoryRule(form);
    if (type === "payment") return recordPayment(form);
    if (type === "pay-payment") return confirmPayPayment(form);
    if (type === "recurring") return recordRecurringExpense(form);
    if (type === "receivable") return recordReceivable(form);
    if (type === "installment") return recordInstallment(form);
    if (type === "category") return recordCategory(form);
    if (type === "budget") return recordBudget(form);
    if (type === "goal") return recordGoal(form);
    if (type === "contribution") return recordContribution(form);
    if (type === "investment-movement") return recordMovement(form);
    if (type === "investment") return recordInvestment(form);
    if (type === "investment-type-goal") return recordInvestmentTypeGoal(form);
    if (type === "bank") return recordBank(form);
    if (type === "bank-account") return recordBankAccount(form);
    if (type === "card") return recordCard(form);
    if (type === "balances") {
      const defaults = [{ id: "account", name: "Conta sem banco", amount: 0 }, { id: "wallet", name: "Carteira", amount: 0 }, { id: "cofrinho", name: "Cofrinho", amount: 0 }];
      const currentBalances = [...defaults.map((base) => data.balances.find((item) => item.id === base.id) || base), ...data.balances.filter((item) => !defaults.some((base) => base.id === item.id))];
      const previousBalances = new Map(currentBalances.map(balance => [balance.id, toCents(balance.amount)]));
      data.balances = currentBalances.map((item) => {
        const amount = parseAmount(getFormValue(form, item.id));
        return { ...item, amount: Number.isFinite(amount) && amount >= 0 ? amount : item.amount };
      });
      const cofrinho = data.balances.find((item) => item.id === "cofrinho");
      if (cofrinho && Number(cofrinho.amount) > 0 && !data.investmentAccounts.some((item) => item.linkedBalanceId === "cofrinho")) {
        data.investmentAccounts.push({ id: "investment-cofrinho", name: "Cofrinho", type: "Reserva", institution: "", institutionId: "", currentValue: cofrinho.amount, linkedBalanceId: "cofrinho", returnRate: null, note: "Vinculada ao saldo do cofrinho." });
      }
      for (const asset of data.investmentAccounts.filter(entry => entry.linkedBalanceId)) {
        const cents = toCents(investmentValue(asset));
        logInvestment(asset, "Ajuste", cents - (previousBalances.get(asset.linkedBalanceId) || 0), localToday(), "Atualização do saldo vinculado");
      }
      closeModal(); persist("Saldos atualizados", { action: "Atualizados", entity: "Saldos", name: "Conta, carteira e cofrinho", detail: data.balances.map((item) => `${item.name}: ${money(item.amount)}`).join(" · ") }); return;
    }
    if (type === "credit") {
      data.creditLimits = data.creditLimits.map((item, index) => {
        const cardFunction = normalizeCardFunction(getFormValue(form, `cardFunction-${index}`) || item.cardFunction || "credit");
        const isDebitOnly = cardFunction === "debit";
        const total = isDebitOnly ? 0 : parseAmount(getFormValue(form, `total-${index}`));
        const used = isDebitOnly ? 0 : parseAmount(getFormValue(form, `used-${index}`));
        const safeTotal = isDebitOnly ? 0 : (Number.isFinite(total) && total >= 0 ? total : item.total);
        const safeUsed = isDebitOnly ? 0 : (Number.isFinite(used) && used >= 0 ? used : item.used);
        return {
          ...item,
          cardName: getFormValue(form, `cardName-${index}`).trim() || `Cartão ${item.name}`,
          cardFunction,
          total: safeTotal,
          used: safeUsed,
          manualUsedBase: isDebitOnly ? 0 : fromCents(toCents(safeUsed) - toCents(pendingCardUsage(item.id))),
          available: isDebitOnly ? 0 : fromCents(toCents(safeTotal) - toCents(safeUsed)),
          closingDate: isDebitOnly ? "" : item.closingDate,
          dueDate: isDebitOnly ? "" : item.dueDate
        };
      });
      closeModal(); persist("Cartões atualizados", { action: "Atualizados", entity: "Limites de cartões", name: "Cartões cadastrados", detail: data.creditLimits.map((item) => `${item.cardName} (${cardFunctionLabel(item)})${cardSupportsCredit(item) ? `: ${money(item.used)} de ${money(item.total)}` : ""}`).join(" · ") }); return;
    }
    if (type === "overdraft") {
      const limitText = getFormValue(form, "limit").trim();
      const usedText = getFormValue(form, "used").trim();
      const limit = limitText ? parseAmount(limitText) : null;
      const used = usedText ? parseAmount(usedText) : null;
      if ((limit != null && (!Number.isFinite(limit) || limit < 0)) || (used != null && (!Number.isFinite(used) || used < 0))) return showToast("Informe valores válidos ou deixe os campos em branco.", true);
      data.overdraft = { limit, used };
      closeModal(); persist("Cheque especial atualizado", { action: "Atualizado", entity: "Cheque especial", name: "Limite e valor utilizado", detail: `${used == null ? "Uso não informado" : `Usado ${money(used)}`} · ${limit == null ? "limite não informado" : `limite ${money(limit)}`}` });
    }
  }


  function saveBackupMeta() {
    try {
      localStorage.setItem(BACKUP_META_STORAGE_KEY, JSON.stringify(backupMeta));
    } catch (error) { /* Ignore restricted storage errors. */ }
  }

  function recordBackupCompleted(isoStamp = new Date().toISOString()) {
    backupMeta = { ...backupMeta, lastBackupAt: isoStamp };
    saveBackupMeta();
    if (view.page === "settings" || view.page === "overview") render();
  }

  function buildBackupJsonPayload(source = data) {
    return JSON.stringify({
      ...source,
      exportedAt: new Date().toISOString(),
      backupMeta: {
        lastBackupAt: backupMeta.lastBackupAt,
        autoBackupFrequency: backupMeta.autoBackupFrequency
      }
    }, null, 2);
  }

  async function runDriveBackup({ interactive = true, isAuto = false } = {}) {
    if (isLocalOnly || !cloudBridge.uploadBackupToDrive || driveUploading) return;
    driveUploading = true;
    driveLastError = "";
    if (view.page === "settings") render();
    try {
      const fileName = cloudBridge.buildDailyDriveBackupFilename?.() || `financas-backup-${localToday()}.json`;
      const jsonContent = buildBackupJsonPayload(data);
      const result = await cloudBridge.uploadBackupToDrive(fileName, jsonContent, interactive);
      if (disposed) return;
      driveLastBackupFiles = Array.isArray(result?.backupFiles) ? result.backupFiles : [];
      recordBackupCompleted();
      showToast(isAuto ? "Backup automático salvo no Google Drive" : "Backup salvo no Google Drive (Finanças - Backups)");
    } catch (error) {
      if (disposed) return;
      const message = error?.message || "Não foi possível enviar o backup para o Google Drive.";
      if (interactive) {
        driveLastError = message;
        showToast(message, true);
      }
    } finally {
      driveUploading = false;
      if (!disposed && view.page === "settings") render();
    }
  }

  function maybeRunAutoDriveBackup() {
    if (driveAutoBackupAttempted || isLocalOnly || pendingRemoteConflict) return;
    if (!hasFinancialData()) return;
    if (!cloudBridge.isAutoBackupDue?.(backupMeta.autoBackupFrequency, backupMeta.lastBackupAt)) return;
    if (!cloudBridge.hasDriveToken?.()) return;
    driveAutoBackupAttempted = true;
    void runDriveBackup({ interactive: false, isAuto: true });
  }

  function openDrivePruneConfirmModal() {
    const oldFiles = driveLastBackupFiles.slice(10);
    if (!oldFiles.length) return;
    const previewList = oldFiles.slice(0, 6).map((file) => `<li><strong>${esc(file.name)}</strong>${file.createdTime ? `<small>${esc(cloudBridge.formatBackupDateTime?.(file.createdTime) || "")}</small>` : ""}</li>`).join("");
    const extraNote = oldFiles.length > 6 ? `<p class="soft-note">E mais ${oldFiles.length - 6} arquivo(s) mais antigo(s).</p>` : "";
    $("#modal-root").innerHTML = `<div class="modal-backdrop" data-modal-backdrop><section class="modal danger-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="drive-prune-title"><div class="modal-head"><div><h2 id="drive-prune-title">Limpar backups antigos no Drive?</h2><p>Os 10 backups mais recentes em <strong>Finanças - Backups</strong> serão mantidos.</p></div><button class="modal-close" data-action="close-modal" aria-label="Fechar">${icon("close")}</button></div><div class="modal-form"><p>${oldFiles.length} arquivo(s) mais antigo(s) serão excluídos permanentemente do Google Drive:</p><ul class="drive-prune-list">${previewList}</ul>${extraNote}<div class="modal-actions"><button type="button" class="button button-light" data-action="close-modal">Cancelar</button><button type="button" class="button button-danger" data-action="confirm-prune-drive-backups">Excluir ${oldFiles.length} antigo(s)</button></div></div></section></div>`;
  }

  async function confirmPruneDriveBackups() {
    if (isLocalOnly || !cloudBridge.deleteDriveBackups) return;
    const oldIds = driveLastBackupFiles.slice(10).map((file) => file.id).filter(Boolean);
    if (!oldIds.length) return closeModal();
    const button = $("[data-action='confirm-prune-drive-backups']", $("#modal-root"));
    if (button) button.disabled = true;
    try {
      const deletedCount = await cloudBridge.deleteDriveBackups(oldIds);
      driveLastBackupFiles = driveLastBackupFiles.slice(0, 10);
      closeModal();
      showToast(`${deletedCount} backup(s) antigo(s) removido(s) do Google Drive.`);
      if (view.page === "settings") render();
    } catch (error) {
      if (button?.isConnected) button.disabled = false;
      showToast(error?.message || "Não foi possível remover os backups antigos.", true);
    }
  }

  function exportBackup(source = data, prefix = "financas-backup") {
    const nowIso = new Date().toISOString();
    const payload = JSON.stringify({
      ...source,
      exportedAt: nowIso,
      backupMeta: {
        lastBackupAt: nowIso,
        autoBackupFrequency: backupMeta.autoBackupFrequency
      }
    }, null, 2);
    downloadText(payload, `${prefix}-${localDateTimeStamp()}.json`, "application/json");
    recordBackupCompleted(nowIso);
    showToast("Backup baixado");
  }

  function downloadText(payload, filename, type) {
    const blob = new Blob([payload], { type });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  function importBackup(file) {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const required = ["monthlySummary", "transactions", "categories", "people", "monthlyBudgets", "goals", "investmentAccounts", "banks", "bankAccounts", "payments", "receivables", "recurringExpenses", "installments", "balances", "creditLimits", "activityLog"];
        const isCurrentBackup = parsed?.version === seed.version;
        if (!validSavedData(parsed) || (isCurrentBackup && required.some((key) => !Array.isArray(parsed[key]))) || (parsed.people != null && !Array.isArray(parsed.people)) || (parsed.primaryBankAccountId != null && typeof parsed.primaryBankAccountId !== "string")) throw new Error("Formato de backup incompatível ou incompleto.");
        const restoredMeta = parsed.backupMeta && typeof parsed.backupMeta === "object" ? parsed.backupMeta : null;
        const restoredData = isCurrentBackup ? clone(parsed) : mergeSavedData(parsed);
        restoredData.investmentHistory ??= [];
        restoredData.people = Array.isArray(parsed.people) ? clone(parsed.people) : [];
        delete restoredData.exportedAt;
        delete restoredData.backupMeta;
        delete restoredData._storageUpdatedAt;
        await migrateCategoryTree(restoredData, parsed);
        data = restoredData;
        if (restoredMeta) {
          backupMeta = {
            lastBackupAt: typeof restoredMeta.lastBackupAt === "string" && restoredMeta.lastBackupAt ? restoredMeta.lastBackupAt : backupMeta.lastBackupAt,
            autoBackupFrequency: restoredMeta.autoBackupFrequency === "weekly" || restoredMeta.autoBackupFrequency === "monthly" || restoredMeta.autoBackupFrequency === "off" ? restoredMeta.autoBackupFrequency : backupMeta.autoBackupFrequency
          };
          saveBackupMeta();
        }
        const shouldShowOnboarding = !hasFinancialData();
        resetViewToCurrentMonth();
        if (hasFinancialData(data)) localResetTimestamp = 0;
        await persist(isLocalOnly ? "Backup restaurado neste navegador" : "Backup restaurado e sincronizado na nuvem");
        closeModal();
        if (shouldShowOnboarding) openOnboardingModal();
      } catch (error) {
        showToast(error.message || "Não consegui ler esse backup.", true);
      }
    };
    reader.readAsText(file);
  }

  function runAction(action, recordId, optionValue = "") {
    if (action === "report-download" || action === "report-copy") return exportFinancialReport(action);
    if (action === "download-month-pdf") return downloadCurrentMonthPdf(view.month || periodOf(localToday()));
    if (action === "report-select-all" || action === "report-select-none") {
      for (const input of $$("#financial-report input[name='report-section']")) input.checked = action === "report-select-all";
      return;
    }
    if (action === "onboarding-next") { onboardingStep = 2; renderOnboardingStep(); return; }
    if (action === "onboarding-choice") {
      saveOnboardingFields($("#modal-root form[data-form^='onboarding-step']"));
      onboardingValues[recordId] = optionValue;
      if (recordId === "extraBalances" && optionValue === "yes") onboardingValues.extraAccountCount = Math.max(1, Number(onboardingValues.extraAccountCount || 1));
      if (recordId === "wantsCards" && optionValue === "yes") onboardingValues.cardCount = Math.max(1, Number(onboardingValues.cardCount || 1));
      renderOnboardingStep();
      return;
    }
    if (action === "onboarding-add-account" || action === "onboarding-add-card") {
      saveOnboardingFields($("#modal-root form[data-form^='onboarding-step']"));
      const countKey = action === "onboarding-add-account" ? "extraAccountCount" : "cardCount";
      onboardingValues[countKey] = Math.max(1, Number(onboardingValues[countKey] || 1)) + 1;
      renderOnboardingStep();
      return;
    }
    if (action === "onboarding-remove-account" || action === "onboarding-remove-card") {
      saveOnboardingFields($("#modal-root form[data-form^='onboarding-step']"));
      const isAccount = action === "onboarding-remove-account";
      const countKey = isAccount ? "extraAccountCount" : "cardCount";
      const prefix = isAccount ? "extraAccount" : "card";
      const fields = isAccount ? ["Bank", "Name", "Amount"] : ["BankId", "Function", "Name", "Total", "Used", "ClosingDate", "DueDate"];
      const index = Number(recordId);
      const count = Math.max(1, Number(onboardingValues[countKey] || 1));
      if (!Number.isInteger(index) || index < 0 || index >= count) return;
      for (let target = index; target < count - 1; target += 1) {
        fields.forEach((fieldName) => { onboardingValues[`${prefix}${fieldName}${target}`] = onboardingValues[`${prefix}${fieldName}${target + 1}`] || ""; });
      }
      fields.forEach((fieldName) => { delete onboardingValues[`${prefix}${fieldName}${count - 1}`]; });
      onboardingValues[countKey] = count - 1;
      renderOnboardingStep();
      return;
    }
    if (action === "onboarding-back") {
      saveOnboardingFields($("#modal-root form[data-form^='onboarding-step']"));
      onboardingStep = Math.max(1, onboardingStep - 1);
      renderOnboardingStep();
      return;
    }
    if (action === "add-transaction") return openTransactionModal();
    if (action === "quick-expense-simple") return openQuickExpenseModal();
    if (action === "quick-add-income") return openTransactionModal(null, "income");
    if (action === "quick-add-expense") return openTransactionModal(null, "expense");
    if (action === "toggle-unclassified-filter") {
      view.expenseUnclassifiedOnly = !view.expenseUnclassifiedOnly;
      view.selectedTransactions = [];
      refreshExpensesDetailCard();
      return;
    }
    if (action === "open-monthly-ceiling") return openMonthlyCeilingModal(recordId || view.planMonth);
    if (action === "clear-monthly-ceiling") {
      const targetPeriod = recordId || view.planMonth;
      if (monthlyCeilingOverrides.byPeriod) delete monthlyCeilingOverrides.byPeriod[targetPeriod];
      if (monthlyCeilingOverrides.defaultLimit != null) monthlyCeilingOverrides.defaultLimit = null;
      saveMonthlyCeilingOverrides();
      showToast("Voltou a usar a soma das categorias.");
      render();
      return;
    }
    if (action === "toggle-browser-notifications") {
      const status = browserNotificationStatus();
      if (status === "unsupported") return showToast("Este navegador não suporta notificações.", true);
      if (status === "denied") return showToast("Permissão bloqueada no navegador. Libere nas configurações do site.", true);
      if (status === "granted") {
        budgetAlertSettings.browserNotifications = !budgetAlertSettings.browserNotifications;
        saveBudgetAlertSettings();
        showToast(budgetAlertSettings.browserNotifications ? "Notificações do navegador ativadas." : "Notificações do navegador desativadas.");
        render();
        return;
      }
      Notification.requestPermission().then((result) => {
        budgetAlertSettings.browserNotifications = result === "granted";
        saveBudgetAlertSettings();
        showToast(result === "granted" ? "Notificações do navegador ativadas." : "Permissão não concedida.", result === "granted" ? false : "warning");
        if (!disposed) render();
      }).catch(() => {});
      return;
    }
    if (action === "delete-category-rule") {
      if (typeof cloudBridge.removeCategoryRule !== "function") return;
      categoryRules = cloudBridge.removeCategoryRule(categoryRules, recordId);
      saveCategoryRules();
      showToast("Regra removida.");
      render();
      return;
    }
    if (action === "apply-category-rules-now") {
      if (typeof cloudBridge.applyRulesToTransactions !== "function") return;
      const result = cloudBridge.applyRulesToTransactions(data.transactions, categoryRules, expenseCategoryIdSet());
      if (!result.updatedCount) return showToast("Nenhuma despesa sem categoria combinou com suas regras.");
      const byId = new Map(result.matches.map((m) => [m.id, m]));
      for (const item of data.transactions) {
        const match = byId.get(item.id);
        if (!match) continue;
        if (item.baseline && item.originalCategory == null) item.originalCategory = item.category || "uncategorized";
        item.category = match.categoryId;
        if (match.natureza && !item.natureza) item.natureza = match.natureza;
      }
      persist(`${result.updatedCount} despesa(s) classificada(s) pelas regras`, { action: "Classificados", entity: "Regras automáticas", name: `${result.updatedCount} despesa(s)`, detail: "Aplicação em lote" });
      return;
    }
    if (action === "mark-invoice-paid" || action === "reopen-invoice") {
      const markPaid = action === "mark-invoice-paid";
      const ref = String(recordId || "");
      const targetPeriod = optionValue || view.invoiceHistoryMonth;
      if (ref.startsWith("payment:")) {
        const paymentId = ref.slice("payment:".length);
        const payment = data.payments.find((entry) => entry.id === paymentId);
        if (!payment) return;
        payment.paid = markPaid;
        payment.paidAt = markPaid ? localToday() : "";
        persist(markPaid ? "Fatura marcada como paga." : "Fatura reaberta.", { action: markPaid ? "Pago" : "Reaberto", entity: "Fatura", name: payment.name, detail: `${money(effectivePayment(payment))} · ${monthText(targetPeriod, true)}` });
        return;
      }
      if (ref.startsWith("key:")) {
        const key = ref.slice("key:".length);
        if (markPaid) paidHistoricalInvoices[key] = true;
        else delete paidHistoricalInvoices[key];
        savePaidHistoricalInvoices();
        showToast(markPaid ? "Fatura marcada como paga." : "Fatura reaberta.");
        render();
        return;
      }
      return;
    }
    if (action === "add-payment") return openPaymentModal();
    if (action === "add-recurring") return openRecurringModal();
    if (action === "add-receivable") return openReceivableModal();
    if (action === "add-installment") return openInstallmentModal();
    if (action === "add-category") return openCategoryModal();
    if (action === "edit-category") return openCategoryModal(data.categories.find((item) => item.id === recordId));
    if (action === "delete-category") return openDeleteCategoryConfirm(recordId);
    if (action === "confirm-delete-category") return deleteCategoryConfirmed(recordId);
    if (action === "dismiss-budget-alert") {
      const targetPeriod = recordId || view.planMonth;
      const sig = optionValue || "";
      if (targetPeriod && sig) {
        budgetAlertState.dismissed[targetPeriod] = sig;
        saveBudgetAlertState();
        render();
      }
      return;
    }
    if (action === "go-planning-budgets") {
      const targetPeriod = recordId || view.month;
      if (targetPeriod) view.planMonth = targetPeriod;
      view.page = "planning";
      render();
      return;
    }
    if (action === "add-budget") return openBudgetModal();
    if (action === "add-goal") return openGoalModal();
    if (action === "add-monthly-savings-goal") return openGoalModal(monthlySavingsGoal(), "monthly_savings");
    if (action === "add-emergency-goal") return openGoalModal(emergencyGoal(), "emergency");
    if (action === "mini-invoice") return openMiniInvoice(recordId);
    if (action === "investment-movement") return openMovement(recordId);
    if (action === "add-investment") return openInvestmentModal();
    if (action === "add-investment-type-goal") return openInvestmentTypeGoalModal(recordId || "");
    if (action === "edit-investment-type-goal") return openInvestmentTypeGoalModal(recordId || "");
    if (action === "delete-investment-type-goal") {
      const norm = cloudBridge.normalizeInvestmentTypeKey || ((v) => String(v || "").trim().toLowerCase());
      const goal = investmentTypeGoals.find((g) => norm(g.type) === norm(recordId));
      if (!goal || !window.confirm(`Remover a meta de “${goal.type}”?`)) return;
      investmentTypeGoals = typeof cloudBridge.removeInvestmentTypeGoal === "function"
        ? cloudBridge.removeInvestmentTypeGoal(investmentTypeGoals, goal.type)
        : investmentTypeGoals.filter((g) => norm(g.type) !== norm(goal.type));
      saveInvestmentTypeGoals();
      showToast(`Meta de ${goal.type} removida.`);
      render();
      return;
    }
    if (action === "add-bank") return openBankModal();
    if (action === "add-bank-account") return openBankAccountModal();
    if (action === "add-card") return openCardModal();
    if (action === "edit-balances") return openBalancesModal();
    if (action === "edit-credit") return openCreditModal();
    if (action === "edit-overdraft") return openOverdraftModal();
    if (action === "set-theme") {
      if (!["light", "dark", "system"].includes(optionValue)) return;
      data.theme = optionValue;
      if (!hasFinancialData()) onboardingValues.theme = optionValue;
      applyTheme();
      if (!hasFinancialData()) updateThemeButtons($("[data-onboarding-content]", $("#modal-root")), optionValue);
      persist(hasFinancialData() ? `Tema ${optionValue === "system" ? "do sistema" : optionValue === "dark" ? "escuro" : "claro"} ativado` : "");
      return;
    }
    if (action === "set-interface-size") {
      if (!["standard", "enlarged", "large"].includes(optionValue)) return;
      data.interfaceSize = optionValue;
      persist("Tamanho da interface atualizado");
      return;
    }
    if (action === "set-primary-account") {
      const primary = data.bankAccounts.find((account) => account.id === recordId);
      if (!primary) return;
      data.primaryBankAccountId = recordId;
      data.bankAccounts = data.bankAccounts.map((account) => ({ ...account, isPrimary: account.id === recordId }));
      persist("Conta principal atualizada", { action: "Definida como principal", entity: "Conta bancária", name: `${bankName(primary.bankId)} · ${primary.name}`, detail: money(primary.amount) }); return;
    }
    if (action === "move-card-up" || action === "move-card-down") {
      const index = data.creditLimits.findIndex((card) => card.id === recordId);
      const target = index + (action === "move-card-up" ? -1 : 1);
      if (index < 0 || target < 0 || target >= data.creditLimits.length) return;
      [data.creditLimits[index], data.creditLimits[target]] = [data.creditLimits[target], data.creditLimits[index]];
      const card = data.creditLimits[target];
      persist("Ordem dos cartões atualizada", { action: "Reordenado", entity: "Cartão", name: card.cardName || bankName(card.bankId), detail: `Posição ${target + 1}${target === 0 ? " · Cartão Principal" : ""}` });
      return;
    }
    if (action === "toggle-card-table") { view.showCardTable = !view.showCardTable; render(); return; }
    if (action === "contribute-goal") {
      const goal = data.goals.find((item) => item.id === recordId);
      if (goal) openContributionModal(goal);
      return;
    }

    if (action === "request-login") { cloudBridge.onRequestLogin?.(); return; }
    if (action === "install-pwa") {
      const pwaState = cloudBridge.getPWAInstallState?.();
      if (pwaState?.isInstallable) {
        void cloudBridge.triggerPWAInstall?.().then((accepted) => {
          if (accepted) showToast("Aplicativo instalado com sucesso.");
          if (view.page === "settings") render();
        });
        return;
      }
      if (pwaState?.isIOS) {
        $("#modal-root").innerHTML = `<div class="modal-backdrop" data-modal-backdrop><section class="modal" role="dialog" aria-modal="true" aria-labelledby="ios-install-title"><div class="modal-head"><div><h2 id="ios-install-title">Instalar no iPhone / iPad</h2><p>Adicionar à Tela de Início</p></div><button class="modal-close" data-action="close-modal" aria-label="Fechar">${icon("close")}</button></div><div class="modal-form"><p>No Safari, toque no ícone <strong>Compartilhar</strong> na barra inferior e escolha <strong>Adicionar à Tela de Início</strong> para abrir o Finanças em tela cheia.</p><div class="modal-actions"><button type="button" class="button button-primary" data-action="close-modal">Entendi</button></div></div></section></div>`;
      }
      return;
    }
    if (action === "export-backup") return exportBackup();
    if (action === "backup-drive") { void runDriveBackup({ interactive: true, isAuto: false }); return; }
    if (action === "prune-drive-backups") return openDrivePruneConfirmModal();
    if (action === "confirm-prune-drive-backups") { void confirmPruneDriveBackups(); return; }
    if (action === "go-backup-settings") {
      changePage("settings");
      setTimeout(() => {
        $("#backup-settings-section")?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 60);
      return;
    }
    if (action === "import-backup") return $("#backup-file").click();
    if (action === "start-delete-confirmation") return openDeleteWordModal();
    if (action === "continue-delete-confirmation") {
      if ($("#danger-delete-word")?.value !== "APAGAR") return showToast("Digite APAGAR exatamente para continuar.", true);
      return openDeleteConfirmationModal();
    }
    if (action === "confirm-delete-all") {
      const button = $("[data-action='confirm-delete-all']", $("#modal-root"));
      if (button) button.disabled = true;
      resetFinancialData().finally(() => { if (button?.isConnected) button.disabled = false; });
      return;
    }
    if (action === "close-modal") return closeModal();
    if (action === "mascot-next") { view.mascotMessage += 1; render(); return; }
    if (action === "clear-selection") { view.selectedTransactions = []; view.bulkCategory = ""; render(); return; }
    if (action === "goto-prev-expense-month") {
      view.expenseGlobalSearch = false;
      view.expenseMonth = addMonths(view.expenseMonth, -1);
      view.selectedTransactions = [];
      render(); return;
    }
    if (action === "toggle-global-search") {
      view.expenseGlobalSearch = !view.expenseGlobalSearch;
      if (view.expenseGlobalSearch) {
        view.expenseDateFrom = "";
        view.expenseDateTo = "";
        view.expenseDateFromDraft = "";
        view.expenseDateToDraft = "";
        view.expenseDateError = "";
      }
      view.selectedTransactions = [];
      render(); return;
    }
    if (action === "apply-expense-date-range") {
      applyExpenseDateRange();
      return;
    }
    if (action === "clear-expense-date-range") {
      view.expenseDateFrom = "";
      view.expenseDateTo = "";
      view.expenseDateFromDraft = "";
      view.expenseDateToDraft = "";
      view.expenseDateError = "";
      view.selectedTransactions = [];
      refreshExpensesDetailCard();
      return;
    }
    if (action === "clear-expense-filters") {
      view.expenseGlobalSearch = false;
      view.expenseDateFrom = "";
      view.expenseDateTo = "";
      view.expenseDateFromDraft = "";
      view.expenseDateToDraft = "";
      view.expenseDateError = "";
      view.expenseSearch = "";
      view.expenseGroup = "todos";
      view.expenseCategory = "todas";
      view.expenseBank = "todos";
      view.expenseUnclassifiedOnly = false;
      view.expenseMinAmount = "";
      view.expenseMaxAmount = "";
      view.selectedTransactions = [];
      render(); return;
    }
    if (action === "open-bulk-delete") return openBulkDeleteModal();
    if (action === "confirm-bulk-delete") return confirmBulkDelete();
    if (action === "select-uncategorized") {
      view.expenseGlobalSearch = false;
      view.expenseCategory = "uncategorized";
      view.expenseBank = "todos";
      view.expenseUnclassifiedOnly = false;
      view.expenseMinAmount = "";
      view.expenseMaxAmount = "";
      view.openTables = { ...(view.openTables || {}), transactions: true };
      view.selectedTransactions = transactionsIn(view.expenseMonth).filter((item) => item.type === "expense" && (item.category || "uncategorized") === "uncategorized").map((item) => item.id);
      render(); return;
    }
    if (action === "apply-category") {
      const categoryId = $("#bulk-category")?.value || "";
      const naturezaVal = $("#bulk-natureza")?.value || "";
      const personal100 = Boolean($("#bulk-personal-100")?.checked);
      const saveRuleEl = $("#bulk-save-rule");
      const visibleIds = expenseFilterState(view.expenseMonth).filtered
        .filter((item) => view.selectedTransactions.includes(item.id))
        .map((item) => item.id);
      const validCat = categoryId && expenseCategories().some((cat) => cat.id === categoryId);
      const validNat = naturezaVal === "Essencial" || naturezaVal === "Estilo de vida";
      if ((!validCat && !validNat && !personal100) || !visibleIds.length) {
        return showToast("Escolha uma categoria, natureza ou marque 100% minha parte.", true);
      }
      let updated = 0;
      for (const item of data.transactions) {
        if (!visibleIds.includes(item.id) || item.type !== "expense") continue;
        if (validCat) {
          if (item.baseline && item.originalCategory == null) item.originalCategory = item.category || "uncategorized";
          item.category = categoryId;
        }
        if (validNat) item.natureza = naturezaVal;
        if (personal100) {
          item.allocation = "me";
          item.personalAmount = Number(item.amount || 0);
        }
        updated += 1;
      }
      let ruleAdded = false;
      if (saveRuleEl?.checked && validCat && categoryId !== "uncategorized" && typeof cloudBridge.upsertCategoryRule === "function") {
        const kw = saveRuleEl.dataset.keyword || "";
        if (kw.length >= 2) {
          categoryRules = cloudBridge.upsertCategoryRule(categoryRules, { keyword: kw, categoryId, natureza: validNat ? naturezaVal : "" });
          saveCategoryRules();
          ruleAdded = true;
        }
      }
      view.selectedTransactions = [];
      view.bulkCategory = "";
      view.bulkNatureza = "";
      view.bulkPersonal100 = false;
      if (!updated) return showToast("Selecione ao menos uma despesa.", true);
      const detailParts = [];
      if (validCat) detailParts.push(`Categoria: ${categoryById(categoryId).name}`);
      if (validNat) detailParts.push(`Natureza: ${naturezaVal}`);
      if (personal100) detailParts.push("Minha parte 100%");
      if (ruleAdded) detailParts.push("Regra criada");
      persist(`${updated} despesa(s) atualizada(s)${ruleAdded ? " · regra salva" : ""}`, { action: "Classificados", entity: "Lançamentos", name: `${updated} despesa(s)`, detail: detailParts.join(" · ") }); return;
    }

    if (action === "edit-investment") return openInvestmentModal(data.investmentAccounts.find((item) => item.id === recordId));
    if (action === "delete-investment") {
      const item = data.investmentAccounts.find((asset) => asset.id === recordId);
      if (!item || !window.confirm(`Remover “${item.name}” da carteira acompanhada?`)) return;
      data.investmentAccounts = data.investmentAccounts.filter((asset) => asset.id !== recordId); persist("Ativo removido", { action: "Excluído", entity: "Investimento", name: item.name, detail: money(item.currentValue) }); return;
    }
    if (action === "edit-bank") return openBankModal(data.banks.find((item) => item.id === recordId));
    if (action === "delete-bank") {
      const bank = bankById(recordId);
      if (!bank) return;
      const inUse = data.bankAccounts.some((item) => item.bankId === recordId)
        || data.creditLimits.some((item) => item.bankId === recordId)
        || data.investmentAccounts.some((item) => item.institutionId === recordId)
        || data.transactions.some((item) => item.bankId === recordId)
        || data.payments.some((item) => item.bankId === recordId)
        || data.installments.some((item) => item.bankId === recordId)
        || data.recurringExpenses.some((item) => item.bankId === recordId);
      if (inUse) return showToast("Este banco está vinculado a contas, cartões ou registros. Atualize os vínculos antes de removê-lo.", true);
      if (!window.confirm(`Excluir o banco ${bank.name}?`)) return;
      data.banks = data.banks.filter((item) => item.id !== recordId); persist("Banco removido", { action: "Excluído", entity: "Banco ou instituição", name: bank.name, detail: "Cadastro removido" }); return;
    }
    if (action === "edit-bank-account") return openBankAccountModal(data.bankAccounts.find((item) => item.id === recordId));
    if (action === "delete-bank-account") {
      const account = data.bankAccounts.find((item) => item.id === recordId);
      if (!account || !window.confirm(`Excluir ${account.name} de ${bankName(account.bankId)}?`)) return;
      const inUse = data.transactions.some((item) => item.bankAccountId === recordId) || data.payments.some((item) => item.bankAccountId === recordId) || data.recurringExpenses.some((item) => item.bankAccountId === recordId);
      if (inUse) return showToast("Há lançamentos ou pagamentos vinculados a esta conta. Atualize os vínculos antes de removê-la.", true);
      data.bankAccounts = data.bankAccounts.filter((item) => item.id !== recordId);
      if (data.primaryBankAccountId === recordId) data.primaryBankAccountId = data.bankAccounts[0]?.id || "";
      data.bankAccounts = data.bankAccounts.map((item) => ({ ...item, isPrimary: item.id === data.primaryBankAccountId }));
      persist("Conta bancária removida", { action: "Excluída", entity: "Conta bancária", name: `${bankName(account.bankId)} · ${account.name}`, detail: `Saldo ${money(account.amount)}` }); return;
    }
    if (action === "edit-card") return openCardModal(data.creditLimits.find((item) => item.id === recordId));
    if (action === "delete-card") {
      const card = data.creditLimits.find((item) => item.id === recordId);
      if (!card || !window.confirm(`Excluir ${card.cardName} de ${bankName(card.bankId, card.name)}?`)) return;
      const inUse = data.transactions.some((item) => item.cardId === recordId) || data.payments.some((item) => item.cardId === recordId) || data.installments.some((item) => item.cardId === recordId) || data.recurringExpenses.some((item) => item.cardId === recordId);
      if (inUse) return showToast("Há registros vinculados a este cartão. Atualize os vínculos antes de removê-lo.", true);
      data.creditLimits = data.creditLimits.filter((item) => item.id !== recordId); persist("Cartão removido", { action: "Excluído", entity: "Cartão", name: `${bankName(card.bankId, card.name)} · ${card.cardName}`, detail: `Limite ${money(card.total)} · usado ${money(card.used)}` }); return;
    }
    if (action === "generate-ai-budget") return requestAiBudgetRecommendations(view.planMonth);
    if (action === "apply-all-ai-budgets") return applyAllAiBudgetSuggestions(view.planMonth);
    if (action === "edit-budget") return openBudgetModal(data.monthlyBudgets.find((item) => item.id === recordId));
    if (action === "delete-budget") {
      const item = data.monthlyBudgets.find((budget) => budget.id === recordId);
      if (!item) return;
      data.monthlyBudgets = data.monthlyBudgets.filter((budget) => budget.id !== recordId);
      consumeBudgetAlertEscalation(item.period);
      persist("Limite removido", { action: "Excluído", entity: "Limite mensal", name: `${categoryById(item.categoryId).name} · ${monthText(item.period, true)}`, detail: money(item.limit) }); return;
    }
    if (action === "edit-goal") return openGoalModal(data.goals.find((item) => item.id === recordId));
    if (action === "delete-goal") {
      const item = data.goals.find((goal) => goal.id === recordId);
      if (!item || !window.confirm(`Excluir a meta “${item.name}”?`)) return;
      data.goals = data.goals.filter((goal) => goal.id !== recordId); persist("Meta removida", { action: "Excluída", entity: "Meta", name: item.name, detail: `Objetivo ${money(item.target)} · atual ${money(item.current)}` }); return;
    }

    if (action === "edit-share") {
      const item = data.transactions.find(entry => entry.id === recordId && entry.baseline && entry.type === "expense");
      if (!item) return;
      const current = isEstimatedShare(item) ? "" : analyticsExpenseAmount(item).toFixed(2).replace(".", ",");
      const input = field("Minha parte (R$)", "share", current, { required: true, full: true, numeric: "decimal",
        hint: "Use zero para gastos de terceiros. O ajuste vale para a análise, sem alterar a fatura, os reembolsos ou o resumo importado." });
      return modalFrame("Minha parte", item.description + " · " + money(item.amount), input + natureSelect(item.natureza), "share", item.id);
    }
    if (action === "edit-transaction") return openTransactionModal(data.transactions.find((item) => item.id === recordId));
    if (action === "delete-transaction") {
      const item = data.transactions.find((transaction) => transaction.id === recordId);
      if (!item || !window.confirm(`Excluir o lançamento “${item.description}”?`)) return;
      if (item.recurringId) {
        const recurring = data.recurringExpenses.find((entry) => entry.id === item.recurringId);
        if (recurring) recurring.skippedPeriods = [...new Set([...(recurring.skippedPeriods || []), item.recurringPeriod])];
      }
      if (item.cardUsageAppliedAmount != null) unlinkCardPurchaseFromInvoice(item);
      data.transactions = data.transactions.filter((transaction) => transaction.id !== recordId);
      if (item.cardUsageAppliedAmount != null) syncCardUsage(item.cardUsageAppliedCardId);
      const linkedIds = transactionReceivableIds(item);
      if (linkedIds.length) data.receivables = data.receivables.filter((receipt) => !linkedIds.includes(receipt.id) || receipt.paid);
      if (item.type === "expense") consumeBudgetAlertEscalation(periodOf(item.date));
      persist("Lançamento excluído", { action: "Excluído", entity: item.type === "income" ? "Receita" : "Lançamento", name: item.description, detail: `${money(item.amount)} · ${item.account || "Sem conta"}${item.invoiceDueDate ? ` · fatura ${dateText(item.invoiceDueDate)}` : ""}` }); return;
    }
    if (action === "edit-payment") {
      const item = data.payments.find((payment) => payment.id === recordId);
      if (item?.autoCardInvoice) return showToast("Esta fatura acompanha as compras do cartão; edite os lançamentos ou as datas do cartão.", true);
      return openPaymentModal(item);
    }
    if (action === "edit-recurring") return openRecurringModal(data.recurringExpenses.find((item) => item.id === recordId));
    if (action === "toggle-recurring") {
      const item = data.recurringExpenses.find((entry) => entry.id === recordId);
      if (!item) return;
      item.active = item.active === false;
      const generated = item.active ? generateDueRecurringExpenses() : 0;
      persist(generated ? `Recorrência ativada · ${generated} cobrança(s) lançada(s)` : item.active ? "Recorrência ativada" : "Recorrência pausada", { action: item.active ? "Ativada" : "Pausada", entity: "Recorrência", name: item.name, detail: generated ? `${generated} cobrança(s) efetivada(s) no período ${periodOf(localToday())}` : "" });
      return;
    }
    if (action === "delete-recurring") {
      const item = data.recurringExpenses.find((entry) => entry.id === recordId);
      if (!item || !window.confirm(`Excluir a recorrência “${item.name}”?`)) return;
      data.recurringExpenses = data.recurringExpenses.filter((entry) => entry.id !== recordId);
      persist("Recorrência excluída", { action: "Excluída", entity: "Recorrência", name: item.name });
      return;
    }
    if (action === "delete-payment") {
      const item = data.payments.find((payment) => payment.id === recordId);
      if (item?.autoCardInvoice && item.autoCardTransactions?.length) return showToast("Esta fatura está ligada às compras registradas. Exclua ou edite as compras vinculadas para removê-la.", true);
      if (!item || !window.confirm(`Excluir “${item.name}” da lista de pagamentos?`)) return;
      data.payments = data.payments.filter((payment) => payment.id !== recordId); persist("Pagamento removido", { action: "Excluído", entity: "Pagamento", name: item.name, detail: `${money(item.amount)} · vencimento ${dateText(item.dueDate)}` }); return;
    }
    if (action === "go-calendar") {
      view.calendarMonth = periodOf(localToday());
      view.calendarSelectedDay = localToday();
      changePage("commitments", "calendar");
      return;
    }
    if (action === "open-pay-payment") {
      const dialog = $("#mini-invoice");
      if (dialog?.open) dialog.close();
      const item = data.payments.find((payment) => payment.id === recordId);
      if (item && !item.paid) openPayPaymentModal(item);
      return;
    }
    if (action === "reopen-payment") {
      const item = data.payments.find((payment) => payment.id === recordId);
      if (item && item.paid) openReopenPaymentModal(item);
      return;
    }
    if (action === "confirm-reopen-refund") return confirmReopenPayment(recordId, true);
    if (action === "confirm-reopen-no-refund") return confirmReopenPayment(recordId, false);
    if (action === "toggle-payment") {
      const item = data.payments.find((payment) => payment.id === recordId);
      if (!item) return;
      if (!item.paid) return openPayPaymentModal(item);
      return openReopenPaymentModal(item);
    }
    if (action === "edit-receivable") return openReceivableModal(data.receivables.find((item) => item.id === recordId));
    if (action === "delete-receivable") {
      const item = data.receivables.find((receipt) => receipt.id === recordId);
      if (!item || !window.confirm(`Excluir o valor de ${money(item.amount)} de ${item.person}?`)) return;
      data.receivables = data.receivables.filter((receipt) => receipt.id !== recordId); persist("Valor removido", { action: "Excluído", entity: "Valor a receber", name: item.description, detail: `${money(item.amount)} · ${item.person}` }); return;
    }
    if (action === "toggle-receivable") {
      const item = data.receivables.find((receipt) => receipt.id === recordId);
      if (item) item.paid = !item.paid;
      if (!item) return;
      persist(item.paid ? "Reembolso marcado como recebido" : "Reembolso reaberto", { action: item.paid ? "Marcado como recebido" : "Reaberto", entity: "Valor a receber", name: item.description, detail: `${money(item.amount)} · ${item.person}` }); return;
    }
    if (action === "edit-installment") return openInstallmentModal(data.installments.find((item) => item.id === recordId));
    if (action === "delete-installment") {
      const item = data.installments.find((plan) => plan.id === recordId);
      if (!item || !window.confirm(`Excluir o parcelamento “${item.name}”?`)) return;
      data.installments = data.installments.filter((plan) => plan.id !== recordId); persist("Parcelamento removido", { action: "Excluído", entity: "Parcelamento", name: item.name, detail: `${item.remainingCount} parcelas · saldo ${money(item.remainingAmount)}` }); return;
    }
    if (action === "pay-installment") {
      const item = data.installments.find((plan) => plan.id === recordId);
      if (!item || !item.remainingCount) return;
      item.remainingCount -= 1;
      item.remainingAmount = fromCents(Math.max(0, toCents(item.remainingAmount) - toCents(item.monthlyAmount)));
      if (item.remainingCount > 0) item.firstDueMonth = addMonths(item.firstDueMonth, 1);
      else item.remainingAmount = 0;
      persist(`Parcela de ${item.name} registrada como paga`, { action: "Parcela paga", entity: "Parcelamento", name: item.name, detail: `${item.remainingCount} restantes · saldo ${money(item.remainingAmount)}` }); return;
    }
  }

  const onDocClick = (event) => {
    const sidebar = $("#sidebar");
    if (sidebar?.classList.contains("open")) {
      const clickedToggle = event.target.closest?.("#menu-toggle");
      if (!sidebar.contains(event.target) && !clickedToggle) {
        setSidebarOpen(false);
        if (event.target.id === "sidebar-backdrop") return;
      }
    }
    if (!appReady) return;
    const savingsPeriodBtn = event.target.closest("[data-savings-period]");
    if (savingsPeriodBtn) {
      const nextPeriod = savingsPeriodBtn.dataset.savingsPeriod || "";
      if (nextPeriod && nextPeriod !== view.planMonth) {
        pendingMonthDirection = nextPeriod < view.planMonth ? "prev" : "next";
        view.planMonth = nextPeriod;
        render();
      }
      return;
    }
    const periodStep = event.target.closest("[data-period-step]");
    if (periodStep) {
      const target = periodStep.dataset.periodTarget;
      const step = Number(periodStep.dataset.periodStep);
      const periods = target === "overview" || target === "expense" || target === "plan"
        ? periodsAvailable()
        : target === "calendar"
          ? calendarPeriodsAvailable()
          : invoiceHistoryPeriods();
      const property = target === "overview"
        ? "month"
        : target === "expense"
          ? "expenseMonth"
          : target === "plan"
            ? "planMonth"
            : target === "calendar"
              ? "calendarMonth"
              : "invoiceHistoryMonth";
      const index = periods.indexOf(view[property]);
      const next = Math.max(0, Math.min(periods.length - 1, index + step));
      if (periods[next] && periods[next] !== view[property]) {
        pendingMonthDirection = step < 0 ? "prev" : "next";
        view[property] = periods[next];
        if (target === "expense") view.selectedTransactions = [];
        render();
      }
      return;
    }
    const datePresetBtn = event.target.closest("[data-expense-date-preset]");
    if (datePresetBtn) {
      const from = datePresetBtn.dataset.dateFrom || "";
      const to = datePresetBtn.dataset.dateTo || "";
      if (view.expenseDateFrom === from && view.expenseDateTo === to) {
        view.expenseDateFrom = "";
        view.expenseDateTo = "";
        view.expenseDateFromDraft = "";
        view.expenseDateToDraft = "";
      } else {
        view.expenseGlobalSearch = false;
        view.expenseDateFrom = from;
        view.expenseDateTo = to;
        view.expenseDateFromDraft = from;
        view.expenseDateToDraft = to;
      }
      view.expenseDateError = "";
      view.selectedTransactions = [];
      refreshExpensesDetailCard();
      return;
    }
    const aiApplyBtn = event.target.closest("[data-action='apply-ai-budget']");
    if (aiApplyBtn) {
      applyAiBudgetSuggestion(view.planMonth, aiApplyBtn.dataset.categoryId || "", aiApplyBtn.dataset.limit || "0");
      return;
    }
    const calendarDay = event.target.closest("[data-calendar-day]");
    if (calendarDay) {
      view.calendarSelectedDay = calendarDay.dataset.calendarDay || "";
      render();
      return;
    }
    const nav = event.target.closest("[data-page]");
    if (nav) {
      event.preventDefault();
      changePage(nav.dataset.page, nav.dataset.tab);
      return;
    }
    const tab = event.target.closest("[data-tab]");
    if (tab) {
      view.commitmentTab = tab.dataset.tab;
      render();
      return;
    }
    const receivableFilter = event.target.closest("[data-receivable-filter]");
    if (receivableFilter) {
      view.receivableFilter = receivableFilter.dataset.receivableFilter;
      render();
      return;
    }
    const settingsCategoryTab = event.target.closest("[data-settings-category-tab]");
    if (settingsCategoryTab) {
      const nextTab = settingsCategoryTab.dataset.settingsCategoryTab === "income" ? "income" : "expense";
      if (view.settingsCategoryTab === nextTab) return;
      view.settingsCategoryTab = nextTab;
      const section = $("#categories-settings-section");
      if (section) {
        const wasDetailsOpen = Boolean($(".category-defaults-details", section)?.open);
        const wrapper = document.createElement("div");
        wrapper.innerHTML = renderCategorySettingsSection();
        const nextSection = wrapper.firstElementChild;
        if (nextSection) {
          clearTimeout(pageEnterTimer);
          pageEnterTimer = 0;
          $("#main-content")?.classList.remove("is-page-entering", "is-subtab-switching", "is-dir-prev", "is-dir-next");
          const nextDetails = $(".category-defaults-details", nextSection);
          if (nextDetails && wasDetailsOpen) nextDetails.open = true;
          section.replaceWith(nextSection);
          $(`[data-settings-category-tab="${nextTab}"]`, nextSection)?.focus({ preventScroll: true });
          return;
        }
      }
      render();
      return;
    }
    const chartModeBtn = event.target.closest("[data-investment-chart-mode]");
    if (chartModeBtn) {
      view.investmentChartMode = chartModeBtn.dataset.investmentChartMode === "category" ? "category" : "institution";
      view.investmentActiveSlice = "";
      render();
      return;
    }
    const donutSliceBtn = event.target.closest("[data-donut-slice]");
    if (donutSliceBtn) {
      const chart = donutSliceBtn.closest("[data-donut-chart]");
      const kind = chart?.dataset.donutChart || "investment";
      const key = donutSliceBtn.dataset.donutSlice || "";
      if (kind === "category") {
        view.categoryActiveSlice = view.categoryActiveSlice === key ? "" : key;
      } else {
        view.investmentActiveSlice = view.investmentActiveSlice === key ? "" : key;
      }
      render();
      return;
    }
    const trendHit = event.target.closest("[data-trend-idx]");
    if (trendHit) {
      const wrap = trendHit.closest(".chart-card");
      const readout = wrap ? $("[data-trend-readout]", wrap) : null;
      if (readout && trendHit.dataset.trendReadoutHtml) readout.innerHTML = trendHit.dataset.trendReadoutHtml;
      if (wrap) $$(".trend-hit", wrap).forEach((el) => el.classList.toggle("is-selected", el === trendHit));
      return;
    }
    const goalHit = event.target.closest("[data-goal-hit]");
    if (goalHit) {
      const card = goalHit.closest(".goal-card");
      const readout = card ? $("[data-goal-readout]", card) : null;
      if (readout && goalHit.dataset.goalReadoutHtml) readout.innerHTML = goalHit.dataset.goalReadoutHtml;
      if (card) $$(".goal-hit", card).forEach((el) => el.classList.toggle("is-selected", el === goalHit));
      return;
    }
    const dailyHit = event.target.closest("[data-daily-cf-hit]");
    if (dailyHit) {
      const card = dailyHit.closest("[data-daily-cf-card]");
      const readout = card ? $("[data-daily-cf-readout]", card) : null;
      if (readout && dailyHit.dataset.dailyCfReadoutHtml) readout.innerHTML = dailyHit.dataset.dailyCfReadoutHtml;
      if (card) $$(".dcf-col", card).forEach((el) => el.classList.toggle("is-selected", el === dailyHit));
      return;
    }
    const ovDailyHit = event.target.closest("[data-ov-daily-hit]");
    if (ovDailyHit) {
      const card = ovDailyHit.closest("[data-ov-daily-card]");
      const readout = card ? $("[data-ov-daily-readout]", card) : null;
      if (readout && ovDailyHit.dataset.ovDailyReadoutHtml) readout.innerHTML = ovDailyHit.dataset.ovDailyReadoutHtml;
      if (card) $$(".ov-daily-col", card).forEach((el) => {
        const active = el === ovDailyHit;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
      return;
    }
    const divergingHit = event.target.closest("[data-diverging-hit]");
    if (divergingHit) {
      const card = divergingHit.closest("[data-diverging-card]");
      const readout = card ? $("[data-diverging-readout]", card) : null;
      if (readout && divergingHit.dataset.divergingReadoutHtml) readout.innerHTML = divergingHit.dataset.divergingReadoutHtml;
      if (card) $$(".diverging-col", card).forEach((el) => {
        const active = el === divergingHit;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
      return;
    }
    const invGrowthHit = event.target.closest("[data-inv-growth-hit]");
    if (invGrowthHit) {
      const card = invGrowthHit.closest("[data-inv-growth-card]");
      const readout = card ? $("[data-inv-growth-readout]", card) : null;
      if (readout && invGrowthHit.dataset.invGrowthReadoutHtml) readout.innerHTML = invGrowthHit.dataset.invGrowthReadoutHtml;
      if (card) $$(".inv-growth-hit", card).forEach((el) => {
        const active = el === invGrowthHit;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
      return;
    }
    const invEvoHit = event.target.closest("[data-inv-evo-hit]");
    if (invEvoHit) {
      const card = invEvoHit.closest("[data-inv-evo-card]");
      const readout = card ? $("[data-inv-evo-readout]", card) : null;
      if (readout && invEvoHit.dataset.invEvoReadoutHtml) readout.innerHTML = invEvoHit.dataset.invEvoReadoutHtml;
      if (card) $$(".inv-evo-hit", card).forEach((el) => {
        const active = el === invEvoHit;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
      return;
    }
    const paceHit = event.target.closest("[data-pace-hit]");
    if (paceHit) {
      const card = paceHit.closest("[data-pace-card]");
      const readout = card ? $("[data-pace-readout]", card) : null;
      if (readout && paceHit.dataset.paceReadoutHtml) readout.innerHTML = paceHit.dataset.paceReadoutHtml;
      if (card) $$(".pace-hit", card).forEach((el) => {
        const active = el === paceHit;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
      return;
    }
    const cfHit = event.target.closest("[data-card-forecast-hit]");
    if (cfHit) {
      const card = cfHit.closest("[data-card-forecast-card]");
      const readout = card ? $("[data-card-forecast-readout]", card) : null;
      if (readout && cfHit.dataset.cardForecastReadoutHtml) readout.innerHTML = cfHit.dataset.cardForecastReadoutHtml;
      if (card) $$(".cf-bar-col", card).forEach((el) => {
        const active = el === cfHit;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
      return;
    }
    const tableToggle = event.target.closest("[data-table-toggle]");
    if (tableToggle) {
      const key = tableToggle.dataset.tableToggle;
      if (key) {
        const nextOpen = !(view.openTables && view.openTables[key]);
        view.openTables = { ...(view.openTables || {}), [key]: nextOpen };
        const card = tableToggle.closest("[data-table-card]");
        if (card) {
          card.classList.toggle("is-open", nextOpen);
          const summaryBtn = $(".mobile-table-summary", card);
          if (summaryBtn) summaryBtn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
          if (nextOpen) card.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      }
      return;
    }
    const action = event.target.closest("[data-action]");
    if (action) {
      runAction(action.dataset.action, action.dataset.id || action.dataset.choiceName || action.dataset.index, action.dataset.choiceValue || action.dataset.themeChoice || action.dataset.size || "");
      return;
    }
  };

  document.addEventListener("click", onDocClick, { signal });
  const onDocPointerOver = (event) => {
    const trendHit = event.target.closest?.("[data-trend-idx]");
    if (trendHit) {
      const wrap = trendHit.closest(".chart-card");
      const readout = wrap ? $("[data-trend-readout]", wrap) : null;
      if (readout && trendHit.dataset.trendReadoutHtml) readout.innerHTML = trendHit.dataset.trendReadoutHtml;
      if (wrap) $$(".trend-hit", wrap).forEach((el) => el.classList.toggle("is-selected", el === trendHit));
      return;
    }
    const goalHit = event.target.closest?.("[data-goal-hit]");
    if (goalHit) {
      const card = goalHit.closest(".goal-card");
      const readout = card ? $("[data-goal-readout]", card) : null;
      if (readout && goalHit.dataset.goalReadoutHtml) readout.innerHTML = goalHit.dataset.goalReadoutHtml;
      if (card) $$(".goal-hit", card).forEach((el) => el.classList.toggle("is-selected", el === goalHit));
      return;
    }
    const dailyHit = event.target.closest?.("[data-daily-cf-hit]");
    if (dailyHit) {
      const card = dailyHit.closest("[data-daily-cf-card]");
      const readout = card ? $("[data-daily-cf-readout]", card) : null;
      if (readout && dailyHit.dataset.dailyCfReadoutHtml) readout.innerHTML = dailyHit.dataset.dailyCfReadoutHtml;
      if (card) $$(".dcf-col", card).forEach((el) => el.classList.toggle("is-selected", el === dailyHit));
      return;
    }
    const ovDailyHit = event.target.closest?.("[data-ov-daily-hit]");
    if (ovDailyHit) {
      const card = ovDailyHit.closest("[data-ov-daily-card]");
      const readout = card ? $("[data-ov-daily-readout]", card) : null;
      if (readout && ovDailyHit.dataset.ovDailyReadoutHtml) readout.innerHTML = ovDailyHit.dataset.ovDailyReadoutHtml;
      if (card) $$(".ov-daily-col", card).forEach((el) => {
        const active = el === ovDailyHit;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
      return;
    }
    const divergingHit = event.target.closest?.("[data-diverging-hit]");
    if (divergingHit) {
      const card = divergingHit.closest("[data-diverging-card]");
      const readout = card ? $("[data-diverging-readout]", card) : null;
      if (readout && divergingHit.dataset.divergingReadoutHtml) readout.innerHTML = divergingHit.dataset.divergingReadoutHtml;
      if (card) $$(".diverging-col", card).forEach((el) => {
        const active = el === divergingHit;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
      return;
    }
    const invGrowthHit = event.target.closest?.("[data-inv-growth-hit]");
    if (invGrowthHit) {
      const card = invGrowthHit.closest("[data-inv-growth-card]");
      const readout = card ? $("[data-inv-growth-readout]", card) : null;
      if (readout && invGrowthHit.dataset.invGrowthReadoutHtml) readout.innerHTML = invGrowthHit.dataset.invGrowthReadoutHtml;
      if (card) $$(".inv-growth-hit", card).forEach((el) => {
        const active = el === invGrowthHit;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
      return;
    }
    const invEvoHit = event.target.closest?.("[data-inv-evo-hit]");
    if (invEvoHit) {
      const card = invEvoHit.closest("[data-inv-evo-card]");
      const readout = card ? $("[data-inv-evo-readout]", card) : null;
      if (readout && invEvoHit.dataset.invEvoReadoutHtml) readout.innerHTML = invEvoHit.dataset.invEvoReadoutHtml;
      if (card) $$(".inv-evo-hit", card).forEach((el) => {
        const active = el === invEvoHit;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
      return;
    }
    const paceHit = event.target.closest?.("[data-pace-hit]");
    if (paceHit) {
      const card = paceHit.closest("[data-pace-card]");
      const readout = card ? $("[data-pace-readout]", card) : null;
      if (readout && paceHit.dataset.paceReadoutHtml) readout.innerHTML = paceHit.dataset.paceReadoutHtml;
      if (card) $$(".pace-hit", card).forEach((el) => {
        const active = el === paceHit;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
      return;
    }
    const cfHit = event.target.closest?.("[data-card-forecast-hit]");
    if (cfHit) {
      const card = cfHit.closest("[data-card-forecast-card]");
      const readout = card ? $("[data-card-forecast-readout]", card) : null;
      if (readout && cfHit.dataset.cardForecastReadoutHtml) readout.innerHTML = cfHit.dataset.cardForecastReadoutHtml;
      if (card) $$(".cf-bar-col", card).forEach((el) => {
        const active = el === cfHit;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
      return;
    }
    const slice = event.target.closest?.("[data-donut-slice]");
    if (!slice) return;
    const chart = slice.closest("[data-donut-chart]");
    if (!chart) return;
    const key = slice.dataset.donutSlice || "";
    const labelEl = $("[data-donut-center-label]", chart);
    const valEl = $("[data-donut-center-value]", chart);
    const subEl = $("[data-donut-center-sub]", chart);
    if (labelEl) labelEl.textContent = slice.dataset.donutLabel || "";
    if (valEl) valEl.textContent = slice.dataset.donutValue || "";
    const pctText = slice.dataset.donutPercent || "";
    if (subEl) subEl.textContent = pctText ? `${pctText} do total` : "";
    $$("[data-donut-slice]", chart).forEach((el) => {
      const match = el.dataset.donutSlice === key;
      el.classList.toggle("is-hover", match);
      el.classList.toggle("is-dimmed", !match);
    });
  };
  const onDocPointerOut = (event) => {
    const slice = event.target.closest?.("[data-donut-slice]");
    if (!slice) return;
    const chart = slice.closest("[data-donut-chart]");
    if (!chart) return;
    if (event.relatedTarget && chart.contains(event.relatedTarget) && event.relatedTarget.closest?.("[data-donut-slice]")) return;
    const kind = chart.dataset.donutChart || "investment";
    const activeKey = (kind === "category" ? view.categoryActiveSlice : view.investmentActiveSlice) || "";
    const activeEl = activeKey ? $(`[data-donut-slice="${CSS.escape(activeKey)}"]`, chart) : null;
    const labelEl = $("[data-donut-center-label]", chart);
    const valEl = $("[data-donut-center-value]", chart);
    const subEl = $("[data-donut-center-sub]", chart);
    if (activeEl) {
      if (labelEl) labelEl.textContent = activeEl.dataset.donutLabel || "";
      if (valEl) valEl.textContent = activeEl.dataset.donutValue || "";
      const pctText = activeEl.dataset.donutPercent || "";
      if (subEl) subEl.textContent = pctText ? `${pctText} do total` : "";
    } else {
      if (labelEl) labelEl.textContent = chart.dataset.defaultLabel || "Total";
      if (valEl) valEl.textContent = chart.dataset.defaultValue || money(0);
      if (subEl) subEl.textContent = chart.dataset.defaultSub || "";
    }
    $$("[data-donut-slice]", chart).forEach((el) => {
      el.classList.remove("is-hover");
      el.classList.toggle("is-dimmed", Boolean(activeKey) && el.dataset.donutSlice !== activeKey);
    });
  };
  const onDocFocusIn = (event) => {
    const ovDailyHit = event.target.closest?.("[data-ov-daily-hit]");
    if (ovDailyHit) {
      const card = ovDailyHit.closest("[data-ov-daily-card]");
      const readout = card ? $("[data-ov-daily-readout]", card) : null;
      if (readout && ovDailyHit.dataset.ovDailyReadoutHtml) readout.innerHTML = ovDailyHit.dataset.ovDailyReadoutHtml;
      if (card) $$(".ov-daily-col", card).forEach((el) => {
        const active = el === ovDailyHit;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
      return;
    }
    const divergingHit = event.target.closest?.("[data-diverging-hit]");
    if (divergingHit) {
      const card = divergingHit.closest("[data-diverging-card]");
      const readout = card ? $("[data-diverging-readout]", card) : null;
      if (readout && divergingHit.dataset.divergingReadoutHtml) readout.innerHTML = divergingHit.dataset.divergingReadoutHtml;
      if (card) $$(".diverging-col", card).forEach((el) => {
        const active = el === divergingHit;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
      return;
    }
    const invGrowthHit = event.target.closest?.("[data-inv-growth-hit]");
    if (invGrowthHit) {
      const card = invGrowthHit.closest("[data-inv-growth-card]");
      const readout = card ? $("[data-inv-growth-readout]", card) : null;
      if (readout && invGrowthHit.dataset.invGrowthReadoutHtml) readout.innerHTML = invGrowthHit.dataset.invGrowthReadoutHtml;
      if (card) $$(".inv-growth-hit", card).forEach((el) => {
        const active = el === invGrowthHit;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
      return;
    }
    const invEvoHit = event.target.closest?.("[data-inv-evo-hit]");
    if (invEvoHit) {
      const card = invEvoHit.closest("[data-inv-evo-card]");
      const readout = card ? $("[data-inv-evo-readout]", card) : null;
      if (readout && invEvoHit.dataset.invEvoReadoutHtml) readout.innerHTML = invEvoHit.dataset.invEvoReadoutHtml;
      if (card) $$(".inv-evo-hit", card).forEach((el) => {
        const active = el === invEvoHit;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
      return;
    }
    const paceHit = event.target.closest?.("[data-pace-hit]");
    if (paceHit) {
      const card = paceHit.closest("[data-pace-card]");
      const readout = card ? $("[data-pace-readout]", card) : null;
      if (readout && paceHit.dataset.paceReadoutHtml) readout.innerHTML = paceHit.dataset.paceReadoutHtml;
      if (card) $$(".pace-hit", card).forEach((el) => {
        const active = el === paceHit;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
      return;
    }
    const cfHit = event.target.closest?.("[data-card-forecast-hit]");
    if (cfHit) {
      const card = cfHit.closest("[data-card-forecast-card]");
      const readout = card ? $("[data-card-forecast-readout]", card) : null;
      if (readout && cfHit.dataset.cardForecastReadoutHtml) readout.innerHTML = cfHit.dataset.cardForecastReadoutHtml;
      if (card) $$(".cf-bar-col", card).forEach((el) => {
        const active = el === cfHit;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
    }
  };
  document.addEventListener("pointerover", onDocPointerOver, { signal });
  document.addEventListener("pointerout", onDocPointerOut, { signal });
  document.addEventListener("focusin", onDocFocusIn, { signal });
  const onDocChange = (event) => {
    if (!appReady) return;
    if (event.target.id === "report-period") $("#report-dates").classList.toggle("hidden", event.target.value !== "custom");
    if (event.target.id === "overview-month") { view.month = event.target.value; render(); }
    if (event.target.id === "expense-month") { view.expenseMonth = event.target.value; view.selectedTransactions = []; render(); }
    if (event.target.id === "expense-date-from") {
      view.expenseDateFromDraft = event.target.value || "";
      return;
    }
    if (event.target.id === "expense-date-to") {
      view.expenseDateToDraft = event.target.value || "";
      return;
    }
    if (event.target.id === "expense-group") { view.expenseGroup = event.target.value; view.selectedTransactions = []; render(); }
    if (event.target.id === "expense-category") { view.expenseCategory = event.target.value; view.selectedTransactions = []; render(); }
    if (event.target.id === "expense-bank") { view.expenseBank = event.target.value; view.selectedTransactions = []; render(); }
    if (event.target.id === "card-filter") { view.cardFilter = event.target.value; render(); }
    if (event.target.id === "commitment-month") { view.commitmentMonth = event.target.value; render(); }
    if (event.target.id === "calendar-month") { view.calendarMonth = event.target.value; render(); }
    if (event.target.id === "invoice-history-month") { view.invoiceHistoryMonth = event.target.value; render(); }
    if (event.target.id === "plan-month") { view.planMonth = event.target.value; render(); }
    if (event.target.id === "purchase-installments") {
      view.purchaseInstallments = event.target.value;
      const budgets = data.monthlyBudgets.filter((item) => item.period === view.planMonth);
      const spent = budgetSpend(view.planMonth, budgets);
      const target = $("#purchase-result");
      if (target) target.innerHTML = purchaseSimulationMarkup(view.planMonth, spent, budgetTotalFor(view.planMonth));
    }
    if (event.target.id === "bulk-category") { view.bulkCategory = event.target.value; }
    if (event.target.id === "bulk-natureza") { view.bulkNatureza = event.target.value; }
    if (event.target.id === "bulk-personal-100") { view.bulkPersonal100 = Boolean(event.target.checked); }
    if (event.target.id === "budget-alert-threshold") {
      const pct = Math.round(Number(event.target.value));
      if (Number.isFinite(pct) && pct >= 50 && pct <= 95) {
        budgetAlertSettings.warningThresholdPct = pct;
        saveBudgetAlertSettings();
        showToast(`Alerta de teto ajustado para ${pct}%.`);
        render();
      }
    }
    if (event.target.matches("[data-transaction-category]")) {
      const item = data.transactions.find((transaction) => transaction.id === event.target.dataset.id);
      if (!item) return;
      if (item.baseline && item.originalCategory == null) item.originalCategory = item.category || "uncategorized";
      item.category = event.target.value;
      persist("Categoria atualizada", { action: "Classificado", entity: "Lançamento", name: item.description, detail: `Categoria: ${categoryLabel(item.category)}` });
    }
    if (event.target.id === "check-all-transactions") {
      const visibleIds = [...$$("[data-transaction-check]", $("#main-content"))].map((input) => input.value);
      const selected = new Set(view.selectedTransactions);
      if (event.target.checked) {
        visibleIds.forEach((id) => selected.add(id));
      } else {
        visibleIds.forEach((id) => selected.delete(id));
      }
      view.selectedTransactions = [...selected];
      render();
    }
    if (event.target.matches("[data-transaction-check]")) {
      const selected = new Set(view.selectedTransactions);
      if (event.target.checked) selected.add(event.target.value); else selected.delete(event.target.value);
      view.selectedTransactions = [...selected];
      render();
    }
    if (event.target.id === "backup-file" && event.target.files?.[0]) { importBackup(event.target.files[0]); event.target.value = ""; }
    if (event.target.id === "auto-backup-frequency") {
      const nextFreq = event.target.value;
      backupMeta = {
        ...backupMeta,
        autoBackupFrequency: nextFreq === "weekly" || nextFreq === "monthly" ? nextFreq : "off"
      };
      saveBackupMeta();
      showToast(backupMeta.autoBackupFrequency === "off"
        ? "Backup automático no Drive desativado."
        : `Backup automático configurado: ${backupMeta.autoBackupFrequency === "weekly" ? "semanal" : "mensal"}.`);
      if (view.page === "settings") render();
    }
  };

  document.addEventListener("change", onDocChange, { signal });
  const onDocInput = (event) => {
    if (event.target.id === "danger-delete-word") {
      const button = $("[data-action='continue-delete-confirmation']");
      if (button) button.disabled = event.target.value !== "APAGAR";
    }
    if (event.target.id === "expense-search") {
      const start = event.target.selectionStart;
      const end = event.target.selectionEnd;
      view.expenseSearch = event.target.value;
      view.selectedTransactions = [];
      refreshExpensesLive("expense-search", start, end);
    }
    if (event.target.id === "expense-min-amount") {
      const start = event.target.selectionStart;
      const end = event.target.selectionEnd;
      view.expenseMinAmount = event.target.value;
      view.selectedTransactions = [];
      refreshExpensesLive("expense-min-amount", start, end);
    }
    if (event.target.id === "expense-max-amount") {
      const start = event.target.selectionStart;
      const end = event.target.selectionEnd;
      view.expenseMaxAmount = event.target.value;
      view.selectedTransactions = [];
      refreshExpensesLive("expense-max-amount", start, end);
    }
    if (event.target.id === "purchase-amount") {
      view.purchaseAmount = event.target.value;
      const budgets = data.monthlyBudgets.filter((item) => item.period === view.planMonth);
      const spent = budgetSpend(view.planMonth, budgets);
      const target = $("#purchase-result");
      if (target) target.innerHTML = purchaseSimulationMarkup(view.planMonth, spent, budgetTotalFor(view.planMonth));
    }
  };

  const onDocBeforeInput = (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    const kind = target.dataset.numeric;
    if (!kind || event.inputType?.startsWith("delete") || event.inputType?.startsWith("history")) return;
    const incoming = event.data;
    if (!incoming) return;
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? target.value.length;
    const candidate = target.value.slice(0, start) + incoming + target.value.slice(end);
    if (sanitizeNumericValue(candidate, kind) !== candidate) {
      event.preventDefault();
    }
  };
  document.addEventListener("beforeinput", onDocBeforeInput, { capture: true, signal });

  const onDocNumericSanitize = (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    const kind = target.dataset.numeric;
    if (!kind) return;
    const sanitized = sanitizeNumericValue(target.value, kind);
    if (sanitized !== target.value) {
      const pos = target.selectionStart ?? target.value.length;
      const beforeCursor = sanitizeNumericValue(target.value.slice(0, pos), kind);
      target.value = sanitized;
      try {
        target.setSelectionRange(beforeCursor.length, beforeCursor.length);
      } catch (error) { /* Ignore non-selectable inputs. */ }
    }
  };
  document.addEventListener("input", onDocNumericSanitize, { capture: true, signal });
  document.addEventListener("input", onDocInput, { signal });
  const modalRoot = $("#modal-root");
  if (modalRoot) modalRoot.addEventListener("submit", handleSubmit, { signal });
  const mainContentRoot = $("#main-content");
  if (mainContentRoot) mainContentRoot.addEventListener("submit", handleSubmit, { signal });
  const menuToggle = $("#menu-toggle");
  if (menuToggle) {
    menuToggle.setAttribute("aria-expanded", "false");
    menuToggle.addEventListener("click", () => {
      const isOpen = $("#sidebar")?.classList.contains("open");
      setSidebarOpen(!isOpen);
    }, { signal });
  }
  const sidebarBackdrop = $("#sidebar-backdrop");
  if (sidebarBackdrop) sidebarBackdrop.addEventListener("click", () => setSidebarOpen(false), { signal });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") setSidebarOpen(false);
    if (event.key === "Enter" && (event.target?.id === "expense-date-from" || event.target?.id === "expense-date-to")) {
      event.preventDefault();
      applyExpenseDateRange();
    }
  }, { signal });

  const unsubscribePWAInstall = cloudBridge.subscribePWAInstall?.(() => {
    if (!disposed && view.page === "settings") render();
  });

  window.addEventListener("online", () => {
    if (!disposed && !isLocalOnly) {
      attachRealtimeListener();
      refreshFromCloudThrottled();
    }
  }, { signal });

  window.addEventListener("focus", () => {
    if (!disposed && !isLocalOnly) {
      refreshFromCloudThrottled();
    }
  }, { signal });

  document.addEventListener("visibilitychange", () => {
    if (!disposed && !isLocalOnly && document.visibilityState === "visible") {
      refreshFromCloudThrottled();
    }
  }, { signal });

  void initializeApp();

  return () => {
    disposed = true;
    clearTimeout(toastTimer);
    clearTimeout(pageEnterTimer);
    clearTimeout(chartAnimTimer);
    clearTimeout(realtimeRetryTimer);
    lifecycle.abort();
    systemThemeQuery?.removeEventListener?.("change", onSystemThemeChange);
    if (typeof unsubscribePWAInstall === "function") unsubscribePWAInstall();
    if (typeof unsubscribeRemote === "function") {
      unsubscribeRemote();
      unsubscribeRemote = null;
    }
  };
}
