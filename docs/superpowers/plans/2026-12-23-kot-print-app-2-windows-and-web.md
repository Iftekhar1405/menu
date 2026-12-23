# KOT Print App, Part 2: Windows App and Web — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A shop owner installs one Windows app, types a code, picks a printer, and from then on accepted KOTs print; the board says so when one does not.

**Architecture:** `apps/print-windows` is a thin Electron shell around `packages/print-agent`. All decisions live in a plain-TypeScript controller that tests can drive without Electron; Windows printing runs in its own process so a hung driver cannot freeze the app. The web gains pairing and machine status in Settings and a problems strip on the board, and the browser printing path is deleted.

**Tech Stack:** Electron 45.8.2, koffi 3.5.1, esbuild 0.28.2, electron-builder 26.18.0, electron-updater 6.8.11, Playwright 1.66.1 (`_electron`), Next.js 15, NestJS 10, Prisma 5.

**Spec:** `docs/superpowers/specs/2026-12-23-kot-print-app-design.md`. Part 1 (done): `docs/superpowers/plans/2026-12-23-kot-print-app-1-server-and-core.md`.

## Global Constraints

- Node >= 22, pnpm 10.33.2. Never `npm` or `yarn`. Branch `feat/kot-print-app`. Never push.
- Commits: one conventional subject line, scope `db`, `api`, `web`, `shared` or `kitchen`. **No trailers of any kind.** Stage named paths only.
- **Never run a migration or test against the shared Supabase.** Every database command goes through the workspace's `local.sh`, which refuses anything but Docker Postgres on 5433. `prisma migrate deploy` only.
- After editing `packages/shared` or `packages/print-agent`, build it before testing what imports it.
- No prices in any ticket, device response or problem row.
- The kitchen role gets no INSERT or DELETE policy. Such writes go through `SECURITY DEFINER` functions with `SET search_path = public`, `REVOKE ... FROM PUBLIC`, and from `anon`/`authenticated` where those roles exist, and `GRANT ... TO menu_app`.
- Windows 10 and 11, 64-bit, per-user, no administrator. English and Hindi.
- The app and docs never claim that "printed" proves paper came out.
- Electron: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, CSP `default-src 'self'`, no remote content, new windows and navigation denied. The token never reaches the renderer or a log.
- Do **not** add `electron` to `onlyBuiltDependencies`: every install of the workspace, the web host's included, would then download 100 MB. The app's own scripts run `node node_modules/electron/install.js`.
- Board warning after 60 seconds; problems look back 16 hours; recent list 50 tickets; update check at startup and every 4 hours; install only with nothing waiting and nothing printed for 10 minutes.

## Review Focus

1. **The PC restarts with a ticket in the Windows queue, and Windows has reused the job number.** The app does not watch or delete somebody else's print job. (Task 6)
2. **The chosen printer is renamed, removed or unplugged from Windows.** The app says which printer is missing and prints by itself once it is back. (Tasks 6, 7)
3. **The printer is changed while a ticket is stuck on the old one.** It comes out once: the old job is watched on the old printer. (Task 7)
4. **A shop has two PCs and one is off.** The board names the one that did not print, and Print again does not make the other print a second copy. (Task 2)
5. **The app is opened twice, or by a second Windows user.** One copy runs per user, the second start shows the first's window, and a machine is never paired twice from one PC by accident. (Task 8)

## Measured facts this plan rests on

Windows 11, "KOT Test Printer", status read every 10ms:

- Finished jobs, small, large and slow: `0x0 → 0x2010 → gone`. No "printed" flag, ever.
- Deleted jobs: `0x0 → 0x2010 → 0x2014 → gone`. The `0x4` (deleting) flag stayed visible for about 600ms.
- So: read every 100ms from the moment of submission. Seen `0x4` and then gone = removed. Gone without it, while watched throughout = done. Gone when nobody was watching = unknown.
- `electron-updater` with `allowPrerelease` and a plain version such as `0.2.0` takes the newest GitHub release, pre-release or not. Without it, only GitHub's "latest". So `test` = pre-release ticked, and promoting to `stable` is unticking it: the same file, no rebuild.

