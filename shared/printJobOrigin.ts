// Which database a print_jobs row lives in, as seen from the shop PC in local-first mode.
//
// A phone's KOT/Bill is dispatched by the CLOUD: the print_jobs row is in Supabase and the PRINT_JOB
// event arrives over Pusher. The shop PC's screen talks to its own local server, which answers every
// /api/print/* request from its LOCAL copy, so a claim for a cloud job found nothing ({claimed:false})
// and every phone print was silently dropped (cloud jobs #5660-#5667 sat `pending` from 15 Dec 2026,
// the first days after the PC went back into local mode as device 11 on 10 Dec). The two id spaces
// also overlap, so a cloud job id could even claim an unrelated LOCAL job.
//
// Fix: requests about a cloud job carry `?origin=cloud`; the local server forwards exactly those
// (claim / release / pending / ack) to the cloud. Untagged requests behave as before, and the cloud
// itself ignores the parameter, so sending it from any other client is harmless.

export type PrintJobOrigin = "cloud";

export const PRINT_ORIGIN_PARAM = "origin";

/** Appends `origin=cloud` to an API path when the job is a cloud job; otherwise returns the path unchanged. */
export function withPrintOrigin(path: string, origin?: PrintJobOrigin | null): string {
  if (origin !== "cloud") return path;
  return `${path}${path.includes("?") ? "&" : "?"}${PRINT_ORIGIN_PARAM}=cloud`;
}

const CLOUD_ROUTABLE = [
  /^\/api\/print\/jobs\/pending$/,
  /^\/api\/print\/jobs\/\d+\/claim$/,
  /^\/api\/print\/jobs\/\d+\/release$/,
  /^\/api\/print\/ack$/,
];

/** True for a print-plumbing request (claim / release / pending / ack) tagged as being about a cloud job. */
export function isCloudPrintRequest(path: string, query: Record<string, unknown> | undefined): boolean {
  const p = path.length > 1 ? path.replace(/\/+$/, "") : path;
  if (!CLOUD_ROUTABLE.some((re) => re.test(p))) return false;
  const v = query?.[PRINT_ORIGIN_PARAM];
  return v === "cloud" || (Array.isArray(v) && v.includes("cloud"));
}

/** Key the desktop print queue dedups on: ids from the two databases must never collide. */
export function printJobDedupKey(jobId: number, origin?: PrintJobOrigin | null): string {
  return `${origin === "cloud" ? "cloud" : "local"}:${jobId}`;
}
