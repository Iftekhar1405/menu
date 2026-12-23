import { fork } from "node:child_process";

export interface GuardOptions {
  /** guard-process.js, as built. */
  script: string;
  /** What opens the app again. */
  command: string;
  args: string[];
  /** An app that ended sooner than this is left closed, or it could go round and round. */
  ranForMs: number;
}

/**
 * A small process that opens the app again if it is gone without a goodbye.
 * Windows would do this for most programs, but Electron deals with its own
 * crashes and Windows never hears of them.
 */
export function startGuard({ script, ...what }: GuardOptions): { goodbye(): void } {
  const child = fork(script, [JSON.stringify(what)], {
    // Electron's own program, asked to be plain Node.
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    detached: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  child.on("error", () => {});
  child.unref();
  child.channel?.unref();
  return {
    goodbye() {
      if (child.connected) child.send("goodbye", () => {});
    },
  };
}
