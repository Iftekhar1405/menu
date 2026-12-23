import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  BrowserWindow,
  Menu,
  Notification,
  app,
  dialog,
  ipcMain,
  powerMonitor,
  powerSaveBlocker,
  safeStorage,
  shell,
  utilityProcess,
} from "electron";
import { claimJobSchema, pairSchema, printerSchema } from "@menu/shared";
import { ApiError, supabaseRealtime } from "@menu/print-agent";
import { httpApi, nodeClock, pair } from "@menu/print-agent/node";
import { AppError, createController, type Alert } from "../app/controller";
import { createLog } from "../app/log";
import { createStore } from "../app/store";
import { mayCheck } from "../app/update-policy";
import type { Answer, Shown } from "../bridge";
import { startSpool, type ChildLike } from "../spool/port";
import { explain, say, text, type Lang } from "../ui/text";
import { startGuard } from "./guard";
import { createTray } from "./tray";
import { startUpdates } from "./updates";

/** Baked in by build.mjs, so that nothing on the PC can point it elsewhere. */
declare const API_URL: string;
/** Whether this build carries our certificate, and so can check an update's. */
declare const SIGNED: boolean;

const PAGE = join(__dirname, "ui", "index.html");
const HIDDEN = "--hidden";
/** Given by the installer when it opens the app after an update. */
const UPDATED = "--updated";
/** Its name among the programs that start with Windows. The uninstaller knows it too. */
const STARTUP_NAME = "supermenu KOT Printer";
/** How long quitting waits for a ticket that is half way. */
const GOODBYE_MS = 5_000;

app.setAppUserModelId("solutions.irad.kotprinter");
Menu.setApplicationMenu(null);

// One for each Windows user. A second start only shows the first's window.
if (!app.requestSingleInstanceLock()) app.quit();
else void app.whenReady().then(run);

function worker(): ChildLike {
  const child = utilityProcess.fork(join(__dirname, "worker.js"), [], { serviceName: "KOT printing" });
  return {
    send: (m) => child.postMessage(m),
    listen: (message, exit) => void child.on("message", message).on("exit", exit),
    kill: () => void child.kill(),
  };
}

