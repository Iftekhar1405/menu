import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

/** Parcels, from the first dish to the sales report. */
const DB = process.env.DIRECT_URL ?? "";
const LOCAL = /@(localhost|127\.0\.0\.1):/.test(DB);
const PIN = "482913";

const { Client } = createRequire(resolve(process.cwd(), "../api/package.json"))("pg");
const db = new Client({ connectionString: DB });
const one = async (sql: string, args: unknown[]) => (await db.query(sql, args)).rows[0];

async function shot(page: Page, name: string) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: `e2e/shots/${name}.png` });
}

test.skip(!LOCAL, "writes to the database, so only a local one will do");
test.use({ actionTimeout: 10_000 });
test.beforeAll(() => db.connect());
test.afterAll(() => db.end());

test("a parcel is ordered, paid, made and handed over", async ({ page }, info) => {
  const device = info.project.name;
  const email = `parcels-${Date.now()}@example.test`;
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Asha Rao");
  await page.getByLabel("Email or phone number").fill(email);
  for (let i = 0; i < 6; i++) await page.getByLabel(`Choose a 6-digit PIN, digit ${i + 1} of 6`).fill(PIN[i]!);
  await page.getByLabel("Business name").fill("Parcel Test Cafe");
  await page.getByRole("button", { name: "Cafe" }).click();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Menu", exact: true })).toBeVisible();

  const biz = (await one("SELECT b.id FROM businesses b JOIN users u ON u.id = b.owner_id WHERE u.email = $1", [email])).id;
  const cat = (await one(
    "INSERT INTO menu_categories (id, business_id, name, position) VALUES (gen_random_uuid(), $1, 'Mains', 0) RETURNING id", [biz])).id;
  await db.query(
    `INSERT INTO menu_items (id, business_id, category_id, name, price, is_available, position, updated_at)
     VALUES (gen_random_uuid(), $1, $2, 'Butter Naan', 60, true, 0, now())`, [biz, cat]);
  for (let i = 1; i <= 3; i++) {
    await db.query(
      "INSERT INTO tables (id, business_id, label, token, position, is_active) VALUES (gen_random_uuid(), $1, $2, $3, $4, true)",
      [biz, `T${i}`, randomBytes(16).toString("hex"), i]);
  }

  const cards = page.getByRole("region", { name: "Parcels" });
  const take = page.getByRole("dialog", { name: "New parcel" });
  const place = async (name: string, button: RegExp) => {
    await page.getByRole("button", { name: "+ New parcel" }).first().click();
    if (name) await take.getByLabel("Customer name").fill(name);
    await take.getByRole("button", { name: "Add Butter Naan" }).click();
    await take.getByRole("button", { name: button }).click();
  };

  // ── Started from the tables page, and paid for there and then ────────────
  await page.goto("/tables");
  await expect(cards).toContainText("None open");
  await place("Asha", /^Place & take payment/);
  const pay = page.getByRole("dialog", { name: "Take payment for parcel #1" });
  await expect(pay.getByLabel("To pay")).toContainText("60");
  await shot(page, `parcel-pay-${device}`);
  await pay.getByRole("button", { name: "UPI" }).click();
  await expect(pay).toBeHidden();

  // ── A second one, at the same time ───────────────────────────────────────
  await place("", /^Place order/);
  await expect(cards).toContainText("2 open");
  await shot(page, `parcel-tables-${device}`);

  await page.getByRole("link", { name: /^Parcels/ }).last().click();
  await expect(page).toHaveURL(/\/parcels$/);
  const first = page.getByRole("listitem").filter({ hasText: "Asha" });
  await expect(first).toContainText("PAID");

  // ── Paid for: not to be changed until the payment is undone ──────────────
  await page.getByRole("button", { name: "Open parcel #1" }).click();
  const sheet = page.getByRole("dialog", { name: /^Current order for parcel #1/ });
  await expect(sheet.getByRole("button", { name: "Cancel parcel" })).toBeHidden();
  await expect(sheet.getByRole("button", { name: "+ Add order" })).toBeHidden();
  await sheet.getByRole("button", { name: "Undo payment" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Undo payment" }).click();
  await expect(sheet.getByRole("button", { name: "Cancel parcel" })).toBeVisible();
  await shot(page, `parcel-sheet-${device}`);
  await sheet.getByRole("button", { name: "Take payment" }).click();
  await pay.getByRole("button", { name: "Cash" }).click();
  await expect(sheet).toContainText("PAID");
  await shot(page, `parcel-paid-${device}`);

  // ── Handed over: nothing left to collect ─────────────────────────────────
  await sheet.getByRole("button", { name: "Hand over" }).click();
  await page.getByRole("dialog", { name: "Hand over parcel #1" }).getByRole("button", { name: "Handed over" }).click();
  await expect(first).toBeHidden();

  // ── The other takes more dishes, and is cancelled ────────────────────────
  await page.getByRole("button", { name: "Add to parcel #2" }).click();
  const add = page.getByRole("dialog", { name: "Add to parcel #2" });
  await add.getByRole("button", { name: "Add Butter Naan" }).click();
  await add.getByRole("button", { name: /^Place order/ }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "#2" })).toContainText("120");
  await shot(page, `parcel-page-${device}`);

  // ── Everywhere else orders go ────────────────────────────────────────────
  await page.goto("/orders");
  // A phone shows one column at a time.
  if (device === "mobile") await page.getByText(/^Taken/).first().click();
  await expect(page.getByRole("heading", { name: "Parcel #2" }).first()).toBeVisible();
  await shot(page, `parcel-orders-${device}`);
  await page.goto("/parcels");
  await page.getByRole("button", { name: "Open parcel #2" }).click();
  await page.getByRole("button", { name: "Cancel parcel" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel order" }).click();
  await expect(page.getByText("No parcels right now")).toBeVisible();
  await page.goto("/sales");
  await expect(page.getByText(/Parcel$/).filter({ visible: true }).first()).toBeVisible();
  await page.goto("/insights");
  await expect(page.getByText("Eaten here or taken away").first()).toBeVisible();
  await shot(page, `parcel-insights-${device}`);
  await page.goto("/tables");
  await page.getByRole("button", { name: "Manage tables & QR" }).click();
  await expect(page.getByText("Parcel", { exact: true })).toBeHidden();
});
