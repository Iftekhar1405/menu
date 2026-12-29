import { z } from "zod";
import { stationCreateSchema } from "./schemas";

/** What the shop's print app and the server say to each other, version 1. */

export const devicePlatforms = ["windows", "android", "ios"] as const;

/** For a new machine, or to move an existing one to another PC. */
export const printerCodeSchema = z.union([
  stationCreateSchema.strict(),
  z.object({ stationId: z.string().uuid() }).strict(),
]);
export type PrinterCodeInput = z.infer<typeof printerCodeSchema>;

export interface PrinterCode {
  /** For asking whether it has been used. */
  id: string;
  code: string;
  expiresAt: string;
}

/** Digits and capitals, less the ones that look alike: 0 O, 1 I L. */
export const PAIRING_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const PAIRING_CODE_LENGTH = 8;

export const pairSchema = z.object({
  /** However it was typed: any case, with spaces or a dash. */
  code: z
    .string()
    .max(40)
    .transform((s) => s.toUpperCase().replace(/[^0-9A-Z]/g, "")),
  platform: z.enum(devicePlatforms),
  appVersion: z.string().min(1).max(32),
});
export type PairInput = z.infer<typeof pairSchema>;

export interface PairResponse {
  /** Shown this once. The server keeps only its hash. */
  token: string;
  stationId: string;
  stationName: string;
}

/** What a machine says of its printer, in the x-printer-state header. */
export const printerStates = ["ready", "not-responding", "not-set"] as const;
export type PrinterState = (typeof printerStates)[number];

export interface JobRow {
  /** order_events.id. A string: it is a bigint, and JSON has no such thing. */
  eventId: string;
  /** An app from before bills shows one as a KOT, and prints it all the same. */
  type: "kot" | "void" | "bill";
  at: string;
  tableLabel: string;
  token: number;
  /** A bill's own number, when it is one. */
  kotNumber: number;
  /** Why the last attempt did not print, if it did not. */
  error: string | null;
  /** Somebody pressed Print again since this machine last took it. */
  askedAgain: boolean;
}

/** Oldest first in every list. */
export interface JobsResponse {
  /** The server's clock, the only one that decides how old a ticket is. */
  now: string;
  /** Print these now. */
  waiting: JobRow[];
  /** Too old to print by themselves. */
  missed: JobRow[];
  /** Will not print until somebody asks again. */
  failed: JobRow[];
  /** Taken by this machine, which has not yet said what came of them. */
  unreported: JobRow[];
  /** Null when there is nothing to listen to, and polling is all there is. */
  realtime: { url: string; anonKey: string; topic: string } | null;
  minAppVersion: string;
}

const eventId = z.string().regex(/^\d{1,18}$/);
export const claimJobSchema = z.object({ eventId });
export type ClaimJobInput = z.infer<typeof claimJobSchema>;

export type ClaimResponse =
  /** `bytes` is base64, finished for this machine's printer. */
  | { receiptId: string; attempt: number; bytes: string }
  /** Everything on it was cancelled before it printed. Nothing to do. */
  | { skipped: true };

/**
 * - queued:    Windows has it and no paper has come out yet
 * - printed:   the printer took all of it
 * - failed:    none of it can have come out
 * - uncertain: some or all of it may have
 */
export const resultSchema = z.object({
  status: z.enum(["queued", "printed", "failed", "uncertain"]),
  error: z.string().max(300).optional(),
  /** False when trying again by itself would be wrong or useless. */
  retryable: z.boolean().optional(),
});
export type ResultBody = z.infer<typeof resultSchema>;

export const printerSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    transport: z.enum(["windows", "network"]),
    /** host:port, for a network printer. */
    address: z.string().regex(/^[\w.-]{1,253}:\d{1,5}$/).optional(),
    paperWidth: z.union([z.literal(58), z.literal(80)]),
  })
  .refine((p) => p.transport !== "network" || p.address, {
    message: "A network printer needs an address",
    path: ["address"],
  });
export type PrinterInput = z.infer<typeof printerSchema>;
