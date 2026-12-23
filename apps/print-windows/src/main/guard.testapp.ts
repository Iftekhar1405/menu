import { fileURLToPath } from "node:url";
import { startGuard } from "./guard";

/** Stands in for the app in guard.spec.ts: opened again, it writes a file. */
const [ending, ranFor, mark] = process.argv.slice(2);
const guard = startGuard({
  script: fileURLToPath(new URL("./guard-process.ts", import.meta.url)),
  command: process.execPath,
  args: ["-e", `require("node:fs").writeFileSync(${JSON.stringify(mark)}, "")`],
  ranForMs: Number(ranFor),
});
setTimeout(() => {
  if (ending === "goodbye") guard.goodbye();
  setTimeout(() => process.kill(process.pid, "SIGKILL"), 200);
}, 2_000);
