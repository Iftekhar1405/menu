import { useCallback, useState } from "react";

/** The moments that offer paper. Each is remembered on its own, per device. */
export type PrintPref = "bill" | "order-kot" | "cancel-kot";

const key = (pref: PrintPref) => `menu.print.${pref}`;

/** On until somebody on this device turns it off. */
export function readPrintPref(pref: PrintPref): boolean {
  try {
    return window.localStorage.getItem(key(pref)) !== "off";
  } catch {
    // Private windows and locked-down tills may refuse storage altogether.
    return true;
  }
}

export function writePrintPref(pref: PrintPref, on: boolean): void {
  try {
    window.localStorage.setItem(key(pref), on ? "on" : "off");
  } catch {
    // Still honoured this time; just not remembered.
  }
}

export function usePrintPref(pref: PrintPref): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => readPrintPref(pref));
  const change = useCallback(
    (next: boolean) => {
      setOn(next);
      writePrintPref(pref, next);
    },
    [pref],
  );
  return [on, change];
}
