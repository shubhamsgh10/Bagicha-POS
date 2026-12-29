import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { useRealtime, type RealtimeMessage } from "@/hooks/useRealtime";
import { useLocalSync } from "@/hooks/useLocalSync";
import {
  claimAndExecute,
  canExecuteLocallyVerified,
  pollPendingJobs,
  prewarmLocalPrinterChecks,
  hydrateFromDurableStore,
  type RemotePrintJob,
} from "@/lib/printStationCore";
import type { PrintConfigSettings } from "@shared/print/types";

/** Hands a claimed job to the Electron print queue (which retries + acks after the physical print). */
async function electronExecutor(job: RemotePrintJob): Promise<void> {
  const result = await window.electronAPI!.print({
    printerId: job.printerId,
    encoding: "escpos-base64" as const,
    data: job.payload,
    orderId: job.orderId,
    ackType: job.jobType,
    jobId: job.jobId,
    origin: job.origin,
  });
  if (!result.ok) {
    throw new Error(result.error || "Electron print enqueue failed");
  }
}

/**
 * Mounted once (App.tsx). Only acts inside the Electron host build — phones/browsers
 * receive the same PRINT_JOB broadcast but silently ignore it (no window.electronAPI).
 * Live path: realtime PRINT_JOB push -> ownership filter -> claim -> print.
 * Catch-up path: poll pending jobs (scoped to this station's printers) on mount and
 * whenever the realtime connection (re)opens, for jobs broadcast while offline.
 */
