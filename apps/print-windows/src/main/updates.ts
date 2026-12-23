import { app } from "electron";
import { autoUpdater } from "electron-updater";
import { mayInstall, triedLately, type TriedUpdate } from "../app/update-policy";
import { startRescue } from "./rescue";

/** Shorter only in builds made for trying updates out. See build.mjs. */
declare const QUIET_MS: number;

const CHECK_MS = 4 * 3_600_000;
const LOOK_MS = 15_000;
/** Longer than an installer needs to close the app. */
const GIVE_UP_MS = 60_000;
/** Longer than a slow PC needs to install it. */
const RESCUE_S = 180;

/** Finds updates, fetches them, and installs one when the kitchen is quiet. */
export function startUpdates(d: {
  preReleases: boolean;
  idleSince(): number | null;
  now(): number;
  tried: TriedUpdate | null;
  /** Kept through a restart. */
  trying(t: TriedUpdate): Promise<void>;
  log(line: string): void;
  /** Ends printing cleanly. The app closes right after. */
  finish(): Promise<void>;
}) {
  let waiting: string | null = null;
  let installing = false;

  autoUpdater.autoDownload = true;
  // Quit from the tray is as good a moment as any.
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = d.preReleases;
  autoUpdater.logger = null;
  autoUpdater.on("error", (err) => d.log(`update: ${err.message.split("\n")[0]}`));
  autoUpdater.on("update-available", (i) => d.log(`update ${i.version} found`));
  autoUpdater.on("update-downloaded", (i) => {
    d.log(`update ${i.version} ready`);
    waiting = i.version;
  });

  const check = () => void autoUpdater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, CHECK_MS);

  setInterval(() => {
    if (installing || !mayInstall({ downloaded: waiting !== null, idleSince: d.idleSince(), now: d.now() }, QUIET_MS)) return;
    if (triedLately(d.tried, waiting!, Date.now())) return;
    installing = true;
    d.log(`installing ${waiting}`);
    const ready = d.trying({ version: waiting!, at: Date.now() }).catch((err) => d.log(`update: ${(err as Error).message}`));
    // The app closes as soon as the installer is started, and never hears
    // whether it was let run.
    void ready
      .then(() => startRescue(process.execPath, "--hidden", RESCUE_S))
      .then(() => d.finish())
      .finally(() => {
      autoUpdater.quitAndInstall(true, true);
      // Still here: the installer never came. Printing matters more.
      setTimeout(() => {
        d.log("the update did not install");
        app.relaunch({ args: process.argv.slice(1) });
        app.exit();
      }, GIVE_UP_MS);
    });
  }, LOOK_MS);

  return { waiting: () => waiting };
}
