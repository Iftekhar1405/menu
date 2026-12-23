import { fork, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let dir: string;
let exe: string;
const updating = (args: string) =>
  new Promise((closed) =>
    fork(fileURLToPath(new URL("./rescue.testapp.ts", import.meta.url)), [exe, args], {
      execArgv: ["--import", "tsx"],
    }).on("exit", closed),
  );
/** A program with a name and folder of its own, as the installed app has. */
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "print rescue-"));
  exe = join(dir, "the app.exe");
  copyFileSync(join(process.env.SystemRoot!, "System32", "cmd.exe"), exe);
});
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));

describe.skipIf(process.platform !== "win32")("after an update", { timeout: 20_000 }, () => {
  it("opens the app if it did not come back", async () => {
    const mark = join(dir, "opened");
    await updating(`/c echo x > "${mark}"`);
    expect(existsSync(mark)).toBe(false);
    for (let n = 0; n < 80 && !existsSync(mark); n++) await sleep(100);
    expect(existsSync(mark)).toBe(true);
  });

  it("leaves it alone if it did", async () => {
    const mark = join(dir, "opened");
    const app = spawn(exe, ["/c", "ping -n 9 127.0.0.1 > nul"], { stdio: "ignore", windowsHide: true });
    await updating(`/c echo x > "${mark}"`);
    await sleep(5_000);
    expect(existsSync(mark)).toBe(false);
    await new Promise((r) => app.once("exit", r));
  });
});