export function usePrintJobBridge(): void {
  const { isAuthenticated } = useAuth();
  const { connectionStatus, subscribe } = useRealtime();
  const lastStatusRef = useRef<string>(connectionStatus);

  // Shop PC in local-first mode: this screen's API is the PC's own local server, but a phone's KOT/Bill
  // is a CLOUD print_jobs row announced over Pusher (the local server never publishes there — it has no
  // Pusher secret). Such jobs are tagged origin "cloud" so the local server forwards their claim /
  // release / ack to the cloud; claimed locally they were never found and silently never printed
  // (shared/printJobOrigin.ts). Only with the Pusher transport: on the local-WS transport every event
  // comes from the local server itself.
  const local = useLocalSync();
  const cloudJobsViaLocal = local.localMode && !!import.meta.env.VITE_PUSHER_KEY;
  const cloudJobsRef = useRef(cloudJobsViaLocal);
  cloudJobsRef.current = cloudJobsViaLocal;
  /** Local queue as always, plus the cloud's queue when this is the shop PC in local mode. */
  const pollAll = () => {
    void pollPendingJobs(electronExecutor, canClaim);
    if (cloudJobsRef.current) void pollPendingJobs(electronExecutor, canClaim, "cloud");
  };

  // Self-heal ownedPrinterIds/enabled from the durable, file-backed store before any
  // job-claiming below runs — this hook drives real claiming decisions on every mount
  // regardless of whether the Print Station settings page (PrintStation.tsx, which does
  // the same hydrate) was ever opened this session, so a stale localStorage value here
  // has a real consequence (wrongly claiming/printing a job this device shouldn't). Fired
  // as early as possible (first effect, unconditional on auth) — a local IPC + file read
  // is fast enough that it wins the race against the initial poll's own settings-load gate
  // in the overwhelming common case; even on the rare loss it's still bounded to a few ms
  // of staleness, not the "persists for days" gap this replaces.
  useEffect(() => {
    if (!window.electronAPI?.isElectron) return;
    void hydrateFromDurableStore();
  }, []);

  // Printer configs, to skip claiming jobs this desktop host has no local execution path
  // for (e.g. a phone/RawBT-routed printer registered with a blank Windows queue name) —
  // without this, an Electron host races the owning phone station for every such job,
  // wins often, then deterministically fails (see desktop/print/usbSend.ts).
  // Gated on isAuthenticated: this hook is mounted unconditionally at the App root, so
  // without the gate it fires on the login screen too — /api/settings is requireAuth and
  // just 401s pre-login (handled gracefully, but it's a pointless request and log noise).
  const { data: settings } = useQuery<{ printSettings?: PrintConfigSettings }>({
    queryKey: ["/api/settings"],
    enabled: isAuthenticated,
  });
  const printersRef = useRef(settings?.printSettings?.printers);
  printersRef.current = settings?.printSettings?.printers;

  // Verify the host's printer queue(s) once configs are known, so the first print of the day doesn't pay
  // the ~1 s PowerShell check inside its pickup (see queueCheckCache.ts). Re-runs only when the printer
  // list changes; fresh answers make repeats a no-op.
  const printers = settings?.printSettings?.printers;
  useEffect(() => {
    if (!window.electronAPI?.isElectron || !isAuthenticated) return;
    prewarmLocalPrinterChecks(printers);
  }, [printers, isAuthenticated]);

  const canClaim = async (printerId: string): Promise<boolean> => {
    const printers = printersRef.current;
    if (!printers) return true; // settings not loaded yet — don't block on an unknown
    const printer = printers.find((p) => p.id === printerId);
    if (!printer) return true; // unrecognized id — fall back to prior (allow) behavior
    return canExecuteLocallyVerified(printer);
  };

  // Offline-recovery poll: wait for printer configs to load at least once before running,
  // so it doesn't claim pending jobs with zero verification during the brief startup window
  // before /api/settings resolves (usually already warm from TopNav/BottomNav/POS sharing the
  // same query). Bounded by a timeout so a genuinely failed settings fetch can't block
  // recovery forever — catching up on jobs missed while offline matters more than the gate.
  const didInitialPollRef = useRef(false);
  useEffect(() => {
    if (!window.electronAPI?.isElectron || !isAuthenticated) return;
    if (didInitialPollRef.current) return;
    if (settings !== undefined) {
      didInitialPollRef.current = true;
      void pollPendingJobs(electronExecutor, canClaim); // the cloud's queue: the effect below
      return;
    }
    const timer = setTimeout(() => {
      if (didInitialPollRef.current) return;
      didInitialPollRef.current = true;
      void pollPendingJobs(electronExecutor, canClaim); // the cloud's queue: the effect below
    }, 5_000);
    return () => clearTimeout(timer);
  }, [settings, isAuthenticated]);

  useEffect(() => {
    if (!window.electronAPI?.isElectron || !isAuthenticated) return;
    if (connectionStatus === "Open" && lastStatusRef.current !== "Open") {
      pollAll();
    }
    lastStatusRef.current = connectionStatus;
  }, [connectionStatus, isAuthenticated]);

  // Local mode is learned from a probe after mount, and the PC can be offline for a while: catch up on
  // the cloud's queue once local mode is known and again each time the PC gets back online (a phone's
  // KOT taken while the PC was offline waits there). Settings gate as for the first poll above.
  const cloudOnline = cloudJobsViaLocal && local.online !== false;
  const settingsLoaded = settings !== undefined;
  useEffect(() => {
    if (!window.electronAPI?.isElectron || !isAuthenticated || !cloudOnline || !settingsLoaded) return;
    void pollPendingJobs(electronExecutor, canClaim, "cloud");
  }, [cloudOnline, isAuthenticated, settingsLoaded]);

  // Every PRINT_JOB, through subscribe() — the lastMessage slot dropped the first of two jobs
  // broadcast back to back (one KOT tap routed to two printers), which then waited for the
  // catch-up poll. Latest executor/claim gate via a ref so the subscription stays stable.
  const printJobHandlerRef = useRef<(msg: RealtimeMessage) => void>(() => {});
  printJobHandlerRef.current = (m: RealtimeMessage) => {
    if (!window.electronAPI?.isElectron || !isAuthenticated) return;
    if (m.type !== "PRINT_JOB") return;
    const msg = m as RealtimeMessage & RemotePrintJob;
    void claimAndExecute(
      {
        jobId: msg.jobId,
        orderId: msg.orderId,
        jobType: msg.jobType,
        printerId: msg.printerId,
        payload: msg.payload,
        origin: cloudJobsRef.current ? "cloud" : undefined,
      },
      electronExecutor, canClaim,
    );
  };
  useEffect(() => subscribe((m) => printJobHandlerRef.current(m)), [subscribe]);
}
