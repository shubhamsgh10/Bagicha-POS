// Locks in: the shop PC's number blocks belong to the device token (pairing) that leased them.
//
// 27 Nov 2026: the shop PC was re-paired (device 9 revoked, device 10 created) but its local database
// kept device 9's blocks. Order #2597 was created from them and the cloud refused it ("Order id is
// outside this device's leased range"), while device 10 never got a block of its own. Now:
//  - blocks stored under a DIFFERENT token are dropped at boot (the new pairing leases its own);
//  - blocks stored before the owner was recorded are checked against GET /api/sync/leases once online,
//    and only the ones the cloud issued to THIS token are kept;
//  - an unreachable / older cloud keeps everything (offline work must not stop).
// PGlite in memory, no network.
import { PGlite } from "@electric-sql/pglite";
import { ensureLocalSchema, getMeta, setMeta } from "../server/local/localSchema";
import { createLeaseManager } from "../server/local/localNumbers";
import type { LeaseKind } from "../shared/syncTables";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  - ${detail}` : ""}`);
  if (!ok) failed++;
}

type Range = { kind: LeaseKind; start: number; end: number };

async function freshDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.waitReady;
  await ensureLocalSchema(db);
  return db;
}

async function addLease(db: PGlite, r: Range, next = r.start) {
  await db.query(`INSERT INTO local_leases (kind, start_value, end_value, next_value) VALUES ($1,$2,$3,$4)`, [r.kind, r.start, r.end, next]);
}
const ranges = async (db: PGlite) =>
  (await db.query<{ kind: string; s: number; e: number }>(`SELECT kind, start_value::int AS s, end_value::int AS e FROM local_leases ORDER BY id`)).rows
    .map((x) => `${x.kind}:${x.s}-${x.e}`);

function manager(db: PGlite, o: { owner: string; own?: () => Promise<Range[]>; online?: boolean; issued?: Range[] }) {
  const requested: LeaseKind[] = [];
  let next = 5000;
  const mgr = createLeaseManager({
    client: db,
    ownerKey: o.owner,
    fetchOwnLeases: o.own,
    isOnline: () => o.online ?? true,
    requestLease: async (kind) => { requested.push(kind); const r = { start: next, end: next + 29 }; next += 100; return r; },
    log: () => {},
  });
  return { mgr, requested };
}

const OLD: Range[] = [
  { kind: "order_id", start: 2580, end: 2609 }, { kind: "bill_counter", start: 1137, end: 1166 }, { kind: "kot_counter", start: 2063, end: 2092 },
];

async function main() {
  // 1. Blocks recorded under another token are dropped at boot, and the new pairing leases its own.
  {
    const db = await freshDb();
    for (const r of OLD) await addLease(db, r, r.start + 17);
    await setMeta(db, "lease_owner", "token-of-device-9");
    const { mgr, requested } = manager(db, { owner: "token-of-device-10", own: async () => [] });
    await mgr.init();
    check("re-paired PC: no number from the old pairing's blocks is offered", mgr.remaining("order_id") === 0 && mgr.remaining("bill_counter") === 0 && mgr.remaining("kot_counter") === 0);
    check("re-paired PC: the old blocks are gone from the local database", (await ranges(db)).length === 0, JSON.stringify(await ranges(db)));
    check("re-paired PC: the new owner is recorded", (await getMeta(db, "lease_owner")) === "token-of-device-10");
    await mgr.refillIfLow();
    check("re-paired PC: every kind is leased afresh under the new token", requested.length === 3);
    const id = await mgr.take("order_id");
    check("re-paired PC: the next order id comes from the new block", id === 5000, String(id));
  }

  // 2. Same token: blocks are kept and nothing is checked.
  {
    const db = await freshDb();
    for (const r of OLD) await addLease(db, r, r.start + 17);
    await setMeta(db, "lease_owner", "tok");
    let asked = 0;
    const { mgr } = manager(db, { owner: "tok", own: async () => { asked++; return []; } });
    await mgr.init();
    await mgr.refillIfLow();
    const kept = await ranges(db);
    check("same pairing: blocks kept", OLD.every((o) => kept.includes(`${o.kind}:${o.start}-${o.end}`)) && mgr.remaining("order_id") >= 13, JSON.stringify(kept));
    check("same pairing: the cloud is not asked to confirm ownership", asked === 0);
    check("same pairing: the next id continues the block", (await mgr.take("order_id")) === 2597);
  }

  // 3. Owner never recorded (PCs before this fix): checked against the cloud once online.
  {
    const db = await freshDb();
    for (const r of OLD) await addLease(db, r, r.start + 17);
    const mine: Range = { kind: "kot_counter", start: 2500, end: 2529 };
    await addLease(db, mine);
    const { mgr } = manager(db, { owner: "tok10", own: async () => [mine] });
    await mgr.init();
    check("legacy blocks are usable before the check (offline work never stops)", mgr.remaining("order_id") === 13);
    await mgr.refillIfLow();
    const left = await ranges(db);
    check("legacy check: blocks the cloud did not issue to this token are dropped", !left.includes("order_id:2580-2609") && !left.includes("bill_counter:1137-1166") && !left.includes("kot_counter:2063-2092"), JSON.stringify(left));
    check("legacy check: this token's own block is kept", left.includes("kot_counter:2500-2529"), JSON.stringify(left));
    check("legacy check: the owner is recorded", (await getMeta(db, "lease_owner")) === "tok10");
    check("legacy check: an order id now comes from a fresh block of this token", (await mgr.take("order_id")) === 5000);
  }

  // 4. Cloud unreachable / older cloud without the endpoint: keep everything, try again later.
  {
    const db = await freshDb();
    for (const r of OLD) await addLease(db, r, r.start + 17);
    let fail = true;
    const { mgr } = manager(db, { owner: "tokX", own: async () => { if (fail) throw new Error("cloud answered 404"); return []; } });
    await mgr.init();
    await mgr.refillIfLow();
    check("ownership unknown: blocks are kept", (await ranges(db)).filter((r) => OLD.some((o) => r === `${o.kind}:${o.start}-${o.end}`)).length === 3);
    check("ownership unknown: owner not recorded", (await getMeta(db, "lease_owner")) === null);
    fail = false;
    await mgr.refillIfLow();
    check("ownership checked on a later cycle", (await getMeta(db, "lease_owner")) === "tokX" && !(await ranges(db)).includes("order_id:2580-2609"));
  }

  // 5. Fresh PC: the first lease records the owner without asking the cloud.
  {
    const db = await freshDb();
    let asked = 0;
    const { mgr } = manager(db, { owner: "tokN", own: async () => { asked++; return []; } });
    await mgr.init();
    await mgr.refillIfLow();
    check("fresh PC: owner recorded, no ownership check needed", (await getMeta(db, "lease_owner")) === "tokN" && asked === 0 && mgr.remaining("order_id") === 30);
  }

  // 6. A local schema rebuild carries the owner along with the blocks.
  {
    const db = await freshDb();
    await addLease(db, OLD[0]);
    await setMeta(db, "lease_owner", "tokR");
    await setMeta(db, "schema_hash", "something-older");
    const r = await ensureLocalSchema(db);
    check("schema rebuild keeps the blocks AND their owner", r.recreated === true && (await ranges(db)).length === 1 && (await getMeta(db, "lease_owner")) === "tokR");
  }

  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
