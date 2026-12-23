# KOT print app

Date: 2026-12-23
Status: approved 2026-12-23
Supersedes the browser transport in `2026-10-04-kot-printing-design.md`
(WebUSB / Web Serial from the `/station` page). The ticket layouts, stations
and receipt claims from that design stay.

Points marked **[call]** were chosen by the author, not by the owner of the
product, and are open to correction.

## Intent

A round accepted on the web board must come out of the kitchen's thermal
printer without anyone keeping a browser tab open. The current browser path
cannot do this on an ordinary Windows PC: Windows' own printer driver holds
the device and Chrome is refused.

So a small app prints KOTs. It does nothing else. Ordering, the board, menu,
billing and settings stay on the web.

There are no customers yet, so nothing has to be migrated and nothing printed
today has to keep working.

## Goals

- An accepted round prints on the kitchen PC with no browser open.
- A ticket is never silently lost. If it did not print, the app and the web
  board both say so.
- A ticket that may be a second copy says so on the paper.
- Most changes ship by deploying the API, with no app update.
- App updates install by themselves.
- Windows first. Android and iOS can be added later without changing the
  server or the protocol.

## Non-goals for this version

- Customer token slips and printed bills. The bill PDF on the web stays.
- Android and iOS apps (see "Later").
- Routing dishes to different kitchens. Every paired machine prints every KOT
  of its business. **[call]**
- Printing without internet. The app needs the API to know what to print.
- Cash drawer and buzzer.

## Anti-goals

- An app that staff must operate during service.
- Two live printing systems. The browser path is removed, not kept beside it.
- A kitchen cooking a dish twice because of a network fault.

## Approaches considered

1. **QZ Tray on each PC, driven by our web page.** Least code. Needs a tab
   open all day, and prompt-free printing needs a trusted certificate.
2. **Our own app, no browser. Chosen by the owner**, because there are no
   customers yet and it removes the open-tab dependency. Cost: we build, sign,
   update and support it.
3. **Browser only, with a driver swap per PC.** Nothing to buy, but a manual
   driver change at every shop, which can break normal Windows printing.

## Shape

```
web board --accept--> API --writes--> order_events (with ticket contents)
                       |
                       +--ping after commit--> Realtime
                                                  |
Windows app --GET jobs / POST claim--> API --ESC/POS bytes--> app
     |
     +--> Windows spooler or network printer --> paper
     +--> POST result --> API --> board shows "KOT not printed" if not
```

The app is deliberately thin: it fetches bytes, prints them, and reports. The
server decides what prints and what it looks like.

### Pieces

| Piece | Responsibility |
|---|---|
| `packages/print-agent` | Plain TypeScript core: poll, claim, journal, retry, report. No Electron, Node or DOM imports. Takes ports for HTTP, storage, printer, clock and realtime |
| `apps/print-windows` | Electron shell: tray, small window, Windows printer port, updater |
| `apps/api/src/print-agent` | Device auth, pairing and the app's endpoints |
| `packages/shared/src/escpos` | Existing encoder, plus void, reprint, test and raster lines |

The core/shell split is what makes phones possible later.

**Electron [call]:** same language as the repo and a mature updater. The cost
is a download of roughly 100 MB. A native app would be smaller but adds a
second language.

## What prints, and when

The contents of a ticket are **frozen into the event when it happens**, never
re-read from `order_items`. This is required: cancelling deletes or shrinks
`order_items` rows, so a ticket built later would be wrong.

| Trigger | Event | Paper |
|---|---|---|
| A round leaves `placed` for `accepted`, `preparing` or `ready` | the existing `round.*` event, with `data.kot` | KOT |
| A diner cancels dishes from a round that has left `placed` | new `round.items_cancelled`, with `data.void` | Void slip listing the cancelled units |
| Staff cancel a round that has left `placed` | the existing `round.cancelled`, with `data.void` | Void slip listing the round's remaining lines |

Rules:

- A round fires a KOT exactly once, on its first move out of `placed`. This
  fixes rounds that skip `accepted` and never print today.
- `placed -> completed` and `placed -> cancelled` print nothing. The kitchen
  was never told about them.
