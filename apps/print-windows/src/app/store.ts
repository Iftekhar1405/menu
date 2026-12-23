import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { printerSchema, type PrinterInput } from "@menu/shared";
import type { StoragePort } from "@menu/print-agent";
import { fileStorage } from "@menu/print-agent/node";
import type { TriedUpdate } from "./update-policy";

export type Language = "en" | "hi";

export interface Config {
  stationName: string | null;
  printer: PrinterInput | null;
  /** Null until somebody chooses: then it is Windows' own. */
  language: Language | null;
  /** Written in by hand on our own PCs, to get releases before the shops. */
  channel: "test" | null;
  /** The last update this PC began to install. */
  updateTried?: TriedUpdate;
}

/** Windows' encryption for this user on this PC. Undoing it throws elsewhere. */
export interface Crypt {
  encrypt(text: string): Buffer;
  decrypt(bytes: Buffer): string;
}

export interface Store {
  config(): Promise<Config>;
  saveConfig(changes: Partial<Config>): Promise<void>;
  /** Null when there is none that this PC can read. */
  token(): Promise<string | null>;
  saveToken(token: string | null): Promise<void>;
  journal: StoragePort;
}

export function createStore(dir: string, crypt: Crypt): Store {
  const configFile = fileStorage(join(dir, "config.json"));
  const tokenFile = join(dir, "token.bin");
  const ready = mkdir(dir, { recursive: true });
  let saving: Promise<void> = Promise.resolve();

  async function config(): Promise<Config> {
    let c: Record<string, unknown> = {};
    try {
      c = Object(JSON.parse((await configFile.read()) ?? "{}"));
    } catch {
      // Damaged. The shop chooses its printer again.
    }
    const printer = printerSchema.safeParse(c.printer);
    const tried = Object(c.updateTried);
    return {
      ...(typeof tried.version === "string" && typeof tried.at === "number"
        ? { updateTried: { version: tried.version, at: tried.at } }
        : {}),
      stationName: typeof c.stationName === "string" ? c.stationName : null,
      printer: printer.success ? printer.data : null,
      language: c.language === "en" || c.language === "hi" ? c.language : null,
      channel: c.channel === "test" ? "test" : null,
    };
  }

  return {
    config,
    saveConfig(changes) {
      const next = saving.then(async () => {
        await ready;
        await configFile.write(JSON.stringify({ ...(await config()), ...changes }, null, 2));
      });
      saving = next.catch(() => {});
      return next;
    },
    async token() {
      try {
        const text = await readFile(tokenFile, "utf8");
        return text ? crypt.decrypt(Buffer.from(text, "base64")) : null;
      } catch {
        return null;
      }
    },
    async saveToken(token) {
      await ready;
      await fileStorage(tokenFile).write(token === null ? "" : crypt.encrypt(token).toString("base64"));
    },
    journal: fileStorage(join(dir, "journal.json")),
  };
}
