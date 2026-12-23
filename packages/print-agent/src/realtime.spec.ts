import { afterEach, beforeEach, expect, it } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { supabaseRealtime } from "./realtime";

/** Enough of Supabase Realtime to join a topic and hear a broadcast. */
let server: WebSocketServer;
let sockets: WebSocket[];
let joined: string[];
let answer = true;

type Msg = { join_ref: string | null; ref: string | null; topic: string; event: string; payload: unknown };
let asArray = false;
const read = (raw: string): Msg => {
  const m = JSON.parse(raw);
  asArray = Array.isArray(m);
  return asArray ? { join_ref: m[0], ref: m[1], topic: m[2], event: m[3], payload: m[4] } : m;
};
const write = (s: WebSocket, m: Msg) =>
  s.send(JSON.stringify(asArray ? [m.join_ref, m.ref, m.topic, m.event, m.payload] : m));

beforeEach(async () => {
  sockets = []; joined = []; answer = true;
  server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((r) => server.on("listening", r));
  server.on("connection", (s) => {
    sockets.push(s);
    s.on("message", (raw) => {
      const m = read(raw.toString());
      if (m.event === "phx_join") joined.push(m.topic);
      if (answer) write(s, { ...m, event: "phx_reply", payload: { status: "ok", response: { postgres_changes: [] } } });
    });
  });
});
afterEach(() => { sockets.forEach((s) => s.terminate()); server.close(); });

const until = async (f: () => boolean) => {
  for (let n = 0; n < 150 && !f(); n++) await new Promise((r) => setTimeout(r, 20));
  expect(f()).toBe(true);
};
const connect = () => {
  const seen = { pings: 0, up: [] as boolean[] };
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const stop = supabaseRealtime().connect({ url, anonKey: "k", topic: "business:x" }, () => seen.pings++, (up) => seen.up.push(up));
  return { seen, stop };
};

it("is up once the topic answers, and hears a ping", async () => {
  answer = false;
  const { seen, stop } = connect();
  await until(() => joined.length === 1);
  expect(joined[0]).toBe("realtime:business:x");
  expect(seen.up).not.toContain(true);
  stop();

  answer = true;
  const b = connect();
  await until(() => b.seen.up.at(-1) === true);
  write(sockets.at(-1)!, { join_ref: null, ref: null, topic: "realtime:business:x", event: "broadcast", payload: { type: "broadcast", event: "ping", payload: {} } });
  await until(() => b.seen.pings === 1);
  b.stop();
});

it("says when it goes down, and comes back by itself", async () => {
  const { seen, stop } = connect();
  await until(() => seen.up.at(-1) === true);
  sockets.at(-1)!.terminate();
  await until(() => seen.up.at(-1) === false);
  await until(() => seen.up.at(-1) === true);
  stop();
});

it("stays gone once told to go", async () => {
  const { seen, stop } = connect();
  await until(() => seen.up.at(-1) === true);
  stop();
  const n = sockets.length, heard = seen.up.length;
  await new Promise((r) => setTimeout(r, 1_500));
  expect(sockets.length).toBe(n);
  expect(seen.up.length).toBe(heard);
});
