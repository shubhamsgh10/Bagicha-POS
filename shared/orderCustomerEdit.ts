/**
 * Rules for adding / changing the customer on an existing order (Order History → Edit Order).
 * Pure: used by PUT /api/orders/:id and by EditOrderDialog on every keystroke, so the dialog can
 * never be stricter or looser than the server.
 */

export const CUSTOMER_NAME_MAX = 80;

/**
 * An Indian mobile number as the 10 bare digits, `null` for "no number", or "invalid".
 * Accepts spaces/dashes, a +91 / 91 country code (12 digits) or a trunk 0 (11 digits). Keyed on
 * the digit COUNT, never on "starts with 91" — 9187654321 is a real 10-digit number (CLAUDE.md,
 * phone normalization).
 */
export function normalizeCustomerPhone(raw: unknown): string | null | "invalid" {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (text === "") return null;
  let digits = text.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  return digits.length === 10 ? digits : "invalid";
}

/** Trimmed name with inner runs of whitespace collapsed, `null` when empty, or "too_long". */
export function normalizeCustomerName(raw: unknown): string | null | "too_long" {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim().replace(/\s+/g, " ");
  if (text === "") return null;
  return text.length > CUSTOMER_NAME_MAX ? "too_long" : text;
}

export interface CustomerFields {
  name: string | null | undefined;
  phone: string | null | undefined;
}

function hasCustomer(c: CustomerFields): boolean {
  return !!((c.name ?? "").trim() || (c.phone ?? "").trim());
}

/** True when the order had no customer at all before and has one now — the CRM counts that visit once. */
export function isNewCustomerOnOrder(before: CustomerFields, after: CustomerFields): boolean {
  return !hasCustomer(before) && hasCustomer(after);
}

/** True when the stored name or phone actually changed (undefined and null are the same "none"). */
export function customerChanged(before: CustomerFields, after: CustomerFields): boolean {
  return (before.name ?? null) !== (after.name ?? null) || (before.phone ?? null) !== (after.phone ?? null);
}
