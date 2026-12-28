import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

/**
 * An order taken by mouth, from the Tables page to the bill on paper.
 *
 * The printer PC is the real print core and the printer a program listening
 * where one would, as in printing.spec.ts.
 */
const DB = process.env.DIRECT_URL ?? "";
const LOCAL = /@(localhost|127\.0\.0\.1):/.test(DB);
const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
const AGENT = resolve(process.cwd(), "../../packages/print-agent");
const PORT = 9124;
const SHOTS = "e2e/shots";
const PIN = "482913";

const { Client } = createRequire(resolve(process.cwd(), "../api/package.json"))("pg");
const db = new Client({ connectionString: DB });
const one = async (sql: string, args: unknown[]) => (await db.query(sql, args)).rows[0];

const running: ChildProcess[] = [];
function run(...args: string[]) {
  const p = spawn(process.execPath, ["--import", "tsx", ...args], { cwd: AGENT });
  running.push(p);
  const said = { text: "" };
  p.stdout.on("data", (d) => (said.text += d));
  p.stderr.on("data", (d) => (said.text += d));
  return said;
}

async function typePin(page: Page, label: string) {
  for (let i = 0; i < 6; i++) await page.getByLabel(`${label}, digit ${i + 1} of 6`).fill(PIN[i]!);
}

test.skip(!LOCAL, "writes to the database, so only a local one will do");
test.beforeAll(() => db.connect());
test.afterAll(async () => {
  running.forEach((p) => p.kill());
  await db.end();
});

test("an owner takes an order for a table, and its KOT and bill come out of the printer", async ({ page }) => {
  const email = `staff-order-${Date.now()}@example.test`;
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Asha Rao");
  await page.getByLabel("Email or phone number").fill(email);
  await typePin(page, "Choose a 6-digit PIN");
  await page.getByLabel("Business name").fill("Counter Test Cafe");
  await page.getByRole("button", { name: "Cafe" }).click();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Menu", exact: true })).toBeVisible();

  const biz = (await one("SELECT b.id FROM businesses b JOIN users u ON u.id = b.owner_id WHERE u.email = $1", [email])).id;
  const cat = (await one(
    "INSERT INTO menu_categories (id, business_id, name, position) VALUES (gen_random_uuid(), $1, 'Mains', 0) RETURNING id", [biz])).id;
  await db.query(
    `INSERT INTO menu_items (id, business_id, category_id, name, price, is_available, position, updated_at)
     VALUES (gen_random_uuid(), $1, $2, 'Butter Naan', 60, true, 0, now())`, [biz, cat]);
  // One statement: a dish with neither a price nor a size is refused at commit.
  await db.query(
    `WITH dish AS (
       INSERT INTO menu_items (id, business_id, category_id, name, price, is_available, position, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 'Paneer Tikka', NULL, true, 1, now()) RETURNING id)
     INSERT INTO menu_item_variants (id, item_id, business_id, name, price, position)
     SELECT gen_random_uuid(), dish.id, $1, v.name, v.price, v.position
       FROM dish, (VALUES ('Half', 120, 0), ('Full', 220, 1)) AS v (name, price, position)`, [biz, cat]);
  await db.query(
    "INSERT INTO tables (id, business_id, label, token, position) VALUES (gen_random_uuid(), $1, 'T4', $2, 1)",
    [biz, randomBytes(16).toString("hex")]);

  // ── With no printer, Bill is a download, as it always was ────────────────
  const take = async (...add: string[]) => {
    await page.goto("/tables");
    await page.getByRole("button", { name: "Add order for table T4" }).click();
    for (const a of add) await page.getByRole("button", { name: a, exact: true }).click();
  };
  await take("Add Butter Naan", "Add Butter Naan", "Add Paneer Tikka, Full");
  const sheet = page.getByRole("dialog", { name: "Order for table T4" });
  await expect(sheet).toContainText("₹340");
  await page.screenshot({ path: `${SHOTS}/50-take-order.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: `${SHOTS}/51-take-order-phone.png` });
  await page.setViewportSize({ width: 1280, height: 800 });
  await sheet.getByLabel("Search the menu").fill("half");
  await expect(sheet.getByRole("button", { name: "Add Butter Naan" })).toHaveCount(0);
  await sheet.getByRole("button", { name: /^Place order/ }).click();
  await expect(page.getByText(/Order #1 for table T4 has gone to the kitchen/)).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/52-tables.png` });

  await page.goto("/orders");
  await expect(page.getByRole("button", { name: "Accept" })).toHaveCount(0);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Bill", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("bill-table-T4.pdf");

  // ── A printer PC, and a second round ─────────────────────────────────────
  const printer = run("dev/fake-printer-cli.ts", "--port", String(PORT));
  await page.goto("/settings/printing");
  await page.getByRole("button", { name: "Add a printer PC" }).click();
  await page.getByRole("button", { name: "Get a code" }).click();
  const code = (await page.getByTestId("pairing-code").textContent())!.trim();
  run("dev/device.ts", "--api", API, "--code", code, "--printer", `127.0.0.1:${PORT}`,
    "--home", join(mkdtempSync(join(tmpdir(), "bill-e2e-")), "pc"));
  await expect(page.getByText("Kitchen PC is connected")).toBeVisible();

  await take("Add Butter Naan");
  await page.getByRole("button", { name: /^Place order/ }).click();
  await expect.poll(() => printer.text).toContain("1 x Butter Naan");

  // ── The bill, with both rounds on it, though it was asked for after one ──
  await page.goto("/orders");
  await page.getByRole("button", { name: "Bill", exact: true }).click();
  await expect(page.getByText("Bill for table T4 sent to Kitchen PC.")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/53-bill-sent.png` });
  await expect.poll(() => printer.text).toMatch(/Butter Naan +180\.00/);
  expect(printer.text).toMatch(/Paneer Tikka +220\.00/);
  expect(printer.text).toMatch(/TOTAL +400\.00/);

  // ── A second PC makes it a choice ────────────────────────────────────────
  await db.query(
    "INSERT INTO print_stations (business_id, name, platform, updated_at) VALUES ($1, 'Counter PC', 'windows', now())", [biz]);
  await page.goto("/settings/printing");
  const choice = page.getByRole("radio", { name: "Print bills here" });
  await expect(choice).toHaveCount(2);
  await choice.first().click();
  await expect(choice.first()).toBeChecked();
  await page.screenshot({ path: `${SHOTS}/54-print-bills-here.png`, fullPage: true });
});
