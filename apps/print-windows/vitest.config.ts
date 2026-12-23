import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const core = (path: string) => fileURLToPath(new URL(`../../packages/print-agent/src/${path}`, import.meta.url));

export default defineConfig({
  // The core as written and not as last built, and one copy of it: the
  // tests borrow its stand-ins, which are not part of the build.
  resolve: {
    alias: [
      { find: /^@menu\/print-agent$/, replacement: core("index.ts") },
      { find: /^@menu\/print-agent\/node$/, replacement: core("node/index.ts") },
    ],
  },
  // e2e/ is Playwright's.
  test: { include: ["src/**/*.spec.ts"] },
});
