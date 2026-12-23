import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startSpool, windowsPrinter, type ChildLike } from "./port";

/** A child that does only what the test says. */
class FakeChild implements ChildLike {
  heard: { n: number; op: string; args: unknown[] }[] = [];
  killed = false;
  private onMessage: (m: unknown) => void = () => {};
  private onExit: () => void = () => {};
  send(m: unknown) { this.heard.push(m as never); }
  listen(message: (m: unknown) => void, exit: () => void) { this.onMessage = message; this.onExit = exit; }
  kill() { this.killed = true; }
  answer(value: unknown, i = this.heard.length - 1) { this.onMessage({ n: this.heard[i]!.n, value }); }
  refuse(error: string) { this.onMessage({ n: this.heard.at(-1)!.n, error }); }
  die() { this.onExit(); }
}
let children: FakeChild[];
const spool = () => startSpool(() => { const c = new FakeChild(); children.push(c); return c; });
beforeEach(() => { children = []; vi.useFakeTimers(); });
afterEach(() => vi.useRealTimers());

const bytes = Uint8Array.of(1, 2, 3);

describe("printing in another process", () => {
  it("passes a ticket over, and the answer back", async () => {
    const p = windowsPrinter("EPSON", spool());
    const s = p.submit(bytes, "KOT 5");
    expect(children[0]!.heard[0]).toMatchObject({ op: "submit", args: ["EPSON", bytes, "KOT 5"] });
    children[0]!.answer({ state: "queued", ref: "r" });
    expect(await s).toEqual({ state: "queued", ref: "r" });
    const c = p.check("r");
    children[0]!.answer("removed");
    expect(await c).toBe("removed");
  });

  it("calls a ticket doubtful when the driver hangs, and starts afresh", async () => {
    const p = windowsPrinter("EPSON", spool());
    const s = p.submit(bytes, "KOT 5");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await s).toMatchObject({ state: "uncertain" });
    expect(children[0]!.killed).toBe(true);
    const again = p.submit(bytes, "KOT 6");
    expect(children).toHaveLength(2);
    children[0]!.answer({ state: "queued", ref: "late" }, 0);
    children[1]!.answer({ state: "queued", ref: "new" });
    expect(await again).toEqual({ state: "queued", ref: "new" });
  });

  it("calls a ticket doubtful when the process dies with it", async () => {
    const p = windowsPrinter("EPSON", spool());
    const s = p.submit(bytes, "KOT 5");
    children[0]!.die();
    expect(await s).toMatchObject({ state: "uncertain" });
  });

  it("knows nothing new when it cannot look, and never claims a cancellation it did not see", async () => {
    const p = windowsPrinter("EPSON", spool());
    const c = p.check("r");
    const seen = expect(c).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(15_000);
    await seen;
    const x = p.cancel("r");
    children[1]!.die();
    expect(await x).toBe(false);
  });

  it("is not started again once closed", async () => {
    const s = spool();
    const list = s.printers();
    children[0]!.answer([{ name: "EPSON", isDefault: true }]);
    expect(await list).toHaveLength(1);
    s.close();
    expect(children[0]!.killed).toBe(true);
    await expect(s.printers()).rejects.toThrow();
    expect(children).toHaveLength(1);
  });
});
