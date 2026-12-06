# Edit Order dialog (customer + e-bill) and POS mobile Cancel Order — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let any staff member add a customer's name/number to any order from Order History and send its e-bill on WhatsApp (also after settle), with the payment correction buttons in the same dialog; and give the POS phone layout a Cancel Order button.

**Architecture:** One new client component (`EditOrderDialog`) opened from a pencil on each Order History row. It saves through the existing `PUT /api/orders/:id` (which gains phone/name validation, a `order.customer_edit` audit row and a one-time CRM visit) and sends through the existing `POST /api/orders/:id/ebill`. The payment buttons hand off to the existing PIN-gated `PaymentMethodDialog` / `DueSettleDialog`. The POS change is one button in the compact cart header calling the existing `go("cancelOrder", …)` flow.

**Tech Stack:** React 18 + TanStack Query v5 + shadcn/Radix Dialog + Tailwind; Express + Drizzle; DB-free `tsx scripts/verify-*.ts` checks run by `npm run test:pure`.

**Spec:** `docs/superpowers/specs/2026-12-06-order-edit-ebill-design.md`

**Ground rules for this repo (from CLAUDE.md) that bite here:**
- The server half of `npm run dev` does NOT hot-reload — restart it after any `server/*` edit.
- `DATABASE_URL` is the shared production DB. Test only on `ZZTEST-` orders and delete them afterwards.
- No `for…of` / spread over `Map`/`Set` in `client/`, `shared/`, `server/` (ES5 target).
- In `Orders.tsx` rows: never call `useToast()` (use the standalone `toast`), and mount dialogs only while open.
- In new client code use `useQueryClient()`, not the module-level `queryClient`.

---

## File map

| File | Change | Responsibility |
|---|---|---|
| `shared/orderCustomerEdit.ts` | Create | Pure rules: normalize phone/name, "customer newly added", "changed" |
| `scripts/verify-order-customer-edit.ts` | Create | DB-free checks for the above |
| `package.json` | Modify | Add the verify script to `test:pure` |
| `server/routes.ts` (`PUT /api/orders/:id`, ~line 2736) | Modify | Validate, refuse cancelled, audit, one-time CRM visit |
| `client/src/lib/auditFormat.ts` | Modify | Label + one-line summary for `order.customer_edit` |
| `client/src/lib/waWindow.ts` | Create | `openWaWindow` moved out of `POS.tsx` so both callers share it |
| `client/src/pages/POS.tsx` | Modify | Import `openWaWindow`; mobile Cancel order button; icon-only Clear |
| `client/src/components/EditOrderDialog.tsx` | Create | The Option A dialog / phone bottom sheet |
| `client/src/pages/Orders.tsx` (`OrderDetailRow`) | Modify | Pencil button, mount dialog, hand-off to payment dialogs |
| `CLAUDE.md` | Modify | Short note on the new dialog and the mobile Cancel button |

---

### Task 0: Branch and commit the spec

**Files:** none changed (git only)

`main` currently has unrelated uncommitted lease-owner work. Do not stage it.

- [ ] **Step 1: Create the branch (uncommitted changes simply come along, untouched)**

```bash
git switch -c feature/order-edit-ebill
```

- [ ] **Step 2: Commit only the spec and this plan**

```bash
git add docs/superpowers/specs/2026-12-06-order-edit-ebill-design.md docs/superpowers/plans/2026-12-06-order-edit-ebill.md
git commit -m "docs: spec + plan for Order History edit dialog (e-bill) and POS mobile cancel

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

- [ ] **Step 3: Confirm nothing else was committed**

Run: `git show --stat HEAD`
Expected: exactly the two docs files.

Throughout this plan, every `git add` names files explicitly — never `git add -A` / `git add .` (the lease-owner files must stay out of these commits).

---

### Task 1: Pure customer-edit rules (TDD)

**Files:**
- Create: `shared/orderCustomerEdit.ts`
- Create: `scripts/verify-order-customer-edit.ts`
- Modify: `package.json` (`test:pure`)

- [ ] **Step 1: Write the failing check script**

Create `scripts/verify-order-customer-edit.ts`:

```ts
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
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx tsx scripts/verify-order-customer-edit.ts`
Expected: fails to start with a module-not-found error for `../shared/orderCustomerEdit`.

- [ ] **Step 3: Implement the rules**

Create `shared/orderCustomerEdit.ts`:

```ts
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
```

- [ ] **Step 4: Run it and watch it pass**

Run: `npx tsx scripts/verify-order-customer-edit.ts`
Expected: every line `PASS`, last line `29/29 passed`, exit code 0.

- [ ] **Step 5: Add it to `test:pure`**

In `package.json`, inside the `"test:pure"` string, insert right after `tsx scripts/verify-payment-edit.ts && `:

```
tsx scripts/verify-order-customer-edit.ts && 
```

(so that part reads `… tsx scripts/verify-payment-edit.ts && tsx scripts/verify-order-customer-edit.ts && …`).

Run: `npm run test:pure`
Expected: exits 0; the output includes `29/29 passed` from the new script.

- [ ] **Step 6: Commit**

```bash
git add shared/orderCustomerEdit.ts scripts/verify-order-customer-edit.ts package.json
git commit -m "feat(shared): customer-edit rules for orders (phone/name normalize, new-customer check)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

