import { BadRequestException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { cleanPgMessage } from "../common/pg-message";

/**
 * Turns a SECURITY DEFINER function's RAISE EXCEPTION into an HTTP status,
 * the same precedent as `place_table_round`'s own catch
 * (orders.service.ts:88-103). `attach_station_output`, `request_print`
 * and `dismiss_print_problem` all re-check the caller themselves — RLS is not
 * going to — and raise exactly these messages by hand:
 *
 *  - "not your business": the caller has no access to this business at all.
 *  - "no such station": an existence check inside the function. Reachable,
 *    not theoretical — an owner can revoke a station in the window between a
 *    service's own lookup and the call reaching Postgres.
 *
 * Anything else that looks like a RAISE EXCEPTION becomes a 400 with the
 * message cleaned up for a person, same as every other SQL-raised error in
 * this API. Without this, a function's own guard arrives as raw Postgres
 * text and Nest answers 500.
 */
export function translatePgError(err: unknown): never {
  const message = err instanceof Error ? err.message : "";
  if (/not your business/.test(message)) {
    throw new ForbiddenException("Not your business");
  }
  if (/no such station/.test(message)) {
    throw new NotFoundException("Station not found");
  }
  if (/no such ticket/.test(message)) {
    throw new NotFoundException("Ticket not found");
  }
  const match = /ERROR: (.+)/.exec(message);
  if (match) throw new BadRequestException(cleanPgMessage(match[1]!));
  throw err instanceof Error ? err : new Error(message);
}

/** Runs a SECURITY DEFINER call, translating whatever it raises. */
export async function fromFunction<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    translatePgError(err);
  }
}
