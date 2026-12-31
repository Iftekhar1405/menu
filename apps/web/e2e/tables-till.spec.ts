import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

/**
 * A shift worked from the Tables page alone: ordered, changed, printed,
 * cancelled and closed, with the paper read off a printer that is really there.
 */
const DB = process.env.DIRECT_URL ?? "";
const LOCAL = /@(localhost|127\.0\.0\.1):/.test(DB);
const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
const AGENT = resolve(process.cwd(), "../../packages/print-agent");
const PORT = 9127;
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

async function shot(page: Page, name: string) {
  await page.evaluate(() =>
    Promise.all(
      document.getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

test.skip(!LOCAL, "writes to the database, so only a local one will do");
test.beforeAll(() => db.connect());
test.afterAll(async () => {
  running.forEach((p) => p.kill());
  await db.end();
});

test("a shift is run from the Tables page", async ({ page }) => {
  const email = `till-${Date.now()}@example.test`;
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Asha Rao");
  await page.getByLabel("Email or phone number").fill(email);
  for (let i = 0; i < 6; i++) await page.getByLabel(`Choose a 6-digit PIN, digit ${i + 1} of 6`).fill(PIN[i]!);
  await page.getByLabel("Business name").fill("Till Test Cafe");
  await page.getByRole("button", { name: "Cafe" }).click();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Menu", exact: true })).toBeVisible();

  const biz = (await one("SELECT b.id FROM businesses b JOIN users u ON u.id = b.owner_id WHERE u.email = $1", [email])).id;
  const cat = (await one(
    "INSERT INTO menu_categories (id, business_id, name, position) VALUES (gen_random_uuid(), $1, 'Mains', 0) RETURNING id", [biz])).id;
  for (const [i, [name, price]] of ([["Butter Naan", 60], ["Paneer Tikka", 220], ["Dal Fry", 140]] as const).entries()) {
    await db.query(
      `INSERT INTO menu_items (id, business_id, category_id, name, price, is_available, position, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, true, $5, now())`, [biz, cat, name, price, i]);
  }
  for (const [i, label] of ["T1", "T2", "T3"].entries()) {
    await db.query("INSERT INTO tables (id, business_id, label, token, position) VALUES (gen_random_uuid(), $1, $2, $3, $4)",
      [biz, label, randomBytes(16).toString("hex"), i]);
  }

  const printer = run("dev/fake-printer-cli.ts", "--port", String(PORT));
  await page.goto("/settings/printing");
  await page.getByRole("button", { name: "Add a printer PC" }).click();
  await page.getByRole("button", { name: "Get a code" }).click();
  const code = (await page.getByTestId("pairing-code").textContent())!.trim();
  run("dev/device.ts", "--api", API, "--code", code, "--printer", `127.0.0.1:${PORT}`,
    "--home", join(mkdtempSync(join(tmpdir(), "till-e2e-")), "pc"));
  await expect(page.getByText("Kitchen PC is connected")).toBeVisible();

  const table = (label: string) => page.getByRole("button", { name: `Current order for table ${label}`, exact: true });
  const card = (label: string) => table(label).locator("..");
  const panel = page.getByRole("dialog", { name: "Current order for table T1" });
  const ask = page.getByRole("alertdialog");

  // ── Searched for and added from the keyboard, with notes and a part ──────
  await page.goto("/tables");
  await table("T1").click();
  const take = page.getByRole("dialog", { name: "Order for table T1", exact: true });
  await expect(take.getByLabel("Search the menu")).toBeFocused();
  await page.keyboard.type("naan");
  await page.keyboard.press("Enter");
  await page.keyboard.type("paneer");
  await page.keyboard.press("Enter");
  await expect(take).toContainText("₹280");
  await take.getByRole("button", { name: "Add note for Butter Naan" }).click();
  await take.getByRole("textbox", { name: "note for Butter Naan" }).fill("extra butter");
  await page.keyboard.press("Enter");
  await take.getByLabel("Quantity of Paneer Tikka").fill("0.5");
  await page.keyboard.press("Enter");
  await take.getByRole("button", { name: "Add order note" }).click();
  await take.getByRole("textbox", { name: "order note" }).fill("birthday");
  await page.keyboard.press("Enter");
  await expect(take).toContainText("₹170");
  await shot(page, "80-till-take-order");
  await take.getByRole("button", { name: /^Place order/ }).click();
  await expect(take).toHaveCount(0);
  await expect.poll(() => printer.text).toContain("0.5 x Paneer Tikka");
  expect(printer.text).toContain(">> extra butter");
  expect(printer.text).toContain(">> birthday");

  // ── Changed where it stands: three taps, one save ────────────────────────
  await table("T1").click();
  for (let i = 0; i < 3; i++) await panel.getByRole("button", { name: "More Butter Naan" }).click();
  await expect(panel.getByLabel("Quantity of Butter Naan")).toHaveValue("2.5");
  await expect(panel).toContainText("₹260");
  await expect(panel.getByText("Changed since the KOT printed")).toBeVisible();
  await panel.getByLabel("Price of Butter Naan").fill("50");
  await page.keyboard.press("Enter");
  await expect(panel).toContainText("₹235");
  await shot(page, "81-till-panel");
  await panel.getByRole("button", { name: "Print updated KOT" }).click();
  await expect.poll(() => printer.text).toContain("*** UPDATED KOT ***");
  expect(printer.text).toContain("2.5 x Butter Naan");
  await expect(panel.getByText("Changed since the KOT printed")).toHaveCount(0);
  await panel.getByRole("button", { name: "Show history" }).click();
  await expect(panel.getByText(/→ 2\.5$/)).toBeVisible();
  // Survives being asked for again: it was saved, not only drawn.
  await page.reload();
  await table("T1").click();
  await expect(panel.getByLabel("Quantity of Butter Naan")).toHaveValue("2.5");
  await expect(panel.getByLabel("Price of Butter Naan")).toHaveValue("50");

  // ── One dish off, with its slip ──────────────────────────────────────────
  await panel.getByRole("button", { name: "Remove Paneer Tikka" }).click();
  await expect(ask.getByLabel("Print KOT")).toBeChecked();
  await shot(page, "82-till-remove");
  await ask.getByRole("button", { name: "Remove" }).click();
  await expect(panel.getByLabel("Quantity of Paneer Tikka")).toHaveCount(0);
  await expect.poll(() => printer.text).toContain("*** CANCELLED ***");

  // ── On a phone ───────────────────────────────────────────────────────────
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "83-till-panel-phone");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1280, height: 800 });

  // ── Closed: a tap not yet saved is still charged for ─────────────────────
  await panel.getByRole("button", { name: "More Butter Naan" }).click();
  await panel.getByRole("button", { name: "Close table" }).click();
  const close = page.getByRole("dialog", { name: "Close table T1" });
  await expect(close.getByLabel("To pay")).toHaveText("₹150");
  await expect(close.getByLabel("Print bill")).toBeChecked();
  await shot(page, "84-till-close");
  await close.getByRole("button", { name: "UPI" }).click();
  await expect(card("T1")).toContainText("Free");
  await expect(panel).toHaveCount(0);
  await expect.poll(() => printer.text).toMatch(/TOTAL +150\.00/);

  // ── Unticked is remembered, and prints nothing ───────────────────────────
  const order = async (label: string) => {
    await page.getByRole("button", { name: `Add order for table ${label}` }).click();
    const sheet = page.getByRole("dialog", { name: `Order for table ${label}`, exact: true });
    await sheet.getByRole("button", { name: "Add Dal Fry" }).click();
    return sheet;
  };
  let sheet = await order("T2");
  await sheet.getByLabel("Print KOT").uncheck();
  await sheet.getByRole("button", { name: /^Place order/ }).click();
  await expect(card("T2")).toContainText("₹140");
  await page.reload();
  sheet = await order("T3");
  await expect(sheet.getByLabel("Print KOT")).not.toBeChecked();
  await sheet.getByRole("button", { name: /^Place order/ }).click();
  await expect(card("T3")).toContainText("₹140");

  await page.getByRole("button", { name: "Close table T2" }).click();
  const closeTwo = page.getByRole("dialog", { name: "Close table T2" });
  await closeTwo.getByLabel("Print bill").uncheck();
  await closeTwo.getByRole("button", { name: "Cash" }).click();
  await expect(card("T2")).toContainText("Free");
  await page.getByRole("button", { name: "Close table T3" }).click();
  await expect(page.getByRole("dialog", { name: "Close table T3" }).getByLabel("Print bill")).not.toBeChecked();
  await page.getByRole("button", { name: "Not now" }).click();

  // ── Cancelled, in red, from the same place ───────────────────────────────
  await table("T3").click();
  await page.getByRole("button", { name: "Cancel order" }).click();
  await ask.getByLabel("Print KOT").uncheck();
  await ask.getByRole("button", { name: "Cancel order" }).click();
  await expect(card("T3")).toContainText("Free");
  await shot(page, "85-till-tables");

  const paid = await db.query(
    `SELECT b.payment_mode::text AS mode, b.total::text FROM bills b WHERE b.business_id = $1 ORDER BY b.bill_number`, [biz]);
  expect(paid.rows).toEqual([{ mode: "upi", total: "150.00" }, { mode: "cash", total: "140.00" }]);
  // Nothing was printed for either table that said not to.
  expect(printer.text).not.toContain("Dal Fry");
});

