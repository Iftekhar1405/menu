import type { ClockPort } from "../ports";

export const nodeClock: ClockPort = {
  now: () => Date.now(),
  monotonic: () => performance.now(),
  sleep(ms) {
    let finish!: () => void;
    const done = new Promise<void>((r) => (finish = r));
    const timer = setTimeout(finish, ms);
    return {
      done,
      cancel() {
        clearTimeout(timer);
        finish();
      },
    };
  },
};
