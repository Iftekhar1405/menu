import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";

/**
 * The app itself, against the local API and a program that listens where a
 * network printer would. It writes to the database, so only a local one.
 */
const DB = process.env.DIRECT_URL ?? "";
const LOCAL = /@(localhost|127\.0\.0\.1):/.test(DB);
const API = "http://localhost:4000";
const PORT = 9123;
const SHOTS = resolve(process.cwd(), "e2e/shots");
const AGENT = resolve(process.cwd(), "../../packages/print-agent");
const { Client } = createRequire(resolve(process.cwd(), "../api/package.json"))("pg");
const db = new Client({ connectionString: DB });
const one = async (sql: string, args: unknown[]) => (await db.query(sql, args)).rows[0];

let fake: ChildProcess | null = null;
let paper = "";
async function printerOn() {
  fake = spawn(process.execPath, ["--import", "tsx", "dev/fake-printer-cli.ts", "--port", String(PORT)], { cwd: AGENT });
  let said = "";
  fake.stdout!.on("data", (d) => {
    said += d;
    paper += d;
  });
  await expect.poll(() => said).toContain("listening");
}
async function printerOff() {
  const was = fake;
  fake = null;
  if (was && was.exitCode === null) await new Promise((r) => (was.once("exit", r), was.kill()));
}
const copies = (words: string) => paper.split(words).length - 1;

/** A shop with one table and one dish, and an owner to speak for it. */
async function shop() {
  const email = `print-app-${Date.now()}@example.test`;
  const call = async (method: string, path: string, body: object, token?: string) => {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    const said = await res.json();
    if (!res.ok) throw new Error(`${path}: ${JSON.stringify(said)}`);
    return said;
  };
  const { accessToken: token, user } = await call("POST", "/auth/signup", {
    identifier: email, pin: "482913", fullName: "Asha Rao", businessName: "Print App Cafe", businessType: "cafe", country: "IN",
  });
  const biz = (await one("SELECT id FROM businesses WHERE owner_id = $1", [user.id])).id;
  const cat = (await one(
    "INSERT INTO menu_categories (id, business_id, name, position) VALUES (gen_random_uuid(), $1, 'All', 0) RETURNING id", [biz])).id;
  const dish = (await one(
    `INSERT INTO menu_items (id, business_id, category_id, name, price, is_available, position, updated_at)
     VALUES (gen_random_uuid(), $1, $2, 'Butter Naan', 60, true, 0, now()) RETURNING id`, [biz, cat])).id;
  let tables = 0;
  return {
    biz: biz as string,
    code: async () => (await call("POST", `/businesses/${biz}/printer-codes`, { name: "Kitchen PC" }, token)).code as string,
    /** Placed at a table of its own, and accepted. */
    async order(quantity: number) {
      const table = (await one(
        "INSERT INTO tables (id, business_id, label, token, position) VALUES (gen_random_uuid(), $1, $2, $3, 1) RETURNING id",
        [biz, `T${++tables}`, randomBytes(16).toString("hex")])).id;
      await db.query("SELECT place_table_round($1, $2, $3::jsonb)", [table, biz, JSON.stringify([{ itemId: dish, variantId: null, quantity }])]);
      const o = await one("SELECT id FROM orders WHERE table_id = $1", [table]);
      await call("PATCH", `/businesses/${biz}/orders/${o.id}/status`, { status: "accepted" }, token);
    },
  };
}

const home = mkdtempSync(join(tmpdir(), "print-app-"));
let app: ElectronApplication;
let page: Page;
async function launch(...args: string[]) {
  app = await _electron.launch({ args: [`--user-data-dir=${home}`, "--lang=en-US", ".", ...args] });
  page = await app.firstWindow();
  page.setDefaultTimeout(10_000);
}
const visible = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible());
const shot = async (name: string) => {
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};

test.skip(!LOCAL, "writes to the database, so only a local one will do");
test.describe.configure({ mode: "serial" });
let s: Awaited<ReturnType<typeof shop>>;
test.beforeAll(async () => {
  await db.connect();
  s = await shop();
  await printerOn();
  await launch();
});
test.afterAll(async () => {
  await app?.evaluate(({ app: a }) => a.exit(0)).catch(() => {});
  await printerOff();
  await db.end();
});