Note: `package.json` already has an unrelated uncommitted change on this branch (lease-owner work). Before committing, run `git diff package.json`. If it shows more than your one-line `test:pure` addition, stage only your hunk with `git add -p package.json` — answer `y` to the hunk containing `verify-order-customer-edit`, `n` to the others.

---

### Task 2: Server — validate, audit, one-time CRM visit on `PUT /api/orders/:id`

**Files:**
- Modify: `server/routes.ts` (imports near line 89; handler at ~line 2736)

- [ ] **Step 1: Confirm nobody else sends customer fields to this route**

Run: `git grep -n "api/orders/\${" -- client/src | grep "\"PUT\""`
Expected: only `Orders.tsx` (`{ status }`) and `POS.tsx` (`/recall`). So the new phone normalization changes no existing caller.

- [ ] **Step 2: Add the import**

In `server/routes.ts`, next to the existing line
`import { buildSpecialInstructions } from "@shared/orderItemText";` add:

```ts
import { normalizeCustomerPhone, normalizeCustomerName, isNewCustomerOnOrder, customerChanged } from "@shared/orderCustomerEdit";
```

(`logAudit`, `logOrderPlaced` and `runSegmentationForCustomer` are already imported in this file.)

- [ ] **Step 3: Replace the handler body**

Replace the whole `app.put("/api/orders/:id", …)` handler (from `app.put("/api/orders/:id", requireAuth, requestKeys, async (req, res) => {` through its closing `});`) with:

```ts
  app.put("/api/orders/:id", requireAuth, requestKeys, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const parsed = orderUpdateAllowlist.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "Invalid order data" });
      const orderData: any = { ...parsed.data };
      const existing = await storage.getOrderById(id);
      if (!existing) return res.status(404).json({ error: "Order not found", code: "not_found" });
      // Status is only a kitchen-progress label here — cancel, recall and settle each have their own
      // PIN-gated, audited route (shared/orderMutation.ts planStatusChange).
      if (orderData.status !== undefined) {
        const block = planStatusChange(existing as any, orderData.status as string);
        if (block) return res.status(block.status).json({ error: block.error, code: block.code });
      }

      // Customer details (Order History → Edit Order). Any staff may set them, on any non-cancelled
      // order, settled ones included — that is what lets a customer get an e-bill after paying.
      const touchesCustomer = orderData.customerName !== undefined || orderData.customerPhone !== undefined;
      if (touchesCustomer) {
        if ((existing as any).status === "cancelled") {
          return res.status(409).json({ error: "This order was cancelled", code: "cancelled" });
        }
        if (orderData.customerPhone !== undefined) {
          const phone = normalizeCustomerPhone(orderData.customerPhone);
          if (phone === "invalid") return res.status(400).json({ error: "Enter a 10-digit WhatsApp number", code: "bad_phone" });
          orderData.customerPhone = phone;
        }
        if (orderData.customerName !== undefined) {
          const name = normalizeCustomerName(orderData.customerName);
          if (name === "too_long") return res.status(400).json({ error: "Name is too long (80 characters max)", code: "bad_name" });
          orderData.customerName = name;
        }
      }

      const order = await storage.updateOrderIfState(id, orderData, {
        status: (existing as any).status,
        paymentStatus: (existing as any).paymentStatus,
      });
      if (!order) {
        return res.status(409).json({ error: "This order changed while you were editing it — refresh and try again.", code: "conflict" });
      }

      if (touchesCustomer) {
        const before = { name: (existing as any).customerName ?? null, phone: (existing as any).customerPhone ?? null };
        const after = { name: order.customerName ?? null, phone: order.customerPhone ?? null };
        if (customerChanged(before, after)) {
          // Awaited before the response (CLAUDE.md: audit rows on order paths must not be lost to a
          // frozen serverless function). logAudit never throws.
          await logAudit(req, "order.customer_edit", "order", id, {
            orderNumber: order.orderNumber,
            beforeName: before.name, beforePhone: before.phone,
            afterName: after.name, afterPhone: after.phone,
          });
          // First customer ever on this order → count the visit once, exactly like POST /api/orders
          // does at creation. No loyalty points, no settlement WhatsApp, no feedback (out of scope).
          // (Shop-PC local mode: CRM rows are cloud-owned; the replayed request does this.)
          const crmKey = (after.phone?.trim() || after.name?.trim());
          if (crmKey && isNewCustomerOnOrder(before, after) && process.env.BAGICHA_LOCAL_MODE !== "1") {
            const crmName = after.name ?? crmKey;
            logOrderPlaced(
              crmKey, crmName, after.phone,
              order.id, order.orderNumber, parseFloat(String(order.totalAmount))
            ).catch(e => console.warn("[CRM] logOrderPlaced (customer edit) failed:", e));
            runSegmentationForCustomer(crmKey, crmName, after.phone)
              .catch(e => console.warn("[CRM] segmentation (customer edit) failed:", e));
          }
        }
      }

      broadcast({ type: 'ORDER_UPDATE', order });
      res.json(order);
    } catch (error) {
      console.error("[order] PUT /api/orders/:id failed:", error);
      res.status(500).json({ error: "Failed to update order" });
    }
  });
```

- [ ] **Step 4: Type-check**