- When a diner empties a round, both `round.items_cancelled` and
  `round.cancelled` occur. `round.cancelled` finds no lines left, carries no
  `data.void`, and prints nothing, so there is one slip and not two.
- `jobsForEvent` changes from taking a kind to taking `{ kind, data }`: it
  prints when `data.kot` or `data.void` is present. Events from before the
  migration carry neither and never print.
- `data.kot` and `data.void` hold: order daily number, table label, KOT
  number, round seq, running flag, order note, time, and lines of quantity,
  name and variant. **No prices**, as the kitchen sees none anywhere.
- Events with a ticket are written by the database: the round trigger and
  `cancel_table_order`.
- Accepting and cancelling must not overlap, or a KOT could go out for a dish
  cancelled at that instant with no void. `cancel_table_order` already takes an
  advisory lock on the table first; both staff status-change paths take the
  same lock before touching a round. Same order everywhere, so no deadlock.
- Diners cannot cancel while an order is `accepted` today. That is left alone,
  so diner voids arise only from `preparing` and `ready` rounds, where the
  owner's settings allow cancelling at all.
- The timeline drops unknown event kinds already, so the new kinds do not
  appear on a diner's screen. A test should hold that.

### Printing again, and cancellations

**Print again never creates a second ticket in the system.** It asks one
machine for another attempt at the *same* event, KOT or void. At most one such
request is open per machine and event, so pressing it five times prints once.
A request ignores the ticket's 30-minute limit, but is itself good for only 30
minutes, so a printer mended on Monday does not print what was wanted on
Saturday. After two copies that may have come out, no more print until someone
asks. A ticket from another day carries its date. The label depends on what
happened to earlier attempts on that machine:

| Earlier attempts | Label |
|---|---|
| None, or all definitely failed | None. It is the original |
| Any `uncertain`, or removed from a stuck queue | `MAY BE A DUPLICATE - CHECK` |
| Any `printed` | `REPRINT` |

On the board, Print again on a warning goes to the machines that did not print.
Print KOT again on an order goes to every machine. Once a KOT is dismissed, the
kitchen counts as knowing of it, and a later cancellation prints on its own.
On a KOT that printed fine, it goes to every machine. In the app it is always
that machine.

**Cancellations are applied when a KOT is claimed**, per machine:

- KOT already printed, or `uncertain`: the void prints as its own slip.
- KOT not printed yet: the void is not printed alone. It is folded in: the KOT
  lists what is still wanted, then a `CANCELLED` section with the rest. The
  claim marks those voids `skipped` in the same transaction.
- Everything cancelled before the KOT printed: neither prints, and both are
  marked `skipped`. The kitchen never knew.
- A reprint after a void gets the same `CANCELLED` section.

### Paper

- **KOT:** the approved layout from the samples document, unchanged.
- **Labels:** `*** REPRINT ***` or `*** MAY BE A DUPLICATE - CHECK ***` under
  the header.
- **Void:** `*** CANCELLED ***` in double height, then order number, table,
  KOT number and time, then lines such as `2 x Dum Biryani`. **[call]**
- **Test:** business name, machine name, paper width, a ruler line the full
  width of the paper, and one Hindi line, so a wrong width or missing Hindi is
  visible at once.

### Hindi and other scripts

Printers' text mode cannot show these. Any line containing a character the
printer lacks is drawn on the server as a black-and-white image and sent with
`GS v 0`; other lines stay as text, which prints faster. Widths: 384 dots at
58mm, 576 at 80mm.

`@resvg/resvg-js`, already an API dependency, does the drawing. Noto Sans and
Noto Sans Devanagari are bundled as files and loaded explicitly, since a
Vercel function has no system fonts; they must be added to `includeFiles` in
`vercel.json`. A test must check correct shaping of "बिना", because another
renderer tried in this repo got it wrong. This version bundles Devanagari
only **[call]**. A line in a script with no bundled font prints its quantity
and `[name not printable - see board]`, never a blank.

## Pairing and access

