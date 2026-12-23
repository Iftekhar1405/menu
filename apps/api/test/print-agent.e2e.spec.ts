import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAgent, type Agent, type AgentStatus } from "@menu/print-agent";
import { fileStorage, httpApi, networkPrinter, nodeClock, pair } from "@menu/print-agent/node";
import { startFakePrinter } from "../../../packages/print-agent/dev/fake-printer";
import { TokenService } from "../src/auth/token.service";
import { TestApi } from "../src/print-agent/app.testutil";
import { Venue } from "../src/print-agent/venue.testutil";

/**
 * Everything but the paper: a real database, the real API over HTTP, the
 * print core, a file for its journal, and a printer on a socket.
 */
let v: Venue;
let api: TestApi;
let dir: string;
let printer: Awaited<ReturnType<typeof startFakePrinter>>;
let agent: Agent;
let status: AgentStatus | undefined;

beforeEach(async () => {
  v = await Venue.create("End to end");
  api = await TestApi.start();
  dir = await mkdtemp(join(tmpdir(), "menu-e2e-"));
  printer = await startFakePrinter();

  const owner = (await api.app.get(TokenService, { strict: false }).issue(v.owner, "owner")).accessToken;
  const made = await api.call("POST", `/businesses/${v.biz}/printer-codes`, { token: owner, body: { name: "Kitchen PC" } });
  const { token } = await pair(api.base, { code: made.body.code, platform: "windows", appVersion: "0.1.0" });
  const server = httpApi(api.base, token, "0.1.0");
  await server.setPrinter({ name: "Kitchen", transport: "network", address: `127.0.0.1:${printer.port}`, paperWidth: 80 });
  agent = createAgent(
    {
      api: server,
      printer: networkPrinter({ host: "127.0.0.1", port: printer.port, timeoutMs: 1_000 }),
      storage: fileStorage(join(dir, "journal.json")),
      clock: nodeClock,
      realtime: { connect: () => () => {} },
    },
    { status: (s) => (status = s), ticket: () => {} },
  );
}, 20_000);

afterEach(async () => {
  await agent.stop();
  await printer.close();
  await api.stop();
  await v.drop();
  await rm(dir, { recursive: true });
});

const papers = (n: number) =>
  vi.waitFor(() => {
    agent.wake();
    expect(printer.tickets()).toHaveLength(n);
    return printer.tickets();
  }, { timeout: 8_000, interval: 100 });

it("prints an accepted round, then what was cancelled from it", async () => {
  await agent.start();
  const f = await v.fire([{ name: "Butter Naan", quantity: 3 }, { name: "पनीर टिक्का", quantity: 1 }], "T4");
  const [kot] = await papers(1);
  expect(kot).toContain("T4");
  expect(kot).toMatch(/3 .*Butter Naan/);
  expect(kot).toMatch(/\[image 576x\d+\]/);
  expect(kot).not.toContain("***");

  await v.take(f, "Butter Naan", 1);
  const slip = (await papers(2))[1];
  expect(slip).toContain("*** CANCELLED ***");
  expect(slip).toMatch(/1 .*Butter Naan/);
}, 20_000);

it("holds a ticket while the printer is off and prints it once, unmarked, when it is back", async () => {
  const { port } = printer;
  await printer.close();
  await agent.start();
  const f = await v.fire([{ name: "Dal", quantity: 1 }]);
  agent.wake();
  await vi.waitFor(() => expect(status).toBe("printer-problem"), { timeout: 5_000 });

  printer = await startFakePrinter({ port });
  // Rather than wait out the ten seconds before it tries again by itself.
  await agent.printAgain(f.kot);
  const [kot] = await papers(1);
  expect(kot).toMatch(/1 .*Dal/);
  expect(kot).not.toContain("***");
  await new Promise((r) => setTimeout(r, 500));
  agent.wake();
  await new Promise((r) => setTimeout(r, 500));
  expect(printer.tickets()).toHaveLength(1);
}, 20_000);