## File Structure

| Path | Responsibility |
|---|---|
| `packages/print-agent/src/{ports,agent}.ts` | `unknown` queue answer; the five deferred fixes |
| `packages/print-agent/src/realtime.ts` | `RealtimePort` over `@supabase/realtime-js` |
| `packages/shared/src/print-problems.ts` | Types and schemas for the board |
| `apps/api/src/print-agent/tickets.ts` | `load` moved out of `JobsService`, for one or many machines |
| `apps/api/src/print-agent/problems.{service,controller}.ts` | The board's half |
| `apps/web/lib/printing/{api,machine-label,last-seen}.ts` | Calls and wording |
| `apps/web/components/printing/{pair-dialog,problems-strip}.tsx` | Settings dialog, board strip |
| `apps/print-windows/src/spool/{winspool,watcher,worker,port}.ts` | Raw printing, in its own process |
| `apps/print-windows/src/app/{controller,store,view}.ts` | Everything the app decides; no Electron import |
| `apps/print-windows/src/main/{main,tray,updates,preload}.ts` | Electron only |
| `apps/print-windows/src/ui/{index.html,ui.ts,ui.css,text.ts}` | The window. Plain DOM, no framework |

---

### Task 1: The print core's loose ends

**Files:** Modify `packages/print-agent/src/{ports,agent,journal}.ts`, `src/node/network-printer.ts`; create `src/realtime.ts`; test `src/agent.spec.ts`, `src/realtime.spec.ts`. Modify the spec's "Order of work" note on vanished jobs to match the measured facts.

**Interfaces — Produces:**
- `PrinterPort.check(ref): Promise<"waiting" | "done" | "removed" | "unknown">`
- `ClockPort` gains `monotonic(): number`, used for every wait and retry; `now()` only for what is written down.
- `AgentEvents.notice(kind: "journal-damaged"): void`
- `supabaseRealtime(): RealtimePort`, exported from `@menu/print-agent`

- [ ] **Step 1: Write failing tests** in `agent.spec.ts`:
  - `"a queued ticket nobody was watching is uncertain, never printed"`: `check` answers `unknown` → reported `uncertain`, and the next copy's claim is made.
  - `"a clock set back an hour does not delay a retry"`: fail once, `now()` minus 3,600,000, advance 10s → second attempt made.
  - `"a claim left over from a long outage is given back, not printed"`: journal holds `claimed`, 31 minutes pass by the server's clock → `report("failed")`, `submit` not called.
  - `"says why the server will not hand a ticket over"`: claim answers 409 "Choose a printer first" → status `printer-problem` with that text; clears after the next success.
  - `"a damaged record is announced through notice, and working does not erase it"`.
  - `"a callback that throws does not strand a ticket"`: `on.ticket` throws every time → the ticket still ends `printed` and is reported.
- [ ] **Step 2: Run** `pnpm --filter @menu/print-agent exec vitest run src/agent.spec.ts` — Expected: these six FAIL, the rest pass.
- [ ] **Step 3: Implement.** For the old claim: a `claimed` entry with a `receiptId`, or one re-offered in `unreported`, whose `row.at` is over 30 minutes before the response's server time is reported `failed`, so the server's own age rule decides. Add `now: string` (ISO, database clock) to `JobsResponse` in `packages/shared/src/print-agent.ts` and set it in `JobsService.list`. Guard every callback in one `tell()` helper that catches and `console.error`s.
- [ ] **Step 4: Write `realtime.spec.ts`** against a local WebSocket server: reports up only after the join reply, calls `onPing` on broadcast `ping`, reports down on close, and disconnecting stops reconnecting. FAIL, then implement with the options in `apps/web/lib/notifications/realtime.ts`.
- [ ] **Step 5: Run** the package's tests and lint, and the API's `src/print-agent` — Expected: PASS.
- [ ] **Step 6: Commit** `fix(kitchen): a print app that was offline for hours does not print stale tickets`

### Task 2: What did not print, for the board