1. The owner opens Settings -> Printing, presses **Add a printer PC**, names
   it, and gets an 8-character code. It lasts 10 minutes and works once.
2. Someone types it into the app.
3. The API creates a `print_stations` row and returns a random 256-bit device
   token, once. Only its SHA-256 hash is stored.
4. The app keeps the token encrypted with Electron `safeStorage`.

A **new** machine prints only what fires after it was paired, so adding a
second PC mid-service does not repeat recent KOTs. To **replace** a broken PC,
the owner presses "Move to another PC" on that machine: the code re-pairs the
same `print_stations` row, the old token stops working, and unprinted tickets
carry over.

Only the owner can create codes or revoke a machine. Codes leave out
characters that look alike, are stored hashed, and failed attempts are
limited to 10 per IP address per 10 minutes, counted in Postgres because the
API keeps no memory between calls.

**Requests from the app** carry `Authorization: Bearer <device token>` to a
separate controller. It opts out of the staff JWT guard and uses its own
guard, which looks up the hash through a `SECURITY DEFINER` function and gets
the station, business and owner id. The work then runs in the owner's tenant
transaction, so existing row-level security still limits it to that owner.
Every query is also scoped to the station's own business, because an owner
may have several. **[call]** A device token reaches only the endpoints below,
so a stolen PC exposes KOTs but no prices, menu or billing.

A revoked token gets `410`. The app forgets it, stops, and shows the pairing
screen.

## Protocol

All under `/print-agent/v1`. The version is in the path so old apps keep
working when a new one ships.

| Call | Purpose |
|---|---|
| `POST /pair` | code, platform, app version -> device token, station |
| `GET /jobs` | waiting, missed and failed jobs, oldest first; realtime topic and connection details; minimum supported app version. Refreshes last-seen |
| `POST /claims` | event id -> receipt id and bytes (base64) for this printer's width |
| `POST /claims/:id/result` | `queued`, `printed`, `failed` or `uncertain`, with an error |
| `PUT /printer` | printer name, connection type, paper width |
| `POST /test` | bytes for a test ticket |
| `POST /print-again` | event id -> opens a request for this machine |

`GET /jobs` receives the app version and printer state as headers, so
Settings can show both.

### Speed

The API pings the business's realtime topic after **any** printable event.
Today the ping is sent inside the request's transaction, before commit, so a
listener can look too early and find nothing. `TenantContext` gains an
after-commit list, run once the transaction commits and before the response
returns.

The app polls every 30 seconds while the socket is connected and every 5
seconds when it is not. Target: paper within 3 seconds of the tap on a
healthy connection.

## Reliability

Exactly-once printing is impossible: a PC can lose power between sending a
ticket and recording that it did. The policy is **never lose a ticket, and
label any possible second copy**.

The app writes a journal to disk before each step:
`claimed -> sending -> printed | failed | uncertain -> reported`.

| Situation | Behaviour |
|---|---|
| Ticket prints, reporting fails | The journal says `printed`. Only the report is retried, never the ticket |
| Printer missing or refuses the job before accepting any of it | `failed`. Retried after 10s, 30s, then every 60s, until 30 minutes old |
| App or PC dies during `sending` | On restart, reported `uncertain`. The next attempt prints with the duplicate warning |
| Network printer drops midway | `uncertain`, as above |
| Windows accepts the job but it stays in the queue over 20s | Reported `queued`. Alert "Printer is not responding". Not sent again. **Later tickets are held on the server, not sent to Windows**, so no backlog bursts out on recovery; those passing 30 minutes become Missed |
| That stuck job passes 30 minutes, or someone presses Print again | The app deletes it from the Windows queue first. If it cannot, no second copy is sent |
| Windows job removed from the queue by a person | `failed`, listed for Print again, not retried automatically |
| Claim succeeds but the reply is lost | The same station asking again for an unreported claim gets the same receipt and bytes. Claims no longer expire by time, as only their own machine can hold them |
| PC off or offline | Jobs wait. Those under 30 minutes old print on return; older ones are listed as Missed and print only when someone asks |
| Token revoked | Stops at once |

