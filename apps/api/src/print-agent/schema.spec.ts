import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { APP_URL, Venue } from "./venue.testutil";

/** As menu_app throughout: the role the API uses, which RLS and grants bind. */
const h = () => randomBytes(32).toString("hex");

let v: Venue;
let other: Venue;
let app: Client;
let kitchen: string;

beforeAll(async () => {
  v = await Venue.create("Pairing A");
  other = await Venue.create("Pairing B");
  kitchen = await Venue.user(v.admin, "Pairing Kitchen");
  await v.admin.query(
    `INSERT INTO business_staff (id, business_id, user_id, role, updated_at) VALUES (gen_random_uuid(), $1, $2, 'kitchen', now())`,
    [v.biz, kitchen],
  );
  app = new Client({ connectionString: APP_URL });
  await app.connect();
});

afterAll(async () => {
  await app.end();
  await other.drop();
  await v.admin.query("DELETE FROM users WHERE id = $1", [kitchen]);
  await v.drop();
});

async function as<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  await app.query("BEGIN");
  await app.query("SELECT set_config('app.current_user_id', $1, true)", [userId]);
  try {
    const out = await fn();
    await app.query("COMMIT");
    return out;
  } catch (e) {
    await app.query("ROLLBACK");
    throw e;
  }
}

/** A code the owner has just made: for a new machine, or to move one. */
async function code(opts: { stationId?: string; expired?: boolean; biz?: string } = {}): Promise<string> {
  const hash = h();
  await v.admin.query(
    `INSERT INTO print_pairing_codes (business_id, station_id, name, code_hash, expires_at)
     VALUES ($1, $2, $3, $4, now() + $5::interval)`,
    [opts.biz ?? v.biz, opts.stationId ?? null, opts.stationId ? null : "Kitchen PC", hash, opts.expired ? "-1 second" : "10 minutes"],
  );
  return hash;
}

const redeem = async (codeHash: string, tokenHash = h(), ip = h(), client = app) =>
  (await client.query(
    `SELECT ok, reason, station_id AS "stationId", station_name AS name FROM redeem_pairing_code($1, $2, $3, 'windows', '0.1.0')`,
    [codeHash, tokenHash, ip],
  )).rows[0] as { ok: boolean; reason: string | null; stationId: string | null; name: string | null };

const find = async (tokenHash: string) =>
  (await app.query(
    `SELECT station_id AS "stationId", business_id AS "businessId", owner_id AS "ownerId", revoked FROM find_print_device($1)`,
    [tokenHash],
  )).rows;

describe("redeeming a pairing code", () => {
  it("makes a machine the token then finds", async () => {
    const token = h();
    const r = await redeem(await code(), token);
    expect(r).toMatchObject({ ok: true, reason: null, name: "Kitchen PC" });
    expect(await find(token)).toEqual([
      { stationId: r.stationId, businessId: v.biz, ownerId: v.owner, revoked: false },
    ]);
    const s = await v.admin.query("SELECT platform, app_version FROM print_stations WHERE id = $1", [r.stationId]);
    expect(s.rows[0]).toEqual({ platform: "windows", app_version: "0.1.0" });
  });

  it("works once", async () => {
    const c = await code();
    expect((await redeem(c)).ok).toBe(true);
    expect(await redeem(c)).toEqual({ ok: false, reason: "invalid", stationId: null, name: null });
  });

  it("refuses an expired code and an unknown one alike", async () => {
    expect(await redeem(await code({ expired: true }))).toMatchObject({ ok: false, reason: "invalid" });
    expect(await redeem(h())).toMatchObject({ ok: false, reason: "invalid" });
  });

  it("stops an address after ten failures, even with a right code", async () => {
    const ip = h();
    for (let n = 0; n < 10; n++) expect((await redeem(h(), h(), ip)).reason).toBe("invalid");
    const good = await code();
    expect(await redeem(good, h(), ip)).toMatchObject({ ok: false, reason: "rate_limited" });
    expect((await redeem(good)).ok).toBe(true);
  });

  it("lets the address try again once its failures are ten minutes old", async () => {
    const ip = h();
    await v.admin.query(
      `INSERT INTO print_pairing_attempts (ip_hash, at) SELECT $1, now() - interval '11 minutes' FROM generate_series(1, 10)`, [ip]);
    expect((await redeem(await code(), h(), ip)).ok).toBe(true);
  });

  it("gives two machines racing for one code a single winner", async () => {
    const c = await code();
    const rival = new Client({ connectionString: APP_URL });
    await rival.connect();
    try {
      const both = await Promise.all([redeem(c), redeem(c, h(), h(), rival)]);
      expect(both.map((r) => r.ok).sort()).toEqual([false, true]);
    } finally {
      await rival.end();
    }
  });
});

