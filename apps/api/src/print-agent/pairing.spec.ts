import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Controller, Get, Req } from "@nestjs/common";
import { TokenService } from "../auth/token.service";
import { PrismaService } from "../prisma/prisma.service";
import { TestApi } from "./app.testutil";
import { DeviceRoute, type DeviceRequest } from "./device.guard";
import { Venue } from "./venue.testutil";

/** Stands in for any route a machine may call. */
@Controller("probe")
@DeviceRoute()
class ProbeController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async look(@Req() req: DeviceRequest) {
    const [row] = await this.prisma.db.$queryRaw<{ id: string | null }[]>`
      SELECT NULLIF(current_setting('app.current_user_id', true), '') AS id`;
    return { device: req.device, user: req.user ?? null, tenant: row!.id };
  }
}

let v: Venue;
let api: TestApi;
let owner: string;
let kitchen: string;
let kitchenId: string;

beforeAll(async () => {
  v = await Venue.create("Pairing HTTP");
  kitchenId = await Venue.user(v.admin, "Pairing HTTP Kitchen");
  await v.admin.query(
    `INSERT INTO business_staff (id, business_id, user_id, role, updated_at) VALUES (gen_random_uuid(), $1, $2, 'kitchen', now())`,
    [v.biz, kitchenId],
  );
  api = await TestApi.start({ controllers: [ProbeController] });
  const tokens = api.app.get(TokenService, { strict: false });
  owner = (await tokens.issue(v.owner, "owner")).accessToken;
  kitchen = (await tokens.issue(kitchenId, "owner")).accessToken;
}, 20_000);

afterAll(async () => {
  await api.stop();
  await v.admin.query("DELETE FROM users WHERE id = $1", [kitchenId]);
  await v.drop();
});

/** Each test speaks from its own address, so none uses up another's limit. */
let last = 0;
const from = () => ({ "x-vercel-forwarded-for": `203.0.113.${++last}-${process.pid}-${Date.now()}` });

const makeCode = async (body: object = { name: "Kitchen PC" }) => {
  const r = await api.call("POST", `/businesses/${v.biz}/printer-codes`, { token: owner, body });
  expect(r.status).toBe(201);
  return r.body as { code: string; expiresAt: string };
};
const pair = (code: string, headers = from()) =>
  api.call("POST", "/print-agent/v1/pair", { body: { code, platform: "windows", appVersion: "0.1.0" }, headers });

it("leaves staff no way to print from a browser, only to manage machines", async () => {
  const s = (await v.machine("Managed PC")).id;
  const at = (method: string, path: string, body?: object) =>
    api.call(method, `/businesses/${v.biz}/stations${path}`, { token: owner, body });
  const gone = [
    await at("POST", "", { name: "Tab" }), await at("POST", `/${s}/outputs`, {}), await at("DELETE", `/${s}/outputs/kitchen`),
    await at("GET", `/${s}/pending`), await at("POST", `/${s}/receipts`, {}), await at("POST", `/${s}/receipts/1/result`, {}),
  ];
  // Nest's own words for a route that does not exist, not one of ours.
  for (const r of gone) expect(r.body.message).toMatch(/^Cannot (GET|POST|DELETE)/);
  expect((await at("PATCH", `/${s}`, { name: "Renamed PC" })).body.name).toBe("Renamed PC");
  expect((await at("DELETE", `/${s}`)).status).toBe(204);
  expect((await at("GET", "")).body.some((m: { id: string }) => m.id === s)).toBe(false);
});

