import type { FinanceData } from "./data";
import type {
  ExpenseSplitDebtorInput,
  ExpenseSplitValidationResult,
  InitialSyncDecision,
  InvestmentDistributionResult,
  SyncConflictInfo,
  SyncResolution,
  SyncSnapshotSummary,
  SyncStatusKind
} from "../lib/syncLogic";
import type { PWAInstallState } from "../lib/pwaInstall";
import type { AutoBackupFrequency } from "../lib/backupMeta";
import type { DriveBackupFile, DriveUploadResult } from "../lib/googleDrive";
import type { NumericInputKind } from "../lib/inputValidation";
import type { FinancialReportPayload } from "../lib/pdfReport";
import type { BudgetAdvisorRequest, BudgetAdvisorResponse } from "../lib/budgetAdvisor";
import type {
  MonthlySavingsGoalLike,
  MonthlySavingsHistoryPoint,
  MonthlySavingsPeriodSummary,
  MonthlySavingsProgress
} from "../lib/savingsGoal";
import type {
  BudgetAlertLevel,
  BudgetAlertsReport,
  BudgetCategoryInput
} from "../lib/budgetAlerts";
import type {
  BankAccountLike,
  CardFunction,
  CardFunctionLike,
  PaymentMethod,
  TransactionEntryType,
  TransactionPaymentShape
} from "../lib/cardMethods";
import type {
  CategoryKind,
  CategoryValidationResult,
  DefaultIncomeCategory,
  ExpenseCategoryGroup
} from "../lib/categories";
import type { ChartShareItem, DonutArcSegment, SparklinePoint } from "../lib/charts";
import type {
  DueAlertsResult,
  IncomeCalendarInput,
  MonthlyCalendarResult,
  PaymentAlertInput,
  ReceivableAlertInput,
  RecurringCalendarInput
} from "../lib/commitments";
import type {
  MonthComparisonResult,
  MonthComparisonSnapshot,
  TransactionFilterCandidate,
  TransactionFilterParams,
  TransactionFilterResult
} from "../lib/expenseInsights";
import type {
  CategoryHistoryEntry,
  CategoryRule,
  CategorySuggestion,
  RuleApplicationEntry,
  RuleApplicationResult
} from "../lib/categoryRules";
import type {
  InvestmentAssetLike,
  InvestmentGrowthSeries,
  InvestmentMovementLike,
  InvestmentTypeGoal,
  InvestmentTypeGoalProgress
} from "../lib/investmentAnalytics";
import type {
  IncomeBalanceMutationResult,
  IncomeBankAccountLike,
  IncomeManualBalanceLike,
  IncomeTransactionShape
} from "../lib/incomeBalance";
import type { FinanceCategory } from "./data";

export interface SyncActionsController {
  syncNow: () => Promise<void>;
  useCloudVersion: () => Promise<void>;
  useLocalVersion: () => Promise<void>;
  downloadLocalBackup: () => void;
}

