import { spawn } from "node:child_process";
import type { GuardOptions } from "./guard";

const { command, args, ranForMs } = JSON.parse(process.argv[2]!) as Omit<GuardOptions, "script">;
const since = performance.now();

process.on("message", (m) => {
  if (m === "goodbye") process.exit();
});
// The line to the app goes dead when the app does.
process.on("disconnect", () => {
  if (performance.now() - since < ranForMs) process.exit();
  // A moment for Windows to let go of its files.
  setTimeout(() => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_CHANNEL_FD;
    spawn(command, args, { env, detached: true, stdio: "ignore" }).on("error", () => {}).unref();
    process.exit();
  }, 1_000);
});