async function run() {
  const home = app.getPath("userData");
  const log = createLog(join(home, "logs"));
  process.on("uncaughtException", (err) => {
    log(`crashed: ${err.stack}`);
    // Out of here for good: the guard opens it again.
    process.crash();
  });
  process.on("unhandledRejection", (err) => log(`unhandled: ${(err as Error)?.stack ?? err}`));

  const store = createStore(home, {
    encrypt: (s) => safeStorage.encryptString(s),
    decrypt: (b) => safeStorage.decryptString(b),
  });
  const config = await store.config();
  let lang: Lang = config.language ?? (app.getPreferredSystemLanguages()[0]?.startsWith("hi") ? "hi" : "en");

  const spool = startSpool(worker);
  let quitting = false;
  let window: BrowserWindow | null = null;
  let awake: number | null = null;
  let updates: ReturnType<typeof startUpdates> | null = null;

  const guard = startGuard({
    script: join(__dirname, "guard.js"),
    command: process.execPath,
    args: [...(app.isPackaged ? [] : [app.getAppPath(), `--user-data-dir=${home}`]), HIDDEN],
    ranForMs: 60_000,
  });

  const controller = createController(
    {
      server: {
        pair: (input) => pair(API_URL, input),
        api: (token) => httpApi(API_URL, token, app.getVersion(), () => updates?.waiting() ?? null),
      },
      store,
      spool,
      clock: nodeClock,
      realtime: supabaseRealtime(),
      version: app.getVersion(),
      log,
    },
    show,
    alert,
  );
  const tray = createTray(open, () => void askToQuit());

  function show() {
    const s: Shown = { view: controller.view(), lang };
    tray.show(s);
    if (window && !window.webContents.isDestroyed()) window.webContents.send("view", s);
    // The screen may go dark. The PC may not sleep through an order.
    const paired = s.view.screen !== "pair";
    if (paired && awake === null) awake = powerSaveBlocker.start("prevent-app-suspension");
    if (!paired && awake !== null) {
      powerSaveBlocker.stop(awake);
      awake = null;
    }
  }

  function open() {
    if (!window) window = createWindow();
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  function createWindow(): BrowserWindow {
    const w = new BrowserWindow({
      width: 460,
      height: 640,
      minWidth: 380,
      minHeight: 480,
      show: false,
      title: text[lang].title,
      icon: join(__dirname, "assets", "icon.ico"),
      webPreferences: {
        preload: join(__dirname, "preload.js"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    w.webContents.on("will-navigate", (e) => e.preventDefault());
    w.webContents.on("render-process-gone", (_e, why) => {
      log(`window gone: ${why.reason}`);
      // Printing goes on without it, and it is made anew when next opened.
      if (window === w) window = null;
      w.destroy();
    });
    w.webContents.session.setPermissionRequestHandler((_w, _p, answer) => answer(false));
    w.on("close", (e) => {
      if (quitting) return;
      e.preventDefault();
      w.hide();
    });
    w.on("closed", () => {
      if (window === w) window = null;
    });
    void w.loadFile(PAGE);
    return w;
  }

  function alert(a: Alert) {
    let title: string;
    let body: string;
    if (a.kind === "printer-stopped") {
      title = text[lang].alertStopped;
      body = explain(lang, a.detail);
    } else {
      const t = a.ticket;
      const ticket = say(lang, t.type === "void" ? "cancellation" : "kot", { number: t.kotNumber });
      title = say(lang, t.status === "uncertain" ? "alertUnsure" : "alertFailed", { ticket });
      body = `${say(lang, "table", { table: t.tableLabel })}. ${explain(lang, t.error ?? "")}`;
    }
    shell.beep();
    const n = new Notification({ title, body });
    n.on("click", open);
    n.show();
  }

  const asked: Record<string, (arg: unknown) => unknown> = {
    view: () => show(),
    pair: (code) => controller.pair(pairSchema.shape.code.parse(code)),
    printers: () => controller.printers(),
    setPrinter: (p) => controller.setPrinter(printerSchema.parse(p)),
    test: () => controller.test(),
    printAgain: (id) => controller.printAgain(claimJobSchema.shape.eventId.parse(id)),
    dismissNotice: () => controller.dismissNotice(),
    async setLanguage(to) {
      if (to !== "en" && to !== "hi") throw new Error("No such language");
      lang = to;
      await store.saveConfig({ language: to });
      window?.setTitle(text[lang].title);
      show();
    },
  };
  const ours = pathToFileURL(PAGE).href;
  ipcMain.handle("ask", async (e, what: string, arg: unknown): Promise<Answer<unknown>> => {
    if (e.senderFrame?.url !== ours || !Object.hasOwn(asked, what)) {
      return { ok: false, code: null, message: "Not allowed" };
    }
    try {
      return { ok: true, value: await asked[what]!(arg) };
    } catch (err) {
      log(`${what} failed: ${(err as Error).message}`);
      if (err instanceof AppError) return { ok: false, code: err.code, message: err.message };
      if (err instanceof ApiError) return { ok: false, code: "server", message: err.message };
      return { ok: false, code: null, message: "" };
    }
  });

  async function askToQuit() {
    const t = text[lang];
    const { response } = await dialog.showMessageBox({
      type: "warning",
      title: t.title,
      message: t.quitAsk,
      detail: t.quitWarning,
      buttons: [t.quitNo, t.quitYes],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (response === 1) app.quit();
  }

  app.on("before-quit", (e) => {
    if (quitting) return;
    quitting = true;
    e.preventDefault();
    log("quitting");
    guard.goodbye();
    void Promise.race([controller.stop(), new Promise((r) => setTimeout(r, GOODBYE_MS))]).finally(() => {
      spool.close();
      app.quit();
    });
  });
  // The tray keeps it running, whatever windows there are.
  app.on("window-all-closed", () => {});
  app.on("second-instance", open);
  powerMonitor.on("resume", () => controller.resumed());

  if (app.isPackaged) {
    // Once. After that it is the shop's to switch off, in Task Manager.
    const known = app.getLoginItemSettings().launchItems.some((i) => i.name === STARTUP_NAME);
    if (!known) app.setLoginItemSettings({ openAtLogin: true, name: STARTUP_NAME, args: [HIDDEN] });
  }

  await controller.start();
  if (!process.argv.includes(HIDDEN) && !process.argv.includes(UPDATED)) open();

  if (mayCheck({ packaged: app.isPackaged, signed: SIGNED, channel: config.channel })) {
    updates = startUpdates({
      preReleases: config.channel === "test",
      idleSince: () => controller.idleSince(),
      now: () => nodeClock.monotonic(),
      tried: config.updateTried ?? null,
      trying: (updateTried) => store.saveConfig({ updateTried }),
      log,
      async finish() {
        quitting = true;
        guard.goodbye();
        await controller.stop();
        spool.close();
      },
    });
  }
}