Jobs print strictly one at a time, oldest first, so a void never prints
before its KOT. A KOT waiting to retry does not hold up other rounds.
A stuck Windows queue holds up everything on that machine, until another
printer is chosen: then only the stuck ticket stays behind, and is taken out of
the old queue to print on the new one, marked as a possible duplicate. A queue
whose printer is gone from Windows is given up after two seconds.

"Printed" means Windows finished sending the job, or a network printer took
all the bytes. Many cheap printers never report running out of paper, so this
is not proof that paper came out. The app and docs must not claim it is.

One instance of the app runs per PC. The server's unique claim stays as the
second guard. Choosing an attempt number must look at the **latest** attempt
rather than attempt 1, which is a bug today.

## Database changes

- `print_stations`: `token_hash` (unique), `platform`, `app_version`,
  `printer_state`, `printer_error`.
- `print_pairing_codes`: business, station name, code hash, expiry, used-at.
- `print_pairing_attempts`: IP hash and time, for the limit.
- `PrintTransport` gains `windows` and `network`. `usb` and `serial` stay
  unused, because removing enum values is not worth the migration.
- `PrintReceiptStatus` gains `queued`, `uncertain` and `skipped`.
- `print_requests`: machine, event, who asked, when, and when fulfilled, with
  at most one open per machine and event. Written through a `SECURITY DEFINER`
  function, keeping the rule that the kitchen role has no INSERT policy.
- The round trigger and `cancel_table_order` write the ticket contents.
- New functions for pairing, device lookup and print requests, following the existing
  `REVOKE ... FROM PUBLIC` / `GRANT ... TO menu_app` pattern.

New tables get row-level security and join the drift-guard tests. Existing
tables and receipts are kept. `station_outputs` holds one `kitchen` row per
machine.

## The Windows app

A tray icon and one small window.

- **Not paired:** a code field.
- **Setup:** a list of installed Windows printers, or "network printer" with
  an address and port (9100 by default); 58 or 80mm; Test print.
- **Running:** connected or not, printer state, the last 50 KOTs with status
  and Print again, and the Missed list.
- Tray icon: green for working, amber for offline, red for a printer problem.
  A Windows notification and a sound when a ticket fails or the printer stops
  responding.
- Starts when the user logs in to Windows and reopens after a crash. Closing
  the window keeps it running; Quit is in the tray menu and asks first.
- Asks Windows not to sleep while paired. The display may turn off.
- English and Hindi. **[call]**
- Windows 10 and 11, 64-bit. **[call]**

It runs as a normal app and not a Windows service **[call]**: per-user
printers are visible and installing needs no administrator. The consequence
is that someone must be logged in to Windows, which setup must say.

Raw bytes go to Windows through the print spooler (`winspool`, datatype
`RAW`), called from Electron with a prebuilt native binding. Which binding is
left to the builder. It should be proven first, as the only untested
technical risk.

## The web

- **Settings -> Printing:** add a printer PC and get a code; download link;
  for each machine: online or last seen, printer and its state, app version
  with "update pending", rename, revoke.
- **Board:** a round whose KOT has not printed 60 seconds after firing shows
  **KOT not printed**, the machine's name, and Print again. This appears only
  for machines paired when the round fired.
- **Printing problems strip** at the top of the board: every unprinted KOT
  *and void* from the last 16 hours, including those of cancelled or closed
  orders that no longer have a card, each with Print again and Dismiss. A lost
  void means a cancelled dish is still being cooked, so it must be seen.
- Owner and kitchen can both use Print again.
- **Removed:** the `/station` page, `apps/web/lib/station`, and the staff-JWT
  endpoints for claiming and attaching printers. The token and bill encoders
  stay in `packages/shared`, unused, for when those return.
- **Marketing copy** (`messages/en.ts`, `messages/hi.ts`, `seo.ts`, landing
  scenes) currently promises token slips, printed bills, and printing from
  Chrome. It must describe the Windows app and KOTs only. The tour video and
  its transcript show the old browser setup; re-recording is a separate task
  for the owner.

## Updates

- `electron-builder` with a per-user NSIS installer, and `electron-updater`.
  A per-user install updates without an administrator prompt.
