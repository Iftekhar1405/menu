import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

/** The Tables page says what each table is doing, and what it has ordered. */
const DB = process.env.DIRECT_URL ?? "";
const LOCAL = /@(localhost|127\.0\.0\.1):/.test(DB);
const SHOTS = "e2e/shots";
const PIN = "482913";

const { Client } = createRequire(resolve(process.cwd(), "../api/package.json"))("pg");
const db = new Client({ connectionString: DB });
const one = async (sql: string, args: unknown[]) => (await db.query(sql, args)).rows[0];

async function typePin(page: Page, label: string) {
  for (let i = 0; i < 6; i++) await page.getByLabel(`${label}, digit ${i + 1} of 6`).fill(PIN[i]!);
}

/** Taken once nothing is still fading, or the colours in it are not the real ones. */
async function shot(page: Page, name: string, fullPage = false) {
  await page.evaluate(() =>
    Promise.all(
      document.getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage });
}

test.skip(!LOCAL, "writes to the database, so only a local one will do");
test.beforeAll(() => db.connect());
test.afterAll(() => db.end());

test("a table shows its status, and its current order behind the i", async ({ page }) => {
  const email = `table-status-${Date.now()}@example.test`;
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Asha Rao");
  await page.getByLabel("Email or phone number").fill(email);
  await typePin(page, "Choose a 6-digit PIN");
  await page.getByLabel("Business name").fill("Status Test Cafe");
  await page.getByRole("button", { name: "Cafe" }).click();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Menu", exact: true })).toBeVisible();

  const biz = (await one("SELECT b.id FROM businesses b JOIN users u ON u.id = b.owner_id WHERE u.email = $1", [email])).id;
  const cat = (await one(
    "INSERT INTO menu_categories (id, business_id, name, position) VALUES (gen_random_uuid(), $1, 'Mains', 0) RETURNING id", [biz])).id;
  await db.query(
    `INSERT INTO menu_items (id, business_id, category_id, name, price, is_available, position, updated_at)
     VALUES (gen_random_uuid(), $1, $2, 'Butter Naan', 60, true, 0, now())`, [biz, cat]);
  for (let i = 1; i <= 6; i++) {
    await db.query(
      "INSERT INTO tables (id, business_id, label, token, position, is_active) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5)",
      [biz, `T${i}`, randomBytes(16).toString("hex"), i, i !== 6]);
  }

  const info = (label: string) => page.getByRole("button", { name: `Current order for table ${label}`, exact: true });
  const card = (label: string) => info(label).locator("..");
  const sheet = (label: string) => page.getByRole("dialog", { name: `Current order for table ${label}` });

  // ── Nothing ordered yet ──────────────────────────────────────────────────
  await page.goto("/tables");
  await expect(card("T1")).toContainText("Free");
  await expect(card("T6")).toContainText("Paused");
  await info("T6").click();
  await expect(sheet("T6")).toContainText("This table is paused and has no order.");
  await sheet("T6").getByRole("button", { name: "Close", exact: true }).click();

  // ── Tapping an empty table orders for it, and turns the card ─────────────
  const order = async (label: string) => {
    const take = page.getByRole("dialog", { name: `Order for table ${label}`, exact: true });
    await take.getByRole("button", { name: "Add Butter Naan" }).click();
    await take.getByRole("button", { name: /^Place order/ }).click();
    await expect(take).toHaveCount(0);
  };
  await info("T1").click();
  await order("T1");
  await expect(card("T1")).toContainText("Accepted");
  for (const t of ["T2", "T3", "T4"]) {
    await page.getByRole("button", { name: `Add order for table ${t}` }).click();
    await order(t);
  }

  // ── Moved elsewhere, it follows without a reload ─────────────────────────
  const move = (label: string, status: string) =>
    db.query(
      `UPDATE order_rounds r SET status = $3::"OrderStatus" FROM orders o JOIN tables t ON t.id = o.table_id
        WHERE r.order_id = o.id AND o.business_id = $1 AND t.label = $2`, [biz, label, status]);
  await move("T2", "placed");
  await move("T3", "ready");
  await move("T4", "completed");
  await db.query("UPDATE orders SET completed_at = now() WHERE business_id = $1 AND status = 'completed'", [biz]);
  await expect(card("T2")).toContainText("New order");
  await expect(card("T3")).toContainText("Ready");
  await expect(card("T4")).toContainText("Served");
  await shot(page, "70-table-status", true);

  // ── A second round, with its own status ──────────────────────────────────
  await page.getByRole("button", { name: "Add order for table T3" }).click();
  await order("T3");
  await info("T3").click();
  await expect(sheet("T3")).toContainText("Round 2");
  await expect(sheet("T3")).toContainText("₹120");
  await shot(page, "71-table-order");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "72-table-order-phone");
  await sheet("T3").getByRole("button", { name: "Close", exact: true }).click();
  await shot(page, "73-table-status-phone", true);
  // Choosing tables for QR cards is kept apart from serving them.
  await expect(page.getByText("Select all")).toHaveCount(0);
  await page.getByRole("button", { name: "Manage tables & QR" }).click();
  await page.getByLabel("Select T1").check();
  await expect(page.getByText("1 selected")).toBeVisible();
  await shot(page, "75-manage-tables-phone", true);
  await page.getByRole("button", { name: "Done", exact: true }).click();

  // ── How long it has been taken, and a bill that shuts the window ─────────
  await db.query(
    `UPDATE orders o SET placed_at = now() - interval '65 minutes' FROM tables t
      WHERE t.id = o.table_id AND o.business_id = $1 AND t.label = 'T3'`, [biz]);
  await expect(card("T3")).toContainText("1 h 05 min");
  await info("T3").click();
  await expect(sheet("T3")).toContainText("Occupied · 1 h 05 min");
  const bill = async (choice: string) => {
    await sheet("T3").getByRole("button", { name: "Bill", exact: true }).click();
    const download = page.waitForEvent("download");
    await sheet("T3").getByRole("menuitem", { name: choice, exact: true }).click();
    expect((await download).suggestedFilename()).toBe("bill-table-T3.pdf");
  };
  // Escape shuts the menu and leaves the window.
  await sheet("T3").getByRole("button", { name: "Bill", exact: true }).click();
  await shot(page, "76-bill-menu");
  await page.keyboard.press("Escape");
  await expect(sheet("T3").getByRole("menu")).toHaveCount(0);
  await bill("Bill");
  await bill("Save as PDF");
  await expect(sheet("T3")).toBeVisible();
  await bill("Bill and close");
  await expect(sheet("T3")).toHaveCount(0);
  // Billed is not paid: the table is still taken.
  await expect(card("T3")).not.toContainText("Free");

  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await shot(page, "74-table-status-dark", true);
});
