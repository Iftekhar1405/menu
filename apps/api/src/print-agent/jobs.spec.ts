import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { JobsResponse } from "@menu/shared";
import { businessChannel } from "../notifications/channel-name";
import { loadEnv } from "../config/env";
import { TestApi } from "./app.testutil";
import { Venue } from "./venue.testutil";

let v: Venue;
let api: TestApi;
let pc: { id: string; token: string };

beforeAll(async () => {
  v = await Venue.create("Jobs");
  api = await TestApi.start();
}, 20_000);
afterAll(async () => { await api.stop(); await v.drop(); });
/** A new machine each time, so no test sees another's receipts. */
beforeEach(async () => {
  await v.admin.query("DELETE FROM orders WHERE business_id = $1", [v.biz]);
  pc = await v.machine();
});

const jobs = async (headers: Record<string, string> = {}, token = pc.token): Promise<JobsResponse> => {
  const r = await api.call("GET", "/print-agent/v1/jobs", { token, headers });
  expect(r.status).toBe(200);
  return r.body;
};
const ids = (rows: { eventId: string }[]) => rows.map((r) => r.eventId);
const receipt = (event: string, status: string, o: { attempt?: number; retryable?: boolean; error?: string } = {}) =>
  v.admin.query(
    `INSERT INTO print_receipts (business_id, station_id, event_id, job, attempt, status, retryable, error)
     VALUES ($1, $2, $3, 'kitchen', $4, $5::"PrintReceiptStatus", $6, $7)`,
    [v.biz, pc.id, event, o.attempt ?? 1, status, o.retryable ?? true, o.error ?? null]);
const ask = (event: string) =>
  v.admin.query("INSERT INTO print_requests (business_id, station_id, event_id) VALUES ($1, $2, $3)", [v.biz, pc.id, event]);

describe("GET jobs", () => {
  it("lists what fired, oldest first, in words a person can check against the board", async () => {
    const a = await v.fire([{ name: "Naan", quantity: 2 }], "T4");
    const b = await v.fire([{ name: "Dal", quantity: 1 }], "T5");
    const r = await jobs();
    expect(ids(r.waiting)).toEqual([a.kot, b.kot]);
    expect(r.waiting[0]).toEqual({
      eventId: a.kot, type: "kot", at: expect.stringMatching(/^\d{4}-.*Z$/), tableLabel: "T4",
      token: expect.any(Number), kotNumber: a.round.kotNumber, error: null, askedAgain: false,
    });
    expect(r).toMatchObject({ missed: [], failed: [], unreported: [], minAppVersion: "0.1.0" });
  });

  it("sorts each ticket into its list", async () => {
    const fired: Record<string, string> = {};
    for (const k of ["printed", "broken", "old", "mine", "ancient", "asked"]) fired[k] = (await v.fire([{ name: "Naan", quantity: 1 }])).kot;
    await receipt(fired.printed!, "printed");
    await receipt(fired.broken!, "failed", { retryable: false, error: "Removed from the Windows queue" });
    await v.age(fired.old!, 45);
    await receipt(fired.mine!, "claimed");
    await v.age(fired.ancient!, 17 * 60);
    await v.age(fired.asked!, 17 * 60);
    await ask(fired.asked!);

    const r = await jobs();
    expect(ids(r.waiting)).toEqual([fired.asked]);
    expect(ids(r.missed)).toEqual([fired.old]);
    expect(r.failed).toMatchObject([{ eventId: fired.broken, error: "Removed from the Windows queue" }]);
    expect(ids(r.unreported)).toEqual([fired.mine]);
  });

  it("offers a void only once this machine has printed its KOT", async () => {
    const f = await v.fire([{ name: "Naan", quantity: 3 }]);
    const slip = await v.take(f, "Naan", 1);
    expect(ids((await jobs()).waiting)).toEqual([f.kot]);
    await receipt(f.kot, "printed");
    expect((await jobs()).waiting).toMatchObject([{ eventId: slip, type: "void" }]);
  });

  it("leaves a new machine nothing from before it was paired", async () => {
    await v.fire([{ name: "Naan", quantity: 1 }]);
    await v.admin.query("UPDATE print_stations SET created_at = now() WHERE id = $1", [pc.id]);
    const r = await jobs();
    expect([...r.waiting, ...r.missed]).toEqual([]);
  });

  it("never mixes two businesses, even of one owner", async () => {
    const second = await Venue.create("Jobs second venue", v);
    try {
      const theirs = await second.fire([{ name: "Naan", quantity: 1 }]);
      const ours = await v.fire([{ name: "Naan", quantity: 1 }]);
      expect(ids((await jobs()).waiting)).toEqual([ours.kot]);
      expect(ids((await jobs({}, (await second.machine()).token)).waiting)).toEqual([theirs.kot]);
    } finally {
      await second.drop();
    }
  });

  it("keeps two machines' work apart", async () => {
    const f = await v.fire([{ name: "Naan", quantity: 1 }]);
    await receipt(f.kot, "printed");
    expect((await jobs()).waiting).toEqual([]);
    expect(ids((await jobs({}, (await v.machine("Bar PC")).token)).waiting)).toEqual([f.kot]);
  });

  it("goes by its own clock, not the machine's", async () => {
    const f = await v.fire([{ name: "Naan", quantity: 1 }]);
    const r = await jobs({ date: new Date(Date.now() - 3_600_000).toUTCString() });
    expect(ids(r.waiting)).toEqual([f.kot]);
  });

  it("remembers when the machine asked, its version and its printer", async () => {
    await jobs({ "x-app-version": "0.2.0", "x-printer-state": "not-responding" });
    const read = async () => (await v.admin.query(
      `SELECT now() - last_seen_at < interval '10 seconds' AS recent, app_version, printer_state FROM print_stations WHERE id = $1`, [pc.id])).rows[0];
    expect(await read()).toEqual({ recent: true, app_version: "0.2.0", printer_state: "not-responding" });
    // Nonsense is not stored, and does not wipe what was.
    await jobs({ "x-app-version": "9".repeat(500), "x-printer-state": "<b>hello</b>" });
    expect(await read()).toEqual({ recent: true, app_version: "0.2.0", printer_state: "not-responding" });
  });

  it("says where to listen only when there is something to hear", async () => {
    expect((await jobs()).realtime).toBeNull();
    // Read once and kept, so it is changed where it is kept.
    const env = loadEnv();
    const before = { ...env };
    Object.assign(env, { SUPABASE_URL: "https://project.example.co", SUPABASE_SERVICE_ROLE_KEY: "service", SUPABASE_ANON_KEY: "anon" });
    try {
      const { realtime } = await jobs();
      expect(realtime).toEqual({
        url: "https://project.example.co", anonKey: "anon",
        topic: businessChannel(v.biz, loadEnv().REALTIME_CHANNEL_SECRET),
      });
      expect(JSON.stringify(realtime)).not.toContain("service");
    } finally {
      Object.assign(env, before);
    }
  });
});