**Files:** Create the shared, `tickets.ts` and `problems.*` files above, and migration `20261224000000_print_problems`; modify `jobs.service.ts`, `schema.prisma`, `kitchen-policies.spec.ts`; test `problems.spec.ts`, `schema.spec.ts`.

**Interfaces — Produces** (`@menu/shared`):

```ts
export interface PrintProblem {
  eventId: string; type: "kot" | "void"; at: string;
  orderId: string; roundId: string | null;
  tableLabel: string; token: number; kotNumber: number;
  machines: { id: string; name: string; error: string | null; asked: boolean }[];
}
export interface PrintProblemsResponse { machines: number; problems: PrintProblem[] }
export const printRequestSchema = z.union([
  z.object({ eventId }).strict(), z.object({ roundId: z.string().uuid() }).strict(),
]);
```

- `GET /businesses/:bid/print-problems` → `PrintProblemsResponse`
- `POST /businesses/:bid/print-requests` (`printRequestSchema`) → `{ machines: number }`
- `POST /businesses/:bid/print-problems/:eventId/dismiss` → 204
- All three: owner and kitchen.

**Database:** `print_dismissals (business_id, event_id PRIMARY KEY, dismissed_by, at)` with owner and kitchen SELECT policies; `dismiss_print_problem(p_business_id uuid, p_event_id bigint) RETURNS TABLE (event_id bigint)`; `print_stations.pending_version text`, filled from header `x-update-version`. Keep both additive, so the API now running is unaffected.

- [ ] **Step 1: Write failing tests** in `problems.spec.ts`, each through HTTP with the Part 1 test helpers:
  - A KOT is absent at 59 seconds and present at 61, naming its machine.
  - Two machines, one printed: only the other is named, and a print request reaches only that one.
  - A KOT that printed everywhere, asked for by `roundId`: every machine gets a request.
  - A failed void on a **cancelled and closed** order is listed.
  - A void held for its KOT is not listed separately; the KOT is.
  - Nothing older than 16 hours, nothing fired before the machine was paired, nothing for a revoked machine.
  - Dismiss hides it for owner and kitchen alike; asking for it again brings it back until it prints.
  - No machine paired: `{ machines: 0, problems: [] }`; a print request then answers 409 "No printer PC is set up".
  - Kitchen may call all three; another business's owner gets 404; so does an event of the same owner's other business.
  - The response contains no price: `JSON.stringify` has no `price`, `total` or `amount`.
- [ ] **Step 2: Run** `local.sh pnpm --filter @menu/api exec vitest run src/print-agent/problems.spec.ts` — Expected: FAIL, 404 on the routes.
- [ ] **Step 3: Implement.** Move `JobsService.load` to `tickets.ts` as `loadTickets(db, businessId, stations: { id; createdAt }[], which): Promise<Map<stationId, Job[]>>`, with receipts and requests fetched once for all machines. A problem is an offer of `waiting`, `missed`, `failed` or `busy` on an event 60 seconds old. Return early with no paired machine: the board calls this constantly. "Paired" means `platform IS NOT NULL AND revoked_at IS NULL`.
- [ ] **Step 4: Run** all of `src/print-agent` and `src/prisma` — Expected: PASS, with the policy count in `kitchen-policies.spec.ts` raised by exactly the new SELECT policies.
- [ ] **Step 5: Commit** `feat(api): the board can see which kitchen tickets did not print`

### Task 3: Settings → Printing

**Files:** Rewrite `apps/web/app/(app)/settings/printing/page.tsx`; create `lib/printing/*`, `components/printing/pair-dialog.tsx`; move `lib/station/last-seen.*` to `lib/printing/`; modify `stations.service.ts` `list`.

**Interfaces:** Consumes `POST /businesses/:bid/printer-codes`, `GET|PATCH|DELETE /businesses/:bid/stations`. Produces `machineLabel(m, now): { tone: "ok" | "warn" | "bad"; text: string }`.

- [ ] **Step 1: Write failing tests** for `machineLabel`, first match wins:

