import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const API_ROOT = join(__dirname, "..");
const { dependencies } = JSON.parse(readFileSync(join(API_ROOT, "package.json"), "utf8")) as {
  dependencies: Record<string, string>;
};

/**
 * Vercel's loader refuses require() of an ES module, which local Node 22
 * allows. One ESM-only dependency takes the whole API down there, before any
 * of our own error handling has loaded.
 */
it("every runtime dependency loads without require(esm)", () => {
  const script = `
    const failed = [];
    for (const name of ${JSON.stringify(Object.keys(dependencies))}) {
      try { require(name); } catch (e) {
        if (e.code === "ERR_REQUIRE_ESM") failed.push(name);
      }
    }
    console.log(JSON.stringify(failed));`;
  const run = spawnSync(process.execPath, ["--no-experimental-require-module", "-e", script], {
    cwd: API_ROOT,
    encoding: "utf8",
  });
  expect(run.stderr).toBe("");
  expect(JSON.parse(run.stdout)).toEqual([]);
}, 30_000);
