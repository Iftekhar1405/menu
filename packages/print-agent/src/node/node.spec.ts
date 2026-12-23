import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startFakePrinter } from "../../dev/fake-printer";
import { ApiError } from "../ports";
import { fileStorage, httpApi, networkPrinter } from "./index";

const ticket = (text = "2 x Naan") => new Uint8Array([0x1b, 0x40, ...Buffer.from(`${text}\n`), 0x1d, 0x56, 0x42, 0]);
const at = (port: number, timeoutMs = 400) => networkPrinter({ host: "127.0.0.1", port, timeoutMs });

describe("a network printer", () => {
  it("is done when it has taken everything", async () => {
    const p = await startFakePrinter();
    try {
      expect(await at(p.port).submit(ticket(), "KOT 1")).toEqual({ state: "done" });
      expect(await at(p.port).submit(ticket("1 x Dal"), "KOT 2")).toEqual({ state: "done" });
      expect(p.tickets()).toEqual(["2 x Naan\n", "1 x Dal\n"]);
    } finally { await p.close(); }
  });

  it("refused the ticket if it could not be reached", async () => {
    const p = await startFakePrinter();
    await p.close();
    expect(await at(p.port).submit(ticket(), "KOT 1")).toMatchObject({ state: "refused", error: expect.stringContaining("not reach") });
  });

  it.each([["short", ticket()], ["long", new Uint8Array(8 * 1024 * 1024)]])("may have printed if it hangs up on a %s ticket", async (_, bytes) => {
    const p = await startFakePrinter({ mode: "drop" });
    try {
      expect(await at(p.port).submit(bytes, "KOT 1")).toMatchObject({ state: "uncertain" });
    } finally { await p.close(); }
  });

  // The known limit, written down: the system takes the bytes on the
  // printer's behalf, so one that holds the line open and prints nothing
  // looks the same as one that never says goodbye.
  it("cannot tell a silent printer from one that printed", async () => {
    const p = await startFakePrinter({ mode: "stall" });
    try {
      expect(await at(p.port).submit(ticket(), "KOT 1")).toEqual({ state: "done" });
    } finally { await p.close(); }
  });
});

describe("storage in a file", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "print-agent-")); });
  afterEach(() => rm(dir, { recursive: true }));

  it("keeps the last thing written, and starts with nothing", async () => {
    const s = fileStorage(join(dir, "journal.json"));
    expect(await s.read()).toBeNull();
    for (let n = 0; n < 20; n++) await s.write(`v${n} पनीर`);
    expect(await fileStorage(join(dir, "journal.json")).read()).toBe("v19 पनीर");
    expect(await readdir(dir)).toEqual(["journal.json"]);
  });

  it("ignores what a power cut left half written", async () => {
    const path = join(dir, "journal.json");
    await fileStorage(path).write("whole");
    await writeFile(`${path}.tmp`, "hal");
    expect(await fileStorage(path).read()).toBe("whole");
    await fileStorage(path).write("next");
    expect(await readFile(path, "utf8")).toBe("next");
  });
});

describe("the server over http", () => {
  let server: Server; let base: string;
  let answer: { status: number; body: string }; let seen: { url: string; auth?: string; version?: string; update?: string }[];
  beforeEach(async () => {
    seen = [];
    server = createServer((req, res) => {
      seen.push({ url: `${req.method} ${req.url}`, auth: req.headers.authorization, version: req.headers["x-app-version"] as string, update: req.headers["x-update-version"] as string | undefined });
      res.writeHead(answer.status, { "content-type": "application/json" }).end(answer.body);
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  });
  afterEach(() => new Promise((ok) => server.close(ok)));
  const api = () => httpApi(base, "secret", "0.1.0");
  const no = (status: number) => ({ status, body: JSON.stringify({ statusCode: status, message: "No" }) });

  it("says who it is", async () => {
    answer = { status: 200, body: "{}" };
    await api().jobs("ready");
    expect(seen).toEqual([{ url: "GET /print-agent/v1/jobs", auth: "Bearer secret", version: "0.1.0" }]);
  });

  it("says which update is waiting, once there is one", async () => {
    answer = { status: 200, body: "{}" };
    let waiting: string | null = null;
    const a = httpApi(base, "secret", "0.1.0", () => waiting);
    await a.jobs("ready");
    waiting = "0.2.0";
    await a.jobs("ready");
    expect(seen.map((x) => x.update)).toEqual([undefined, "0.2.0"]);
  });

  it("passes on a refusal from our server", async () => {
    answer = no(410);
    await expect(api().jobs("ready")).rejects.toMatchObject({ status: 410, message: "No" });
    await expect(api().claim("1")).rejects.toBeInstanceOf(ApiError);
  });

  // A wifi login page or a hosting error must not look like "you were
  // removed", which would make the machine forget its pairing.
  it.each([401, 410, 404, 502, 200])("takes a page from something else as not reached (%s)", async (status) => {
    answer = { status, body: "<html>Please sign in</html>" };
    const err = await api().jobs("ready").catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(ApiError);
    const said = await api().report("1", { status: "printed" }).catch((e) => e);
    expect(said).toBeInstanceOf(Error);
    expect(said).not.toBeInstanceOf(ApiError);
  });
});