| Machine | tone, text |
|---|---|
| no output yet | warn, `Finish setting up on the PC` |
| last seen over 2 minutes ago | bad, `Offline · last seen 5 min ago` |
| `printerState = not-responding` | bad, `Printer not responding` plus `printerError` when present |
| `pendingVersion` set | ok, `Online · update pending` |
| otherwise | ok, `Online` |

- [ ] **Step 2: Run, see FAIL, implement, see PASS.** `list` returns only paired, unrevoked machines, with `platform`, `appVersion`, `printerState`, `printerError`, `pendingVersion`, `outputs`; add an API test for that.
- [ ] **Step 3: Build the page.**
  - **Add a printer PC** asks for a name (up to 40 characters), then shows the code large, as `ABCD-2345`, counting down. The dialog polls the list every 3 seconds and changes to "Kitchen PC is connected" by itself.
  - Per machine: label, printer and paper width, app version, Rename, **Move to another PC** (confirm: "The old PC stops printing as soon as the new one is connected."), Remove (confirm).
  - Three steps above the list: download, install, type the code; and "Someone must be signed in to Windows on that PC for tickets to print."
  - Download button from `NEXT_PUBLIC_PRINT_APP_URL`; when that is unset, "The Windows app is not available to download yet."
- [ ] **Step 4: Check in a browser** at 390px and 1280px, pairing a real `pnpm device` run while the dialog is open. `pnpm --filter @menu/web test` and `lint` PASS.
- [ ] **Step 5: Commit** `feat(web): an owner can add, move and remove a printer PC`

### Task 4: The board says when a KOT did not print

**Files:** Create `components/printing/problems-strip.tsx`; modify `apps/web/app/(app)/orders/page.tsx`; test `lib/printing/problems.spec.ts`; e2e `apps/web/e2e/printing.spec.ts`.

**Interfaces:** Consumes Task 2. Produces `problemForRound(problems, roundId): PrintProblem | null` and `problemText(p): string`.

- [ ] **Step 1: Write failing tests:** `problemText` gives `KOT 12 · Table T4 · not printed on Kitchen PC`; a void gives `Cancellation for KOT 12 · Table T4 · not printed on Kitchen PC`; two machines join with "and"; `asked` gives `sent again, waiting for Kitchen PC`.
- [ ] **Step 2: Implement**, then place it:
  - Strip above the columns, at every width, each row with Print again and Dismiss. Dismissing a void asks first: "Has the kitchen been told to stop cooking it?"
  - On the round's card: **KOT not printed**, the machine, Print again.
  - On a round that printed fine, once `machines > 0`: a quiet "Print KOT again", confirmed, since it goes to every machine.
  - Loaded in the board's existing 5-second poll, and allowed to fail without disturbing the orders.