describe("moving a machine to another PC", () => {
  it("keeps the machine and ends the old PC's access", async () => {
    const oldToken = h();
    const { stationId } = await redeem(await code(), oldToken);
    const newToken = h();
    const moved = await redeem(await code({ stationId: stationId! }), newToken);
    expect(moved).toMatchObject({ ok: true, stationId, name: "Kitchen PC" });
    expect(await find(oldToken)).toEqual([]);
    expect(await find(newToken)).toHaveLength(1);
  });

  it("will not hand over another business's machine", async () => {
    const theirs = h();
    const { stationId } = await redeem(await code({ biz: other.biz }), theirs);
    expect(await redeem(await code({ stationId: stationId! }))).toMatchObject({ ok: false, reason: "invalid" });
    expect(await find(theirs)).toHaveLength(1);
  });

  it("will not bring back a revoked machine", async () => {
    const token = h();
    const { stationId } = await redeem(await code(), token);
    await v.admin.query("UPDATE print_stations SET revoked_at = now() WHERE id = $1", [stationId]);
    expect(await redeem(await code({ stationId: stationId! }))).toMatchObject({ ok: false, reason: "invalid" });
    expect(await find(token)).toMatchObject([{ revoked: true }]);
  });
});

describe("asking for a print", () => {
  let station: string, event: string;
  const request = (biz = v.biz, st = station, ev = event) =>
    app.query("SELECT id::text FROM request_print($1::uuid, $2::uuid, $3::bigint)", [biz, st, ev]).then((r) => r.rows[0].id as string);

  beforeAll(async () => {
    station = (await redeem(await code())).stationId!;
    const { orderId, round } = await v.place(await v.table(), [{ name: "Naan", quantity: 1 }]);
    await v.setRound(orderId, round.id, "accepted");
    event = (await v.events(orderId)).find((e) => e.kind === "round.accepted")!.id;
  });

  it("is one request however often the button is pressed", async () => {
    const first = await as(v.owner, () => request());
    expect(await as(v.owner, () => request())).toBe(first);
    expect(await as(kitchen, () => request())).toBe(first);
    await v.admin.query("UPDATE print_requests SET fulfilled_at = now() WHERE id = $1", [first]);
    expect(await as(kitchen, () => request())).not.toBe(first);
  });

  it("is refused for a business that is not theirs", async () => {
    await expect(as(other.owner, () => request())).rejects.toThrow("not your business");
    await expect(as(kitchen, () => request(other.biz))).rejects.toThrow("not your business");
  });

  it("is refused for an event that is not a ticket, or not this business's", async () => {
    const { orderId } = await v.place(await v.table(), [{ name: "Naan", quantity: 1 }]);
    const placed = (await v.events(orderId))[0]!.id;
    await expect(as(v.owner, () => request(v.biz, station, placed))).rejects.toThrow("no such ticket");
    const o = await other.place(await other.table(), [{ name: "Naan", quantity: 1 }]);
    await other.setRound(o.orderId, o.round.id, "accepted");
    const theirs = (await other.events(o.orderId)).find((e) => e.kind === "round.accepted")!.id;
    await expect(as(v.owner, () => request(v.biz, station, theirs))).rejects.toThrow("no such ticket");
  });
});

describe("who can read what", () => {
  const seen = (t: string) => app.query(`SELECT count(*)::int AS n FROM ${t}`).then((r) => r.rows[0].n as number);

  it("shows the owner their codes and requests, and another owner none", async () => {
    for (const t of ["print_pairing_codes", "print_requests"]) {
      expect(await as(v.owner, () => seen(t))).toBeGreaterThan(0);
    }
    expect(await as(other.owner, () => seen("print_requests"))).toBe(0);
    expect(
      await as(other.owner, () => app.query("SELECT 1 FROM print_pairing_codes WHERE business_id = $1", [v.biz]).then((r) => r.rowCount)),
    ).toBe(0);
  });

  it("shows the kitchen requests but no codes", async () => {
    expect(await as(kitchen, () => seen("print_requests"))).toBeGreaterThan(0);
    expect(await as(kitchen, () => seen("print_pairing_codes"))).toBe(0);
  });

  it.each(["print_station_tokens", "print_pairing_attempts"])("lets nobody read %s", async (t) => {
    await expect(as(v.owner, () => seen(t))).rejects.toThrow("permission denied");
  });

  it("does not let an owner make a request without the function's checks", async () => {
    await expect(as(v.owner, () => app.query("INSERT INTO print_requests (business_id, station_id, event_id) VALUES ($1, gen_random_uuid(), 1)", [v.biz])))
      .rejects.toThrow("permission denied");
  });
});
