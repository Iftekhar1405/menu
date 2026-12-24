# Releasing the KOT printer app

The app is `apps/print-windows`. It installs for one Windows user, needs no
administrator, and updates itself. Its files are attached to releases of this
repository, and everybody reaches them through our own site:
`https://supermenu.irad.solutions/download/kot-printer/` sends each file on to
the latest release (`apps/web/next.config.mjs`).

Most changes to what prints need no release: the server draws every ticket.

## Once, before the first release

1. Two addresses are built into the app and have to work for good, or every
   installed copy is cut off: the API's, `https://api.menu.irad.solutions`, and
   the site's download address above.
2. Shops' PCs do not sign in, so the releases have to be public. If this
   repository is ever made private, first put the files somewhere else that is
   public and change where the site sends them.
3. Before the first customer: a code-signing certificate, given to the build as
   `CSC_LINK` and `CSC_KEY_PASSWORD`. Without it Windows warns at install, and
   the app takes updates only on the test channel, because an unsigned app
   cannot tell a forged update from a real one.

**Never change** `appId` or `productName` in `electron-builder.config.cjs`, or the
name in `build.mjs`.
Windows would treat it as another app, and shops would have two.

## Each release

1. Raise `version` in `apps/print-windows/package.json`.
2. Check it, on a Windows PC:

   ```bash
   pnpm --filter @menu/shared build && pnpm --filter @menu/print-agent build
   pnpm --filter @menu/print-windows electron:install
   pnpm --filter @menu/print-windows test
   ```

3. Build it:

   ```bash
   PRINT_APP_API_URL=https://api.menu.irad.solutions \
   pnpm --filter @menu/print-windows build:installer
   ```

   The build refuses an address that is not `https://`.
4. Try that installer on one of our own PCs first: a KOT, a cancellation and a
   reprint. Publishing reaches every shop.
5. On GitHub, draft a release tagged `print-app-v` and the version. Attach these
   from `apps/print-windows/release/`: the `.exe`, its `.blockmap`, and
   `latest.yml`. Tick **Set as the latest release** and publish. Shops take it
   within four hours.

The site follows whichever release is the latest. A release of anything else in
this repository must not be set as the latest, or downloads and updates stop.

Until there is a certificate, a PC takes updates only when `"channel": "test"`
is added by hand to `%APPDATA%\supermenu KOT Printer\config.json` and the app is
reopened.

## When a release is bad

Build the last good code under a **higher** version and release that. Deleting
the bad release does not bring back a PC that already has it.

Every API deploy has to keep working with every version at or above the
`minAppVersion` that the server sends. Raising it stops nothing: older apps go
on printing and say that they need an update.

## When an app updates

It checks when it starts and every four hours, and downloads in the
background. It installs once no ticket is waiting and nothing has printed for
ten minutes, then opens again by itself. Settings → Printing shows a version
that is downloaded and waiting.

## Trying an update on one PC

`PRINT_APP_UPDATE_URL=http://127.0.0.1:9300` makes the app look there. Run `build.mjs` without
`--release` and `PRINT_APP_VERSION` and `PRINT_APP_QUIET_MS` can be set too.

## Finding out what went wrong in a shop

- The app's own log: `%APPDATA%\supermenu KOT Printer\logs`. Ticket numbers and
  states, never what diners wrote.
- `spool.win.spec.ts` prints through Windows itself. It needs a printer named
  `KOT Test Printer`, with the "Generic / Text Only" driver, on a Standard
  TCP/IP port to `127.0.0.1`, port 9100, raw. It is skipped without one.
