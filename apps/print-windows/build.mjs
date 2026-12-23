import { build } from "esbuild";

/**
 * Everything goes into one file per process, except what cannot: Electron,
 * and koffi, which loads its own binary from beside itself.
 */
await build({
  entryPoints: { worker: "src/spool/worker.ts" },
  outdir: "dist",
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron", "koffi"],
  logLevel: "warning",
});
