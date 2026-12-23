import { describe, expect, it } from "vitest";
import { mayCheck, mayInstall } from "./update-policy";

const MIN = 60_000;

describe("when an update may close the app", () => {
  it.each([
    ["nothing is downloaded", { downloaded: false, idleSince: 0, now: 60 * MIN }, false],
    ["a ticket is on its way", { downloaded: true, idleSince: null, now: 60 * MIN }, false],
    ["the last ticket was 9m59s ago", { downloaded: true, idleSince: 5 * MIN, now: 15 * MIN - 1_000 }, false],
    ["the last ticket was ten minutes ago", { downloaded: true, idleSince: 5 * MIN, now: 15 * MIN }, true],
    ["nothing was printed in the ten minutes since it started", { downloaded: true, idleSince: 0, now: 10 * MIN }, true],
  ])("%s", (_, at, may) => expect(mayInstall(at)).toBe(may));
});

describe("who gets updates", () => {
  it.each([
    ["an installed, signed app", { packaged: true, signed: true, channel: null }, true],
    ["an unsigned one, which could not tell a forged update", { packaged: true, signed: false, channel: null }, false],
    ["an unsigned one on our own test PCs", { packaged: true, signed: false, channel: "test" as const }, true],
    ["one run from the source", { packaged: false, signed: true, channel: "test" as const }, false],
  ])("%s", (_, who, may) => expect(mayCheck(who)).toBe(may));
});
