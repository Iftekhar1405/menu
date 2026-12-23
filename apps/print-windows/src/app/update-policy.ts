/** How long a kitchen must have been quiet before the app closes to update. */
const QUIET_MS = 10 * 60_000;

/** `idleSince` is the controller's: null while a ticket is on its way. */
export function mayInstall(
  at: { downloaded: boolean; idleSince: number | null; now: number },
  quietMs = QUIET_MS,
): boolean {
  return at.downloaded && at.idleSince !== null && at.now - at.idleSince >= quietMs;
}

export interface TriedUpdate {
  version: string;
  /** By the clock on the wall. */
  at: number;
}

const TRY_AGAIN_MS = 24 * 3_600_000;

/** An update that will not install must not close the app again and again. */
export function triedLately(tried: TriedUpdate | null, version: string, now: number): boolean {
  if (tried?.version !== version) return false;
  const since = now - tried.at;
  return since >= 0 && since < TRY_AGAIN_MS;
}

/**
 * Only a signed app can tell who made an update. Until there is a
 * certificate, only PCs that somebody has put on the test channel by hand
 * take one.
 */
export function mayCheck(who: { packaged: boolean; signed: boolean; channel: "test" | null }): boolean {
  return who.packaged && (who.signed || who.channel === "test");
}