test("the order board changes orders in place, and folds", async ({ page }) => {
  const email = `board-${Date.now()}@example.test`;
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Asha Rao");
  await page.getByLabel("Email or phone number").fill(email);
  for (let i = 0; i < 6; i++) await page.getByLabel(`Choose a 6-digit PIN, digit ${i + 1} of 6`).fill(PIN[i]!);
  await page.getByLabel("Business name").fill("Board Test Cafe");
  await page.getByRole("button", { name: "Cafe" }).click();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Menu", exact: true })).toBeVisible();
  const biz = (await one("SELECT b.id FROM businesses b JOIN users u ON u.id = b.owner_id WHERE u.email = $1", [email])).id;
  const cat = (await one(
    "INSERT INTO menu_categories (id, business_id, name, position) VALUES (gen_random_uuid(), $1, 'Mains', 0) RETURNING id", [biz])).id;
  for (const name of ["Dal Fry", "Jeera Rice"]) {
    await db.query(
      `INSERT INTO menu_items (id, business_id, category_id, name, price, is_available, position, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3, 100, true, 0, now())`, [biz, cat, name]);
  }
  await db.query("INSERT INTO tables (id, business_id, label, token, position) VALUES (gen_random_uuid(), $1, 'T1', $2, 1)",
    [biz, randomBytes(16).toString("hex")]);

  // ── The menu can be searched too ─────────────────────────────────────────
  await page.goto("/menu");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByLabel("Search your dishes")).toBeFocused();
  await page.keyboard.type("jeera");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await shot(page, "87-menu-search");
  await expect(page.getByRole("button", { name: /^Jeera Rice/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Dal Fry/ })).toHaveCount(0);

  await page.goto("/tables");
  await page.getByRole("button", { name: "Add order for table T1" }).click();
  await page.getByRole("button", { name: "Add Dal Fry" }).click();
  await page.getByRole("button", { name: "Add Jeera Rice" }).click();
  await page.getByRole("button", { name: /^Place order/ }).click();

  await page.goto("/orders");
  await page.getByRole("button", { name: "Less Dal Fry" }).click();
  await expect(page.getByRole("article")).toContainText("₹150");
  await shot(page, "86-board");
  await page.getByRole("button", { name: "Collapse all" }).click();
  await expect(page.getByLabel("Quantity of Dal Fry")).toHaveCount(0);
  await expect(page.getByRole("article")).toContainText("₹150");
  await page.getByRole("button", { name: "Expand all" }).click();
  await expect(page.getByLabel("Quantity of Dal Fry")).toHaveValue("0.5");
  await page.getByRole("button", { name: "Close table" }).click();
  await page.getByRole("dialog", { name: "Close table T1" }).getByRole("button", { name: "Card", exact: true }).click();
  await expect(page.getByRole("article")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Earlier today/ })).toBeVisible();

  // ── Serving the last round asks what closing asks ────────────────────────
  await page.goto("/tables");
  await page.getByRole("button", { name: "Add order for table T1" }).click();
  await page.getByRole("button", { name: "Add Dal Fry" }).click();
  await page.getByRole("button", { name: /^Place order/ }).click();
  await page.goto("/orders");
  for (const step of ["Start", "Ready", "Served"]) {
    await page.getByRole("article").getByRole("button", { name: step, exact: true }).click();
  }
  // The badge goes under the name; it does not squeeze it.
  const name = await page.getByRole("heading", { name: "Table T1", exact: true }).boundingBox();
  expect(name!.height).toBeLessThan(40);
  const last = page.getByRole("dialog", { name: "Close table T1" });
  await expect(last.getByLabel("Print bill")).toBeChecked();
  await shot(page, "88-serve-last");
  await last.getByLabel("Print bill").uncheck();
  await last.getByRole("button", { name: "Served, pay later" }).click();
  await expect(page.getByRole("heading", { name: /To collect/ })).toBeVisible();

  // ── Marked paid from Sales: the same tick, and the bill once it is saved ─
  await page.goto("/sales");
  await page.getByRole("button", { name: /Unpaid/ }).filter({ hasText: "T1" }).click();
  await page.getByRole("button", { name: "Mark paid" }).click();
  const pay = page.getByRole("dialog", { name: /^Mark bill #\d+ paid$/ });
  await expect(pay.getByLabel("Print bill")).not.toBeChecked();
  await pay.getByLabel("Print bill").check();
  await shot(page, "89-sales-pay");
  // No printer in this shop, so its bill is a file.
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    pay.getByRole("button", { name: "Cash", exact: true }).click(),
  ]);
  expect(file.suggestedFilename()).toBe("bill-table-T1.pdf");
  await expect(page.getByText("Paid · Cash")).toBeVisible();

  // Correcting how it was paid is not a moment for paper.
  await page.getByRole("button", { name: /Paid · Cash/ }).click();
  await page.getByRole("button", { name: "Change mode" }).click();
  await expect(page.getByRole("dialog", { name: "Change payment mode" }).getByLabel("Print bill")).toHaveCount(0);
});