test("a code, a printer and a test print, and then a KOT", async () => {
  expect(await app.evaluate(({ app: a }) => a.getPath("userData"))).toBe(home);
  await expect(page.getByRole("heading", { name: "Connect this PC to your shop" })).toBeVisible();
  await page.getByLabel("Code").fill("zzzz-zzzz");
  await page.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByText("That code is wrong or has expired")).toBeVisible();
  await shot("1-pair");
  await page.getByLabel("Code").fill((await s.code()).toLowerCase().replace(/^(.{4})/, "$1-"));
  await page.getByRole("button", { name: "Connect" }).click();

  await expect(page.getByRole("heading", { name: "Choose the kitchen printer" })).toBeVisible();
  await page.getByRole("combobox").selectOption({ label: "Network printer (by its address)" });
  await page.getByLabel("Printer's IP address").fill("127.0.0.1");
  await page.getByLabel("Port").fill(String(PORT));
  await page.getByRole("button", { name: "Test print" }).click();
  await expect(page.getByText("Check that a test ticket came out")).toBeVisible();
  expect(paper).toContain("Print App Cafe");
  await shot("2-setup");
  await page.getByRole("button", { name: "Save" }).click();

  await expect(page.getByText("Working", { exact: true })).toBeVisible();
  await s.order(2);
  await expect(page.getByRole("listitem").filter({ hasText: "Table T1" })).toContainText("Sent to printer");
  expect(copies("2 x Butter Naan")).toBe(1);
  await shot("3-running");
});

test("a ticket that did not print says so, and prints once when asked", async () => {
  await printerOff();
  await s.order(3);
  const line = page.getByRole("listitem").filter({ hasText: "Table T2" });
  await expect(line).toContainText("Not printed");
  await expect(line).toContainText(`Could not reach the printer at 127.0.0.1:${PORT}`);
  await expect(page.getByText("The printer has a problem")).toBeVisible();
  await shot("4-problem");
  await printerOn();
  await line.getByRole("button", { name: "Print again" }).click();
  await expect(line).toContainText("Sent to printer");
  await expect(page.getByText("Working", { exact: true })).toBeVisible();
  await page.waitForTimeout(6_000);
  expect(copies("3 x Butter Naan")).toBe(1);
});

test("goes on printing with its window closed, and a second start shows it again", async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  expect(await visible()).toBe(false);
  await s.order(4);
  await expect.poll(() => copies("4 x Butter Naan")).toBe(1);

  const electron = createRequire(resolve(process.cwd(), "package.json"))("electron") as unknown as string;
  const second = spawn(electron, [`--user-data-dir=${home}`, "."], { stdio: "ignore" });
  await new Promise((r) => second.once("exit", r));
  await expect.poll(visible).toBe(true);
});

test("speaks Hindi on every screen, and still does after a restart", async () => {
  await page.getByRole("button", { name: "हिन्दी" }).click();
  await expect(page.getByText("काम कर रहा है")).toBeVisible();
  await shot("5-running-hi");
  await page.getByRole("button", { name: "बदलिए" }).click();
  await expect(page.getByRole("heading", { name: "किचन का प्रिंटर चुनिए" })).toBeVisible();
  await expect(page.getByLabel("प्रिंटर का IP पता")).toHaveValue("127.0.0.1");
  await shot("6-setup-hi");

  // Quit from the tray, which asks first.
  await app.evaluate(({ app: a }) => a.quit());
  await app.waitForEvent("close");
  await launch();
  await expect(page.getByText("काम कर रहा है")).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "T3" })).toContainText("प्रिंटर को भेजा");
});

test("asks for a code again once the shop removes it", async () => {
  await db.query("UPDATE print_stations SET revoked_at = now() WHERE business_id = $1", [s.biz]);
  await expect(page.getByRole("heading", { name: "इस PC को अपनी दुकान से जोड़िए" })).toBeVisible();
  await expect(page.getByText("यह PC दुकान से हटा दिया गया है")).toBeVisible();
  await shot("7-pair-hi");
});

test("keeps the token out of sight", async () => {
  const log = readFileSync(join(home, "logs", "app.log"), "utf8");
  expect(log).toContain("printed");
  expect(log).not.toMatch(/bearer|token/i);
  expect(readFileSync(join(home, "config.json"), "utf8")).not.toMatch(/token/i);
  expect(await page.evaluate(() => Object.keys((window as unknown as { app: object }).app).sort())).toEqual(
    ["dismissNotice", "onView", "pair", "printAgain", "printers", "setLanguage", "setPrinter", "test"]);
  expect(await page.evaluate(() => typeof (window as unknown as { require: unknown }).require)).toBe("undefined");
});