- The app checks at startup and every 4 hours, downloads in the background,
  and installs only when no job is waiting and none has printed for 10
  minutes. It then restarts itself.
- Installers go on GitHub Releases in a separate public repository that holds
  no source code, with `test` and `stable` channels. **[call]** It is free and
  has room for a 100 MB file. Creating that repository is the owner's step. A release goes to `test` first and
  is promoted to `stable` by hand.
- Bad release: publish the previous code under a higher version number.
- `GET /jobs` carries a minimum version. Below it, the app still prints if it
  can and shows "Update needed". It is never cut off mid-service.
- Any release of the API must keep working with every app version at or above
  the minimum.
- **Signing:** development builds are unsigned. A code-signing certificate is
  required before the first customer, both to avoid the Windows warning and
  so the updater can check who published an update. Choosing and buying it is
  the owner's task. Until then the updater runs only on our own test PCs.

## Later: Android and iOS

Not built now. This is what the design already does for them.

- The protocol has nothing Windows-specific, and the server sends finished
  bytes, so a phone app only pairs, receives and sends to a printer.
- `packages/print-agent` is reused; each phone gets its own shell and printer
  port.
- `platform` is recorded from the first release.
- **Android** can use network, Bluetooth and USB printers, and can keep
  running with a permanent notification.
- **iOS is more limited.** Classic Bluetooth works only with Apple-certified
  printers, so network and Bluetooth LE printers are the realistic options.
  iOS suspends background apps, so it would have to stay open on screen, on a
  dedicated iPad for example.
- Both update through their app stores, not the Windows updater, which is
  another reason to keep decisions on the server.

## Testing

Built test-first.

- **Shared:** exact-byte tests for KOT, both labels, cancelled section, void and test
  tickets at both widths; raster lines; `jobsForEvent`.
- **API, against real Postgres:** every transition out of `placed` fires
  exactly one KOT; partial, full and staff cancellation each give the right
  void and never two; a KOT claimed after a cancellation still shows the
  original lines plus the cancelled section; an accept and a cancel at the same
  moment always agree; repeated Print again gives one ticket; pairing expiry, single use and limits; a device cannot reach
  another business, including another of the same owner's; a revoked device is
  refused; a repeated claim returns the same receipt; the ping follows commit.
- **Agent core, with fakes and a fake clock:** every row of the reliability
  table, including being killed at each journal step.
- **Fake printer:** a small program listening on port 9100 that decodes
  ESC/POS to text and an image, and can refuse, stall or drop midway. Used
  through the "network printer" option for end-to-end runs with no hardware.
- **Windows spooler:** a manual check with a "Generic / Text Only" printer
  writing to a file, which exercises the real raw path.
- **Real hardware:** before any customer relies on it, one trial with a real
  thermal printer: cut, width, Hindi, paper out, cable pulled, PC restarted
  mid-ticket.

## Order of work

1. Prove raw printing from Electron through the Windows spooler.
2. Ticket contents in events, the void slips, and the after-commit ping.
3. Pairing, device access and the protocol.
4. Agent core and the fake printer.
5. The Windows app.
6. Settings, the board warning, and removing the browser path and old copy.
7. Installer and updates.
8. Real-printer trial.

Step 1 is done and passed, on Windows 11 with Electron 45.8.2 and `koffi` 3.5.1
calling `winspool.drv`, through a "Generic / Text Only" printer to a local
TCP port:

- 40,278 bytes, including all 256 values, arrived identical.
- With the printer off, the job's status went from `0` to `0x2010`. **Windows
  set no error flag**, so "stuck" must be judged by time in the queue.
- `SetJob` with `JOB_CONTROL_DELETE` removed the stuck job.
- A job that has left the queue simply stops being found. A deleted one first
  shows "deleting" (`0x4`) for about 600 ms; a finished one never did. Read
  every 100 ms from submission, the two can be told apart. One that went while
  nobody was looking is `uncertain`.
- `safeStorage` encryption was available.

## Left to the builder

The native binding, window layout and wording, journal file format, file and
function names, and how the fake printer displays its output.
