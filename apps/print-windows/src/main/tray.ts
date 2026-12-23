import { join } from "node:path";
import { Menu, Tray } from "electron";
import type { Shown } from "../bridge";
import { headline, text } from "../ui/text";

const icon = (tone: string) => join(__dirname, "assets", `tray-${tone}.ico`);

export function createTray(open: () => void, quit: () => void) {
  const tray = new Tray(icon("offline"));
  tray.on("click", open);
  let shown = "";
  return {
    show({ view, lang }: Shown) {
      const { tone, words } = headline(lang, view);
      const key = `${tone}|${words}|${lang}`;
      if (key === shown) return;
      shown = key;
      const t = text[lang];
      tray.setImage(icon(tone));
      // The same words as the window, so the colour is never all there is.
      tray.setToolTip(`${t.title}\n${words}`);
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: words, enabled: false },
          { type: "separator" },
          { label: t.trayOpen, click: open },
          { label: t.trayQuit, click: quit },
        ]),
      );
    },
  };
}
