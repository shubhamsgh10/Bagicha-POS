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

/**
 * Order History → pencil. Add or correct the customer on any non-cancelled order (settled too), hand off
 * to the PIN-gated payment dialogs, and send the e-bill on WhatsApp. Centred dialog from `sm` up; a
 * bottom sheet on a phone, with the Send button in the fixed footer.
 */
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
  const paidText = isDue
    ? `Due ${fmt(parseFloat(order.totalAmount || "0"))}`
    : isPaid ? (paymentLabel(order) || "Paid") : "Not settled yet";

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
  const when = new Date(order.createdAt).toLocaleString("en-IN", {
    day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata",
  });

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
          <DialogTitle className="text-2xl font-semibold" style={{ fontFamily: "var(--font-display)", color: "var(--text-strong)" }}>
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
              <label htmlFor="eo-name" className="block text-[13px] font-semibold" style={{ color: "var(--text-1)" }}>Name</label>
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
              <label htmlFor="eo-phone" className="block text-[13px] font-semibold" style={{ color: "var(--text-1)" }}>WhatsApp number</label>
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
