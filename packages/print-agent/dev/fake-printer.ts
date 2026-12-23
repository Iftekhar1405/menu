import { createServer, type Socket } from "node:net";

/**
 * A network thermal printer that prints to memory.
 *
 * - ok:     takes everything
 * - refuse: hangs up at once, having read nothing
 * - stall:  accepts the connection and never reads from it
 * - drop:   reads a little, then the cable comes out
 */
export type FakeMode = "ok" | "refuse" | "stall" | "drop";

export async function startFakePrinter(
  opts: { port?: number; mode?: FakeMode; onTicket?: (text: string) => void } = {},
): Promise<{ port: number; tickets(): string[]; close(): Promise<void> }> {
  const tickets: string[] = [];
  const open = new Set<Socket>();
  const mode = opts.mode ?? "ok";
  const server = createServer({ pauseOnConnect: mode === "stall" }, (socket) => {
    open.add(socket);
    socket.on("close", () => open.delete(socket));
    socket.on("error", () => {});
    if (mode === "refuse") return void socket.resetAndDestroy();
    if (mode === "stall") return;
    let got: Buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      if (mode === "drop") return void socket.resetAndDestroy();
      got = Buffer.concat([got, chunk]);
      const { done, rest } = decode(got);
      got = rest;
      for (const t of done) {
        tickets.push(t);
        opts.onTicket?.(t);
      }
    });
  });
  await new Promise<void>((ok, no) => {
    server.once("error", no);
    server.listen(opts.port ?? 0, "127.0.0.1", ok);
  });
  return {
    port: (server.address() as { port: number }).port,
    tickets: () => [...tickets],
    close: () =>
      new Promise((ok) => {
        for (const s of open) s.destroy();
        server.close(() => ok());
      }),
  };
}

/** Finished tickets as text, and the bytes of one still arriving. */
function decode(b: Buffer): { done: string[]; rest: Buffer } {
  const done: string[] = [];
  let text = "";
  let start = 0;
  let i = 0;
  while (i < b.length) {
    const c = b[i]!;
    const next = b[i + 1];
    if (c === 0x1b) {
      // ESC @ stands alone; every other ESC command used takes one number.
      i += next === 0x40 ? 2 : 3;
    } else if (c === 0x1d && next === 0x76) {
      if (i + 8 > b.length) break;
      const across = b[i + 4]! + b[i + 5]! * 256;
      const down = b[i + 6]! + b[i + 7]! * 256;
      const end = i + 8 + across * down;
      if (end > b.length) break;
      text += `[image ${across * 8}x${down}]\n`;
      i = end;
    } else if (c === 0x1d && next === 0x56) {
      if (i + 4 > b.length) break;
      done.push(text);
      text = "";
      i += 4;
      start = i;
    } else if (c === 0x1d) {
      i += 3;
    } else {
      text += String.fromCharCode(c);
      i += 1;
    }
  }
  return { done, rest: b.subarray(start) };
}
