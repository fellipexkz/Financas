export type AutoBackupFrequency = "off" | "weekly" | "monthly";

export const BACKUP_ALERT_DAYS = 15;
export const DRIVE_BACKUP_RETENTION_COUNT = 10;

export interface BackupMetaState {
  lastBackupAt: string | null;
  autoBackupFrequency: AutoBackupFrequency;
}

export function normalizeAutoBackupFrequency(value: unknown): AutoBackupFrequency {
  return value === "weekly" || value === "monthly" ? value : "off";
}

export function localDateStamp(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function buildDailyDriveBackupFilename(now: Date = new Date()): string {
  return `financas-backup-${localDateStamp(now)}.json`;
}

export function daysSinceBackup(
  lastBackupAt: string | null | undefined,
  nowMs: number = Date.now()
): number | null {
  if (!lastBackupAt) return null;
  const parsed = Date.parse(lastBackupAt);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  const diffMs = Math.max(0, nowMs - parsed);
  return Math.floor(diffMs / 86_400_000);
}

export function formatLastBackupLabel(
  lastBackupAt: string | null | undefined,
  nowMs: number = Date.now()
): string {
  const days = daysSinceBackup(lastBackupAt, nowMs);
  if (days === null) return "Nenhum backup realizado ainda";
  if (days === 0) return "Último backup: hoje";
  if (days === 1) return "Último backup há 1 dia";
  return `Último backup há ${days} dias`;
}

export function formatBackupDateTime(lastBackupAt: string | null | undefined): string {
  if (!lastBackupAt) return "";
  const parsed = new Date(lastBackupAt);
  if (!Number.isFinite(parsed.getTime())) return "";
  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }).format(parsed);
}

export function isBackupOverdueAlert(
  lastBackupAt: string | null | undefined,
  hasData: boolean,
  nowMs: number = Date.now()
): boolean {
  if (!hasData) return false;
  const days = daysSinceBackup(lastBackupAt, nowMs);
  if (days === null) return false;
  return days >= BACKUP_ALERT_DAYS;
}

export function isAutoBackupDue(
  frequency: AutoBackupFrequency,
  lastBackupAt: string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (frequency === "off") return false;
  const days = daysSinceBackup(lastBackupAt, nowMs);
  if (days === null) return true;
  const intervalDays = frequency === "weekly" ? 7 : 30;
  return days >= intervalDays;
}