- [ ] **Step 3: Write the e2e** (against `local.sh`): pair by API, place and accept, set the event 61 seconds back, see the strip as owner and as kitchen, press Print again twice → one open request, print it with the device tool, strip gone. Cancel a whole order with a failed void: the strip still shows it.
- [ ] **Step 4: Run** web tests, lint and that e2e — Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): the board shows a kitchen ticket that did not print`

### Task 5: Remove browser printing, and say what is true

**Files:** Delete `apps/web/app/(app)/station/`, `apps/web/lib/station/`, `apps/api/src/printing/receipts.service.ts` with `claim.spec.ts`, `pending.spec.ts`, `two-stations.spec.ts`. Modify `printing.controller.ts`, `stations.service.ts`, `stations.spec.ts`, `app.module.ts`, shared `printing.ts`/`schemas.ts`, `nav.ts`, `robots.ts`, `messages/{en,hi}.ts`, `landing/{seo.ts,scenes.tsx,product-pieces.tsx}`, `opengraph-image.alt.txt`, `scripts/make-og.mjs`.

- [ ] **Step 1: Write failing tests:** `nav.spec.ts` — no role sees `/station`; `stations.spec.ts` — the old create, outputs, pending and receipts routes answer 404 while list, rename and revoke still work; a new `apps/web/messages/messages.spec.ts` — neither language's print section or FAQ matches `/chrome|edge|token slip|टोकन स्लिप|क्रोम/i`.
- [ ] **Step 2: Delete and prune.** Keep the token and bill encoders and every table, enum value and old receipt. `attach_station_output` stays: the device API uses it. Remove `jobsForEvent`, `claimSchema`, `receiptResultSchema`, `stationOutputSchema` once `git grep` finds no user.
- [ ] **Step 3: Copy**, English, with Hindi of the same meaning in the file's existing voice:
  - Title: `Want paper in the kitchen? Plug in a printer.`
  - Body: `You don't need one. But if your kitchen likes paper, install our small Windows app on a PC near the kitchen, connect a 58 or 80 mm thermal printer, and every order you accept prints as a kitchen ticket.`
  - The three jobs become: `Kitchen ticket — Dishes and notes only, for the cooks`; `Cancelled items — So nobody cooks what was called off`; `Print again — One click, marked as a reprint`.
  - Printer FAQ: `No. Everything runs on the live board, on any phone, tablet or computer. If your kitchen prefers paper, our Windows app prints kitchen tickets on a 58 or 80 mm thermal printer. Bills are PDFs you can print or share.`
  - Out-of-paper FAQ and "A failed print" detail must not promise that running out of paper is detected: `The order still goes through and stays on the board. If the printer stops responding, the board shows what didn't print, and you can print any ticket again with one click.`
  - `seo.ts`: `Requires a modern browser. Kitchen ticket printing requires a Windows PC.` and `Kitchen ticket printing on thermal printers`.
  - Replace the token slip and bill in the landing scene with a cancellation slip and a reprint. Leave the tour video and transcript: they must match each other, and re-recording is the owner's.
- [ ] **Step 4: Run** all suites and lints, `next build` with nothing on port 3000, and look at the landing page in both languages at 390px and 1280px.
- [ ] **Step 5: Commit** as two: `refactor(web): printing from a browser tab is gone` and `docs(web): the site describes the windows app and kitchen tickets only`

### Task 6: Printing through Windows

**Files:** Create `apps/print-windows/{package.json,tsconfig.json,build.mjs}` and `src/spool/*`; tests beside them.

**Interfaces — Produces:**

```ts
// port.ts, in the main process
export function windowsPrinter(name: string, spool: Spool): PrinterPort;
export interface Spool {
  printers(): Promise<{ name: string; isDefault: boolean }[]>;
  submit(printer: string, bytes: Uint8Array, title: string): Promise<Submission>;
  check(ref: string): Promise<"waiting" | "done" | "removed" | "unknown">;
  cancel(ref: string): Promise<boolean>;
  close(): void;
}
export function startSpool(fork: () => ChildLike): Spool;
```

- `ref` is JSON `{ printer, id, title, submitted }`. `title` ends in a random 6-character tag. A job is ours only if id, title and submitted time all match; otherwise `check` answers `unknown` and `cancel` answers `true`, having deleted nothing.
- `watcher.ts`: `createWatcher(readStatus, clock)` — pure, the rules under "Measured facts".
- `worker.ts` runs in an Electron `utilityProcess` and makes every print-system call. No answer in 15 seconds: it is killed and restarted, `submit` answers `uncertain` and `check` answers `unknown`.
- `submit`: `OpenPrinter` or `StartDocPrinter` failing → `refused`; any later failure or short write → `AbortPrinter`, then `uncertain`. Windows error 1801 → `The printer "NAME" is not installed on this PC`.

- [ ] **Step 1: Write failing tests** for the watcher (finished, deleted, deleted between two looks after a gap over 500ms → unknown, restarted → unknown), and for the port with a fake child (hangs, dies mid-submit, answers late).
- [ ] **Step 2: See FAIL, implement, see PASS.**
- [ ] **Step 3: Write `spool.win.spec.ts`**, skipped unless "KOT Test Printer" exists: 40,278 bytes of every value arrive identical on port 9100; printer off → waiting, then `cancel` → true and nothing arrives when it returns; deleted by hand → `removed`; unknown printer name → `refused` with that text; a ref with the right id and wrong title → `unknown`, and the job survives a `cancel`.
- [ ] **Step 4: Run it on this PC** — Expected: PASS, not skipped, under a minute.
- [ ] **Step 5: Commit** `feat(kitchen): tickets go through any printer windows knows`

