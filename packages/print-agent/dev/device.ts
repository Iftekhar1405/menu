import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createAgent } from "../src";
import { fileStorage, httpApi, networkPrinter, nodeClock, pair } from "../src/node";

/**
 * A shop PC without the PC, for trying things out:
 *
 *   device -- --api http://localhost:4000 --code ABCD2345 --printer 127.0.0.1:9100
 *
 * The pairing is kept in --home, so later runs need no code. Its token lies
 * there unencrypted: for development only.
 */
const VERSION = "0.1.0";
const { values: o } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: {
    api: { type: "string", default: "http://localhost:4000" },
    code: { type: "string" },
    printer: { type: "string", default: "127.0.0.1:9100" },
    width: { type: "string", default: "80" },
    home: { type: "string", default: join(tmpdir(), "menu-print-device") },
    test: { type: "boolean", default: false },
  },
});

async function main() {
  const tokenFile = `${o.home}.token`;
  if (o.code) {
    const p = await pair(o.api!, { code: o.code, platform: "windows", appVersion: VERSION });
    writeFileSync(tokenFile, p.token, { mode: 0o600 });
    console.log(`Paired as "${p.stationName}"`);
  }
  if (!existsSync(tokenFile)) throw new Error("Not paired yet. Pass --code.");

  const api = httpApi(o.api!, readFileSync(tokenFile, "utf8"), VERSION);
  const cut = o.printer!.lastIndexOf(":");
  const printer = networkPrinter({ host: o.printer!.slice(0, cut), port: Number(o.printer!.slice(cut + 1)) });
  await api.setPrinter({
    name: "Development printer",
    transport: "network",
    address: o.printer!,
    paperWidth: o.width === "58" ? 58 : 80,
  });
  if (o.test) {
    const { bytes } = await api.test();
    console.log("Test ticket:", (await printer.submit(Buffer.from(bytes, "base64"), "Test")).state);
  }

  const agent = createAgent(
    { printer, api, clock: nodeClock, storage: fileStorage(`${o.home}.journal`), realtime: { connect: () => () => {} } },
    {
      status: (s, detail) => console.log(`[${s}]${detail ? ` ${detail}` : ""}`),
      ticket: (t) => console.log(`KOT ${t.kotNumber} table ${t.tableLabel} (${t.type}): ${t.status}${t.error ? ` - ${t.error}` : ""}`),
    },
  );
  process.once("SIGINT", () => void agent.stop().then(() => process.exit(0)));
  await agent.start();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
