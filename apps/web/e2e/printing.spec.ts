import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

/**
 * A shop with one printer PC, whose printer is off when it matters.
 *
 * The PC is the real print core run by its development tool, and the printer
 * a program that listens where a network printer would. Time is moved in the
 * database, so this runs against the local one or not at all.
 */
const DB = process.env.DIRECT_URL ?? "";
const LOCAL = /@(localhost|127\.0\.0\.1):/.test(DB);
const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
const AGENT = resolve(process.cwd(), "../../packages/print-agent");
const PORT = 9123;
const SHOTS = "e2e/shots";
const PIN = "482913";

const { Client } = createRequire(resolve(process.cwd(), "../api/package.json"))("pg");
const db = new Client({ connectionString: DB });
const one = async (sql: string, args: unknown[]) => (await db.query(sql, args)).rows[0];

const running: ChildProcess[] = [];
function run(...args: string[]) {
  const p = spawn(process.execPath, ["--import", "tsx", ...args], { cwd: AGENT });
  running.push(p);
  const said = { text: "", stop: () => p.kill() };
  p.stdout.on("data", (d) => (said.text += d));
  p.stderr.on("data", (d) => (said.text += d));
  return said;
}

async function typePin(page: Page, label: string) {
  for (let i = 0; i < 6; i++) await page.getByLabel(`${label}, digit ${i + 1} of 6`).fill(PIN[i]!);
}

test.skip(!LOCAL, "moves time in the database, so only a local one will do");
test.beforeAll(() => db.connect());
test.afterAll(async () => {
  running.forEach((p) => p.kill());
  await db.end();
});

