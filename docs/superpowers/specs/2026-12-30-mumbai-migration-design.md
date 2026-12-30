# Moving the stack to Mumbai — design

**Date:** 2026-12-30
**Status:** rehearsed successfully against the real target; awaiting the cutover window

## Rehearsal result (2026-12-31)

Target project `rybmtgqqmyckpauoyeca`, `ap-south-1`, PostgreSQL 17.12 against
production's 17.6. Restore took **35 seconds**. Verified against manifests
captured from production at dump time:

- Row counts **identical** — 34 tables, 3,033 rows.
- Sequences **identical**, including `order_events_id_seq` at 879.
- Structure **identical** — 34 tables, 55 policies, 30 RLS tables, 39
  functions, 9 triggers, 103 indexes, 14 enums.
- `prisma migrate status` → *Database schema is up to date*, 42 migrations.
- `menu_app`: `rolsuper=f`, `rolbypassrls=f`.
- Table grants `postgres` 238 / `menu_app` 122, matching production, with no
  `anon`, `authenticated` or `service_role` anywhere.
- As `menu_app`, visibility matches production table for table: 18 users, 3
  otp challenges, 42 migration rows, and 0 rows from every tenant-scoped
  table without tenant context.

Latency from India, five sequential round trips: **Sydney 3,305ms → Mumbai
726ms.**

The only difference found was `refresh_tokens` at 1,337 against production's
live 1,342 — five tokens issued after the dump was taken. That is the drift
this design freezes writes to eliminate, visible in miniature.

### Two traps the rehearsal caught

Both would have passed row counts and structure checks.

**Supabase's default privileges.** A fresh project grants `anon`,
`authenticated` and `service_role` `arwdDxtm` on every table created in
`public` by `postgres`. Those defaults fire *after* the dump's own grants, so
a naive restore yields 34 tables fully readable and writable by the anon key —
which ships in the browser bundle. Production has no such defaults. They are
stripped before the restore by `restore-to-mumbai.sh`.

**"Enable RLS on new tables automatically".** Ticking this at project creation
installs an `ensure_rls` event trigger that fires on every `CREATE TABLE`. It
enabled RLS on all 34 restored tables, including the four production
deliberately leaves without it — `users`, `refresh_tokens`, `otp_challenges`,
`_prisma_migrations` — none of which have a policy. RLS with no policy shows
zero rows to a non-superuser, and `users` is read during login before any
tenant context exists, so **nobody could have signed in**. It also conflicts
with this repo's standing convention that each new table's policy and grants
are written into its own migration. The project was recreated with all three
Data access boxes unticked.

## What this is for

Every request a diner or an owner makes costs roughly 400ms before the
application does any work at all. Measured against production, on
`POST /api/auth/refresh` — a route that returns 401 without touching the
database:

```
total=1.007s  ttfb=0.993s   <- cold start
total=0.409s  ttfb=0.408s
total=0.397s  ttfb=0.397s
```

The cause is geography, not code. Both Vercel projects pin
`"regions": ["syd1"]`, and the Supabase project sits in `ap-southeast-2`.
The function and the database are correctly colocated — in Sydney, on the
other side of the planet from every restaurant using this and every diner
scanning a card. The `x-vercel-id` header says it plainly: `bom1::syd1`.
Mumbai edge, Sydney function.

Success: a diner in India gets a first byte in roughly 50ms instead of 400,
and nothing else about the system changes — same schema, same data, same
row counts, same bill numbers.

## The constraint that shapes everything

**A Supabase project's region is fixed at creation and cannot be changed.**
Relocating means creating a second project and migrating into it. That single
fact is why this is a data migration rather than a settings change, and it is
what every decision below is working around.

## Why not Neon

This work started as "migrate the production database from Supabase to Neon".
That was investigated and rejected, but the investigation produced most of the
facts this design rests on, so it is worth recording why.

Neon has no Indian region. The closest is Singapore (`ap-southeast-1`), which
is about 120ms from India against Mumbai's 10ms. Worse, moving only the
database to Neon while the functions stayed in `syd1` would have made
production *slower*: the `TenantInterceptor` wraps every authenticated request
in a transaction, so `BEGIN` → `set_config` → query → `COMMIT` is four or more
round trips, and splitting the function from its database multiplies the
separation by four on every call.

Two Neon-specific hazards also disappear by staying on Supabase:

- Neon runs **PostgreSQL 18.7** against production's **17.6**. A major version
  jump riding along with a data migration doubles what a failure could mean.
- `neondb_owner` carries `rolbypassrls = t`, and roles created through the Neon
  console inherit `neon_superuser` and its `BYPASSRLS`. Creating `menu_app`
  the obvious way there would have turned all 55 tenant policies off while
  every test continued to pass. Supabase's role model is the one these
  migrations were written against.

A rehearsal got as far as a clean dump and a created role on Neon before the
direction changed. The Neon project has been returned to an empty state — no
`menu_app` role, no objects in `public`. It can be deleted.

