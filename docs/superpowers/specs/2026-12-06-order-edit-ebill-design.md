# Edit Order dialog on Order History (customer details + e-bill after settle), and Cancel Order on POS mobile

Date: 2026-12-06 · Status: approved design, awaiting spec review
Mockups: https://claude.ai/artifact/3SVH1QD6JwmUP8a3doGiu7 (Option A chosen)

## Problem

A customer sometimes asks for an e-bill after their order is already settled. Today the only
E-Bill button is in the POS cart, which needs the order open, and a settled order often has no
customer name or phone. Staff need a place to add the customer's details to a finished order and
send the bill on WhatsApp.

## What already exists (reused, not rebuilt)

- `POST /api/orders/:id/ebill` (`server/routes.ts`) builds the WhatsApp text from the saved order
  (`buildEbillText`, persisted totals, table section) and returns `{ text, phone, waUrl }`. It sends
  nothing, works on paid orders, refuses cancelled ones (`409 cancelled`) and needs a valid phone on
  the order (`400 bad_phone`).
- `PUT /api/orders/:id` accepts `customerName` / `customerPhone` through `orderUpdateAllowlist`
  (`shared/orderMutation.ts`), on paid orders too, via `storage.updateOrderIfState`.
- `PaymentMethodDialog` (Change method) and `DueSettleDialog` (Settle due) with their manager PIN,
  and `Orders.tsx`'s existing `canEditPayment` / `canSettleDue` conditions.
- The customer list (POS autocomplete `storage.getCustomerDirectory`, Customers page
  `getCustomerOrderHistory`) is derived from `orders.customerName/customerPhone`, so saving the
  customer on the order is what puts them on the list.

## Design

### 1. Entry point (Orders page)

- A pencil button (44×44, `aria-label="Edit order #N"`) at the right end of every Order History
  row in `OrderDetailRow`, after the status select, before the chevron. Visible on phone layouts too.
  `stopPropagation` so it doesn't expand the row.
- Hidden for `status === "cancelled"`.
- No role or PIN check: any signed-in user can open it.
- Opens `EditOrderDialog`, mounted only while open (same rule as `PaymentMethodDialog` — never a
  closed dialog per row; see CLAUDE.md "Orders.tsx must stay cheap"). No `useToast()` inside the row.

### 2. `EditOrderDialog` (new: `client/src/components/EditOrderDialog.tsx`)

Props: `{ order, open, onOpenChange, onChangePayment?, onSettleDue? }`.

