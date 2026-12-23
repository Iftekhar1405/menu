import { startFakePrinter } from "./fake-printer";

/** pnpm --filter @menu/print-agent fake-printer [--port 9100] */
const at = process.argv.indexOf("--port");
const edge = "~".repeat(48);
void startFakePrinter({
  port: at > 0 ? Number(process.argv[at + 1]) : 9100,
  onTicket: (t) => console.log(`${edge}\n${t.trimEnd()}\n${edge}`),
}).then((p) => console.log(`Fake printer listening on 127.0.0.1:${p.port}`));
