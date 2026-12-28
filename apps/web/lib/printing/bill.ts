import type { BillPrintResult } from "@menu/shared";

/** What to tell whoever pressed Bill. Null when a PDF is simply how this shop does it. */
export function billNotice(table: string, r: BillPrintResult): string | null {
  if (r.sentTo !== null) return `Bill for table ${table} sent to ${r.sentTo}.`;
  switch (r.why) {
    case "no-printer":
      return null;
    case "not-chosen":
      return "Downloaded as a PDF. To print bills, choose a PC for them in Settings, Printing.";
    case "not-ready":
      return `${r.machine} is not ready to print, so the bill was downloaded as a PDF.`;
  }
}