- **Header:** order serial, table (with section) or order type, time, total, Paid / Due badge.
- **1 · Customer:** Name input; WhatsApp number input with a fixed `+91` prefix. Prefilled from the
  order. Same past-customer autocomplete as the POS (`/api/customers/directory` data, scrollable
  dropdown with `onMouseDown={e => e.preventDefault()}` per CLAUDE.md's autocomplete rule).
- **2 · Payment:** read-only label from `paymentLabel(order)` (or "Due ₹X"). Buttons:
  - "Change method" when the row's existing `canEditPayment` is true → closes this dialog and opens
    `PaymentMethodDialog`.
  - "Settle due" when `canSettleDue` is true → closes this dialog and opens `DueSettleDialog`.
  - Neither shown otherwise (e.g. an older paid day). PIN handling stays inside those dialogs.
  Closing first avoids stacking two Radix dialogs (and the PinGuard stacking rules in CLAUDE.md).
- **3 · E-bill:** primary button "Save & send e-bill on WhatsApp".
  - Disabled until the phone has 10 digits (after stripping spaces / `+91` / a leading `0`).
  - On tap: open `about:blank` window synchronously (popup-blocker-safe, same as POS E-Bill) →
    save (step below) if name/phone changed → `POST /api/orders/:id/ebill` → point the window at
    `waUrl`. If no window could be opened, toast with an "Open WhatsApp" action. On error, close the
    blank window and show the server's message.
- **Footer:** Cancel, "Save only" (disabled when nothing changed).
- Save = `PUT /api/orders/:id` with `{ customerName, customerPhone }` (trimmed; phone sent as the
  10 digits). After save, invalidate the order queries via `useQueryClient()` (not the module-level
  client — see CLAUDE.md's Vite duplicate-module note) including `["/api/orders","all"]`'s
  incremental sync (`updatedAt` must move, which `updateOrderIfState` already does — verify).

### 2a. Mobile layout (required)

Staff mostly use phones, so the dialog must work at 360–414 px wide:

- Below `sm` (640 px) the dialog is a **bottom sheet**: full width, rounded top corners only,
  `max-height: 92dvh`. The header and footer stay fixed and the three sections scroll between them.
  From `sm` up it is the centred 540 px dialog from the mockup.
- On a phone the primary "Save & send e-bill on WhatsApp" button sits in the fixed footer, full width,
  with "Save only" beside or above it, so it is always reachable without scrolling. Cancel is the
  header's × button.
- Inputs use a 16 px font (stops iOS Safari zooming in on focus); every button and input is at
  least 44 px tall; the phone input uses `inputmode="tel"`.
- The customer autocomplete dropdown fits within the sheet's width and scrolls.
- The Payment row stacks the label above its button below `sm`.
- In the Order History row the pencil sits in the right-hand cluster that already wraps onto its
  own line on a phone (`max-sm:w-full`), at the far right.
- Verified at 375×667 and 390×844 as well as desktop.

### 2b. Cancel Order on POS mobile

Today the POS **Actions** menu (Move / Merge / Recall / **Cancel Order**) lives in the desktop top-bar
cluster (`hidden md:flex`), so on a phone the only way to cancel is the small "✕ Cancel Order
instead" link inside the Settle dialog.

- Add a **"Cancel order"** button to the phone cart-panel header (`compact` header in `POS.tsx`, next
  to Open item and Clear), shown only when the cart is a **saved order** (`activeOrderId`) and not in
  Section POS (same as desktop).
- It calls exactly what the desktop menu item does:
  `go("cancelOrder", "Cancel Order", () => setShowCancelConfirm(true))` — the same permission gate,
  PIN, required reason, and the existing Cancel Order confirm dialog. No server change.
- Shows a lock icon and is disabled when `isOff("cancelOrder")`, like the desktop item.
- To fit a 360 px header, when "Cancel order" is shown the **Clear** button becomes icon-only (trash
  icon, `aria-label="Clear all items"`). With no saved order the header is unchanged.
- Danger styling (red text, `var(--danger)`), 34 px tall like its neighbours, with a 44 px tap area.
- Move Table / Merge Table / Recall Held stay desktop-only (not requested).

### 3. Server changes (`PUT /api/orders/:id`)

Pure rules in a new `shared/orderCustomerEdit.ts`:

- `normalizeCustomerPhone(raw): string | null | "invalid"` — empty → `null`; strip non-digits,
  drop a leading `91` from 12 digits or `0` from 11; exactly 10 digits → those digits; anything else
  → `"invalid"`.
- `isNewCustomerOnOrder(before, after): boolean` — true when the order had neither name nor phone
  before and has one now.

Route behaviour, only when `customerName` or `customerPhone` is in the body:

1. Phone `"invalid"` → `400 { error: "Enter a 10-digit WhatsApp number", code: "bad_phone" }`.
   Name trimmed, max 80 chars.
2. Refuse a cancelled order for customer edits (`409 cancelled`).
3. After the conditional write succeeds:
   - `logAudit(req, "order.customer_edit", "order", id, { before: {name, phone}, after: {name, phone} })`,
     awaited before the response (CLAUDE.md audit rule); skipped when nothing actually changed.
   - If `isNewCustomerOnOrder` and not `BAGICHA_LOCAL_MODE`: `logOrderPlaced(...)` +
     `runSegmentationForCustomer(...)`, fire-and-forget exactly as `POST /api/orders` does, so the
     CRM counts the visit once.
   - No loyalty points, no settlement WhatsApp, no feedback scheduling.
4. Status-only PUTs (`Orders.tsx` status select) behave exactly as today.

`client/src/lib/auditFormat.ts`: add `order.customer_edit` label ("Customer edited") and a
summary ("Walk-in → Rohit Verma · 98765 43210").

### 4. Out of scope

- Awarding loyalty points or sending the welcome message when a customer is added after settle.
- Sending automatically through the WhatsApp driver (staff still press Send in WhatsApp).
- Editing items, amounts or discounts from this dialog.
- The Billing page.

## Error handling

- Save fails → toast with the server's message; dialog stays open with the typed values.
- `409 conflict` from `updateOrderIfState` → toast "This order changed — reopen it", refresh.
- E-bill route `503` (settings unavailable) / `400 bad_phone` / `409 cancelled` → message shown,
  blank window closed.

## Testing

- `scripts/verify-order-customer-edit.ts` (DB-free, added to `test:pure`): phone normalization
  cases (10 digits, `+91 …`, `091…`, `9187654321`, 9 digits, letters, empty) and
  `isNewCustomerOnOrder` cases.
- `npm run check`.
- Browser check against a throwaway `ZZTEST-` order (shared production DB rules from CLAUDE.md):
  pencil opens dialog; Save only persists name/phone and appears in Order History; e-bill opens
  WhatsApp URL; Change method / Settle due still ask for the PIN; audit row appears; repeat at
  375×667 (bottom sheet, footer reachable, no horizontal scroll). POS at 375 px: open a saved
  test order → Cancel order appears in the cart header → reason + PIN → order cancelled, table
  freed; a new unsaved cart shows no Cancel button. Delete the test
  order and restore the `orders.id` sequence afterwards. Server restart needed (no hot reload).
