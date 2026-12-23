import type { Submission } from "@menu/print-agent";
import type { PrinterInput } from "@menu/shared";
import type { AppView } from "./app/view";
import type { PrinterInfo } from "./spool/port";
import type { Lang } from "./ui/text";

/** What the window is told. */
export interface Shown {
  view: AppView;
  lang: Lang;
}

/** An answer that crosses between processes, where an Error loses its code. */
export type Answer<T> = { ok: true; value: T } | { ok: false; code: string | null; message: string };

/** All that the window can ask for. It never sees the token. */
export interface Bridge {
  pair(code: string): Promise<Answer<void>>;
  printers(): Promise<Answer<PrinterInfo[]>>;
  setPrinter(p: PrinterInput): Promise<Answer<void>>;
  test(): Promise<Answer<Submission>>;
  printAgain(eventId: string): Promise<Answer<void>>;
  dismissNotice(): Promise<Answer<void>>;
  setLanguage(lang: Lang): Promise<Answer<void>>;
  onView(show: (s: Shown) => void): void;
}
