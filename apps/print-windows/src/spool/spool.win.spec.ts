import { execFileSync, fork } from "node:child_process";
import { createServer, type Server } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { startSpool, windowsPrinter, type ChildLike } from "./port";

/**
 * Through Windows itself, to a printer that is a port on this PC. Skipped
 * without it; docs/print-app-release.md says how to add one.
 */
const NAME = "KOT Test Printer";
const PORT = 9100;
const installed =
  process.platform === "win32" &&
  (() => {
    try {
      execFileSync("reg", ["query", `HKLM\\SYSTEM\\CurrentControlSet\\Control\\Print\\Printers\\${NAME}`], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  })();

/** The worker the app runs, under Node instead of Electron. */
function worker(): ChildLike {
  const child = fork(fileURLToPath(new URL("./worker.ts", import.meta.url)), {
    execArgv: ["--import", "tsx"],
    serialization: "advanced",
  });
  return {
    send: (m) => child.send(m as object),
    listen: (message, exit) => void child.on("message", message).on("exit", exit),
    kill: () => child.kill(),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(get: () => Promise<T>, want: (v: T) => boolean, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (want(v) || Date.now() > end) return v;
    await sleep(100);
  }
}

let server: Server | null = null;
let got: Buffer[] = [];
/** The printer, switched on. */
const on = () =>
  new Promise<void>((resolve) => {
    got = [];
    server = createServer((c) => c.on("data", (d) => got.push(d)).on("error", () => {}));
    server.listen(PORT, "127.0.0.1", resolve);
  });
const off = () => new Promise<void>((r) => (server ? server.close(() => r()) : r())).then(() => void (server = null));

describe.skipIf(!installed)("a Windows printer", { timeout: 30_000 }, () => {
  const spool = startSpool(worker);
  const printer = windowsPrinter(NAME, spool);
  const queued = async (title: string, bytes: Uint8Array = Buffer.from(title)) => {
    const s = await printer.submit(bytes, title);
    if (s.state !== "queued") throw new Error(`not queued: ${JSON.stringify(s)}`);
    return s.ref;
  };
  afterEach(off);
  afterAll(() => spool.close());

  it("is in the list", async () => {
    expect((await spool.printers()).map((p) => p.name)).toContain(NAME);
  });

  it("gets every byte as it was sent, and is seen to finish", async () => {
    await on();
    const bytes = Uint8Array.from({ length: 40_278 }, (_, i) => (i * 7 + (i >> 8)) & 0xff);
    const ref = await queued("KOT every byte", bytes);
    expect(await until(() => printer.check(ref), (s) => s !== "waiting")).toBe("done");
    await until(async () => Buffer.concat(got).length, (n) => n >= bytes.length);
    expect(Buffer.concat(got).equals(Buffer.from(bytes))).toBe(true);
  });

  it("holds a ticket while switched off, and a cancelled one never comes out", async () => {
    const ref = await queued("KOT while off");
    await sleep(1_500);
    expect(await printer.check(ref)).toBe("waiting");
    expect(await printer.cancel(ref)).toBe(true);
    await on();
    await sleep(2_000);
    expect(got).toHaveLength(0);
  });

  it("says so when somebody deletes a ticket from the queue", async () => {
    const ref = await queued("KOT deleted by hand");
    const { id } = JSON.parse(ref);
    execFileSync("powershell", ["-NoProfile", "-Command", `Remove-PrintJob -PrinterName '${NAME}' -ID ${id}`]);
    expect(await until(() => printer.check(ref), (s) => s !== "waiting")).toBe("removed");
  });

  it("refuses a printer that is not there, by name", async () => {
    expect(await windowsPrinter("No Such Printer", spool).submit(Uint8Array.of(1), "KOT")).toEqual({
      state: "refused",
      error: 'The printer "No Such Printer" is not installed on this PC',
    });
  });

  it("leaves a job alone that only shares its number with ours", async () => {
    const ref = await queued("KOT ours");
    const other = JSON.stringify({ ...JSON.parse(ref), title: "Somebody's letter" });
    expect(await printer.check(other)).toBe("unknown");
    expect(await printer.cancel(other)).toBe(true);
    await sleep(700);
    expect(await printer.check(ref)).toBe("waiting");
    expect(await printer.cancel(ref)).toBe(true);
  });

  it("lets go of a ticket whose printer was removed, instead of waiting for ever", async () => {
    const lost = JSON.stringify({ printer: "Removed Printer", id: 7, title: "KOT 7 abc123", submitted: "2026-12-3-23-1-2-3-4" });
    expect(await until(() => printer.check(lost), (x) => x !== "waiting", 6_000)).toBe("unknown");
    const other = JSON.stringify({ ...JSON.parse(lost), id: 8 });
    expect(await printer.cancel(other)).toBe(true);
  });

  it("still finds a ticket whose printer was renamed", async () => {
    const ref = await queued("KOT before a rename");
    const old = JSON.stringify({ ...JSON.parse(ref), printer: "Its Old Name" });
    await sleep(2_500);
    expect(await printer.check(old)).toBe("waiting");
    // A printer that has been off for a while takes some seconds to let go.
    await printer.cancel(old);
    expect(await until(() => printer.check(ref), (x) => x !== "waiting", 15_000)).toBe("removed");
  });

  it("finds a ticket again after the process that sent it is gone", async () => {
    const ref = await queued("KOT before a restart");
    const next = startSpool(worker);
    try {
      expect(await next.check(ref)).toBe("waiting");
      expect(await next.cancel(ref)).toBe(true);
      expect(await next.check(ref)).toBe("removed");
    } finally {
      next.close();
    }
  });
});
