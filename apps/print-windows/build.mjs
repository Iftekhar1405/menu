import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { build } from "esbuild";

/**
 * Makes dist/, which is the whole app: one file for each process, koffi's
 * one binary, and a package.json of its own with nothing to install.
 *
 * The server's address is part of the build, so that nothing on a shop's PC
 * can point it elsewhere. `--release` is for shops, and refuses an address
 * that is not a real one.
 */
const { version, productName, description, author } = JSON.parse(readFileSync("package.json", "utf8"));
const release = process.argv.includes("--release");
const env = process.env;
const api = env.PRINT_APP_API_URL ?? "http://localhost:4000";
if (release && !/^https:\/\/[^/]+\.[^/]+/.test(api)) {
  throw new Error("Set PRINT_APP_API_URL to the server's permanent https:// address");
}

rmSync("dist", { recursive: true, force: true });
const shared = {
  bundle: true,
  logLevel: "warning",
  define: {
    API_URL: JSON.stringify(api),
    SIGNED: JSON.stringify(Boolean(env.CSC_LINK || env.WIN_CSC_LINK)),
    // Ten minutes is long to wait when trying an update out.
    QUIET_MS: String(release ? 600_000 : Number(env.PRINT_APP_QUIET_MS ?? 600_000)),
  },
};
await build({
  ...shared,
  entryPoints: {
    main: "src/main/main.ts",
    preload: "src/main/preload.ts",
    worker: "src/spool/worker.ts",
    guard: "src/main/guard-process.ts",
  },
  outdir: "dist",
  platform: "node",
  format: "cjs",
  target: "node22",
  // Its other form loads the binary in a way that cannot be followed here.
  alias: { koffi: createRequire(import.meta.url).resolve("koffi") },
  // It asks for its binary by platform. Only this one is ever reached.
  external: ["electron", "@koromix/koffi-linux-*", "@koromix/koffi-freebsd-*", "@koromix/koffi-openbsd-*",
    "@koromix/koffi-darwin-*", "@koromix/koffi-android-*", "@koromix/koffi-win32-ia32", "@koromix/koffi-win32-arm64"],
  loader: { ".node": "copy" },
  assetNames: "[name]",
});
if (!existsSync("dist/koffi.node")) throw new Error("koffi's binary did not make it into the build");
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
writeFileSync(
  "dist/package.json",
  // The name is the folder it installs into, so it can never change either.
  JSON.stringify({ name: "supermenu-kot-printer", productName, description, author, main: "main.js", version: env.PRINT_APP_VERSION ?? version }),
);
