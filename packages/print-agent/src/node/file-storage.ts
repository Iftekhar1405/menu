import { open, readFile, rename } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import type { StoragePort } from "../ports";

/**
 * One file, replaced whole. Written beside itself, forced to disk and then
 * renamed over, so a power cut leaves the old one or the new one and never
 * half of either.
 */
export function fileStorage(path: string): StoragePort {
  const beside = `${path}.tmp`;
  return {
    async read() {
      try {
        return await readFile(path, "utf8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
      }
    },
    async write(text) {
      const file = await open(beside, "w");
      try {
        await file.writeFile(text, "utf8");
        await file.sync();
      } finally {
        await file.close();
      }
      // Antivirus opens new files to look at them, and Windows will not
      // rename over one that is open. It lets go within moments.
      for (let tries = 0; ; tries++) {
        try {
          return await rename(beside, path);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (tries >= 10 || (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) throw err;
          await sleep(20 * (tries + 1));
        }
      }
    },
  };
}
