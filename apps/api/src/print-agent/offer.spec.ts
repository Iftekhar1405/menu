import { describe, expect, it } from "vitest";
import { offerFor } from "./offer";

const now = new Date("2026-12-23T12:00:00Z");
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000);
type Input = Parameters<typeof offerFor>[0];
type Receipt = Input["receipts"][number];
const receipt = (status: Receipt["status"], attempt = 1, retryable = true): Receipt => ({ attempt, status, retryable });

const offer = (i: Partial<Input> = {}) =>
  offerFor({ type: "kot", at: ago(60), now, stationCreatedAt: ago(86_400), receipts: [], requested: false, kot: null, ...i });

describe("what a machine does about a ticket", () => {
  it("prints a fresh one", () => expect(offer()).toBe("waiting"));

  it("ignores what fired before it was paired, unless asked", () => {
    const i = { at: ago(60), stationCreatedAt: ago(59) };
    expect(offer(i)).toBe("settled");
    expect(offer({ ...i, requested: true })).toBe("waiting");
  });

  it.each(["claimed", "queued"] as const)("leaves alone one that is %s, even if asked for again", (s) => {
    expect(offer({ receipts: [receipt(s)] })).toBe("busy");
    expect(offer({ receipts: [receipt(s)], requested: true })).toBe("busy");
    expect(offer({ receipts: [receipt(s)], at: ago(7200) })).toBe("busy");
  });

  it.each(["printed", "skipped"] as const)("is done with one that is %s, until asked", (s) => {
    expect(offer({ receipts: [receipt(s)] })).toBe("settled");
    expect(offer({ receipts: [receipt(s)], at: ago(7200) })).toBe("settled");
    expect(offer({ receipts: [receipt(s)], requested: true })).toBe("waiting");
  });

  it("tries again after a failure that may pass, and after a doubt", () => {
    expect(offer({ receipts: [receipt("failed")] })).toBe("waiting");
    expect(offer({ receipts: [receipt("uncertain")] })).toBe("waiting");
  });

  it("does not try again by itself when that cannot help", () => {
    const receipts = [receipt("failed", 1, false)];
    expect(offer({ receipts })).toBe("failed");
    expect(offer({ receipts, at: ago(7200) })).toBe("failed");
    expect(offer({ receipts, requested: true })).toBe("waiting");
  });

  it("goes by the latest attempt, whatever order they come in", () => {
    expect(offer({ receipts: [receipt("failed", 2), receipt("printed", 1)] })).toBe("waiting");
    expect(offer({ receipts: [receipt("printed", 2), receipt("failed", 1, false)] })).toBe("settled");
  });

  it("stops printing by itself at thirty minutes", () => {
    expect(offer({ at: ago(29 * 60 + 59) })).toBe("waiting");
    expect(offer({ at: ago(30 * 60) })).toBe("missed");
    expect(offer({ at: ago(30 * 60), receipts: [receipt("failed")] })).toBe("missed");
    expect(offer({ at: ago(30 * 60), receipts: [receipt("uncertain")] })).toBe("missed");
    expect(offer({ at: ago(30 * 60), requested: true })).toBe("waiting");
  });
});

describe("a cancellation slip", () => {
  const slip = (kot: Input["kot"], i: Partial<Input> = {}) => offer({ type: "void", kot, ...i });
  const kot = (...s: Receipt["status"][]) => ({ at: ago(120), receipts: s.map((status) => ({ status })) });

  it("waits for its KOT, which may yet carry it", () => {
    for (const k of [kot(), kot("failed"), kot("claimed"), kot("queued"), kot("skipped")]) expect(slip(k)).toBe("held");
    expect(slip(kot(), { requested: true })).toBe("held");
    expect(slip(kot(), { at: ago(7200) })).toBe("held");
  });

  it("prints once its KOT has, or may have", () => {
    expect(slip(kot("printed"))).toBe("waiting");
    expect(slip(kot("uncertain", "failed"))).toBe("waiting");
  });

  it("prints alone when the KOT went to the kitchen before this machine did", () => {
    expect(slip({ at: ago(90_000), receipts: [] })).toBe("waiting");
    expect(slip(null)).toBe("waiting");
  });
});
