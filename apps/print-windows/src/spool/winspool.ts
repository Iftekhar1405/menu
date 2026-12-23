import koffi from "koffi";
import type { PrinterInfo } from "./port";

/**
 * The few calls into Windows' print system that this app makes, 64-bit only.
 * Every one can block for as long as a printer's driver likes, which is why
 * they are only ever made from worker.ts.
 */
const spool = koffi.load("winspool.drv");
const kernel = koffi.load("kernel32.dll");
koffi.struct("DOC_INFO_1W", { pDocName: "str16", pOutputFile: "str16", pDatatype: "str16" });

const OpenPrinter = spool.func("int __stdcall OpenPrinterW(str16 name, _Out_ void **h, void *defaults)");
const ClosePrinter = spool.func("int __stdcall ClosePrinter(void *h)");
const StartDocPrinter = spool.func("uint32_t __stdcall StartDocPrinterW(void *h, uint32_t level, DOC_INFO_1W *doc)");
const StartPagePrinter = spool.func("int __stdcall StartPagePrinter(void *h)");
const WritePrinter = spool.func("int __stdcall WritePrinter(void *h, void *bytes, uint32_t n, _Out_ uint32_t *written)");
const EndPagePrinter = spool.func("int __stdcall EndPagePrinter(void *h)");
const EndDocPrinter = spool.func("int __stdcall EndDocPrinter(void *h)");
const AbortPrinter = spool.func("int __stdcall AbortPrinter(void *h)");
const GetJob = spool.func("int __stdcall GetJobW(void *h, uint32_t id, uint32_t level, void *out, uint32_t n, _Out_ uint32_t *need)");
const SetJob = spool.func("int __stdcall SetJobW(void *h, uint32_t id, uint32_t level, void *job, uint32_t command)");
const EnumPrinters = spool.func(
  "int __stdcall EnumPrintersW(uint32_t flags, void *name, uint32_t level, void *out, uint32_t n, _Out_ uint32_t *need, _Out_ uint32_t *count)",
);
const GetDefaultPrinter = spool.func("int __stdcall GetDefaultPrinterW(void *out, _Inout_ uint32_t *chars)");
const GetLastError = kernel.func("uint32_t __stdcall GetLastError()");

const ERROR_INVALID_PARAMETER = 87;
const ERROR_INVALID_PRINTER_NAME = 1801;
const ERROR_PRINTER_DELETED = 1905;
const JOB_CONTROL_DELETE = 5;
const LOCAL = 0x2;
const CONNECTED = 0x4;

export type Handle = unknown;

export interface Job {
  title: string;
  /** When Windows took it, to the millisecond. */
  submitted: string;
  status: number;
}

/** `none` is true when nothing at all was handed over. */
export class PrintError extends Error {
  constructor(
    message: string,
    readonly none: boolean,
  ) {
    super(message);
  }
}

/** Windows has no printer of that name, as opposed to one it cannot reach. */
export class NoPrinterError extends PrintError {
  constructor(name: string) {
    super(`The printer "${name}" is not installed on this PC`, true);
  }
}

const said = (what: string) => `${what} (Windows error ${GetLastError()})`;

export function withPrinter<T>(name: string, use: (h: Handle) => T): T {
  const h: [Handle] = [null];
  if (!OpenPrinter(name, h, null)) {
    const code = GetLastError();
    if (code === ERROR_INVALID_PRINTER_NAME || code === ERROR_PRINTER_DELETED) throw new NoPrinterError(name);
    throw new PrintError(`Windows could not open the printer "${name}" (Windows error ${code})`, true);
  }
  try {
    return use(h[0]);
  } finally {
    ClosePrinter(h[0]);
  }
}

/** Hands over a finished ticket as it is, for the printer and not the driver to read. */
export function sendRaw(name: string, bytes: Uint8Array, title: string): { id: number; submitted: string } {
  return withPrinter(name, (h) => {
    const id: number = StartDocPrinter(h, 1, { pDocName: title, pOutputFile: null, pDatatype: "RAW" });
    if (!id) throw new PrintError(said("Windows did not accept the ticket"), true);
    const job = getJob(h, id);
    const written: [number] = [0];
    const ok =
      job &&
      StartPagePrinter(h) &&
      WritePrinter(h, bytes, bytes.length, written) &&
      written[0] === bytes.length &&
      EndPagePrinter(h) &&
      EndDocPrinter(h);
    if (!ok) {
      const why = said("Windows stopped taking the ticket halfway");
      AbortPrinter(h);
      throw new PrintError(why, false);
    }
    return { id, submitted: job.submitted };
  });
}

/** Null when there is no such job. Throws when Windows would not say. */
export function getJob(h: Handle, id: number): Job | null {
  const need: [number] = [0];
  GetJob(h, id, 1, null, 0, need);
  if (need[0]) {
    // A little over, since a status text can appear between the two calls.
    const b = Buffer.alloc(need[0] + 512);
    if (GetJob(h, id, 1, b, b.length, need)) {
      // JOB_INFO_1W: the document's name at 32, status at 56, SYSTEMTIME at 76.
      return {
        title: koffi.decode(b, 32, "str16") ?? "",
        status: b.readUInt32LE(56),
        submitted: Array.from({ length: 8 }, (_, i) => b.readUInt16LE(76 + i * 2)).join("-"),
      };
    }
  }
  const code = GetLastError();
  if (code === ERROR_INVALID_PARAMETER) return null;
  throw new Error(`Windows could not look at its print queue (Windows error ${code})`);
}

export function deleteJob(h: Handle, id: number): void {
  SetJob(h, id, 0, null, JOB_CONTROL_DELETE);
}

export function listPrinters(): PrinterInfo[] {
  const chars: [number] = [0];
  GetDefaultPrinter(null, chars);
  const d = Buffer.alloc(chars[0] * 2);
  const main = chars[0] && GetDefaultPrinter(d, chars) ? d.toString("utf16le", 0, (chars[0] - 1) * 2) : null;
  return printerNames(LOCAL | CONNECTED).map((name) => ({ name, isDefault: name === main }));
}

/** Those set up on this PC itself, which Windows can name without asking another. */
export const localPrinters = () => printerNames(LOCAL);

function printerNames(which: number): string[] {
  const need: [number] = [0];
  const count: [number] = [0];
  EnumPrinters(which, null, 4, null, 0, need, count);
  if (!need[0]) return [];
  const b = Buffer.alloc(need[0]);
  if (!EnumPrinters(which, null, 4, b, b.length, need, count)) {
    throw new Error(said("Windows could not list its printers"));
  }
  // PRINTER_INFO_4W is 24 bytes, beginning with the name.
  return Array.from({ length: count[0] }, (_, i) => koffi.decode(b, i * 24, "str16") as string);
}