### Task 7: The app's decisions, without Electron

**Files:** Create `src/app/{controller,store,view}.ts`, `controller.spec.ts`.

**Interfaces — Produces:**

```ts
export interface AppView {
  screen: "pair" | "setup" | "running";
  stationName: string | null;
  status: AgentStatus; detail: string | null; journalDamaged: boolean;
  printer: PrinterInput | null;
  recent: TicketUpdate[]; missed: JobRow[]; failed: JobRow[];
  updateNeeded: boolean; version: string;
}
export interface Controller {
  start(): Promise<void>; stop(): Promise<void>; view(): AppView;
  pair(code: string): Promise<void>;
  printers(): Promise<{ name: string; isDefault: boolean }[]>;
  setPrinter(p: PrinterInput): Promise<void>;
  test(): Promise<Submission["state"]>;
  printAgain(eventId: string): Promise<void>;
  dismissNotice(): void; resumed(): void; idleSince(): number | null;
}
export function createController(d: ControllerDeps, onView: (v: AppView) => void, onAlert: (a: Alert) => void): Controller;
export type Alert = { kind: "ticket-failed"; ticket: TicketUpdate } | { kind: "printer-stopped"; detail: string };
```

- `store.ts`: `config.json` (station name, printer, language) and `token.bin` through injected `encrypt`/`decrypt`; `journal.json` through `fileStorage`. All under `app.getPath("userData")`.
- `idleSince()`: when the last ticket ended, or null while any is waiting, queued or being sent. The updater's only question.

- [ ] **Step 1: Write failing tests** with the real print core, fake HTTP and fake spool:
  - Unpaired → pair → setup → `setPrinter` → running, and a waiting KOT prints.
  - A wrong code shows the server's own sentence and stays on `pair`.
  - Restart comes back running, with recent tickets, and asks for no code.
  - Server answers 410: token and journal gone, screen `pair`.
  - Printer changed while a ticket is stuck on the old one: the old job is still the one watched and cancelled; submitted once in all.
  - `setPrinter` is saved here only after the server accepted it, so the paper width can never disagree.
  - Test print goes to the printer just chosen, never at the same time as a ticket.
  - A token that cannot be decrypted (copied from another PC) → `pair`, not a crash.
  - One alert when the printer stops, not one per check; another only after it has recovered.
  - `minAppVersion` above ours: `updateNeeded`, and tickets still print.
- [ ] **Step 2: See FAIL, implement, see PASS.** Queue refs always go to the spool whatever printer is chosen now, since only Windows printers make them.
- [ ] **Step 3: Commit** `feat(kitchen): the print app remembers its shop and its printer`

### Task 8: The window and the tray

**Files:** Create `src/main/{main,tray,preload}.ts`, `src/ui/*`, `assets/tray-{ok,offline,problem}.ico`; e2e `apps/print-windows/e2e/app.spec.ts`; `text.spec.ts`.

**Interfaces:** the preload exposes `window.app` with exactly the Controller's methods from `pair` to `dismissNotice`, plus `onView(cb)` and `setLanguage("en" | "hi")`. Every argument is validated again in the main process with the shared schemas.

- [ ] **Step 1: Write failing tests:** `text.spec.ts` — both languages have the same keys and no empty value. e2e with Playwright's `_electron`, a temporary user-data folder, the local API and the fake printer on 9123:
  - Type the code as `abcd-2345`, choose Network printer `127.0.0.1` port `9123`, Test print, accept an order → KOT in the fake printer and in the window's list.
  - Stop the fake printer, accept → the ticket shows as not printed with Print again; start it, press → it prints once.
  - Close the window → still running, tickets still print. Second launch → no second process, window shown.
  - Switch to Hindi → all three screens change, and stay changed after a restart.
