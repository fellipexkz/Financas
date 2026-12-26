export type NumericInputKind = "decimal" | "signed-decimal" | "integer";

/**
 * Strips non-digit characters for integer-only inputs (e.g. installments, billing day).
 */
export function sanitizeIntegerInput(raw: string): string {
  return String(raw ?? "").replace(/\D+/g, "");
}

/**
 * Sanitizes pt-BR/decimal currency or rate input strings while keeping typing smooth:
 * - Blocks all letters, spaces, and currency symbols.
 * - Allows only digits, dots (thousands or decimal), at most one comma (decimal),
 *   and an optional single leading minus sign when `allowNegative` is true.
 */
export function sanitizeDecimalInput(raw: string, allowNegative = false): string {
  const input = String(raw ?? "");
  let result = "";
  let seenComma = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch >= "0" && ch <= "9") {
      result += ch;
    } else if (ch === "-" && allowNegative && result.length === 0) {
      result += ch;
    } else if (ch === "," && !seenComma) {
      seenComma = true;
      result += ch;
    } else if (ch === ".") {
      result += ch;
    }
  }

  return result;
}

export function sanitizeNumericByKind(raw: string, kind: NumericInputKind): string {
  if (kind === "integer") return sanitizeIntegerInput(raw);
  if (kind === "signed-decimal") return sanitizeDecimalInput(raw, true);
  return sanitizeDecimalInput(raw, false);
}
