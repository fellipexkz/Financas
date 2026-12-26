/**
 * Semantic mapping from app icon keys to Google Fonts Material Symbols Outlined ligature names.
 */
export const MATERIAL_ICONS: Record<string, string> = {
  arrow: "arrow_forward",
  "arrow-up": "arrow_upward",
  "arrow-down": "arrow_downward",
  plus: "add",
  wallet: "account_balance_wallet",
  wallet2: "account_balance_wallet",
  card: "credit_card",
  calendar: "calendar_month",
  "event-note": "event_note",
  recurring: "autorenew",
  trend: "trending_up",
  savings: "savings",
  dashboard: "dashboard",
  analytics: "analytics",
  payments: "payments",
  info: "info",
  search: "search",
  edit: "edit",
  trash: "delete",
  check: "check_circle",
  undo: "undo",
  close: "close",
  spark: "auto_awesome",
  sun: "light_mode",
  moon: "dark_mode",
  desktop: "desktop_windows",
  coins: "savings",
  download: "download",
  upload: "upload",
  copy: "content_copy",
  chevron: "expand_more",
  "chevron-left": "chevron_left",
  "chevron-right": "chevron_right",
  bars: "menu",
  receipt: "receipt_long",
  settings: "settings",
  login: "login",
  logout: "logout",
  "cloud-upload": "cloud_upload",
  "cloud-done": "cloud_done",
  warning: "warning",
  schedule: "schedule",
  folder: "folder",
  pix: "qr_code_2",
  debit: "contactless",
  bank: "account_balance"
};

export function materialIconName(name: string): string {
  return MATERIAL_ICONS[name] || "info";
}

export function materialIconMarkup(name: string, extraClass = ""): string {
  const ligature = materialIconName(name);
  const className = extraClass
    ? `material-symbols-outlined app-icon ${extraClass}`
    : "material-symbols-outlined app-icon";
  return `<span class="${className}" aria-hidden="true">${ligature}</span>`;
}

/** Alias kept for compatibility with the legacy engine bridge. */
export const svgIconMarkup = materialIconMarkup;
