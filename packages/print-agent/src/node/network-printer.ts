import { connect } from "node:net";
import type { PrinterPort, Submission } from "../ports";

/**
 * How long to listen for a hang-up after the last byte. Some printers never
 * close their side, so silence counts as success.
 */
const GOODBYE_MS = 1_500;

/** A printer on the shop's network, spoken to directly on its raw port. */
export function networkPrinter(opts: {
  host: string;
  port: number;
  timeoutMs?: number;
}): PrinterPort {
  const { host, port, timeoutMs = 10_000 } = opts;
  return {
    submit: (bytes) =>
      new Promise<Submission>((resolve) => {
        const socket = connect({ host, port });
        let connected = false;
        let sent = false;
        let timer = setTimeout(() => end("did not answer in time"), timeoutMs);

        /** The one place that decides, whichever event comes first. */
        function end(problem: string | null) {
          clearTimeout(timer);
          socket.destroy();
          if (!problem) resolve({ state: "done" });
          else if (!connected) {
            resolve({ state: "refused", error: `Could not reach the printer at ${host}:${port}` });
          } else {
            resolve({ state: "uncertain", error: `The printer at ${host}:${port} ${problem}` });
          }
        }

        socket.on("connect", () => {
          connected = true;
          clearTimeout(timer);
          timer = setTimeout(() => end("stopped taking the ticket"), timeoutMs);
          socket.end(bytes);
        });
        // Handed to the network. The printer may still hang up on it.
        socket.on("finish", () => {
          sent = true;
          clearTimeout(timer);
          timer = setTimeout(() => end(null), GOODBYE_MS);
        });
        socket.on("error", () => end("hung up midway"));
        socket.on("close", () => end(sent ? null : "hung up midway"));
        // Some printers send status bytes. Unread, they turn our goodbye
        // into a reset, which can lose the end of the ticket.
        socket.resume();
      }),
    // Nothing is ever left in a queue: it was taken or it was not.
    check: async () => "done",
    cancel: async () => false,
  };
}
