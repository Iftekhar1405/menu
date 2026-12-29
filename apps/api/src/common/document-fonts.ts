import { join } from "node:path";

/**
 * The letters on everything we hand out as a file.
 *
 * One family holding Latin, Devanagari and the rupee sign, so a line that
 * mixes them needs no switching. Bundled, because the server has no fonts of
 * its own and the ones built into PDF have neither ₹ nor Hindi.
 */
const DIR = join(__dirname, "../../assets/fonts");

export const DOCUMENT_FONTS = {
  regular: join(DIR, "NotoSansDevanagariFull-Regular.ttf"),
  bold: join(DIR, "NotoSansDevanagariFull-Bold.ttf"),
};
