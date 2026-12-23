import { createJobs } from "./jobs";

/**
 * The process that talks to Windows' print system, and nothing else. See
 * port.ts for why it is one of its own. Electron gives it a `parentPort`;
 * under plain Node, as in the tests, it is the process itself.
 */
interface Question {
  n: number;
  op: "printers" | "submit" | "check" | "cancel";
  args: unknown[];
}
interface ElectronPort {
  on(event: "message", heard: (e: { data: Question }) => void): void;
  postMessage(m: unknown): void;
}

const jobs = createJobs();
const electron = (process as unknown as { parentPort?: ElectronPort }).parentPort;
const say = (m: unknown) => (electron ? electron.postMessage(m) : process.send!(m));

async function answer({ n, op, args }: Question) {
  try {
    say({ n, value: await (jobs[op] as (...a: unknown[]) => unknown)(...args) });
  } catch (err) {
    say({ n, error: (err as Error).message });
  }
}

if (electron) electron.on("message", (e) => void answer(e.data));
else process.on("message", (m) => void answer(m as Question)).on("disconnect", () => process.exit());
