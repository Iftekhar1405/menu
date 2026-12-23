import { contextBridge, ipcRenderer } from "electron";
import type { Bridge, Shown } from "../bridge";

const ask = (what: string) => (arg?: unknown) => ipcRenderer.invoke("ask", what, arg);

const bridge: Bridge = {
  pair: ask("pair"),
  printers: ask("printers"),
  setPrinter: ask("setPrinter"),
  test: ask("test"),
  printAgain: ask("printAgain"),
  dismissNotice: ask("dismissNotice"),
  setLanguage: ask("setLanguage"),
  onView(show) {
    ipcRenderer.on("view", (_e, s: Shown) => show(s));
    // Whatever was said before the window was listening.
    void ipcRenderer.invoke("ask", "view");
  },
};
contextBridge.exposeInMainWorld("app", bridge);
