import type { PairInput, PairResponse, PrinterInput } from "@menu/shared";
import { ApiError, type ApiPort } from "../ports";

/** Longer than the server lets itself take. */
const DEADLINE_MS = 30_000;

export interface HttpApi extends ApiPort {
  setPrinter(p: PrinterInput): Promise<void>;
  /** A test ticket for the printer last set, in base64. */
  test(): Promise<{ bytes: string }>;
}

async function call<T>(
  baseUrl: string,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/print-agent/v1/${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(DEADLINE_MS),
  });
  const text = await res.text();
  if (res.status === 204) return undefined as T;

  let said: unknown;
  try {
    said = JSON.parse(text);
  } catch {
    // A wifi login page, or the host's own error page. Whatever its status
    // says, our server did not say it.
    throw new Error(`Something other than the server answered (${res.status})`);
  }
  if (res.ok) return said as T;
  const no = said as { statusCode?: unknown; message?: unknown } | null;
  if (typeof no?.statusCode !== "number") throw new Error(`Unexpected answer (${res.status})`);
  throw new ApiError(res.status, typeof no.message === "string" ? no.message : `HTTP ${res.status}`);
}

/** Trades a code from the settings page for this machine's token. */
export function pair(baseUrl: string, input: PairInput): Promise<PairResponse> {
  return call(baseUrl, "POST", "pair", {}, input);
}

/** `updateWaiting`: a newer version, downloaded and not yet installed. */
export function httpApi(
  baseUrl: string,
  token: string,
  appVersion: string,
  updateWaiting: () => string | null = () => null,
): HttpApi {
  const who = { authorization: `Bearer ${token}`, "x-app-version": appVersion };
  const post = <T>(path: string, body?: unknown) => call<T>(baseUrl, "POST", path, who, body);
  return {
    jobs(state) {
      const update = updateWaiting();
      return call(baseUrl, "GET", "jobs", {
        ...who,
        "x-printer-state": state,
        ...(update ? { "x-update-version": update } : {}),
      });
    },
    claim: (eventId) => post("claims", { eventId }),
    report: (receiptId, result) => post(`claims/${encodeURIComponent(receiptId)}/result`, result),
    printAgain: (eventId) => post("print-again", { eventId }),
    setPrinter: (p) => call(baseUrl, "PUT", "printer", who, p),
    test: () => post("test"),
  };
}