## What is actually being moved

Recon against production, all of it read-only:

| | |
| --- | --- |
| Postgres | 17.6, Supabase ref `khhvgkoqgryggfebfhms`, `ap-southeast-2` |
| Whole database | 16 MB |
| `public` schema | **3.5 MB, 34 tables** |
| Largest table | `refresh_tokens`, 1,333 rows |
| Orders / bills | 45 / 26 |
| RLS | 55 policies across 28 tables, every one `TO PUBLIC` |
| Grants in `public` | `postgres`, `menu_app`, `PUBLIC` — no `anon`/`authenticated` |
| Extensions used by `public` | **none** (`gen_random_uuid()` is built in) |
| Sequences | 5 |
| `_prisma_migrations` | 42 rows, current through `20261228010000_print_bills` |
| Storage | **zero buckets, zero objects** |

Three of those lines do most of the work:

**3.5 MB.** The dump and the restore each take seconds. Every "minimise
downtime" technique is solving a problem this database does not have.

**Zero storage objects.** Images are on Cloudinary. A new Supabase project
therefore has nothing to copy — the single strongest argument against creating
one simply does not apply here.

**No extension dependencies, no role-scoped policies.** The dump restores into
a stock Supabase project without translation.

A trial `pg_dump --schema=public --no-owner --no-publications` produced 809 KB
containing zero references to `auth`, `storage`, `extensions`, `graphql`,
`realtime` or `vault`, and exactly one role name: `menu_app`. The Supabase
`supabase_realtime` publication and the six Supabase event triggers are
excluded by the schema filter and the flags.

## Goals

- Functions and Postgres both in Mumbai, and colocated with each other.
- Every row, sequence value, policy, function, trigger and migration-history
  row arrives intact.
- Rollback is reverting environment variables, with the old project untouched
  and still holding the data.
- Downtime inside the one hour preferred (2–3 available).

## Non-goals

- Any schema change, or any change to application behaviour.
- Images. Cloudinary is unaffected and is not touched.
- Enabling Realtime or Web Push. Both are currently off and stay off.
- A Postgres version change. The new project is created on 17 to match.

## Anti-goals

Things that would make this a failure even if the site loads afterwards:

- **The API connected as a role that bypasses RLS.** Tenant isolation would be
  silently off, with every test still green. This is the one failure mode in
  this system that cannot be repaired after the fact.
- **Functions in one region, database in another.** The stated purpose is
  undone, and the result is slower than doing nothing.
- **Sequences restarting from 1.** Duplicate bill and order numbers in a
  system whose bills are legal receipts.
- **`_prisma_migrations` not carried over,** so the next deploy re-runs 42
  migrations against populated tables.

## Approaches considered

**1. Logical replication into the new project.** Rejected. It exists to avoid
a long freeze on a large database. At 3.5 MB the freeze is seconds, so all it
adds is a subscription to tear down and sequences that do not replicate and
must be bumped by hand — which is precisely the anti-goal above.

**2. Supabase's backup-restore / project migration flow.** Rejected, narrowly.
It carries the whole cluster including `auth` and `storage`, neither of which
is used, and it is opaque about what it did. The hand-rolled dump has already
been produced and inspected, and its contents are known line by line.

**3. `pg_dump` of `public` into a new `ap-south-1` project, both Vercel
projects repinned to `bom1`.** Chosen. Small, inspectable, already rehearsed
once end to end against a different target, and reversible by reverting
environment variables.

## The design

### Shape

One new Supabase project in `ap-south-1`. The `public` schema dumped from the
old project and restored into it. Three connection strings replaced on the API's
Vercel project. `"regions": ["syd1"]` changed to `"bom1"` in `vercel.json` and
`apps/web/vercel.json`, committed, and both projects redeployed. The old
Supabase project is left running and untouched until the new one has been
live long enough to trust.

### Rehearse into the real target first

The new project is created, restored into, and verified **once before the
cutover**, from a dump taken without freezing anything. Production keeps
running throughout; the restored copy is simply a few hours stale. That
rehearsal is then thrown away — `DROP SCHEMA public CASCADE` on the new
project only, which is safe there because it holds nothing else — and the
whole thing is repeated for real against a fresh dump.

This costs an extra half hour of unattended time and removes almost
everything that could surprise us inside the window. Every command in the
real run will have been run once already, against this exact target.

The dump used at cutover is always a fresh one taken after writes are frozen.
The 809 KB file from the Neon investigation is evidence, not an artefact to
deploy.

### Freezing writes

Before the dump, on the **old** project:

```sql
ALTER ROLE menu_app NOLOGIN;
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'menu_app';
```

This is deliberately louder than a maintenance page. The API fails to connect
and returns errors, rather than appearing to accept an order that is about to
be left behind in a database nobody will read again. It is reversed with
`ALTER ROLE menu_app LOGIN`, which is also the first step of a rollback.

### The role on the new project

