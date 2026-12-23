import { createHash, randomBytes, randomInt } from "node:crypto";
import { PAIRING_ALPHABET, PAIRING_CODE_LENGTH } from "@menu/shared";

/**
 * Plain SHA-256, not the PIN's slow hash. A token is 32 random bytes and
 * cannot be guessed however fast the hash; a code lives ten minutes and is
 * limited by address.
 */
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export const newToken = () => randomBytes(32).toString("base64url");

export const newCode = () =>
  Array.from({ length: PAIRING_CODE_LENGTH }, () => PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)]).join("");
