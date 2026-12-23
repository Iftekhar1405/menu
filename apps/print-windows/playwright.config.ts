import { defineConfig } from "@playwright/test";

// One app, one shop and one printer at a time.
export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: [["list"]],
});
