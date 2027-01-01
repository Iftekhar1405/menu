import { expect, test } from "@playwright/test";

/** An owner picks how bills and kitchen tickets look, and it is still picked after a reload. */
test("an owner chooses a bill and a KOT format", async ({ page }) => {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Asha Rao");
  await page.getByLabel("Email or phone number").fill(`formats-${Date.now()}@example.test`);
  for (let i = 0; i < 6; i++) await page.getByLabel(`Choose a 6-digit PIN, digit ${i + 1} of 6`).fill("482913"[i]!);
  await page.getByLabel("Business name").fill("Format Test Cafe");
  await page.getByRole("button", { name: "Cafe" }).click();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Menu", exact: true })).toBeVisible();

  await page.goto("/settings/printing");
  const bill = (name: string) => page.getByRole("radio", { name: `Bill: ${name}` });
  const kot = (name: string) => page.getByRole("radio", { name: `Kitchen ticket (KOT): ${name}` });
  await expect(bill("Classic")).toBeChecked();
  await expect(kot("Classic")).toBeChecked();

  const saved = () => page.waitForResponse((r) => r.request().method() === "PATCH" && r.ok());
  await Promise.all([saved(), bill("Itemised").click()]);
  await expect(page.locator('fieldset[aria-busy="true"]')).toHaveCount(0);
  await Promise.all([saved(), kot("Ticket").click()]);

  await page.reload();
  await expect(bill("Itemised")).toBeChecked();
  await expect(kot("Ticket")).toBeChecked();
  const picker = page.locator("section", { has: page.getByRole("heading", { name: "Print format" }) });
  await picker.screenshot({ path: "e2e/shots/print-formats.png" });
  // Nothing on a slip may spill out of it on a phone either.
  await page.setViewportSize({ width: 390, height: 800 });
  await picker.screenshot({ path: "e2e/shots/print-formats-phone.png" });
});
