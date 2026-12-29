export interface PrinterConfig {
  id: string;
  name: string;
  type: "network" | "usb";
  ip?: string;
  port?: number;
  vendorId?: number;
  productId?: number;
  /** Windows spooler queue name (from PnP); required for USB print on Windows. */
  windowsQueueName?: string;
  width?: number;
}

export interface KOTPrintSettings {
  enabled: boolean;
  printModifiedKOT: boolean;
  printModifiedItemsOnly: boolean;
  printCancelledKOT: boolean;
  printAddons: boolean;
  showDuplicateWatermark: boolean;
  printDeletedItems: boolean;
  printDeletedSeparate: boolean;
  printOnTableMove: boolean;
  kotPrinterId: string | null;
  autoKOTPrint: boolean;
  autoKOTDebounceMs: number;
  kotNumbering: boolean;
  /**
   * "image" (default) draws the ticket as a bitmap in a proportional sans-serif (shared/print/kotImage.ts);
   * "text" prints it with the printer's built-in fixed-width font. An image ticket that cannot be drawn
   * (unsupported character, absurd length) falls back to "text" for that one ticket.
   */
  kotStyle?: "image" | "text";
  /** categoryId (stringified) -> printerId; absent/null = fall back to kotPrinterId. */
  categoryPrinterOverrides?: Record<string, string | null>;
  /** One KOT ticket per kitchen station (a chef = a set of categories). Off = one ticket per printer, as before. */
  kitchenStations?: KitchenStationsSettings;
  /** Categories / menu items that never go on any KOT nor on the Kitchen screen (still billed). */
  skipKot?: SkipKotSettings;
}

export interface KitchenStation {
  id: string;
  name: string;
  categoryIds: number[];
}

export interface KitchenStationsSettings {
  enabled: boolean;
  /** Print order = list order; the General ticket prints last. A category in two stations belongs to the first. */
  stations: KitchenStation[];
  /** Header of the ticket for items whose category is in no station. */
  generalName: string;
}

export interface SkipKotSettings {
  categoryIds: number[];
  itemIds: number[];
}

/** A quick-POS section (e.g. "South Indian"): filtered menu + optional dedicated bill printer. */
export interface PosSection {
  id: string;
  name: string;
  categoryIds: number[];
  /** Bill printer for orders made entirely of this section's items; null/absent = global billPrinterId. */
  billPrinterId?: string | null;
}

export interface BillPrintSettings {
  taxDisplay: "none" | "category-wise";
  itemPriceMode: "exclusive" | "inclusive";
  showBackwardTax: boolean;
  showDuplicate: boolean;
  showCustomerPayment: boolean;
  showKotAsToken: boolean;
  showAddons: boolean;
  mergeDuplicateItems: boolean;
  showOrderBarcode: boolean;
  showQuantityBreakdown: boolean;
  billPrinterId: string | null;
  showLogo: boolean;
  showFssai: boolean;
  showRoundOff: boolean;
  showNameField: boolean;
}

export interface PrintConfigSettings {
  printers: PrinterConfig[];
  kot: KOTPrintSettings;
  bill: BillPrintSettings;
}

/** Payload returned by API for local/Electron print execution. */
export interface PrintJob {
  printerId: string;
  encoding: "escpos-base64";
  data: string;
  /** Present when the Electron queue should ack after successful print. */
  orderId?: number;
  ackType?: "kot" | "bill";
  /** Present when this job was also persisted as a print_jobs row for remote (PRINT_JOB broadcast) dispatch. */
  jobId?: number;
  /** "cloud" when `jobId` is a cloud print_jobs row seen from the shop PC's local server (shared/printJobOrigin.ts). */
  origin?: "cloud";
}

/** One ticket's exact ESC/POS bytes, for the browser-print fallback to render (see escposInterpret.ts). */
export interface BrowserPayload {
  encoding: "escpos-base64";
  /** The ESC/POS buffer the thermal printer would have received, base64. */
  data: string;
  /** The printer's column count (48 for an 80 mm roll, 32 for 58 mm). */
  width: number;
}

export interface PrintApiResponse {
  printed?: boolean;
  printJob?: PrintJob;
  /** All jobs produced by this print (one per routed printer). `printJob` stays = first element for compat. */
  printJobs?: PrintJob[];
  browserPrint?: boolean;
  /**
   * Bill requests that fall back to browser printing: the exact ESC/POS bytes the thermal printer
   * would have received (base64) plus its column width. The client renders THESE (see
   * shared/print/escposInterpret.ts) so the fallback bill matches the real one — it never builds
   * its own layout. Absent for non-fallback responses.
   */
  browserPayload?: BrowserPayload;
  /**
   * KOT requests that fall back to browser printing: one entry per ticket the thermal printer(s)
   * would have printed (category routing can split one tap into several), in print order. Same
   * contract as `browserPayload`; the client prints each as its own page.
   */
  browserPayloads?: BrowserPayload[];
  reason?: string;
  isDelta?: boolean;
  reprint?: boolean;
  orderNumber?: string;
  tableNumber?: string | null;
  items?: Array<{ name: string; quantity: number; size?: string | null }>;
  message?: string;
  /** True when the job was broadcast via PRINT_JOB for remote desktop printing (no local electronAPI). */
  dispatched?: boolean;
  /**
   * Bill requests sent with `withKotCatchUp`: the result of the silent KOT catch-up the server ran
   * BEFORE the bill (same shape as a /api/print/kot response). Absent when the catch-up had nothing
   * to send (no_delta / kot_disabled); `{ error }` when it failed.
   */
  kotCatchUp?: PrintApiResponse | { error: string };
}