export interface FinancasCloudBridge {
  uid: string;
  email: string;
  isLocalOnly?: boolean;
  onRequestLogin?: () => void;
  seed: FinanceData;
  iconMarkup: (name: string) => string;
  fetchRemote: () => Promise<Record<string, unknown> | null>;
  saveRemote: (
    data: FinanceData,
    clientUpdatedAt: number,
    options?: { isCreate?: boolean; resetAt?: number }
  ) => Promise<{ isCreate: boolean } | void>;
  subscribeRemote: (
    onData: (
      remote: Record<string, unknown> | null,
      hasPendingWrites: boolean,
      fromCache: boolean
    ) => void,
    onError: (error: unknown) => void
  ) => () => void;
  extractFinanceDataFromRemote: (remote: Record<string, unknown>) => FinanceData;
  extractRemoteTimestampMs: (remote: Record<string, unknown> | null | undefined) => number;
  hasFinancialDataContent: (source: Partial<FinanceData> | null | undefined) => boolean;
  resolveSyncConflict: (params: {
    localExists: boolean;
    localHasData: boolean;
    localUpdatedAt: number;
    remoteExists: boolean;
    remoteHasData: boolean;
    remoteClientUpdatedAt: number;
    remoteResetAt?: number;
  }) => SyncResolution;
  detectSyncConflict: (params: {
    localExists: boolean;
    localHasData: boolean;
    localDirty: boolean;
    localUpdatedAt: number;
    lastSyncedRemoteStamp: number;
    lastSavedClientUpdatedAt?: number;
    remoteExists: boolean;
    remoteHasData: boolean;
    remoteStamp: number;
    remoteClientUpdatedAt?: number;
    remoteResetAt?: number;
  }) => InitialSyncDecision;
  computeSnapshotSummary: (
    source: Partial<FinanceData> | null | undefined,
    updatedAtMs: number
  ) => SyncSnapshotSummary;
  computeInvestmentDistribution: (
    assets: any[],
    mode: "institution" | "category",
    resolveLabel: (asset: any) => string,
    resolveValueCents: (asset: any) => number
  ) => InvestmentDistributionResult;
  splitEvenlyCents: (totalCents: number, count: number) => number[];
  validateExpenseSplit: (params: {
    totalCents: number;
    personalCents: number;
    personalInvalid?: boolean;
    debtors: ExpenseSplitDebtorInput[];
  }) => ExpenseSplitValidationResult;
  linkedReceivableIdsOf: (
    item: { linkedReceivableId?: string; linkedReceivableIds?: string[] } | null | undefined
  ) => string[];
  onSyncState: (state: SyncStatusKind, detail?: string, lastSyncedAtMs?: number) => void;
  onConflictChange?: (conflict: SyncConflictInfo | null) => void;
  onRegisterSyncActions?: (actions: SyncActionsController) => void;
  getPWAInstallState?: () => PWAInstallState;
  subscribePWAInstall?: (listener: (state: PWAInstallState) => void) => () => void;
  triggerPWAInstall?: () => Promise<boolean>;
  buildDailyDriveBackupFilename?: (now?: Date) => string;
  formatLastBackupLabel?: (lastBackupAt: string | null | undefined, nowMs?: number) => string;
  formatBackupDateTime?: (lastBackupAt: string | null | undefined) => string;
  daysSinceBackup?: (lastBackupAt: string | null | undefined, nowMs?: number) => number | null;
  isBackupOverdueAlert?: (lastBackupAt: string | null | undefined, hasData: boolean, nowMs?: number) => boolean;
  isAutoBackupDue?: (frequency: AutoBackupFrequency, lastBackupAt: string | null | undefined, nowMs?: number) => boolean;
  hasDriveToken?: () => boolean;
  uploadBackupToDrive?: (fileName: string, jsonContent: string, interactive: boolean) => Promise<DriveUploadResult>;
  listDriveBackups?: () => Promise<{ folderId: string; files: DriveBackupFile[] }>;
  deleteDriveBackups?: (fileIds: string[]) => Promise<number>;
  sanitizeNumericByKind?: (raw: string, kind: NumericInputKind) => string;
  normalizeCardFunction?: (card?: CardFunctionLike | string | null) => CardFunction;
  cardSupportsCredit?: (card?: CardFunctionLike | null) => boolean;
  cardSupportsDebit?: (card?: CardFunctionLike | null) => boolean;
  cardFunctionLabel?: (card?: CardFunctionLike | string | null) => string;
  allowedPaymentMethodsForType?: (type: TransactionEntryType) => PaymentMethod[];
  paymentMethodLabel?: (method: PaymentMethod) => string;
  inferTransactionPaymentMethod?: (
    item: TransactionPaymentShape | null | undefined,
    options?: { hasCreditCards?: boolean; hasDebitCards?: boolean; hasBanks?: boolean }
  ) => PaymentMethod;
  formatBankChipLabel?: (bankName: string, accountName?: string, accountCountInBank?: number) => string;
  isPixEligibleAccountType?: (type?: string | null) => boolean;
  filterPixEligibleAccounts?: <T extends BankAccountLike>(
    accounts: ReadonlyArray<T>,
    includeAccountId?: string | null
  ) => T[];
  DEFAULT_INCOME_CATEGORIES?: ReadonlyArray<DefaultIncomeCategory>;
  EXPENSE_GROUP_OPTIONS?: ReadonlyArray<{ value: ExpenseCategoryGroup; label: string }>;
  CATEGORY_COLOR_OPTIONS?: ReadonlyArray<string>;
  normalizeCategoryKind?: (category?: { kind?: string | null } | null) => CategoryKind;
  isCustomCategory?: (category: FinanceCategory | null | undefined, defaultExpenseIds: ReadonlySet<string>) => boolean;
  filterCategoriesByKind?: (categories: ReadonlyArray<FinanceCategory> | null | undefined, kind: CategoryKind) => FinanceCategory[];
  categoryGroupLabel?: (group?: string | null) => string;
  defaultCategoryColor?: (kind: CategoryKind) => string;
  validateCustomCategoryName?: (
    rawName: string,
    kind: CategoryKind,
    categories: ReadonlyArray<FinanceCategory> | null | undefined,
    options?: { editingId?: string | null }
  ) => CategoryValidationResult;
  incomeCategoryOptions?: (
    categories: ReadonlyArray<FinanceCategory> | null | undefined
  ) => Array<{ value: string; label: string; color?: string; custom: boolean }>;
  incomeCategoryLabel?: (
    incomeKind: string | null | undefined,
    categories: ReadonlyArray<FinanceCategory> | null | undefined
  ) => string;
  niceChartMaxCents?: (maxCents: number) => number;
  computeShareItems?: (
    items: ReadonlyArray<{ key: string; label: string; valueCents: number; color: string; count?: number }>
  ) => { totalCents: number; items: ChartShareItem[] };
  computeDonutSegments?: (
    items: ReadonlyArray<{ key: string; label: string; valueCents: number; color: string; count?: number }>,
    radius?: number,
    gapPx?: number
  ) => { totalCents: number; segments: DonutArcSegment[] };
  computeCumulativeSeries?: (valuesCents: ReadonlyArray<number>) => number[];
  computeLineChartGeometry?: (
    valuesCents: ReadonlyArray<number>,
    width: number,
    height: number,
    maxCents: number,
    padX?: number,
    padY?: number
  ) => { points: SparklinePoint[]; linePath: string; areaPath: string };
  computeSalaryForecastSeries?: (
    items: ReadonlyArray<{ period: string; expensesCents: number; salaryCents: number | null }>
  ) => {
    averageSalaryCents: number | null;
    recordedCount: number;
    hasForecast: boolean;
    points: Array<{
      period: string;
      expensesCents: number;
      salaryCents: number | null;
      plotSalaryCents: number | null;
      isEstimatedSalary: boolean;
    }>;
  };
  computeGoalProgressSeries?: (input: {
    currentCents: number;
    targetCents: number;
    monthlyContributionCents: number;
    dueDate?: string;
    todayIso: string;
    history?: ReadonlyArray<{ date: string; amountCents: number; type?: "initial" | "contribution" | "update" }>;
    maxProjectedMonths?: number;
  }) => {
    points: Array<{ date: string; period: string; amountCents: number; isProjected: boolean }>;
    actualPoints: Array<{ date: string; period: string; amountCents: number; isProjected: boolean }>;
    projectedPoints: Array<{ date: string; period: string; amountCents: number; isProjected: boolean }>;
    maxCents: number;
    hasHistory: boolean;
    hasProjection: boolean;
    reachedTargetPeriod: string | null;
    targetCents: number;
    currentCents: number;
    duePeriod: string | null;
  };
  computeDailyCashflowSeries?: (input: {
    period: string;
    entries: ReadonlyArray<{ date: string; type: "expense" | "income"; amountCents: number }>;
  }) => {
    period: string;
    daysInMonth: number;
    days: Array<{
      day: number;
      date: string;
      incomeCents: number;
      expenseCents: number;
      netCents: number;
      isPeakExpense: boolean;
    }>;
    totalIncomeCents: number;
    totalExpenseCents: number;
    maxExpenseCents: number;
    maxIncomeCents: number;
    peakExpenseDay: {
      day: number;
      date: string;
      incomeCents: number;
      expenseCents: number;
      netCents: number;
      isPeakExpense: boolean;
    } | null;
    activeDaysCount: number;
  };
  diffDaysISO?: (fromIso: string, toIso: string) => number | null;
  formatDueRelativeLabel?: (daysDiff: number) => string;
  computeDueAlerts?: (input: {
    payments?: ReadonlyArray<PaymentAlertInput>;
    receivables?: ReadonlyArray<ReceivableAlertInput>;
    todayIso: string;
    windowDays?: number;
  }) => DueAlertsResult;
  computeMonthlyCalendar?: (input: {
    period: string;
    todayIso: string;
    payments?: ReadonlyArray<PaymentAlertInput>;
    recurringExpenses?: ReadonlyArray<RecurringCalendarInput>;
    incomes?: ReadonlyArray<IncomeCalendarInput>;
    receivables?: ReadonlyArray<ReceivableAlertInput>;
  }) => MonthlyCalendarResult;
  computeMonthComparison?: (
    current: MonthComparisonSnapshot,
    previous: MonthComparisonSnapshot
  ) => MonthComparisonResult;
  filterTransactionsList?: <T extends TransactionFilterCandidate>(
    candidates: ReadonlyArray<T>,
    params: TransactionFilterParams
  ) => TransactionFilterResult<T>;
  downloadFinancialReportPdf?: (
    report: FinancialReportPayload,
    filenameSlug?: string
  ) => Promise<string>;
  fetchBudgetRecommendations?: (
    payload: BudgetAdvisorRequest
  ) => Promise<BudgetAdvisorResponse>;
  computeMonthlySavingsProgress?: (
    goal: MonthlySavingsGoalLike,
    period: string,
    summary: MonthlySavingsPeriodSummary | null | undefined
  ) => MonthlySavingsProgress;
  computeMonthlySavingsHistory?: (
    goal: MonthlySavingsGoalLike,
    periods: string[],
    summaryByPeriod: (period: string) => MonthlySavingsPeriodSummary | null | undefined,
    maxMonths?: number
  ) => MonthlySavingsHistoryPoint[];
  computeMonthlySavingsTargetLinePct?: (
    history: MonthlySavingsHistoryPoint[],
    targetCents: number
  ) => number;
  addMonthlyDeposit?: (
    existingDeposits: Record<string, number> | null | undefined,
    period: string,
    amountCents: number
  ) => Record<string, number>;
  evaluateBudgetAlerts?: (input: {
    period: string;
    totalLimitCents: number;
    totalSpentCents: number;
    categories: BudgetCategoryInput[];
    warningThresholdPct?: number;
  }) => BudgetAlertsReport;
  formatBudgetAlertNotification?: (
    report: BudgetAlertsReport,
    previousLevels: Record<string, BudgetAlertLevel>,
    formatMoney: (cents: number) => string,
    monthLabel: string
  ) => { message: string; level: BudgetAlertLevel; nextLevels: Record<string, BudgetAlertLevel> } | null;
  normalizeMatchText?: (value: unknown) => string;
  matchCategoryRule?: (
    description: string,
    rules: ReadonlyArray<CategoryRule> | null | undefined,
    validCategoryIds?: ReadonlySet<string>
  ) => CategoryRule | null;
  suggestCategoryFromHistory?: (
    description: string,
    rules: ReadonlyArray<CategoryRule> | null | undefined,
    history: ReadonlyArray<CategoryHistoryEntry> | null | undefined,
    validCategoryIds?: ReadonlySet<string>
  ) => CategorySuggestion | null;
  upsertCategoryRule?: (
    existingRules: ReadonlyArray<CategoryRule> | null | undefined,
    input: { keyword: string; categoryId: string; natureza?: string; id?: string; nowMs?: number }
  ) => CategoryRule[];
  removeCategoryRule?: (
    existingRules: ReadonlyArray<CategoryRule> | null | undefined,
    ruleId: string
  ) => CategoryRule[];
  applyRulesToTransactions?: (
    entries: ReadonlyArray<RuleApplicationEntry> | null | undefined,
    rules: ReadonlyArray<CategoryRule> | null | undefined,
    validCategoryIds?: ReadonlySet<string>
  ) => RuleApplicationResult;
  suggestRuleKeyword?: (description: string) => string;
  DEFAULT_INVESTMENT_TYPES?: ReadonlyArray<string>;
  normalizeInvestmentTypeKey?: (raw: unknown) => string;
  upsertInvestmentTypeGoal?: (
    existing: ReadonlyArray<InvestmentTypeGoal> | null | undefined,
    input: { type: string; targetCents: number; dueDate?: string; note?: string; nowMs?: number }
  ) => InvestmentTypeGoal[];
  removeInvestmentTypeGoal?: (
    existing: ReadonlyArray<InvestmentTypeGoal> | null | undefined,
    typeOrKey: string
  ) => InvestmentTypeGoal[];
  computeInvestmentTypeGoalsProgress?: (input: {
    assets: ReadonlyArray<InvestmentAssetLike> | null | undefined;
    goals: ReadonlyArray<InvestmentTypeGoal> | null | undefined;
    todayIso: string;
  }) => InvestmentTypeGoalProgress[];
  computeInvestmentGrowthSeries?: (input: {
    currentTotalCents: number;
    movements: ReadonlyArray<InvestmentMovementLike> | null | undefined;
    todayIso: string;
    maxMonths?: number;
  }) => InvestmentGrowthSeries;
  hasTrackedIncomeBalance?: (item: IncomeTransactionShape | null | undefined) => boolean;
  shouldApplyIncomeBalanceOnSave?: (
    oldRecord: IncomeTransactionShape | null | undefined,
    nextRecord: IncomeTransactionShape
  ) => boolean;
  applyIncomeToBalances?: (
    store: {
      bankAccounts: IncomeBankAccountLike[];
      balances: IncomeManualBalanceLike[];
      primaryBankAccountId?: string;
    },
    item: IncomeTransactionShape,
    bankName?: (bankId: string, fallback?: string) => string
  ) => IncomeBalanceMutationResult;
  revertIncomeFromBalances?: (
    store: {
      bankAccounts: IncomeBankAccountLike[];
      balances: IncomeManualBalanceLike[];
    },
    item: IncomeTransactionShape | null | undefined
  ) => { reverted: boolean; amountCents: number; label: string };
}

import { mountFinancasApp as rawMountFinancasApp } from "./engine.js";

export function mountFinancasApp(bridge: FinancasCloudBridge): () => void {
  return rawMountFinancasApp(bridge) as () => void;
}
