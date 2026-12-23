import { describe, expect, it } from "vitest";
import { createWatcher, type Seen } from "./watcher";

const SPOOLED = 0x2010, DELETING = 0x2014, PRINTED = 0x80;
/** Feeds it [time, status] looks and gives the last answer. */
const after = (from: number | null, looks: [number, Seen][]) => {
  const w = createWatcher(from);
  let state = "waiting";
  for (const [at, status] of looks) state = w.look(status, at);
  return state;
};

describe("what became of a job in the Windows queue", () => {
  it.each<[string, number | null, [number, Seen][], string]>([
    ["still there", 0, [[5, 0], [100, SPOOLED]], "waiting"],
    ["finished", 0, [[5, 0], [100, SPOOLED], [200, null]], "done"],
    ["finished before the first look", 0, [[5, null]], "done"],
    ["deleted by a person", 0, [[100, SPOOLED], [200, DELETING], [300, null]], "removed"],
    ["being deleted, and not yet gone", 0, [[100, SPOOLED], [200, DELETING]], "waiting"],
    ["printed, then tidied away by Windows", 0, [[100, SPOOLED | PRINTED], [200, DELETING | PRINTED], [300, null]], "done"],
    ["gone after nobody looked for a while", 0, [[100, SPOOLED], [700, null]], "unknown"],
    ["seen being deleted, then nobody looked", 0, [[200, DELETING], [9_000, null]], "removed"],
    ["found after a restart, then finished", null, [[0, SPOOLED], [100, null]], "done"],
    ["not there after a restart", null, [[0, null]], "unknown"],
    ["out of sight while Windows printing is stopped", 0, [[100, SPOOLED], [200, "blind"], [5_000, "blind"]], "waiting"],
    ["back in sight, and still there", 0, [[100, SPOOLED], [5_000, "blind"], [5_100, SPOOLED]], "waiting"],
    ["on a printer that Windows has just lost sight of", 0, [[100, SPOOLED], [200, "no printer"], [1_900, "no printer"]], "waiting"],
    ["on a printer that is no longer there", 0, [[100, SPOOLED], [200, "no printer"], [2_300, "no printer"]], "unknown"],
    ["on a printer that came back", 0, [[100, SPOOLED], [200, "no printer"], [1_900, SPOOLED], [3_000, "no printer"]], "waiting"],
    ["under a number that is now somebody else's", 0, [[100, SPOOLED], [200, "not ours"]], "unknown"],
    ["gone while out of sight", 0, [[100, SPOOLED], [5_000, "blind"], [5_100, null]], "unknown"],
  ])("%s", (_, from, looks, state) => expect(after(from, looks)).toBe(state));

  it("does not change its mind", () => {
    const w = createWatcher(0);
    w.look(null, 5);
    expect(w.look(SPOOLED, 10)).toBe("done");
  });
});