`menu_app` is created by `CREATE ROLE` in SQL before the restore, so the
dump's `GRANT … TO menu_app` statements land instead of erroring. It gets a
freshly generated password, not the `menu_app` literal baked into the
`hardening` migration.

Because the new project's objects are owned by `postgres` exactly as the old
one's are, the dump's two
`ALTER DEFAULT PRIVILEGES FOR ROLE "postgres"` lines apply verbatim — no
rewriting, unlike the Neon attempt. Those two lines are what makes a *future*
migration's new table reachable by the app at all, so they matter beyond this
migration.

The dump's `CREATE SCHEMA "public"` line is removed and the restore goes into
the project's existing `public`. Dropping and recreating `public` on a
Supabase project risks the platform's own objects that reference it, and buys
nothing — the dump's schema grants are applied either way.

### The three connection strings, and the order of the switch

The new project's hostnames carry its own ref, so all three change together:

- `DATABASE_URL` and `APP_DATABASE_URL` — transaction pooler, port 6543,
  `?pgbouncer=true&connection_limit=5`, username suffixed with the new ref.
  `APP_DATABASE_URL` is `menu_app`, the other is `postgres`.
- `DIRECT_URL` — port 5432. The **session pooler** host, not
  `db.<ref>.supabase.co`: the direct host is IPv6-only and unreachable from
  Vercel. Passwords containing `@ : / ? # &` are percent-encoded.

Order matters, because a deploy picks up both halves at once:

1. Set the three variables on the API's Vercel project. No deploy yet.
2. Commit the `syd1` → `bom1` change in `vercel.json` and
   `apps/web/vercel.json`, and push.
3. That push deploys both projects once, with the new region and the new
   database together.

Doing the region change first would put Mumbai functions in front of a Sydney
database — four round trips across the Indian Ocean per request, which is
worse than today.

Three local files also point at the old production database and are updated
in the same pass, or the next person to run a script writes into a database
nobody reads: `.env.prod`, and the `# PROD` block in `.env` and
`apps/api/.env`. None are tracked by git. `docs/deploy-vercel.md` still
documents `syd1` and `ap-southeast-2` as current, and is corrected in the
same commit as `vercel.json`.

### Verification, before any traffic is pointed at it

This is where the hour actually goes. Against the new database, as the owner:

- Per-table row counts equal the source, table by table, all 34.
- All 5 sequence `last_value`s equal the source.
- 55 policies across 28 tables, and `relrowsecurity` set on the same tables.
- `_prisma_migrations` has 42 rows and `prisma migrate deploy` reports nothing
  pending. This doubles as proof the schema arrived whole.

Then as `menu_app`, which is the check that matters:

- `rolsuper = f` and `rolbypassrls = f`.
- `scripts/check-isolation.sh` against the redeployed API, which is this
  repo's declared merge gate for anything touching data access.

  Note what this costs: the script signs up two real tenants to attack each
  other with, so it leaves test businesses and users in the production
  database. That is the price of proving RLS from the outside, over real
  HTTP, as a real second tenant — which is the only way the proof is worth
  anything. The rows it creates are identified and deleted afterwards, and
  the deletion is itself verified.

Then one real order placed from a table card through to a printed bill, which
is the only check that exercises `place_table_round`, the deferred constraint
triggers and the bill window together.

### Rollback

At any point before the old project is deleted: put the three old connection
strings back on Vercel, revert the region commit, redeploy, and
`ALTER ROLE menu_app LOGIN` on the old project. The old database still holds
every row because nothing in this plan writes to it except the two role
statements.

The point of no return is the first order written to the new database. After
that, rolling back loses it. That is the moment to be sure about, and it is
why the verification above happens before the DNS-visible redeploy rather
than after.

## Needs an answer before this can run

- **Which Supabase plan the new project is on.** A Free-tier project pauses
  after a week of inactivity, and an unpaused-on-demand database is a closed
  restaurant. If production is on Free today this is already true and the
  move does not worsen it, but a new project is a chance to get it right.
- **When.** A window at a genuinely dead hour for Indian restaurants — early
  morning IST. The work inside it is minutes; the scheduling is the
  expensive part.
- **Who drives it,** and whether the production role changes and the restore
  are run from this session or by hand.

## Open, and left to whoever runs this

- **The Vercel environment variables have not been inspected** — the CLI on
  this machine is not authenticated. The design assumes the API project sets
  `DATABASE_URL`, `DIRECT_URL` and `APP_DATABASE_URL` and that `SUPABASE_URL`
  is empty, which is what `.env.prod` and an empty storage bucket both imply.
  If `SUPABASE_URL`, `SUPABASE_ANON_KEY` or `SUPABASE_SERVICE_ROLE_KEY` turn
  out to be set in Vercel, Realtime is live in production, and those three
  values change with the project ref as well. Confirm before cutover.
- Whether the old Supabase project is deleted or merely paused afterwards, and
  when. It is the rollback, so not immediately.
- Vercel's Hobby plan permits one region per project; both files already list
  exactly one, so this is only a constraint if someone later wants a second.