- [ ] **Step 2: Build it.** Window 460×640, resizable, resembling the web app's look.
  - Single instance per Windows user. Close hides; Quit in the tray asks "KOTs will not print on this PC until the app is opened again."
  - Tray green, amber, red with the same words as the window, so colour is never the only signal.
  - Alerts: a Windows notification and `shell.beep()`. Clicking opens the window.
  - `powerSaveBlocker` `prevent-app-suspension` while paired; `powerMonitor` `resume` → `controller.resumed()`.
  - Starts with Windows, hidden (`setLoginItemSettings`, installed builds only). Reopens after a crash through `RegisterApplicationRestart`, called from the main process (the one koffi call made there).
  - Setup says that someone must be signed in to Windows, and that a printer out of paper may not be noticed.
  - Logs to `userData/logs`, 5 files of 1 MB: event ids and states, never the token or customer notes.
- [ ] **Step 3: Run** the tests and look at each screen in both languages at 100% and 150% scaling.
- [ ] **Step 4: Prove by hand:** crash the main process after a minute of running → it returns; restart it mid-ticket → a copy marked `MAY BE A DUPLICATE`; the same run once through "KOT Test Printer".
- [ ] **Step 5: Commit** `feat(kitchen): a windows app prints kitchen tickets from the tray`

### Task 9: Installer and updates

**Files:** Create `electron-builder.yml`, `src/main/updates.ts`, `src/app/update-policy.ts` with spec, `docs/print-app-release.md`.

- [ ] **Step 1: Write failing tests** for `mayInstall({ idleSince, now, downloaded }): boolean`: false when nothing is downloaded, while a ticket is in hand, at 9m59s idle; true at 10m, and on a PC that has printed nothing since it started 10 minutes ago.
- [ ] **Step 2: Implement.** `autoDownload: true`, `autoInstallOnAppQuit: true`, `quitAndInstall(true, true)` once `mayInstall`. The waiting version goes out in `x-update-version`. `allowPrerelease` from `config.json` `channel: "test"`, set by hand on our own PCs. In an unsigned build the updater runs only on channel `test`.
- [ ] **Step 3: Configure.** `appId: solutions.irad.kotprinter` and `productName: supermenu KOT Printer`: **fixed for ever once a shop has it**. NSIS x64, `oneClick: true`, `perMachine: false`, artifact name `supermenu-kot-printer-setup.exe` with no version, so one download link always works. esbuild bundles everything except koffi, whose win32-x64 binary alone is shipped. The API address is baked in from `PRINT_APP_API_URL`, and the build fails without an `https://` one.
- [ ] **Step 4: Prove on this PC** with a local update server instead of GitHub: install 0.1.0 without an administrator prompt, pair, print; publish 0.1.1; it waits while a ticket is stuck, then installs by itself, comes back paired and prints. Uninstall removes the app and its start-up entry. **Ask before installing on the owner's PC.**
- [ ] **Step 5: Write `docs/print-app-release.md`:** build, publish as pre-release, check on a test PC, untick pre-release; a bad release is answered with a higher version of the old code; signing; where the logs are.
- [ ] **Step 6: Commit** `feat(kitchen): the print app installs without an administrator and updates itself`

### Task 10: The whole thing, once

- [ ] **Step 1:** With the installed app, "KOT Test Printer" and the board in a browser, by clicking only: pair, accept in English and Hindi, cancel one dish, stop the printer and see the board's strip, restart the app, print again, move to "another PC", remove the machine. Keep the printed output to show the owner.
- [ ] **Step 2:** Every suite, lint and build; migrations on an empty database and on one with Part 1's data.
- [ ] **Step 3:** Write `docs/print-app-real-printer-trial.md`, a one-page checklist: cut, both widths, Hindi, paper out, cable pulled, power off mid-ticket, PC restarted mid-ticket, a network printer.
- [ ] **Step 4:** Commit `docs(kitchen): what to try on a real thermal printer`, then the final whole-branch review.

## Not in this plan: the owner's

- The API's permanent address and a public GitHub repository for installers (needed by Task 9's real release, not to build it).
- A code-signing certificate before the first customer.
- The go-ahead before the four migrations run on Supabase, then one check that `anon` and `authenticated` cannot call the pairing functions, and one Hindi test ticket from the deployed API.
- Re-recording the tour video. The real-printer trial.
