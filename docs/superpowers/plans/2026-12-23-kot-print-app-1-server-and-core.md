# KOT Print App, Part 1: Server and Print Core — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Accepting a round on the web board makes a correct KOT come out of a (fake) network printer, driven by a paired device with no browser.

**Architecture:** The database freezes each ticket's contents into `order_events` when it fires. A device-authenticated API decides what each machine should print and returns finished ESC/POS bytes. `packages/print-agent` is a platform-free core that claims, journals, prints and reports through injected ports.

**Tech Stack:** NestJS 10, Prisma 5, Postgres 16, zod, vitest 2, `@resvg/resvg-js`, TypeScript 5.7.

**Spec:** `docs/superpowers/specs/2026-12-23-kot-print-app-design.md`

**Part 2** (separate plan, written once this one's interfaces are real): the Windows app, Settings and board UI, removal of `/station`, website copy, installer and updates, real-printer trial. Until then the old browser path stays in place, untouched.

## Global Constraints

- Node >= 22, pnpm 10.33.2. Never `npm` or `yarn`.
- Work on branch `feat/kot-print-app`. Never push.
- Commits: one conventional subject line, scope one of `db`, `api`, `web`, `shared`, `kitchen`. **No trailers of any kind.** Stage named paths only.
- **Never run a migration or test against the shared Supabase.** Use Docker Postgres on 5433, with the local overrides sourced. `prisma migrate deploy`, never `migrate dev` or `reset`.
- After editing `packages/shared`, run `pnpm --filter @menu/shared build` before anything that imports it.
- No prices in any ticket, event payload or device response.
- The kitchen role gets no INSERT or DELETE policy on any table. Such writes go through `SECURITY DEFINER` functions with `SET search_path = public`, `REVOKE ... FROM PUBLIC` and `GRANT ... TO menu_app`.
- SQL functions return columns through `SELECT ... FROM fn()`, never a composite (Prisma cannot read one).
- Paper widths 58 and 80 only: 32/48 columns, 384/576 dots.
- Exact label copy: `*** REPRINT ***`, `*** MAY BE A DUPLICATE - CHECK ***`, `*** CANCELLED ***`, `[name not printable - see board]`.
- Window 30 minutes; missed list 16 hours; retries after 10s, 30s, then every 60s; stuck after 20s; polling 30s with a socket and 5s without; pairing code 8 characters, 10 minutes; 10 failed attempts per IP per 10 minutes.

## Review Focus

1. **A device's clock is wrong.** All age decisions use server time, so a PC an hour off still prints a fresh KOT. (Task 7)
2. **The order note or table label is in Hindi, not just the dish.** It prints as an image like a dish name does. (Task 2)
3. **The same dish is on a round twice and one is cancelled.** The remaining quantity is right, never negative, and never taken from another variant. (Task 1)
4. **The API returns 500s for a while mid-ticket.** Nothing prints twice and nothing is dropped once it recovers. (Task 9)
5. **Paper width is changed while a ticket is waiting.** It prints at the new width. (Task 8)

## File Structure

| File | Responsibility |
|---|---|
| `packages/shared/src/kot.ts` | Ticket contents: zod schemas, `printableTicket`, `applyVoids` |
| `packages/shared/src/escpos/kot-tickets.ts` | Encoders for KOT, void and test tickets |
| `packages/shared/src/escpos/raster.ts` | `needsRaster`, `GS v 0` bytes. No drawing |
| `packages/shared/src/print-agent.ts` | The `/print-agent/v1` request and response types |
| `apps/api/src/print-agent/line-raster.ts` | Draws one line to dots with resvg and bundled fonts |
| `apps/api/src/print-agent/offer.ts` | Pure: what one machine should do about one event |
| `apps/api/src/print-agent/{pairing,jobs}.service.ts` | Pairing and tokens; jobs, claims, results |
| `apps/api/src/print-agent/device.guard.ts`, `device.interceptor.ts` | Device token to station; tenant transaction |
| `apps/api/src/print-agent/{print-agent,pairing}.controller.ts` | Device routes; owner routes for codes |
| `packages/print-agent/src/{ports,journal,agent}.ts` | Platform-free core |
| `packages/print-agent/src/node/` | Node network printer and file storage, exported as `@menu/print-agent/node` |
| `packages/print-agent/dev/` | Fake printer and a command-line device |

---

### Task 0: Branch and a safe local database

- [ ] **Step 1:** `git switch -c feat/kot-print-app`, then commit the spec and this plan: `docs: plan the KOT print app`.
- [ ] **Step 2:** `pnpm install --frozen-lockfile`, then `pnpm --filter @menu/shared build` and `pnpm --filter @menu/api exec prisma generate`.
- [ ] **Step 3:** Look for an existing local override file (`ls .superpowers/sdd/*/local-db.env`). If none exists, create `.superpowers/sdd/kot-print-app/local-db.env` exporting `DATABASE_URL`, `DIRECT_URL` (user `menu`) and `APP_DATABASE_URL` (user `menu_app`), all at `localhost:5433/menu`. It must stay untracked.
- [ ] **Step 4:** `pnpm db:up`, source the file, and print the **host** of all three URLs. Expected: `localhost:5433` for each. Stop if any differs.
- [ ] **Step 5:** `pnpm --filter @menu/api exec prisma migrate deploy`, then run the shared, API and web test suites in parallel. Record any failure that exists before this work; those are the baseline.

---

### Task 1: Ticket contents and layouts

**Files:** Create `packages/shared/src/kot.ts`, `kot.spec.ts`, `escpos/kot-tickets.ts`, `escpos/kot-tickets.spec.ts`; modify `index.ts`.

**Interfaces — Produces:**

```ts
export interface KotLine { quantity: number; name: string; variant: string | null }
export interface KotContents {
  token: number; tableLabel: string; kotNumber: number; seq: number;
  isRunning: boolean; note: string | null; at: string; items: KotLine[];
}
export type PrintableTicket = { type: "kot" | "void"; contents: KotContents };
export function printableTicket(e: { kind: string; data: unknown }): PrintableTicket | null;
export function applyVoids(kot: KotContents, voids: KotContents[]): { remaining: KotLine[]; cancelled: KotLine[] };
export type KotLabel = "none" | "reprint" | "duplicate";
export type KotPaper =
  | { kind: "kot"; contents: KotContents; label: KotLabel; cancelled: KotLine[] }
  | { kind: "void"; contents: KotContents; label: KotLabel }
  | { kind: "test"; businessName: string; stationName: string };
export function encodeKotPaper(p: KotPaper, width: PaperWidth, raster?: RasterLine): Uint8Array;
```

`RasterLine` is `(text: string, opts: { dots: 384 | 576; tall: boolean }) => { widthBytes: number; height: number; bits: Uint8Array } | null`; declare the type here, Task 2 uses it. `contents.items` on a KOT paper is what remains to be cooked.

The existing `jobsForEvent` and `encodeTicket` stay unchanged; the old path uses them until Part 2.

- [ ] **Step 1: Write failing tests**, with these assertions:
  - `printableTicket({ kind: "round.accepted", data: { kot } })` is `{ type: "kot", contents: kot }`; same for `round.preparing` and `round.ready`.
  - `data.void` gives `type: "void"`; `{}`, `null`, a malformed `kot`, and an old `{ seq, kotNumber }` give `null`.
  - `applyVoids`: `3 x Naan` minus `1 x Naan` leaves 2 and lists 1 cancelled. Two separate `1 x Naan` lines minus `1` leave one line. A void for `Biryani (Half)` leaves `Biryani (Full)` alone. A void larger than what exists leaves zero, and no line has quantity 0 or less.
  - A `none` KOT with no cancellations is byte-identical to `encodeTicket({ kind: "kitchen", ...contents }, w)` at 58 and 80. This pins the approved layout.
  - `reprint` and `duplicate` add exactly their label, centred, on the line after the header rule. Any label longer than 32 columns wraps at 58mm.
  - With cancellations, `*** CANCELLED ***` then the cancelled lines follow the remaining items, and the `Items` total counts only the remaining ones.
  - A void has `*** CANCELLED ***` in double height, `TOKEN`, `TABLE`, `KOT #` and time, then its lines.
  - No encoded line exceeds the column count, including a 60-character variant and table label.
- [ ] **Step 2:** `pnpm --filter @menu/shared exec vitest run src/kot.spec.ts src/escpos/kot-tickets.spec.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** `printableTicket` validates with zod `safeParse`. `applyVoids` matches on name plus variant.
- [ ] **Step 4:** Same command passes; `pnpm --filter @menu/shared test` passes; build shared.
- [ ] **Step 5:** Commit `feat(shared): a kitchen ticket can say it is a reprint, a possible duplicate or cancelled`.

---

### Task 2: Hindi on paper

**Files:** Create `packages/shared/src/escpos/raster.ts` and spec, `apps/api/src/print-agent/line-raster.ts` and spec, `apps/api/assets/fonts/{NotoSans-Bold,NotoSansDevanagari-Bold}.ttf` plus their OFL licence; modify `kot-tickets.ts`, `vercel.json`.

**Interfaces — Produces:** `needsRaster(s: string): boolean` (true when `toCp437` would drop a visible character); `rasterBytes(r): Uint8Array` (`1D 76 30 00 xL xH yL yH` then the bits, 1 = black); `drawLine: RasterLine`, which returns `null` when a character is in neither font.

- [ ] **Step 1: Write failing tests:**
  - `needsRaster` is false for `Paneer ₹ café – "x"`, true for `बिना` and `2 x दाल`.
  - `rasterBytes({ widthBytes: 48, height: 2, bits })` starts `1D 76 30 00 30 00 02 00`.
  - `drawLine("बिना", …)` differs from `drawLine("बनिा", …)`, and for `बिना` the first inked glyph column belongs to the `ि` sign: compare against a committed reference bitmap that has been **looked at** and confirmed correct.
  - `drawLine("தோசை", …)` is `null`, and the KOT then prints `1 x [name not printable - see board]`.
  - A Hindi dish, variant, **note** and **table label** each come out as an image; an all-English ticket contains no `1D 76`.
  - A Hindi name wider than the paper wraps onto further image lines, with nothing cut off.
- [ ] **Step 2:** Run both specs. Expected: FAIL.
- [ ] **Step 3: Implement.** Resvg options: `font: { fontFiles, loadSystemFonts: false }`. Resolve fonts relative to `__dirname`, so it works from `src` and `dist`. `tall` lines are 48 dots high, others 32. Threshold at 50%.
- [ ] **Step 4:** Add `apps/api/assets/fonts/*` to the brace list in `vercel.json` `includeFiles`.
- [ ] **Step 5:** Specs pass, shared builds, `pnpm --filter @menu/api lint` is clean.
- [ ] **Step 6:** Commit `feat(shared): dish names in hindi print as they are written`.

---

### Task 3: The database freezes each ticket when it fires

**Files:** Create `apps/api/prisma/migrations/20261223000000_kot_contents/migration.sql`, `apps/api/src/print-agent/kot-events.spec.ts`; modify `apps/api/src/orders/orders.service.ts` and any order spec whose stubs need it.

**Interfaces — Produces:** SQL `kot_contents(p_round_id uuid) RETURNS jsonb`, the shape of `KotContents` with camelCase keys. `order_events.data` gains `kot` or `void`; new kind `round.items_cancelled` with `round_id` set.

- [ ] **Step 1: Write failing tests** against real Postgres, following the setup in `two-stations.spec.ts`, and parsing every payload with `printableTicket`:
  - `placed` to each of `accepted`, `preparing`, `ready` gives exactly one event with `data.kot`; continuing to `ready` adds none.
  - `placed` to `completed` and `placed` to `cancelled` give no ticket.
  - Staff cancelling a `preparing` round gives one `data.void` with all its lines.
  - A diner cancelling 1 of 3 from a `preparing` round gives one `round.items_cancelled` with quantity 1. Cancelling every line gives one void in total, though `round.cancelled` is also logged.
  - A diner cancelling from a `placed` round gives none.
  - After a cancellation, the original `data.kot` is unchanged.
  - No payload contains the key `unitPrice` or `price`.
  - **Race:** two connections accept and cancel the same round at once, 20 times. Each time either the KOT lacks the dish, or a void lists it. No deadlock error.
  - `buildTimeline` ignores `round.items_cancelled` (add to `apps/web/lib/order-timeline.spec.ts`).
- [ ] **Step 2:** Run it. Expected: FAIL, no `data.kot`.
- [ ] **Step 3: Write the migration.** `CREATE OR REPLACE` `order_rounds_log_status_fn` and `cancel_table_order`, copying the current bodies from `20261005092000` and `20261005095000` and changing only what is needed. In the cancel function, note each line's round status before changing it, and insert one event per affected non-`placed` round **before** the sweep that cancels empty rounds.
- [ ] **Step 4: Take the table lock** in `setStatus` and `setRoundStatus`: read the order's `tableId`, run `SELECT pg_advisory_xact_lock(hashtext(<tableId>::text))`, and only then read the statuses that are checked.
- [ ] **Step 5:** `migrate deploy`, then the new spec and all of `src/orders` and `src/prisma` pass.
- [ ] **Step 6:** Commit `feat(db): a kitchen ticket is fixed at the moment it fires`.

---

### Task 4: Tell listeners after the change is saved

**Files:** Modify `apps/api/src/prisma/prisma.service.ts`, `tenant-context.ts`, `orders.service.ts`; create `tenant-context.spec.ts`.

**Interfaces — Produces:** `TenantContext.afterCommit(fn: () => Promise<void>): Promise<void>`. Inside `withTenant` it queues; outside, it runs at once. `withTenant` runs the queue after commit and before it resolves, catching and logging each failure.

- [ ] **Step 1: Write failing tests:** callbacks run after the transaction resolves; a rolled-back transaction runs none; one throwing neither rejects the request nor stops the next; outside a tenant it runs immediately. In an orders spec: accepting round 2 while round 3 is still `placed` pings the business, which it does not today, and so does closing the table.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.** In both status methods, announce through `afterCommit`, and ping the business on every successful change instead of only when the order leaves `placed`.
- [ ] **Step 4:** `src/orders`, `src/prisma` and `src/notifications` pass.
- [ ] **Step 5:** Commit `fix(api): a ping goes out once the change it announces is saved`.

---

### Task 5: Tables for paired machines

**Files:** Create migrations `20261223010000_print_agent_enums` and `20261223011000_print_agent` (separate, because Postgres cannot use a new enum value in the transaction that adds it); modify `schema.prisma`; create `apps/api/src/print-agent/schema.spec.ts`.

**Interfaces — Produces:**
- Enums: `PrintTransport` + `windows`, `network`; `PrintReceiptStatus` + `queued`, `uncertain`, `skipped`.
- `print_stations` + `token_hash` unique, `platform`, `app_version`, `printer_state`, `printer_error`.
- `print_receipts` + `retryable boolean NOT NULL DEFAULT true`, `label text NOT NULL DEFAULT 'none'`.
- `print_pairing_codes(id, business_id, station_id NULL, name, code_hash unique, expires_at, used_at, created_at)`; `station_id` set means "move to another PC".
- `print_pairing_attempts(id, ip_hash, at)`.
- `print_requests(id, business_id, station_id, event_id, requested_by, created_at, fulfilled_at)` with a unique index on `(station_id, event_id) WHERE fulfilled_at IS NULL`.
- Functions: `redeem_pairing_code(p_code_hash text, p_token_hash text, p_ip_hash text, p_platform text, p_app_version text)` returning `(ok boolean, reason text, station_id uuid, station_name text)`; `find_print_device(p_token_hash text)` returning `(station_id, business_id, owner_id, revoked boolean)`; `request_print(p_business_id uuid, p_station_id uuid, p_event_id bigint)` returning `(id bigint)`, which returns the open request if there is one.

- [ ] **Step 1: Write failing tests**, as `menu_app`: a code works once; expired and unknown codes give `ok = false` with reason `invalid`; the 11th failure in 10 minutes from one IP gives `rate_limited`, even with a right code, and another IP still works; two simultaneous redemptions give one success; a move code keeps the station id, replaces the hash, and the old hash finds nothing; `request_print` twice gives the same id; a kitchen user can request for their own business and not another; another owner can read none of the new tables; no kitchen INSERT or DELETE policy exists (extend `kitchen-policies.spec.ts`).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.** `redeem_pairing_code` must **return** failures, never raise, or the rollback would erase the recorded attempt. It deletes attempts older than a day.
- [ ] **Step 4:** Deploy, `prisma generate`, the spec passes, and `prisma migrate diff` between schema and database shows no difference beyond what existed at baseline.
- [ ] **Step 5:** Commit `feat(db): a shop PC can be paired without a staff login`.

---

### Task 6: Pairing and device access

**Files:** Create `packages/shared/src/print-agent.ts`; in `apps/api/src/print-agent/`: `pairing.service.ts`, `pairing.controller.ts`, `device.guard.ts`, `device.interceptor.ts`, `print-agent.controller.ts`, `pairing.spec.ts`; modify `app.module.ts`.

**Interfaces — Produces:**

```ts
// owner, staff JWT
POST /businesses/:bid/printer-codes  { name } | { stationId }  -> { code: string; expiresAt: string }
// device
POST /print-agent/v1/pair  { code; platform: "windows" | "android" | "ios"; appVersion } -> { token; stationId; stationName }

export interface Device { stationId: string; businessId: string; ownerId: string }
```

`DeviceGuard` sets `req.device`. `DeviceInterceptor` runs the handler inside `tenant.withTenant(device.ownerId, …)`. Neither ever sets `req.user`.

- [ ] **Step 1: Write failing tests**, over HTTP with `supertest`: kitchen gets 403 creating a code; codes match `/^[2-9A-HJKMNP-Z]{8}$/`; pairing accepts lower case, spaces and a dash; wrong code 400, limited 429; no token or an unknown one 401; revoked 410; a staff JWT on a device route 401; a device token on `/businesses/:bid/orders` 401; neither the code nor the token appears in the database in plain text.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.** Token: 32 random bytes, base64url. Hashes: SHA-256 hex. Client IP: `x-vercel-forwarded-for`, else `req.ip`.
- [ ] **Step 4:** Spec and lint pass.
- [ ] **Step 5:** Commit `feat(api): an owner can pair a shop PC with a short code`.

---

### Task 7: What should this machine print?

**Files:** Create `apps/api/src/print-agent/offer.ts`, `offer.spec.ts`, `jobs.service.ts`, `jobs.spec.ts`; add `GET jobs` to the controller.

**Interfaces — Produces:**

```ts
export type Offer = "waiting" | "missed" | "failed" | "busy" | "held" | "settled";
export function offerFor(i: {
  type: "kot" | "void"; at: Date; now: Date; stationCreatedAt: Date;
  receipts: { attempt: number; status: ReceiptStatus; retryable: boolean }[]; // this machine, this event
  requested: boolean;
  kot: { at: Date; receipts: { status: ReceiptStatus }[] } | null; // for a void: its round's KOT
}): Offer;

export interface JobRow { eventId: string; type: "kot" | "void"; at: string; tableLabel: string; token: number; kotNumber: number; error: string | null }
export interface JobsResponse {
  waiting: JobRow[]; missed: JobRow[]; failed: JobRow[];
  realtime: { url: string; anonKey: string; topic: string } | null;
  minAppVersion: string;
}
```

Rules, checked in this order:

| Condition | Offer |
|---|---|
| Fired before the machine existed, and not requested | `settled` |
| Latest receipt is `claimed` or `queued` | `busy` |
| Void whose KOT fired after the machine existed and has no `printed` or `uncertain` receipt | `held` |
| Requested | `waiting` |
| Latest is `printed` or `skipped` | `settled` |
| Latest is `failed` and not retryable | `failed` |
| Older than 30 minutes | `missed` |
| Otherwise | `waiting` |

- [ ] **Step 1: Write failing tests:** one per row and per pair of adjacent rows; the 30-minute edge at 29:59 and 30:00; an earlier `printed` with a later `failed` attempt. In `jobs.spec.ts`, against Postgres: another business of the **same owner** is never listed; order is oldest first; last-seen, app version (`x-app-version`) and printer state (`x-printer-state`) are stored; a device `Date` header an hour wrong changes nothing; `realtime` is null when not configured.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.** Query events in the last 16 hours that contain `kot` or `void`, plus any with an open request. `minAppVersion` is the constant `"0.1.0"`.
- [ ] **Step 4:** Specs pass.
- [ ] **Step 5:** Commit `feat(api): a paired machine can ask what is waiting to print`.

---

### Task 8: Claim, print again, report

**Files:** Modify `jobs.service.ts`, `print-agent.controller.ts`; create `claims.spec.ts`.

**Interfaces — Produces:**

```ts
POST claims              { eventId } -> { receiptId: string; attempt: number; bytes: string } | { skipped: true }
POST claims/:id/result   { status: "queued" | "printed" | "failed" | "uncertain"; error?: string; retryable?: boolean } -> 204
POST print-again         { eventId } -> 204
PUT  printer             { name: string; transport: "windows" | "network"; address?: string; paperWidth: 58 | 80 } -> 204
POST test                -> { bytes: string }
```

- [ ] **Step 1: Write failing tests:**
  - First claim: attempt 1, label `none`. After `failed`: attempt 2, still `none`. After any `uncertain`: `duplicate`. After any `printed`, with a request: `reprint`; `printed` wins over `uncertain`.
  - Claiming again before reporting returns the **same** `receiptId` and bytes. Two at once: one receipt.
  - Claiming something not `waiting` gives 409. No printer set gives 409 with `Choose a printer first`.
  - A void not yet printed is folded into the KOT and gets a `skipped` receipt. Everything cancelled gives `{ skipped: true }` and marks both. A reprint after a printed void still shows the cancelled section.
  - Changing 80 to 58 between two attempts gives 58mm bytes on the second.
  - A result for another station's receipt is 404. A repeated identical result is 204. `queued` can become `printed`, `failed` or `uncertain`; a final status never changes.
  - `printed` fulfils the open request; `failed` leaves it open; five `print-again` calls lead to one extra ticket.
  - Hindi items reach the bytes as images.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.** Serialise claims per machine by locking its `print_stations` row `FOR UPDATE`. That replaces catching a unique violation, which would abort the request's transaction. The unique index remains as a backstop. Next attempt is the latest attempt plus one. Store the label on the receipt.
- [ ] **Step 4:** All of `src/print-agent` and `src/printing` pass; lint is clean.
- [ ] **Step 5:** Commit `feat(api): a machine claims a ticket once and says what came of it`.

---

### Task 9: The print core

**Files:** Create `packages/print-agent/{package.json,tsconfig.json}`, `src/{ports,journal,agent,index}.ts`, `src/{journal,agent}.spec.ts`.

**Interfaces — Produces:**

```ts
export type Submission =
  | { state: "done" } | { state: "queued"; ref: string }
  | { state: "refused"; error: string } | { state: "uncertain"; error: string };
export interface PrinterPort {
  submit(bytes: Uint8Array, title: string): Promise<Submission>;
  check(ref: string): Promise<"waiting" | "done" | "removed">;
  cancel(ref: string): Promise<boolean>;
}
export interface StoragePort { read(): Promise<string | null>; write(text: string): Promise<void> } // write is atomic and durable
export interface ApiPort { jobs(state: PrinterState): Promise<JobsResponse>; claim(eventId: string): Promise<ClaimResponse>; report(receiptId: string, r: ResultBody): Promise<void>; printAgain(eventId: string): Promise<void> }
export interface ClockPort { now(): number; sleep(ms: number, signal: AbortSignal): Promise<void> }
export interface RealtimePort { connect(c: NonNullable<JobsResponse["realtime"]>, onPing: () => void, onState: (up: boolean) => void): () => void }
export type AgentStatus = "working" | "offline" | "printer-problem" | "unpaired";
export function createAgent(ports: { printer; storage; api; clock; realtime }, on: { status(s: AgentStatus): void; ticket(t: TicketUpdate): void }): { start(): Promise<void>; stop(): Promise<void>; wake(): void; printAgain(eventId: string): Promise<void> };
```

`TicketUpdate` is `JobRow & { status: "printing" | "queued" | "printed" | "failed" | "uncertain" | "cancelled" }`. The package's `tsconfig` has `lib: ["ES2022"]` and `types: []` for `src/` outside `node/`, so using Node or DOM APIs in the core fails to compile.

- [ ] **Step 1: Write failing tests** with fakes and a fake clock, one per row of the spec's reliability table, plus:
  - The journal is written as `sending` before `submit` is called.
  - Stopping after each journal state and restarting: `claimed` prints; `sending` reports `uncertain` and does not print until offered again; `printed` only reports.
  - Reports failing with 500 ten times: `submit` ran once and the report finally lands.
  - Failed tickets retry at 10s, 30s, 60s, 60s, while another round prints in between.
  - `queued` at 20s reports once, sets `printer-problem`, and claims nothing more. `done` later reports `printed` and resumes.
  - A stuck job at 30 minutes, or on Print again: `cancel` true reports `uncertain`; `cancel` false reports nothing and submits nothing.
  - `removed` reports `failed` with `retryable: false`.
  - A ping while a ticket is printing causes another pass straight after.
  - 410 clears storage, gives `unpaired` and stops. Corrupt journal text is treated as empty and reported through `status`, not thrown.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** one sequential loop. Drop reported entries, keeping the last 50 for display.
- [ ] **Step 4:** Tests and lint pass, in under 10 seconds since no real time is waited.
- [ ] **Step 5:** Commit `feat(kitchen): a print core that never loses a ticket or repeats one silently`.

---

### Task 10: A KOT comes out, with no hardware

**Files:** Create `packages/print-agent/src/node/{network-printer,file-storage,http-api,index}.ts` and specs, `dev/{fake-printer,device}.ts`, `apps/api/src/print-agent/end-to-end.spec.ts`; modify the package's `exports` with `./node`.

**Interfaces — Produces:** `networkPrinter({ host, port, timeoutMs = 10_000 }): PrinterPort`; `fileStorage(path): StoragePort` (write to a temporary file, fsync, rename); `httpApi(baseUrl, token): ApiPort` with a 30s deadline; `startFakePrinter({ port, mode: "ok" | "refuse" | "stall" | "drop" }): Promise<{ port; tickets(): string[]; close() }>`, which decodes text, shows an image line as `[image WxH]` and splits at the cut command.

- [ ] **Step 1: Write failing tests:** connection refused is `refused`; a drop or timeout after bytes were sent is `uncertain`; all bytes flushed is `done`; storage survives a leftover temporary file. **End to end**, against real Postgres and a listening API: pair, set a network printer, accept a round, and the fake printer shows that round's dishes; cancel one, and a void follows; with the printer off, accept, turn it on, and exactly one unlabelled ticket appears.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement**, plus two commands: `pnpm --filter @menu/print-agent fake-printer` and `pnpm --filter @menu/print-agent device -- --api <url> --code <code> --printer 127.0.0.1:9100`.
- [ ] **Step 4:** Run every suite and lint across the workspace, in parallel. Expected: no failures beyond the baseline from Task 0.
- [ ] **Step 5: Try it by hand:** run the API, web app, fake printer and device locally; accept a round on the board. The ticket appears within 5 seconds (no realtime locally, so polling). Save the output for the user to look at.
- [ ] **Step 6:** Commit `feat(kitchen): an accepted round reaches a network printer with no browser open`.

---

## Done when

A round accepted on the web board prints on the fake printer; Hindi, cancellations, reprints and restarts behave as the spec says; and nothing has touched the shared database. Deploying these migrations to Supabase is a separate step that needs the owner's go-ahead.
