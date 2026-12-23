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
