/**
 * Phone KOT/Bill on the shop PC in local-first mode (shared/printJobOrigin.ts).
 *
 * A phone's print job is a CLOUD print_jobs row; the shop PC's screen talks to its own local server,
 * which answered the claim from its LOCAL print_jobs, so every phone print was silently dropped (cloud
 * jobs #5660-#5667 pending since 15 Dec 2026). Requests about a cloud job now carry ?origin=cloud and the
 * local server forwards them (the end-to-end part is in scripts/verify-local-offline.ts).
 *
 * This script locks the pure rules, the client's claim/release/poll URLs and the desktop print queue's
 * dedup + release/ack URLs. Stubbed fetch, temp dir, fake executor — no network, no printer, no DB.
 * Run: npx tsx scripts/verify-print-job-origin.ts
 */
import fs from "fs";
import os from "os";
import path from "path";
import { withPrintOrigin, isCloudPrintRequest, printJobDedupKey } from "../shared/printJobOrigin";
import { PrintQueue } from "../desktop/print/printQueue";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`);
  if (!ok) failed++;
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(cond: () => boolean, ms = 2000) {
  const t0 = Date.now();
  while (!cond()) { if (Date.now() - t0 > ms) return false; await sleep(5); }
  return true;
}

(async () => {
  // ── pure rules ──
  check("an untagged path is unchanged", withPrintOrigin("/api/print/ack", undefined) === "/api/print/ack");
  check("a cloud job's path gets ?origin=cloud", withPrintOrigin("/api/print/jobs/7/claim", "cloud") === "/api/print/jobs/7/claim?origin=cloud");
  check("an existing query string gets &origin=cloud",
    withPrintOrigin("/api/print/jobs/pending?printerId=p1", "cloud") === "/api/print/jobs/pending?printerId=p1&origin=cloud");
  const q = { origin: "cloud" };
  check("claim / release / pending / ack tagged cloud are forwarded",
    isCloudPrintRequest("/api/print/jobs/5660/claim", q) && isCloudPrintRequest("/api/print/jobs/5660/release", q)
    && isCloudPrintRequest("/api/print/jobs/pending", q) && isCloudPrintRequest("/api/print/ack", q) && isCloudPrintRequest("/api/print/ack/", q));
  check("the same routes untagged stay local",
    !isCloudPrintRequest("/api/print/jobs/5660/claim", {}) && !isCloudPrintRequest("/api/print/ack", undefined) && !isCloudPrintRequest("/api/print/ack", { origin: "local" }));
  check("other print routes are never forwarded, tagged or not",
    !isCloudPrintRequest("/api/print/kot", q) && !isCloudPrintRequest("/api/print/bill", q) && !isCloudPrintRequest("/api/print/jobs/abc/claim", q)
    && !isCloudPrintRequest("/api/orders", q));
  check("dedup keys keep the two id spaces apart", printJobDedupKey(12, "cloud") !== printJobDedupKey(12) && printJobDedupKey(12) === printJobDedupKey(12, null));

  // ── client: claim / release / catch-up poll ──
  const realFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string }> = [];
  let claimAnswer: any = { claimed: true, job: { payload: "UEFZTE9BRA==" } };
  (globalThis as any).fetch = async (url: string, init: any = {}) => {
    calls.push({ url: String(url), method: init.method ?? "GET" });
    if (/\/pending/.test(url)) {
      return new Response(JSON.stringify({ jobs: [{ jobId: 40, orderId: 4, jobType: "kot", printerId: "p1", payload: "" }] }), { status: 200 });
    }
    if (/\/claim/.test(url)) return new Response(JSON.stringify(claimAnswer), { status: 200 });
    return new Response("{}", { status: 200 });
  };
  // The API base is a build-time constant (vite define); give the client helpers one under tsx.
  (globalThis as any).__BAGICHA_API_BASE_URL__ = "http://pc";
  const core = await import("../client/src/lib/printStationCore");
  const executed: any[] = [];
  await core.claimAndExecute({ jobId: 30, orderId: 3, jobType: "kot", printerId: "p1", payload: "", origin: "cloud" }, async (j) => { executed.push(j); });
  check("a cloud job is claimed with ?origin=cloud", calls.some((c) => c.method === "POST" && /\/api\/print\/jobs\/30\/claim\?origin=cloud$/.test(c.url)), JSON.stringify(calls));
  check("...and executed with the claim's payload and its origin kept (for the ack)",
    executed[0]?.payload === "UEFZTE9BRA==" && executed[0]?.origin === "cloud");
  calls.length = 0;
  await core.claimAndExecute({ jobId: 31, orderId: 3, jobType: "kot", printerId: "p1", payload: "AA==", origin: "cloud" }, async () => { throw new Error("paper out"); });
  check("a failed cloud print is released at the cloud", calls.some((c) => /\/api\/print\/jobs\/31\/release\?origin=cloud$/.test(c.url)), JSON.stringify(calls));
  calls.length = 0;
  await core.claimAndExecute({ jobId: 32, orderId: 3, jobType: "kot", printerId: "p1", payload: "AA==" }, async () => {});
  check("an untagged job is claimed without the tag (unchanged behaviour)",
    calls.some((c) => /\/api\/print\/jobs\/32\/claim$/.test(c.url)), JSON.stringify(calls));
  calls.length = 0; executed.length = 0;
  await core.pollPendingJobs(async (j) => { executed.push(j); }, undefined, "cloud");
  check("the cloud catch-up poll asks for ?origin=cloud", calls.some((c) => /\/api\/print\/jobs\/pending\?origin=cloud$/.test(c.url)), JSON.stringify(calls));
  check("...and each job it returns is claimed and printed as a cloud job",
    calls.some((c) => /\/api\/print\/jobs\/40\/claim\?origin=cloud$/.test(c.url)) && executed[0]?.origin === "cloud");
  calls.length = 0; executed.length = 0;
  await core.pollPendingJobs(async (j) => { executed.push(j); });
  check("the ordinary poll is untouched", calls.some((c) => /\/api\/print\/jobs\/pending$/.test(c.url)) && executed[0]?.origin === undefined);
  claimAnswer = { claimed: false };
  executed.length = 0;
  await core.claimAndExecute({ jobId: 33, orderId: 3, jobType: "kot", printerId: "p1", payload: "AA==", origin: "cloud" }, async (j) => { executed.push(j); });
  check("a job another station already took is not printed", executed.length === 0);

  // ── desktop print queue: dedup + release/ack URLs ──
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "print-origin-test-"));
  const urls: Array<{ url: string; body: any }> = [];
  const printed: string[] = [];
  let failOrder = -1;
  (globalThis as any).fetch = async (url: string, init: any) => {
    urls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    return { ok: true, status: 200 } as Response;
  };
  const queue = new PrintQueue(dir, async () => [], async () => "c=1", () => "http://pc", undefined, {
    execute: async (job) => {
      if (job.orderId === failOrder) throw new Error("printer offline");
      printed.push(`${job.origin ?? "local"}:${job.jobId}`);
      await sleep(10);
    },
    ackDelaysMs: [0],
    retryDelaysMs: [0, 5, 5, 5],
  });
  const job = (orderId: number, jobId: number, origin?: "cloud") => ({
    printJob: { printerId: "p1", encoding: "escpos-base64" as const, data: "AA==", orderId, ackType: "kot" as const, jobId, origin },
    type: "kot" as const, orderId, ackType: "kot" as const,
  });
  queue.enqueue(job(1, 12));            // the PC's own job #12
  queue.enqueue(job(2, 12, "cloud"));   // a phone's job, also #12 in the cloud
  queue.enqueue(job(2, 12, "cloud"));   // the same cloud job again (broadcast + catch-up)
  await waitFor(() => urls.filter((u) => u.url.includes("/api/print/ack")).length >= 2);
  await sleep(30);
  check("a local and a cloud job with the same id are BOTH printed", printed.includes("local:12") && printed.includes("cloud:12"), printed.join(","));
  check("the same cloud job queued twice prints once", printed.filter((p) => p === "cloud:12").length === 1, printed.join(","));
  check("the cloud job's ack goes to ?origin=cloud",
    urls.some((u) => u.url === "http://pc/api/print/ack?origin=cloud" && u.body?.jobId === 12 && u.body?.orderId === 2));
  check("the local job's ack stays untagged", urls.some((u) => u.url === "http://pc/api/print/ack" && u.body?.orderId === 1));
  failOrder = 3;
  queue.enqueue(job(3, 77, "cloud"));
  await waitFor(() => urls.some((u) => u.url.includes("/77/release")), 3000);
  check("a cloud job that cannot print is released at the cloud", urls.some((u) => u.url === "http://pc/api/print/jobs/77/release?origin=cloud"));

  (globalThis as any).fetch = realFetch;
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failed === 0 ? "\nRESULT: PASS" : `\nRESULT: FAIL (${failed})`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
