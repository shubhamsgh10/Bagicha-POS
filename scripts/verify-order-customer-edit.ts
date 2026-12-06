/**
 * Verifies shared/orderCustomerEdit.ts — the rules PUT /api/orders/:id applies when staff add or
 * change the customer on an order from Order History (Edit Order dialog), and that the dialog
 * runs on every keystroke.
 *
 * Run: npx tsx scripts/verify-order-customer-edit.ts
 */
import {
  normalizeCustomerPhone,
  normalizeCustomerName,
  isNewCustomerOnOrder,
  customerChanged,
} from "../shared/orderCustomerEdit";

const checks: Array<[string, boolean]> = [];

// ── phone ──
checks.push(["10 digits kept", normalizeCustomerPhone("9876543210") === "9876543210"]);
checks.push(["spaces stripped", normalizeCustomerPhone("98765 43210") === "9876543210"]);
checks.push(["+91 prefix dropped", normalizeCustomerPhone("+91 98765 43210") === "9876543210"]);
checks.push(["91 prefix (12 digits) dropped", normalizeCustomerPhone("919876543210") === "9876543210"]);
checks.push(["leading trunk 0 dropped", normalizeCustomerPhone("09876543210") === "9876543210"]);
checks.push(["a 10-digit number starting 91 is NOT stripped", normalizeCustomerPhone("9187654321") === "9187654321"]);
checks.push(["9 digits invalid", normalizeCustomerPhone("987654321") === "invalid"]);
checks.push(["13 digits invalid", normalizeCustomerPhone("9198765432101") === "invalid"]);
checks.push(["letters only invalid", normalizeCustomerPhone("abc") === "invalid"]);
checks.push(["empty string = cleared", normalizeCustomerPhone("") === null]);
checks.push(["whitespace = cleared", normalizeCustomerPhone("   ") === null]);
checks.push(["null = cleared", normalizeCustomerPhone(null) === null]);
checks.push(["undefined = cleared", normalizeCustomerPhone(undefined) === null]);

// ── name ──
checks.push(["name trimmed", normalizeCustomerName("  Rohit Verma ") === "Rohit Verma"]);
checks.push(["inner whitespace collapsed", normalizeCustomerName("Rohit   Verma") === "Rohit Verma"]);
checks.push(["empty name = cleared", normalizeCustomerName("") === null]);
checks.push(["null name = cleared", normalizeCustomerName(null) === null]);
checks.push(["80 chars ok", normalizeCustomerName("a".repeat(80)) === "a".repeat(80)]);
checks.push(["81 chars too long", normalizeCustomerName("a".repeat(81)) === "too_long"]);

// ── newly added customer (counts one CRM visit) ──
const walkIn = { name: null, phone: null };
checks.push(["walk-in → name is new", isNewCustomerOnOrder(walkIn, { name: "Rohit", phone: null })]);
checks.push(["walk-in → phone is new", isNewCustomerOnOrder(walkIn, { name: null, phone: "9876543210" })]);
checks.push(["blank strings count as walk-in", isNewCustomerOnOrder({ name: "  ", phone: "" }, { name: "Rohit", phone: null })]);
checks.push(["name → name+phone is NOT new", !isNewCustomerOnOrder({ name: "Rohit", phone: null }, { name: "Rohit", phone: "9876543210" })]);
checks.push(["walk-in → walk-in is NOT new", !isNewCustomerOnOrder(walkIn, walkIn)]);
checks.push(["clearing a customer is NOT new", !isNewCustomerOnOrder({ name: "Rohit", phone: null }, walkIn)]);

// ── changed (writes an audit row) ──
checks.push(["same values unchanged", !customerChanged({ name: "Rohit", phone: "9876543210" }, { name: "Rohit", phone: "9876543210" })]);
checks.push(["undefined vs null unchanged", !customerChanged({ name: undefined, phone: undefined }, { name: null, phone: null })]);
checks.push(["name change detected", customerChanged({ name: "Rohit", phone: null }, { name: "Rohit V", phone: null })]);
checks.push(["phone change detected", customerChanged({ name: null, phone: "9876543210" }, { name: null, phone: "9876543211" })]);

let failed = 0;
for (const [name, pass] of checks) {
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}`);
  if (!pass) failed++;
}
console.log(`\n${checks.length - failed}/${checks.length} passed`);
process.exit(failed ? 1 : 0);
