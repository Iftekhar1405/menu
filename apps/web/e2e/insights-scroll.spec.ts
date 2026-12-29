import { test, expect } from "@playwright/test";

/**
 * On a desktop the dashboard scrolls inside <main>, and the document does not
 * scroll at all. The charts' screen-reader tables once escaped that pane and
 * left a screen of nothing below the page. Only the sales numbers are stubbed.
 */

const totals = {
  count: 1, gross: "105", tax: "5", serviceCharge: "0", roundOff: "0", net: "100",
  byMode: { cash: "0", upi: "105", card: "0", other: "0", unpaid: "0" }, avgBill: "105", itemsSold: 1,
};
const range = { from: "2026-12-01", to: "2026-12-29" };
const ANALYTICS = {
  range, previous: range, timezone: "Asia/Kolkata", currency: "INR",
  kpis: { current: totals, previous: totals },
  series: {
    bucket: "day",
    points: Array.from({ length: 29 }, (_, i) => ({ start: `2026-12-${String(i + 1).padStart(2, "0")}`, gross: "105", bills: 1 })),
  },
  items: [{ name: "Tea", variant: null, category: "Drinks", qty: 1, gross: "105" }],
  categories: [{ category: "Drinks", qty: 1, gross: "105" }],
  heatmap: Array.from({ length: 60 }, (_, i) => ({ dow: (i % 7) + 1, hour: 9 + (i % 12), bills: 1, gross: "105" })),
  tables: [{ label: "1", bills: 1, gross: "105" }],
  kitchen: { toAccept: 1, toReady: 5, toServe: 1, toPay: 2, orders: 1 },
  cancellations: { units: 0, value: "0", byReason: [] },
  ratings: { average: null, count: 0, distribution: [0, 0, 0, 0, 0] },
};

test("Insights scrolls in its own pane, with nothing below the last card", async ({ page }) => {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Asha");
  await page.getByLabel("Email or phone number").fill(`scroll${Date.now()}@kumar.test`);
  for (let i = 0; i < 6; i++) {
    await page.getByLabel(`Choose a 6-digit PIN, digit ${i + 1} of 6`).fill("551234"[i]!);
  }
  await page.getByLabel("Business name").fill("Asha Tea Stall");
  await page.getByRole("button", { name: "Cafe" }).click();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Menu", exact: true })).toBeVisible();

  await page.route("**/analytics?*", (route) => route.fulfill({ json: ANALYTICS }));
  await page.getByRole("link", { name: "Insights" }).click();
  await expect(page.getByRole("heading", { name: "Ratings" })).toBeVisible();

  const { documentExtra, belowLastCard } = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    main.scrollTop = main.scrollHeight;
    const cards = [...main.querySelectorAll("section")];
    return {
      documentExtra: document.documentElement.scrollHeight - window.innerHeight,
      belowLastCard: main.getBoundingClientRect().bottom - cards.at(-1)!.getBoundingClientRect().bottom,
    };
  });
  expect(documentExtra).toBeLessThanOrEqual(0);
  // The page's own bottom padding and no more.
  expect(belowLastCard).toBeLessThanOrEqual(48);
});