Run: `npm run check`
Expected: exits 0. (If `runSegmentationForCustomer`'s signature differs, open its definition with `git grep -n "export async function runSegmentationForCustomer"` and match the call in `POST /api/orders` around line 2282 exactly.)

- [ ] **Step 5: Commit**

```bash
git add server/routes.ts
git commit -m "feat(api): validate + audit customer edits on PUT /api/orders/:id, count CRM visit once

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Audit log label for `order.customer_edit`

**Files:**
- Modify: `client/src/lib/auditFormat.ts` (`ACTION_LABELS` ~line 37, `metaSummary` ~line 92)

- [ ] **Step 1: Add the label**

In `ACTION_LABELS`, directly below the `"order.payment_method_edit": …` entry, add:

```ts
  // Name/number added or corrected after the fact (Order History → Edit Order). Not money.
  "order.customer_edit":  { label: "Customer Edited", color: "bg-sky-100 text-sky-800" },
```

- [ ] **Step 2: Add the summary**

In `metaSummary`, directly above the line
`if (action === "order.payment_method_edit") return …` add:

```ts
  if (action === "order.customer_edit") {
    const who = (name: unknown, phone: unknown) =>
      [name, phone].filter((v) => typeof v === "string" && v.trim() !== "").join(" · ") || "Walk-in";
    return `${who(meta.beforeName, meta.beforePhone)} → ${who(meta.afterName, meta.afterPhone)}`;
  }
```

- [ ] **Step 3: Type-check and commit**

Run: `npm run check` — expected exit 0.

```bash
git add client/src/lib/auditFormat.ts
git commit -m "feat(audit): label and summary for order.customer_edit

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Share `openWaWindow`

**Files:**
- Create: `client/src/lib/waWindow.ts`
- Modify: `client/src/pages/POS.tsx` (function at ~line 163; imports at top)

- [ ] **Step 1: Create the shared helper**

Create `client/src/lib/waWindow.ts`:

```ts
/**
 * Points the window an E-Bill tap opened at the WhatsApp link, or opens one. false = nothing could be
 * opened (the caller then offers an "Open WhatsApp" action that runs from a fresh click).
 *
 * The caller must open `popup` with `window.open("", "_blank")` synchronously inside the tap, BEFORE
 * any await — popup blockers only allow a window opened during the user's click.
 */
export function openWaWindow(popup: Window | null, url: string): boolean {
  if (popup && !popup.closed) { popup.location.href = url; return true; }
  const w = window.open(url, "_blank");
  // Electron denies window.open() and hands the link to the system browser itself, so a null return there is
  // not "blocked".
  return !!w || !!window.electronAPI?.isElectron;
}
```

- [ ] **Step 2: Use it from POS**

In `client/src/pages/POS.tsx`, delete the local `openWaWindow` function and its doc comment (the block starting `/**\n * Points the window the E-Bill tap opened…` through the function's closing `}`), and add to the imports:

```ts
import { openWaWindow } from "@/lib/waWindow";
```

- [ ] **Step 3: Type-check and commit**

Run: `npm run check` — expected exit 0 (if `window.electronAPI` is untyped in the new file, check how `POS.tsx` gets that type: `git grep -n "electronAPI" client/src/*.d.ts client/src/types` and make sure the declaration file is global; it is used the same way in POS today).

```bash
git add client/src/lib/waWindow.ts client/src/pages/POS.tsx
git commit -m "refactor(client): move openWaWindow to lib/waWindow for reuse

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: `EditOrderDialog` component

**Files:**
- Create: `client/src/components/EditOrderDialog.tsx`

Behaviour recap (spec §2, §2a): Option A layout; centred 540 px dialog from `sm` up, bottom sheet below; fixed header/footer, scrolling body; 16 px inputs, 44 px targets; customer autocomplete from `GET /api/orders/customers`; payment buttons hand off; "Save & send" opens the popup synchronously, saves if dirty, calls the e-bill route.

- [ ] **Step 1: Write the component**

Create `client/src/components/EditOrderDialog.tsx`:

```tsx
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, MessageCircle } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { ToastAction } from "@/components/ui/toast";
// Standalone toast, not useToast() — see the note at the top of pages/Orders.tsx.
import { toast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { describeApiError } from "@/lib/apiError";
import { openWaWindow } from "@/lib/waWindow";
import { serialNum } from "@/lib/orderDisplay";
import { paymentLabel, isDueOrder } from "@shared/paymentSplit";
import { normalizeCustomerPhone, normalizeCustomerName, CUSTOMER_NAME_MAX } from "@shared/orderCustomerEdit";

const fmt = (n: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(n);

const DIRECTORY_LIMIT = 50;

interface EditOrderDialogProps {
  order: any;
  onClose: () => void;
  /** Present only when the payment method may be corrected (the row's canEditPayment). */
  onChangePayment?: () => void;
  /** Present only for an open due (the row's canSettleDue). */
  onSettleDue?: () => void;
}

/** The order's stored phone as the 10 digits the input shows, or the raw text if it isn't valid. */
function initialPhoneText(raw: unknown): string {
  const n = normalizeCustomerPhone(raw);
  if (n === null) return "";
  return n === "invalid" ? String(raw ?? "") : n;
}

export function EditOrderDialog({ order, onClose, onChangePayment, onSettleDue }: EditOrderDialogProps) {
  const qc = useQueryClient();
  const [name, setName] = useState<string>(order.customerName ?? "");
  const [phone, setPhone] = useState<string>(initialPhoneText(order.customerPhone));
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [busy, setBusy] = useState<null | "save" | "ebill">(null);

  const { data: directory } = useQuery<{ name: string; phone: string }[]>({
    queryKey: ["/api/orders/customers"],
    staleTime: 60_000,
  });

  const nameNorm = normalizeCustomerName(name);
  const phoneNorm = normalizeCustomerPhone(phone);
  const initialName = normalizeCustomerName(order.customerName ?? "");
  const initialPhone = normalizeCustomerPhone(order.customerPhone ?? "");
  const nameError = nameNorm === "too_long" ? `Keep the name under ${CUSTOMER_NAME_MAX} characters` : null;
  const phoneError = phoneNorm === "invalid" ? "Enter a 10-digit number" : null;
  const valid = !nameError && !phoneError;
  const dirty = nameNorm !== initialName || phoneNorm !== initialPhone;
  const canSend = valid && typeof phoneNorm === "string";

  const suggestions = useMemo(() => {
    const list = directory ?? [];
    const q = name.trim().toLowerCase();
    const digits = phone.replace(/\D/g, "");
    const hits = list.filter((c) =>
      (q && c.name?.toLowerCase().includes(q)) || (digits.length >= 3 && c.phone?.includes(digits)),
    );
    return (q || digits.length >= 3 ? hits : list).slice(0, DIRECTORY_LIMIT);
  }, [directory, name, phone]);

  const isDue = isDueOrder(order);
  const isPaid = order.paymentStatus === "paid";
  const paidText = isDue ? `Due ${fmt(parseFloat(order.totalAmount || "0"))}` : isPaid ? (paymentLabel(order) || "Paid") : "Not settled yet";

  /** Saves name/phone if they changed. true = saved or nothing to save. */
  const save = async (): Promise<boolean> => {
    if (!dirty) return true;
    try {
      await apiRequest("PUT", `/api/orders/${order.id}`, {
        customerName: nameNorm,
        customerPhone: phoneNorm,
      }, { idempotent: true });
      // Prefix match: the day list, ["/api/orders","all"] and this order's detail all refresh.
      qc.invalidateQueries({ queryKey: ["/api/orders"] });
      return true;
    } catch (err) {
      toast({ title: "Couldn't save the customer", description: describeApiError(err).message, variant: "destructive" });
      return false;
    }
  };

  const handleSaveOnly = async () => {
    setBusy("save");
    const ok = await save();
    setBusy(null);
    if (ok) {
      toast({ title: "Customer saved" });
      onClose();
    }
  };

  const handleSendEbill = async () => {
    // Opened during the tap, before any await, so popup blockers allow it (same as the POS E-Bill).
    let popup: Window | null = null;
    try { popup = window.open("", "_blank"); } catch { popup = null; }
    setBusy("ebill");
    try {
      if (!(await save())) { try { popup?.close(); } catch { /* ignore */ } return; }
      const res = await apiRequest("POST", `/api/orders/${order.id}/ebill`);
      const { waUrl } = await res.json();
      if (openWaWindow(popup, waUrl)) {
        toast({ title: "E-bill ready", description: "Tap Send in WhatsApp" });
      } else {
        toast({
          title: "E-bill ready",
          description: "Your browser blocked the WhatsApp window.",
          action: <ToastAction altText="Open WhatsApp" onClick={() => window.open(waUrl, "_blank")}>Open WhatsApp</ToastAction>,
        });
      }
      onClose();
    } catch (err) {
      try { popup?.close(); } catch { /* ignore */ }
      toast({ title: "E-bill not sent", description: describeApiError(err).message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const where = order.tableNumber ? `Table ${order.tableNumber}` : (order.orderType ?? "").replace("-", " ");
  const when = new Date(order.createdAt).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });

  const inputClass =
    "h-12 w-full rounded-xl border bg-[var(--paper-0)] px-3.5 text-base text-[var(--text-strong)] outline-none focus:border-[var(--green-600)] focus:ring-2 focus:ring-[var(--green-200)]";

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent
        className={[
          "p-0 gap-0 flex flex-col overflow-hidden",
          // phone: bottom sheet
          "max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:translate-x-0 max-sm:translate-y-0",
          "max-sm:w-full max-sm:max-w-none max-sm:rounded-t-2xl max-sm:rounded-b-none max-sm:max-h-[92dvh]",
          // tablet / desktop: centred dialog
          "sm:max-w-[540px] sm:max-h-[90vh]",
        ].join(" ")}
        style={{ background: "var(--paper-0)", border: "1px solid var(--line)", boxShadow: "var(--shadow-lg)" }}
      >
        {/* Header (fixed). The Dialog's own × sits top-right, hence pr-14. */}
        <div className="shrink-0 px-5 pt-5 pb-4 pr-14 border-b" style={{ background: "var(--paper-50)", borderColor: "var(--line)" }}>
          <DialogTitle className="font-[var(--font-display)] text-2xl font-semibold" style={{ fontFamily: "var(--font-display)", color: "var(--text-strong)" }}>
            Edit Order {serialNum(order.id)}
          </DialogTitle>
          <DialogDescription asChild>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] capitalize" style={{ color: "var(--text-2)" }}>
              <span>{where}</span><span aria-hidden="true">·</span><span className="normal-case">{when}</span><span aria-hidden="true">·</span>
              <span className="font-bold" style={{ color: "var(--text-strong)" }}>{fmt(parseFloat(order.totalAmount || "0"))}</span>
              {isDue ? (
                <span className="normal-case rounded-full px-2 py-0.5 text-[11px] font-bold bg-amber-100 text-amber-800">Due</span>
              ) : isPaid ? (
                <span className="normal-case rounded-full px-2 py-0.5 text-[11px] font-bold" style={{ background: "var(--green-100)", color: "var(--green-900)" }}>Paid</span>
              ) : null}
            </div>
          </DialogDescription>
        </div>

        {/* Body (scrolls) */}
        <div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar px-5 py-5 space-y-6">
          {/* 1 · Customer */}
          <section className="space-y-3">
            <h2 className="text-xs font-bold uppercase tracking-[0.1em]" style={{ color: "var(--text-2)" }}>1 · Customer</h2>
            <div className="relative space-y-1.5">
              <label htmlFor="eo-name" className="text-[13px] font-semibold" style={{ color: "var(--text-1)" }}>Name</label>
              <input
                id="eo-name"
                value={name}
                autoComplete="off"
                onChange={(e) => { setName(e.target.value); setShowSuggestions(true); }}
                onFocus={() => setShowSuggestions(true)}
                onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
                className={inputClass}
                style={{ borderColor: nameError ? "var(--danger)" : "var(--line-strong)" }}
                aria-invalid={!!nameError}
              />
              {nameError && <p className="text-xs" style={{ color: "var(--danger)" }}>{nameError}</p>}
              {showSuggestions && suggestions.length > 0 && (
                // preventDefault on mousedown: pressing the scrollbar would otherwise blur the input and
                // close the list mid-scroll (CLAUDE.md, POS customer autocomplete).
                <div
                  onMouseDown={(e) => e.preventDefault()}
                  className="absolute left-0 right-0 top-full z-20 mt-1 max-h-56 overflow-y-auto custom-scrollbar rounded-xl border bg-[var(--paper-0)]"
                  style={{ borderColor: "var(--line)", boxShadow: "var(--shadow-md)" }}
                >
                  {suggestions.map((c) => (
                    <button
                      key={`${c.phone}|${c.name}`}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => { setName(c.name ?? ""); setPhone(initialPhoneText(c.phone)); setShowSuggestions(false); }}
                      className="flex min-h-[44px] w-full items-center justify-between gap-3 px-3.5 text-left text-sm hover:bg-[var(--paper-100)]"
                    >
                      <span className="truncate font-medium" style={{ color: "var(--text-strong)" }}>{c.name}</span>
                      <span className="shrink-0 font-mono text-xs" style={{ color: "var(--text-2)" }}>{c.phone}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="space-y-1.5">
              <label htmlFor="eo-phone" className="text-[13px] font-semibold" style={{ color: "var(--text-1)" }}>WhatsApp number</label>
              <div
                className="flex h-12 overflow-hidden rounded-xl border-2 focus-within:ring-2 focus-within:ring-[var(--green-200)]"
                style={{ borderColor: phoneError ? "var(--danger)" : "var(--green-600)" }}
              >
                <span className="flex items-center border-r px-3 text-sm font-semibold" style={{ background: "var(--green-50)", color: "var(--green-900)", borderColor: "var(--green-200)" }}>+91</span>
                <input
                  id="eo-phone"
                  value={phone}
                  inputMode="tel"
                  autoComplete="off"
                  onChange={(e) => setPhone(e.target.value)}
                  className="min-w-0 flex-1 bg-[var(--paper-0)] px-3.5 text-base outline-none"
                  style={{ color: "var(--text-strong)" }}
                  aria-invalid={!!phoneError}
                />
              </div>
              {phoneError
                ? <p className="text-xs" style={{ color: "var(--danger)" }}>{phoneError}</p>
                : <p className="text-xs" style={{ color: "var(--text-2)" }}>Saved on this order and added to the customer list.</p>}
            </div>
          </section>

          {/* 2 · Payment */}
          <section className="space-y-2.5">
            <h2 className="text-xs font-bold uppercase tracking-[0.1em]" style={{ color: "var(--text-2)" }}>2 · Payment</h2>
            <div className="flex flex-col gap-3 rounded-2xl border px-4 py-3 sm:flex-row sm:items-center" style={{ background: "var(--paper-50)", borderColor: "var(--line)" }}>
              <span className={`flex-1 text-[15px] font-semibold ${isDue ? "text-amber-800" : ""}`} style={isDue ? undefined : { color: "var(--text-strong)" }}>{paidText}</span>
              {onSettleDue ? (
                <button type="button" onClick={onSettleDue} disabled={!!busy}
                  className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-amber-400 bg-amber-50 px-4 text-sm font-semibold text-amber-900 disabled:opacity-50">
                  <Lock className="h-3.5 w-3.5" aria-hidden="true" /> Settle due
                </button>
              ) : onChangePayment ? (
                <button type="button" onClick={onChangePayment} disabled={!!busy}
                  className="flex h-11 items-center justify-center gap-1.5 rounded-xl border bg-[var(--paper-0)] px-4 text-sm font-semibold disabled:opacity-50"
                  style={{ borderColor: "var(--line-strong)", color: "var(--green-800)" }}>
                  <Lock className="h-3.5 w-3.5" aria-hidden="true" /> Change method
                </button>
              ) : null}
            </div>
          </section>

          {/* 3 · E-bill — on desktop the main button lives here; on a phone it is in the fixed footer. */}
          <section className="hidden sm:block space-y-2.5">
            <h2 className="text-xs font-bold uppercase tracking-[0.1em]" style={{ color: "var(--text-2)" }}>3 · E-bill</h2>
            <SendButton canSend={canSend} busy={busy} onClick={handleSendEbill} />
            <p className="text-center text-xs" style={{ color: "var(--text-2)" }}>Saves name and number, then opens WhatsApp with the bill ready. Tap Send there.</p>
          </section>
        </div>

        {/* Footer (fixed) */}
        <div className="shrink-0 border-t px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] flex flex-col gap-2 sm:flex-row sm:justify-end" style={{ borderColor: "var(--line)" }}>
          <div className="sm:hidden"><SendButton canSend={canSend} busy={busy} onClick={handleSendEbill} /></div>
          <button type="button" onClick={onClose} disabled={!!busy}
            className="hidden sm:flex h-11 items-center rounded-xl border bg-[var(--paper-0)] px-5 text-sm font-semibold disabled:opacity-50"
            style={{ borderColor: "var(--line-strong)", color: "var(--text-1)" }}>
            Cancel
          </button>
          <button type="button" onClick={handleSaveOnly} disabled={!dirty || !valid || !!busy}
            className="flex h-11 items-center justify-center rounded-xl border px-5 text-sm font-bold disabled:opacity-40"
            style={{ background: "var(--green-50)", borderColor: "var(--green-800)", color: "var(--green-900)" }}>
            {busy === "save" ? "Saving…" : "Save only"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SendButton({ canSend, busy, onClick }: { canSend: boolean; busy: null | "save" | "ebill"; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!canSend || !!busy}
      title={canSend ? undefined : "Enter the customer's 10-digit WhatsApp number first"}
      className="flex h-14 w-full items-center justify-center gap-2.5 rounded-2xl text-base font-bold disabled:opacity-45"
      style={{ background: "var(--green-800)", color: "var(--text-on-green)", boxShadow: canSend ? "var(--shadow-green)" : "none" }}
    >
      <MessageCircle className="h-5 w-5" aria-hidden="true" />
      {busy === "ebill" ? "Opening WhatsApp…" : "Save & send e-bill on WhatsApp"}
    </button>
  );
}
```

- [ ] **Step 2: Type-check**

Run: `npm run check`
Expected: exit 0. If `DialogDescription asChild` is rejected, check `client/src/components/ui/dialog.tsx` exports `DialogDescription` as a Radix `Description` forwardRef (it accepts `asChild`); if it does not, replace `<DialogDescription asChild><div …>` with `<div …>` and leave `DialogDescription` out of the import. `--danger` must exist in `client/src/index.css` (`git grep -n -- "--danger" client/src/index.css`); POS already uses it.

- [ ] **Step 3: Commit**

```bash
git add client/src/components/EditOrderDialog.tsx
git commit -m "feat(orders): EditOrderDialog — customer details, payment hand-off, e-bill (bottom sheet on phone)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Pencil button on Order History rows

**Files:**
- Modify: `client/src/pages/Orders.tsx` (imports line 11 + new import; `OrderDetailRow` state ~line 62; right cluster ~line 230; dialog mounts ~line 440)

- [ ] **Step 1: Imports**

Change the lucide import on line 11 to include `Pencil`:

```ts
import { Plus, RefreshCw, ChevronDown, ChevronUp, User, Phone, ShoppingBag, Search, X, Printer, Pencil } from "lucide-react";
```

Below `import { DueSettleDialog } from "@/components/DueSettleDialog";` add:

```ts
import { EditOrderDialog } from "@/components/EditOrderDialog";
```

- [ ] **Step 2: Row state**

In `OrderDetailRow`, below `const [settlingDue, setSettlingDue] = useState(false);` add:

```ts
  const [editingOrder, setEditingOrder] = useState(false);
```

- [ ] **Step 3: The pencil**

In the summary row's right cluster, directly AFTER the status `<div onClick={(e) => e.stopPropagation()}> … </div>` block and BEFORE the `<motion.div whileTap={{ scale: 0.85 }}>` chevron, insert:

```tsx
          {order.status !== "cancelled" && (
            <button
              type="button"
              aria-label={`Edit order ${serialNum(order.id)}`}
              title="Customer, payment, e-bill"
              onClick={(e) => { e.stopPropagation(); setEditingOrder(true); }}
              className="flex h-11 w-11 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-xl border transition-colors hover:bg-[var(--green-50)]"
              style={{ borderColor: "var(--line)", background: "var(--paper-0)", color: "var(--green-800)" }}
            >
              <Pencil className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
```

(The cluster already has `max-sm:w-full` and the amount block has `max-sm:mr-auto`, so on a phone the status select, pencil and chevron sit at the right end of their own line.)

- [ ] **Step 4: Mount the dialog only while open, with the payment hand-off**

Next to the existing `{editingPayment && (…)}` / `{settlingDue && (…)}` mounts, add:

```tsx
      {editingOrder && (
        <EditOrderDialog
          order={order}
          onClose={() => setEditingOrder(false)}
          // Close this dialog first, then open the PIN dialog — two stacked Radix dialogs plus a
          // PinGuard is exactly the setup CLAUDE.md warns loses taps.
          onChangePayment={canEditPayment ? () => { setEditingOrder(false); setEditingPayment(true); } : undefined}
          onSettleDue={canSettleDue ? () => { setEditingOrder(false); setSettlingDue(true); } : undefined}
        />
      )}
```

- [ ] **Step 5: Type-check and commit**

Run: `npm run check` — expected exit 0.

```bash
git add client/src/pages/Orders.tsx
git commit -m "feat(orders): pencil on each Order History row opens Edit Order

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Cancel order button on the POS phone layout

**Files:**
- Modify: `client/src/pages/POS.tsx` (compact cart-panel header, the `{compact && (` block ~line 2907)

- [ ] **Step 1: Icon-only Clear when a saved order is open, plus the Cancel order button**

In the `{compact && ( … )}` header, replace the existing Clear block:

```tsx
              {hasItems && (
                <button type="button" disabled={isOff("clearCart")}
                  onClick={() => go("clearCart", "Clear All Items", handleClearAll)}
                  className="h-[34px] px-2 flex items-center gap-1 text-[11.5px] font-bold disabled:opacity-40 disabled:cursor-not-allowed"
                  style={{ color: "var(--danger)" }}>
                  <Trash2 className="w-[13px] h-[13px]" />Clear
                  {activeRole === "staff" && <Lock className="w-2.5 h-2.5" />}
                </button>
              )}
```

with:

```tsx
              {hasItems && (
                <button type="button" disabled={isOff("clearCart")}
                  onClick={() => go("clearCart", "Clear All Items", handleClearAll)}
                  // Icon-only while "Cancel order" is shown, so both fit a 360 px phone header.
                  aria-label="Clear all items"
                  className="h-[34px] px-2 flex items-center gap-1 text-[11.5px] font-bold disabled:opacity-40 disabled:cursor-not-allowed"
                  style={{ color: "var(--danger)" }}>
                  <Trash2 className="w-[13px] h-[13px]" />{!activeOrderId && "Clear"}
                  {activeRole === "staff" && <Lock className="w-2.5 h-2.5" />}
                </button>
              )}
              {/* The desktop Actions menu (and its Cancel Order) lives in the md+ top bar, so a phone had no
                  direct way to cancel. Same gate, PIN, reason and confirm dialog as the desktop item. Only for a
                  saved order; compact already excludes Section POS. */}
              {activeOrderId && (
                <button type="button" disabled={isOff("cancelOrder")}
                  onClick={() => go("cancelOrder", "Cancel Order", () => setShowCancelConfirm(true))}
                  className="relative h-[34px] px-2 flex items-center gap-1 text-[11.5px] font-bold disabled:opacity-40 disabled:cursor-not-allowed after:absolute after:inset-x-0 after:-inset-y-[5px] after:content-['']"
                  style={{ color: "var(--danger)" }}>
                  <X className="w-[13px] h-[13px]" aria-hidden="true" />Cancel order
                  {isOff("cancelOrder") && <Lock className="w-2.5 h-2.5" />}
                </button>
              )}
```

(`X`, `Trash2`, `Lock` are already imported in `POS.tsx`; `go`, `isOff`, `setShowCancelConfirm`, `activeOrderId` are in scope in this component.)

- [ ] **Step 2: Type-check and commit**

Run: `npm run check` — expected exit 0.

```bash
git add client/src/pages/POS.tsx
git commit -m "feat(pos): Cancel order button in the phone cart header

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Verify end to end

**Files:** none changed (unless a bug is found — fix it in the task that owns the file, re-run, commit).

- [ ] **Step 1: Pure checks**

Run: `npm run check && npm run test:pure`
Expected: both exit 0.

- [ ] **Step 2: Start a dev server on a private Pusher channel (so the shop's live host prints nothing)**

PowerShell:

```powershell
$env:PUSHER_CHANNEL="private-bagicha-dev-$(Get-Random)"; npm run dev
```

Run it in the background. Do NOT set `BACKGROUND_JOBS=on`. Log in with the dev login in `.claude.local.md`. If no working login exists, stop and ask the user.

- [ ] **Step 3: Make a throwaway order**

In the POS (pickup mode, `/pos?mode=pickup`), add one cheap item, no customer, Save, then settle it Cash. Note its order id `#N` from the cart header.
Then mark it as a test order so cleanup can match it (single transaction, after a `backups/` snapshot via `node scripts/backup-full-db-local.mjs`):

```sql
BEGIN; UPDATE orders SET order_number = 'ZZTEST-EB1', notes = 'ZZTEST e-bill dialog' WHERE id = <N>; COMMIT;
```

- [ ] **Step 4: Desktop checks (Playwright MCP; fall back to chrome-devtools MCP on CONNECT_TIMEOUT)**

On `/orders`:
1. Row `#N` shows a pencil; a cancelled order shows none.
2. Pencil opens "Edit Order #N" centred, ~540 px wide; Payment row says "Cash ₹…" with **Change method**.
3. Type phone `12345` → "Enter a 10-digit number", Send + Save disabled.
4. Name `ZZTEST Customer`, phone `98765 43210` → **Save only** → toast "Customer saved"; row now shows the name and `9876543210`.
5. Reopen, **Save & send e-bill on WhatsApp** → a new tab opens on `https://wa.me/919876543210?text=…` whose text contains `Name: ZZTEST Customer`. Close that tab (never press Send).
6. Reopen → **Change method** → Edit dialog closes, the payment-method dialog opens and asks for a PIN on save. Cancel it.
7. Admin → Audit Log shows a "Customer Edited" row: `Walk-in → ZZTEST Customer · 9876543210`.

Wait ~0.5 s before each screenshot (dialog animations).

- [ ] **Step 5: Phone checks at 375×667 and 390×844**

1. Orders page: no horizontal scroll; pencil is 44×44 at the right of its line.
2. Dialog is a bottom sheet, full width; the Send button sits in the footer and is visible without scrolling; the body scrolls; focusing an input does not zoom (16 px font).
3. POS: open `#N`'s pickup order? It is settled — instead create a second throwaway pickup order (`ZZTEST-EB2`, unsettled, saved). Cart tab header shows the bin icon (no "Clear" text) and **Cancel order**. Tap it → Cancel Order dialog → reason "ZZTEST" (+ PIN if asked) → order cancelled.
4. A new empty pickup cart (no saved order) shows no Cancel order button and "Clear" with text once an item is added.

- [ ] **Step 6: Clean up the shared DB**

Snapshot first (`node scripts/backup-full-db-local.mjs`), then one transaction deleting only the `ZZTEST-` orders' rows and restoring the order-id sequence (CLAUDE.md recipe):

```sql
BEGIN;
SET LOCAL lock_timeout = '3s';
DELETE FROM order_items  WHERE order_id IN (SELECT id FROM orders WHERE order_number LIKE 'ZZTEST-%' AND notes LIKE 'ZZTEST%');
DELETE FROM kot_tickets  WHERE order_id IN (SELECT id FROM orders WHERE order_number LIKE 'ZZTEST-%' AND notes LIKE 'ZZTEST%');
DELETE FROM print_jobs   WHERE order_id IN (SELECT id FROM orders WHERE order_number LIKE 'ZZTEST-%' AND notes LIKE 'ZZTEST%');
DELETE FROM stock_movements WHERE order_id IN (SELECT id FROM orders WHERE order_number LIKE 'ZZTEST-%' AND notes LIKE 'ZZTEST%');
DELETE FROM audit_logs   WHERE entity_type = 'order' AND entity_id IN (SELECT id::text FROM orders WHERE order_number LIKE 'ZZTEST-%' AND notes LIKE 'ZZTEST%');
DELETE FROM orders       WHERE order_number LIKE 'ZZTEST-%' AND notes LIKE 'ZZTEST%';
LOCK TABLE orders IN SHARE ROW EXCLUSIVE MODE;
SELECT setval(pg_get_serial_sequence('orders','id'), (SELECT max(id) FROM orders));
COMMIT;
```

Before running, check each table name/column exists (`\d print_jobs`, `\d stock_movements`) and drop any line whose column differs. Also remove any `customer_events` / `customers_master` row created for `9876543210` by the CRM visit — check first with `SELECT * FROM customers_master WHERE phone LIKE '%9876543210'` and delete only rows created today with name `ZZTEST Customer`. Stop the dev server. Delete any screenshot PNGs written to the repo root.

---

### Task 9: CLAUDE.md note

**Files:**
- Modify: `CLAUDE.md` (Accountability section, after the "Settle a due from the Orders page" bullet; POS Page section, after the "Actions menu also shows for pickup/delivery" bullet)

- [ ] **Step 1: Accountability bullet**

Add after the `settle-due` bullet:

```markdown
- **Edit Order (Order History pencil, `EditOrderDialog.tsx`).** Any staff can add/correct an order's customer name + WhatsApp number on any non-cancelled order — settled ones too — and send its e-bill (`POST /api/orders/:id/ebill`, the same manual `wa.me` hand-off as POS). Saves through `PUT /api/orders/:id`, which now normalizes the phone to 10 digits (`shared/orderCustomerEdit.ts`, `400 bad_phone`), caps the name at 80, refuses a cancelled order, logs `order.customer_edit` (before/after, awaited) and — only when the order had no customer before — records ONE CRM visit (`logOrderPlaced` + segmentation; skipped in local mode). No loyalty points, no settlement WhatsApp. The dialog's Change method / Settle due buttons close it and open the existing PIN dialogs (never stack them). Below `sm` it is a bottom sheet with the Send button in the fixed footer. `scripts/verify-order-customer-edit.ts`.
```

- [ ] **Step 2: POS bullet**

Add after the "Actions menu also shows for pickup/delivery" bullet:

```markdown
- **Phone layout has its own Cancel order button** (compact cart header, saved orders only): the Actions menu is `md+`-only. Same `go("cancelOrder")` gate/PIN/reason/confirm dialog; Clear turns icon-only beside it so both fit 360 px.
```

- [ ] **Step 3: Commit**

```bash
git add CLAUDE.md
git commit -m "docs(claude-md): Edit Order dialog and POS mobile cancel

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

`CLAUDE.md` also has an unrelated uncommitted change (lease-owner work) — use `git add -p CLAUDE.md` and stage only your two hunks.

---

## Self-review (done while writing)

- Spec §1 entry point → Task 6. §2 dialog → Task 5. §2a mobile → Task 5 classes + Task 6 pencil size + Task 8 step 5. §2b POS cancel → Task 7. §3 server → Tasks 1–2. Audit label → Task 3. Testing → Tasks 1, 8. Out-of-scope items are not built.
- Names used consistently: `normalizeCustomerPhone`, `normalizeCustomerName`, `isNewCustomerOnOrder`, `customerChanged`, `CUSTOMER_NAME_MAX`, `openWaWindow`, `EditOrderDialog` props `order / onClose / onChangePayment / onSettleDue`.
- Check count in Task 1 = 13 phone + 6 name + 6 new-customer + 4 changed = 29.