test("the board shows what did not print, to owner and kitchen, and prints it once", async ({ page, browser }) => {
  // ── A shop, a printer PC, and somebody in the kitchen ────────────────────
  const email = `printing-${Date.now()}@example.test`;
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Asha Rao");
  await page.getByLabel("Email or phone number").fill(email);
  await typePin(page, "Choose a 6-digit PIN");
  await page.getByLabel("Business name").fill("Printing Test Cafe");
  await page.getByRole("button", { name: "Cafe" }).click();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Menu", exact: true })).toBeVisible();

  const owner = (await one("SELECT id FROM users WHERE email = $1", [email])).id;
  const biz = (await one("SELECT id FROM businesses WHERE owner_id = $1", [owner])).id;
  const cat = (await one(
    "INSERT INTO menu_categories (id, business_id, name, position) VALUES (gen_random_uuid(), $1, 'All', 0) RETURNING id", [biz])).id;
  const dish = (await one(
    `INSERT INTO menu_items (id, business_id, category_id, name, price, is_available, position, updated_at)
     VALUES (gen_random_uuid(), $1, $2, 'Butter Naan', 60, true, 0, now()) RETURNING id`, [biz, cat])).id;
  const table = (await one(
    "INSERT INTO tables (id, business_id, label, token, position) VALUES (gen_random_uuid(), $1, 'T4', $2, 1) RETURNING id",
    [biz, randomBytes(16).toString("hex")])).id;
  const phone = `+9197${String(Date.now()).slice(-8)}`;
  // The same PIN as the owner, already changed from the one they were given.
  const cook = (await one(
    `INSERT INTO users (id, pin_hash, full_name, phone, role, verified_at, updated_at)
     SELECT gen_random_uuid(), pin_hash, 'Ramesh', $2, 'kitchen', now(), now() FROM users WHERE id = $1 RETURNING id`, [owner, phone])).id;
  await db.query(
    "INSERT INTO business_staff (id, business_id, user_id, role, updated_at) VALUES (gen_random_uuid(), $1, $2, 'kitchen', now())", [biz, cook]);

  let printer = run("dev/fake-printer-cli.ts", "--port", String(PORT));
  await page.goto("/settings/printing");
  await page.getByRole("button", { name: "Add a printer PC" }).click();
  await page.getByRole("button", { name: "Get a code" }).click();
  const code = (await page.getByTestId("pairing-code").textContent())!.trim();
  const pc = run("dev/device.ts", "--api", API, "--code", code, "--printer", `127.0.0.1:${PORT}`,
    "--home", join(mkdtempSync(join(tmpdir(), "print-e2e-")), "pc"));
  await expect(page.getByText("Kitchen PC is connected")).toBeVisible();
  // Tickets from before a machine came are none of its business, and time is about to move.
  await db.query("UPDATE print_stations SET created_at = now() - interval '1 day' WHERE business_id = $1", [biz]);

  const kitchen = await (await browser.newContext()).newPage();
  await kitchen.goto("/login");
  await kitchen.getByLabel("Email or phone number").fill(phone);
  await typePin(kitchen, "6-digit PIN");
  await expect(kitchen.getByRole("link", { name: "Orders" })).toBeVisible();

  const order = async (quantity: number) => {
    await db.query("SELECT place_table_round($1, $2, $3::jsonb)", [table, biz, JSON.stringify([{ itemId: dish, variantId: null, quantity }])]);
  };
  const aMinutePasses = () =>
    db.query("UPDATE order_events SET at = at - interval '61 seconds' WHERE business_id = $1", [biz]);
  const strip = (p: Page) => p.getByRole("region", { name: "Printing problems" });

  // ── The printer is off when the order is accepted ────────────────────────
  printer.stop();
  await order(2);
  await page.goto("/orders");
  await page.getByRole("button", { name: "Accept" }).click();
  await expect.poll(() => pc.text).toContain("failed");
  await expect(strip(page)).toHaveCount(0);
  await aMinutePasses();

  for (const p of [page, kitchen]) {
    await expect(strip(p)).toContainText(/KOT \d+ · Table T4 · not printed on Kitchen PC/);
    await expect(strip(p)).toContainText("Could not reach the printer");
    await expect(p.getByText("KOT not printed")).toBeVisible();
  }
  await page.screenshot({ path: `${SHOTS}/40-kot-not-printed.png`, fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: `${SHOTS}/41-kot-not-printed-phone.png`, fullPage: true });
  await page.setViewportSize({ width: 1280, height: 800 });

  // ── Asked for by both of them, it prints once ────────────────────────────
  await kitchen.getByRole("button", { name: "Print again" }).first().click();
  await expect(strip(kitchen)).toContainText("sent again, waiting for Kitchen PC");
  await page.getByRole("button", { name: "Print again" }).first().click();
  const open = await one(
    "SELECT count(*)::int AS n FROM print_requests WHERE business_id = $1 AND fulfilled_at IS NULL", [biz]);
  expect(open.n).toBe(1);
  printer = run("dev/fake-printer-cli.ts", "--port", String(PORT));
  await expect.poll(() => printer.text).toContain("listening");
  await page.getByRole("button", { name: "Print again" }).first().click();
  await expect.poll(() => printer.text).toContain("2 x Butter Naan");
  // The kitchen has never had this one, so it is no reprint.
  expect(printer.text).not.toContain("REPRINT");
  await expect(strip(page)).toHaveCount(0);

  // ── A copy of one that printed says what it is ───────────────────────────
  await page.getByRole("button", { name: "Print KOT again" }).click();
  await page.getByRole("button", { name: "Print again", exact: true }).click();
  await expect.poll(() => printer.text).toContain("*** REPRINT ***");
  expect(printer.text.match(/2 x Butter Naan/g)).toHaveLength(2);

  // ── A cancellation nobody was told about outlives its order ──────────────
  printer.stop();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Cancel order" }).click();
  await expect.poll(() => pc.text).toMatch(/\(void\): failed/);
  await aMinutePasses();
  await expect(strip(page)).toContainText(/Cancellation for KOT \d+ · Table T4/);
  await expect(page.getByRole("button", { name: "Bill" })).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/42-void-not-printed.png`, fullPage: true });
  await strip(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(page.getByText("Has the kitchen been told to stop cooking it?")).toBeVisible();
  await page.getByRole("button", { name: "Yes, dismiss" }).click();
  await expect(strip(page)).toHaveCount(0);
  await expect(strip(kitchen)).toHaveCount(0);
});
