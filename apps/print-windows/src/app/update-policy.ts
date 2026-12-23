/** How long a kitchen must have been quiet before the app closes to update. */
const QUIET_MS = 10 * 60_000;

/** `idleSince` is the controller's: null while a ticket is on its way. */
export function mayInstall(
  at: { downloaded: boolean; idleSince: number | null; now: number },
  quietMs = QUIET_MS,
): boolean {
  return at.downloaded && at.idleSince !== null && at.now - at.idleSince >= quietMs;
}

/**
 * Only a signed app can tell who made an update. Until there is a
 * certificate, only PCs that somebody has put on the test channel by hand
 * take one.
 */
export function mayCheck(who: { packaged: boolean; signed: boolean; channel: "test" | null }): boolean {
  return who.packaged && (who.signed || who.channel === "test");
}
