import { cpSync, rmSync } from "node:fs";
import { build } from "esbuild";

/**
 * One file for each process. What cannot be bundled is Electron, and koffi,
 * which loads its own binary from beside itself.
 *
 * The server's address is part of the build. `--release` is for shops, and
 * refuses any address that is not a real one.
 */
const api = process.env.PRINT_APP_API_URL ?? "http://localhost:4000";
if (process.argv.includes("--release") && !/^https:\/\/[^/]+\.[^/]+/.test(api)) {
  throw new Error("Set PRINT_APP_API_URL to the server's permanent https:// address");
}

rmSync("dist", { recursive: true, force: true });
const shared = { bundle: true, logLevel: "warning", define: { API_URL: JSON.stringify(api) } };
await build({
  ...shared,
  entryPoints: { main: "src/main/main.ts", preload: "src/main/preload.ts", worker: "src/spool/worker.ts", guard: "src/main/guard-process.ts" },
  outdir: "dist",
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron", "koffi"],
});
await build({
  ...shared,
  entryPoints: { ui: "src/ui/ui.ts" },
  outdir: "dist/ui",
  platform: "browser",
  format: "iife",
  target: "chrome140",
});
for (const f of ["index.html", "ui.css"]) cpSync(`src/ui/${f}`, `dist/ui/${f}`);
cpSync("assets", "dist/assets", { recursive: true });