describe("making a code", () => {
  it("gives the owner eight clear characters, good for ten minutes", async () => {
    const { code, expiresAt } = await makeCode();
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);
    const minutes = (Date.parse(expiresAt) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(9.5);
    expect(minutes).toBeLessThanOrEqual(10);
  });

  it("tells the owner when it has been used, and nobody else", async () => {
    const made = await api.call("POST", `/businesses/${v.biz}/printer-codes`, { token: owner, body: { name: "Kitchen PC" } });
    const used = (token = owner) => api.call("GET", `/businesses/${v.biz}/printer-codes/${made.body.id}`, { token });
    expect((await used()).body).toEqual({ used: false });
    await pair(made.body.code);
    expect((await used()).body).toEqual({ used: true });
    expect((await used(kitchen)).status).toBe(404);
    expect((await api.call("GET", `/businesses/${v.biz}/printer-codes/nonsense`, { token: owner })).status).toBe(404);
  });

  it("lists the machine that used it, and not the browser tabs of before", async () => {
    await v.admin.query("INSERT INTO print_stations (business_id, name, updated_at) VALUES ($1, 'Old Chrome tab', now())", [v.biz]);
    await pair((await makeCode({ name: "Listed PC" })).code);
    const { body } = await api.call("GET", `/businesses/${v.biz}/stations`, { token: owner });
    expect(body.find((s: { name: string }) => s.name === "Listed PC")).toMatchObject({
      platform: "windows", appVersion: "0.1.0", printerState: null, printerError: null, pendingVersion: null, outputs: [],
    });
    expect(body.some((s: { name: string }) => s.name === "Old Chrome tab")).toBe(false);
  });

  it("is not for the kitchen", async () => {
    const r = await api.call("POST", `/businesses/${v.biz}/printer-codes`, { token: kitchen, body: { name: "Mine" } });
    expect(r.status).toBe(404);
  });

  it("needs a name or a machine, and the machine must be this business's", async () => {
    const post = (body: object) => api.call("POST", `/businesses/${v.biz}/printer-codes`, { token: owner, body });
    expect((await post({})).status).toBe(400);
    expect((await post({ name: "  " })).status).toBe(400);
    expect((await post({ stationId: "00000000-0000-4000-8000-000000000009" })).status).toBe(404);
  });
});

describe("pairing", () => {
  it("takes a code however it was typed", async () => {
    const { code } = await makeCode();
    const r = await pair(` ${code.slice(0, 4).toLowerCase()} - ${code.slice(4)} `);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ stationName: "Kitchen PC" });
    expect(r.body.token).toMatch(/^[\w-]{43}$/);
  });

  it("refuses a wrong or used code in words a person can act on", async () => {
    const { code } = await makeCode();
    await pair(code);
    for (const c of [code, "22222222"]) {
      const r = await pair(c);
      expect(r.status).toBe(400);
      expect(r.body.message).toBe("That code is wrong or has expired. Make a new one in Settings → Printing.");
    }
  });

  it("makes an address wait after ten wrong codes", async () => {
    const here = from();
    for (let n = 0; n < 10; n++) expect((await pair("22222222", here)).status).toBe(400);
    expect((await pair((await makeCode()).code, here)).status).toBe(429);
  });

  it("moves a machine: the new PC works and the old one stops", async () => {
    const first = (await pair((await makeCode()).code)).body;
    const second = (await pair((await makeCode({ stationId: first.stationId })).code)).body;
    expect(second.stationId).toBe(first.stationId);
    expect((await api.call("GET", "/probe", { token: first.token })).status).toBe(401);
    expect((await api.call("GET", "/probe", { token: second.token })).status).toBe(200);
  });

  it("keeps neither the code nor the token", async () => {
    const { code } = await makeCode();
    const { token, stationId } = (await pair(code)).body;
    const rows = await v.admin.query(
      `SELECT c::text AS t FROM print_pairing_codes c WHERE business_id = $1
       UNION ALL SELECT t::text FROM print_station_tokens t WHERE station_id = $2
       UNION ALL SELECT s::text FROM print_stations s WHERE id = $2`, [v.biz, stationId]);
    const stored = rows.rows.map((r) => r.t).join("\n");
    expect(stored).toContain(stationId);
    expect(stored).not.toContain(code);
    expect(stored).not.toContain(token);
  });
});

describe("a paired machine", () => {
  let token: string, stationId: string;
  beforeAll(async () => { ({ token, stationId } = (await pair((await makeCode()).code)).body); });

  it("is known by its token, and works as its business without being a user", async () => {
    const r = await api.call("GET", "/probe", { token });
    expect(r.body).toEqual({
      device: { stationId, businessId: v.biz, ownerId: v.owner },
      user: null,
      tenant: v.owner,
    });
  });

  it("cannot be impersonated by a missing, unknown or staff token", async () => {
    for (const t of [undefined, "x".repeat(43), owner]) {
      expect((await api.call("GET", "/probe", { token: t })).status).toBe(401);
    }
  });

  it("cannot reach anything staff can", async () => {
    for (const path of [`/businesses/${v.biz}/orders`, `/businesses/${v.biz}/stations`, "/auth/me"]) {
      expect((await api.call("GET", path, { token })).status).toBe(401);
    }
  });

  it("is told it was removed, not that its token is wrong", async () => {
    const gone = (await pair((await makeCode()).code)).body;
    const r = await api.call("DELETE", `/businesses/${v.biz}/stations/${gone.stationId}`, { token: owner });
    expect(r.status).toBe(204);
    expect((await api.call("GET", "/probe", { token: gone.token })).status).toBe(410);
  });
});
