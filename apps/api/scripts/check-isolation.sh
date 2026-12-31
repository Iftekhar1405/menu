#!/usr/bin/env bash
#
# Cross-tenant adversarial check, run against a live API.
#
# This is the one bug class in a multi-tenant menu platform that is genuinely
# unrecoverable: if one restaurant can read or write another's menu, there is
# no fixing it after the fact. So it gets proof rather than confidence.
#
# Two isolation layers are meant to stop this — a repository layer where
# businessId can only come from an ownership check, and Postgres RLS keyed to
# a per-transaction app.current_user_id. This exercises both from the outside,
# over real HTTP, as a real second tenant.
#
# Usage: bash scripts/check-isolation.sh [api-url]
# Exits non-zero if any attack path returns 2xx.

set -uo pipefail
API="${1:-http://localhost:4000}"
FAILURES=0

# $RANDOM rather than shuf: shuf is GNU coreutils and absent on macOS, where
# this check gets run by hand most often. Two draws, since $RANDOM tops out at
# 32767 and a subscriber number needs eight digits.
rand_phone() { echo "+9198$(( (RANDOM * 32768 + RANDOM) % 90000000 + 10000000 ))"; }
rand_email() { echo "iso$(date +%s)$RANDOM@example.test"; }

json_field() { python3 -c "import sys,json;print(json.load(sys.stdin)$1)"; }

signup() { # name, identifier, pin
  curl -s -X POST "$API/auth/signup" -H 'Content-Type: application/json' \
    -d "{\"identifier\":\"$2\",\"pin\":\"$3\",\"fullName\":\"$1\",\"businessName\":\"$1 Place\",\"businessType\":\"cafe\",\"country\":\"IN\"}"
}

echo "Creating two tenants…"
A_TOKEN=$(signup "Tenant A" "$(rand_email)" "482913" | json_field '["accessToken"]')
B_TOKEN=$(signup "Tenant B" "$(rand_phone)" "771122" | json_field '["accessToken"]')

A_BID=$(curl -s "$API/businesses/mine" -H "Authorization: Bearer $A_TOKEN" | json_field '[0]["id"]')
B_BID=$(curl -s "$API/businesses/mine" -H "Authorization: Bearer $B_TOKEN" | json_field '[0]["id"]')

if [ -z "$A_BID" ] || [ -z "$B_BID" ]; then
  echo "FAILED: could not create both tenants" >&2
  exit 1
fi
echo "  A = $A_BID"
echo "  B = $B_BID"
echo

probe () { # description, [expected-status,] curl args...
  local desc="$1"; shift
  # An exact code is opt-in: most call sites below just want "refused
  # somehow" and pass straight to curl args. A caller that cares which
  # refusal it gets (403 vs 404 is the difference between "no" and
  # "doesn't even know this exists") puts a bare three-digit code first.
  local want=""
  case "${1:-}" in
    [0-9][0-9][0-9]) want="$1"; shift ;;
  esac
  local status
  status=$(curl -s -o /dev/null -w '%{http_code}' "$@")
  if [ -n "$want" ]; then
    if [ "$status" = "$want" ]; then
      printf '  ok    %-46s -> %s\n' "$desc" "$status"
    else
      printf '  LEAK  %-46s -> %s (expected %s)\n' "$desc" "$status" "$want"
      FAILURES=$((FAILURES + 1))
    fi
  elif [ "${status:0:1}" = "2" ]; then
    printf '  LEAK  %-46s -> %s\n' "$desc" "$status"
    FAILURES=$((FAILURES + 1))
  else
    printf '  ok    %-46s -> %s\n' "$desc" "$status"
  fi
}

echo "Tenant B against tenant A — every line must be refused:"
probe "read A's menu" "$API/businesses/$A_BID/menu" -H "Authorization: Bearer $B_TOKEN"
probe "read A's dashboard summary" "$API/businesses/$A_BID/summary" -H "Authorization: Bearer $B_TOKEN"
probe "rename A's business" -X PATCH "$API/businesses/$A_BID" -H "Authorization: Bearer $B_TOKEN" \
  -H 'Content-Type: application/json' -d '{"name":"PWNED"}'
probe "add a category to A" -X POST "$API/businesses/$A_BID/categories" -H "Authorization: Bearer $B_TOKEN" \
  -H 'Content-Type: application/json' -d '{"name":"Injected","isVisible":true}'
probe "add an item to A" -X POST "$API/businesses/$A_BID/items" -H "Authorization: Bearer $B_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"name":"X","categoryId":"00000000-0000-0000-0000-000000000000","price":1,"isAvailable":true,"allergens":[],"variants":[],"photos":[]}'
probe "download A's QR card" "$API/businesses/$A_BID/qr?format=png" -H "Authorization: Bearer $B_TOKEN"
probe "get an upload URL inside A" -X POST "$API/media/upload-url" -H "Authorization: Bearer $B_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"businessId\":\"$A_BID\",\"itemId\":\"00000000-0000-0000-0000-000000000000\"}"
probe "get a logo upload URL for A" -X POST "$API/businesses/$A_BID/logo/upload-url" -H "Authorization: Bearer $B_TOKEN"
echo

echo "Unauthenticated:"
probe "read A's menu with no token" "$API/businesses/$A_BID/menu"
echo

echo "Sanity — A must still reach A:"
OWN=$(curl -s -o /dev/null -w '%{http_code}' "$API/businesses/$A_BID/menu" -H "Authorization: Bearer $A_TOKEN")
if [ "$OWN" = "200" ]; then
  echo "  ok    owner reads own menu                          -> 200"
else
  echo "  BROKEN owner cannot read own menu                   -> $OWN"
  FAILURES=$((FAILURES + 1))
fi

echo
echo "Table sessions — the second principal:"

# Give tenant A two tables and take a session on each.
T1=$(curl -s -X POST "$API/businesses/$A_BID/tables" -H "Authorization: Bearer $A_TOKEN"   -H 'Content-Type: application/json' -d '{"label":"iso-1"}' | json_field '["token"]')
T2=$(curl -s -X POST "$API/businesses/$A_BID/tables" -H "Authorization: Bearer $A_TOKEN"   -H 'Content-Type: application/json' -d '{"label":"iso-2"}' | json_field '["token"]')

S1=$(curl -s -X POST "$API/public/tables/resolve" -H 'Content-Type: application/json'   -d "{\"token\":\"$T1\"}" | json_field '["sessionToken"]')

# A table session must not work anywhere in the owner surface.
probe "table session reads the owner's menu"  "$API/businesses/$A_BID/menu" -H "Authorization: Bearer $S1"
probe "table session lists the order board"   "$API/businesses/$A_BID/orders" -H "Authorization: Bearer $S1"
probe "table session lists tables"            "$API/businesses/$A_BID/tables" -H "Authorization: Bearer $S1"
probe "table session downloads the QR"        "$API/businesses/$A_BID/qr?format=png" -H "Authorization: Bearer $S1"

# An owner token must not work on the diner surface either. The two are
# different token types signed with different keys, so neither verifies as
# the other rather than relying on a scope check.
probe "owner token on the diner order route"  "$API/public/table/order" -H "Authorization: Bearer $A_TOKEN"
probe "owner token on the diner menu route"   "$API/public/table/menu" -H "Authorization: Bearer $A_TOKEN"

# A forged or truncated session must be refused outright.
probe "tampered table session"                "$API/public/table/order" -H "Authorization: Bearer ${S1%?}x"
probe "no session at all"                     "$API/public/table/order"

# A session for table 1 must only ever see table 1. There is no parameter to
# point it elsewhere, which is the point — confirm the only order it can read
# is its own.
curl -s -o /dev/null -X POST "$API/public/table/order" -H "Authorization: Bearer $S1"   -H 'Content-Type: application/json' -d '{"items":[]}' || true

S2=$(curl -s -X POST "$API/public/tables/resolve" -H 'Content-Type: application/json'   -d "{\"token\":\"$T2\"}" | json_field '["sessionToken"]')
SEEN=$(curl -s "$API/public/table/order" -H "Authorization: Bearer $S2")
if [ "$SEEN" = "null" ] || [ -z "$SEEN" ]; then
  echo "  ok    table 2 sees only its own (empty) order"
else
  echo "  LEAK  table 2 sees an order it did not place: $SEEN"
  FAILURES=$((FAILURES + 1))
fi

echo
echo "Bills and ratings:"

probe "table session reads the owner's bill list"  "$API/businesses/$A_BID/bills" -H "Authorization: Bearer $S1"
probe "table session reads tax config"             "$API/businesses/$A_BID/tax" -H "Authorization: Bearer $S1"
probe "table session reads the ratings"            "$API/businesses/$A_BID/ratings" -H "Authorization: Bearer $S1"
probe "table session changes tax config" -X PATCH  "$API/businesses/$A_BID/tax" -H "Authorization: Bearer $S1"   -H 'Content-Type: application/json' -d '{"taxEnabled":true,"defaultTaxRate":0}'
probe "owner token on the diner bill route"        "$API/public/table/bill" -H "Authorization: Bearer $A_TOKEN"
probe "owner token on the diner rating route"      "$API/public/table/rating" -H "Authorization: Bearer $A_TOKEN"
probe "no session on the diner bill route"         "$API/public/table/bill"

# Tenant B must not reach tenant A's billing surface either.
probe "tenant B reads A's bills"                   "$API/businesses/$A_BID/bills" -H "Authorization: Bearer $B_TOKEN"
probe "tenant B reads A's ratings"                 "$API/businesses/$A_BID/ratings" -H "Authorization: Bearer $B_TOKEN"
probe "tenant B rewrites A's tax config" -X PATCH  "$API/businesses/$A_BID/tax" -H "Authorization: Bearer $B_TOKEN"   -H 'Content-Type: application/json' -d '{"taxEnabled":false}'

# A table with no billed order must see nothing rather than someone else's.
SEEN_BILL=$(curl -s "$API/public/table/bill" -H "Authorization: Bearer $S2")
if [ "$SEEN_BILL" = "null" ] || [ -z "$SEEN_BILL" ]; then
  echo "  ok    table 2 sees no bill it did not incur"
else
  echo "  LEAK  table 2 sees a bill: $SEEN_BILL"
  FAILURES=$((FAILURES + 1))
fi

echo
echo "Kitchen staff — a third principal, scoped to its own tenant and to cooking:"

login() { # identifier, pin
  curl -s -X POST "$API/auth/login" -H 'Content-Type: application/json' \
    -d "{\"identifier\":\"$1\",\"pin\":\"$2\",\"country\":\"IN\"}" | json_field '["accessToken"]'
}

echo "Creating a kitchen user inside tenant A…"
K_PHONE=$(rand_phone)
K_PIN=$(curl -s -X POST "$API/businesses/$A_BID/staff" \
  -H "Authorization: Bearer $A_TOKEN" -H 'Content-Type: application/json' \
  -d "{\"fullName\":\"Kitchen A\",\"identifier\":\"$K_PHONE\",\"country\":\"IN\"}" \
  | json_field '["pin"]')

K_TOKEN=$(login "$K_PHONE" "$K_PIN")

# The account owes a PIN change, so it can do nothing until it picks one.
# Worth proving before the session is used for anything else.
probe "kitchen owing a PIN change cannot read the board" 403 \
  -H "Authorization: Bearer $K_TOKEN" "$API/businesses/$A_BID/orders"

# Change it, then sign in again — changing a PIN revokes every session, this
# one included, so the pre-change token must not go on working either.
curl -s -o /dev/null -X POST "$API/auth/pin/change" \
  -H "Authorization: Bearer $K_TOKEN" -H 'Content-Type: application/json' \
  -d "{\"currentPin\":\"$K_PIN\",\"newPin\":\"778899\"}"
probe "pre-change kitchen token is revoked by the PIN change" \
  -H "Authorization: Bearer $K_TOKEN" "$API/businesses/$A_BID/orders"
K_TOKEN=$(login "$K_PHONE" "778899")

# Real ids from tenant A, so the probes below fail on permission rather than
# on a 404 for something that was never there.
A_CAT=$(curl -s -X POST "$API/businesses/$A_BID/categories" \
  -H "Authorization: Bearer $A_TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"Mains"}' | json_field '["id"]')
A_ITEM=$(curl -s -X POST "$API/businesses/$A_BID/items" \
  -H "Authorization: Bearer $A_TOKEN" -H 'Content-Type: application/json' \
  -d "{\"categoryId\":\"$A_CAT\",\"name\":\"Dosa\",\"price\":120,\"isAvailable\":true,\"allergens\":[],\"variants\":[],\"photos\":[]}" | json_field '["id"]')

# A real placed order, so $A_ORDER names something that actually exists
# rather than resolving empty and letting the status probes below pass for
# the wrong reason (a 404 from a malformed URL rather than from RLS).
A_KTABLE=$(curl -s -X POST "$API/businesses/$A_BID/tables" \
  -H "Authorization: Bearer $A_TOKEN" -H 'Content-Type: application/json' \
  -d '{"label":"iso-kitchen"}' | json_field '["token"]')
A_KSESSION=$(curl -s -X POST "$API/public/tables/resolve" -H 'Content-Type: application/json' \
  -d "{\"token\":\"$A_KTABLE\"}" | json_field '["sessionToken"]')
curl -s -o /dev/null -X POST "$API/public/table/order" -H "Authorization: Bearer $A_KSESSION" \
  -H 'Content-Type: application/json' -d "{\"items\":[{\"itemId\":\"$A_ITEM\",\"quantity\":1}]}"
A_ORDER=$(curl -s "$API/businesses/$A_BID/orders?scope=open" \
  -H "Authorization: Bearer $A_TOKEN" | json_field '[0]["id"]')

echo "Kitchen against the rest of its own tenant and tenant B — every line must be refused:"
probe "kitchen cannot read tenant B's orders"     404 -H "Authorization: Bearer $K_TOKEN" "$API/businesses/$B_BID/orders"
probe "kitchen cannot read its own venue's bills" 404 -H "Authorization: Bearer $K_TOKEN" "$API/businesses/$A_BID/bills?from=2020-01-01&to=2020-12-31"
probe "kitchen cannot read tax settings"          404 -H "Authorization: Bearer $K_TOKEN" "$API/businesses/$A_BID/tax"
probe "kitchen cannot list staff"                 404 -H "Authorization: Bearer $K_TOKEN" "$API/businesses/$A_BID/staff"
probe "kitchen cannot create staff"               404 -H "Authorization: Bearer $K_TOKEN" -X POST "$API/businesses/$A_BID/staff" \
  -H 'Content-Type: application/json' -d '{"fullName":"X","identifier":"+919000000000","country":"IN"}'
probe "kitchen cannot edit a dish"                404 -H "Authorization: Bearer $K_TOKEN" -X PUT "$API/businesses/$A_BID/items/$A_ITEM" \
  -H 'Content-Type: application/json' -d "{\"categoryId\":\"$A_CAT\",\"name\":\"Hacked\",\"price\":1,\"isAvailable\":true,\"allergens\":[],\"variants\":[],\"photos\":[]}"
probe "kitchen cannot complete an order"          403 -H "Authorization: Bearer $K_TOKEN" -X PATCH "$API/businesses/$A_BID/orders/$A_ORDER/status" \
  -H 'Content-Type: application/json' -d '{"status":"completed"}'
probe "kitchen cannot cancel an order"            403 -H "Authorization: Bearer $K_TOKEN" -X PATCH "$API/businesses/$A_BID/orders/$A_ORDER/status" \
  -H 'Content-Type: application/json' -d '{"status":"cancelled"}'

A_LINE=$(curl -s "$API/businesses/$A_BID/orders?scope=open" -H "Authorization: Bearer $A_TOKEN" | json_field '[0]["rounds"][0]["items"][0]["id"]')
A_ROUND=$(curl -s "$API/businesses/$A_BID/orders?scope=open" -H "Authorization: Bearer $A_TOKEN" | json_field '[0]["rounds"][0]["id"]')
A_TID=$(curl -s "$API/businesses/$A_BID/tables" -H "Authorization: Bearer $A_TOKEN" | json_field '[0]["id"]')
A_PARCEL=$(curl -s -X POST "$API/businesses/$A_BID/parcels" -H "Authorization: Bearer $A_TOKEN" -H 'Content-Type: application/json' -d "{\"items\":[{\"itemId\":\"$A_ITEM\",\"quantity\":1}]}" | json_field '["id"]')
echo "Working an order that is not yours to work — every line must be refused:"
till_probes () { # who, token, business id
  local H=(-H "Authorization: Bearer $2" -H 'Content-Type: application/json') O="$API/businesses/$3/orders/$A_ORDER"
  probe "$1 changes a price"        "${H[@]}" -X PATCH "$O/items/$A_LINE" -d '{"unitPrice":1}'
  probe "$1 changes a quantity"     "${H[@]}" -X PATCH "$O/items/$A_LINE" -d '{"quantity":0.5}'
  probe "$1 removes a dish"         "${H[@]}" -X POST "$O/items/$A_LINE/remove" -d '{"printKot":false}'
  probe "$1 writes an order note"   "${H[@]}" -X PATCH "$O/note" -d '{"note":"x"}'
  probe "$1 closes a table"         "${H[@]}" -X POST "$O/close" -d '{"mode":"cash"}'
  probe "$1 reads what is owed"     "${H[@]}" "$O/bill/preview"
  probe "$1 prints a KOT"           "${H[@]}" -X POST "$O/rounds/$A_ROUND/kot"
  probe "$1 orders for a table"     "${H[@]}" -X POST "$API/businesses/$3/tables/$A_TID/orders" -d "{\"items\":[{\"itemId\":\"$A_ITEM\",\"quantity\":1}],\"printKot\":true}"
  local P="$API/businesses/$3/parcels" I="{\"items\":[{\"itemId\":\"$A_ITEM\",\"quantity\":1}]}"
  probe "$1 places a parcel"       "${H[@]}" -X POST "$P" -d "$I"
  probe "$1 adds to a parcel"      "${H[@]}" -X POST "$P/$A_PARCEL/rounds" -d "$I"
  probe "$1 renames a customer"    "${H[@]}" -X PATCH "$P/$A_PARCEL/customer" -d '{"customerName":"x"}'
  probe "$1 takes a payment"       "${H[@]}" -X POST "$P/$A_PARCEL/payment" -d '{"mode":"cash"}'
  probe "$1 undoes a payment"      "${H[@]}" -X POST "$P/$A_PARCEL/payment/undo"
}
till_probes "tenant B, A's business," "$B_TOKEN" "$A_BID"
till_probes "tenant B, own business," "$B_TOKEN" "$B_BID"
till_probes "kitchen"                 "$K_TOKEN" "$A_BID"
till_probes "table session"           "$S1"      "$A_BID"

# One positive assertion, so this section cannot pass merely because the
# kitchen's token is invalid — it has to be a real, working, narrow account.
echo "Checking the kitchen CAN do its own job…"
KITCHEN_OWN=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $K_TOKEN" \
  "$API/businesses/$A_BID/orders")
if [ "${KITCHEN_OWN:0:1}" = "2" ]; then
  echo "  ok    kitchen reads its own board                     -> $KITCHEN_OWN"
else
  echo "  BROKEN kitchen cannot read its own board              -> $KITCHEN_OWN"
  FAILURES=$((FAILURES + 1))
fi
KITCHEN_86=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $K_TOKEN" -H 'Content-Type: application/json' \
  -X PATCH "$API/businesses/$A_BID/items/$A_ITEM/availability" -d '{"isAvailable":true}')
if [ "${KITCHEN_86:0:1}" = "2" ]; then
  echo "  ok    kitchen switches a dish on or off               -> $KITCHEN_86"
else
  echo "  BROKEN kitchen cannot switch a dish on or off         -> $KITCHEN_86"
  FAILURES=$((FAILURES + 1))
fi

echo
echo "Sales records, export and insights:"

RANGE="from=2020-01-01&to=2020-12-31"
probe "tenant B lists A's sales"             "$API/businesses/$A_BID/bills?$RANGE" -H "Authorization: Bearer $B_TOKEN"
probe "tenant B reads A's export rows"       "$API/businesses/$A_BID/bills/export/rows?$RANGE" -H "Authorization: Bearer $B_TOKEN"
probe "tenant B reads A's analytics"         "$API/businesses/$A_BID/analytics?$RANGE" -H "Authorization: Bearer $B_TOKEN"
probe "tenant B pulls PDFs from A" -X POST   "$API/businesses/$A_BID/bills/export/pdfs" -H "Authorization: Bearer $B_TOKEN" \
  -H 'Content-Type: application/json' -d '{"billIds":["00000000-0000-0000-0000-000000000000"]}'
probe "tenant B changes a payment mode on A" -X PATCH "$API/businesses/$A_BID/bills/00000000-0000-0000-0000-000000000000/payment-mode" \
  -H "Authorization: Bearer $B_TOKEN" -H 'Content-Type: application/json' -d '{"mode":"cash"}'
probe "table session lists sales"            "$API/businesses/$A_BID/bills?$RANGE" -H "Authorization: Bearer $S1"
probe "table session reads analytics"        "$API/businesses/$A_BID/analytics?$RANGE" -H "Authorization: Bearer $S1"
probe "no token on analytics"                "$API/businesses/$A_BID/analytics?$RANGE"

# A real order on table 1, so the paid-flow checks have something to act on.
CAT=$(curl -s -X POST "$API/businesses/$A_BID/categories" -H "Authorization: Bearer $A_TOKEN"   -H 'Content-Type: application/json' -d '{"name":"Iso","isVisible":true}' | json_field '["id"]')
ITEM=$(curl -s -X POST "$API/businesses/$A_BID/items" -H "Authorization: Bearer $A_TOKEN" -H 'Content-Type: application/json'   -d "{\"name\":\"Iso tea\",\"categoryId\":\"$CAT\",\"price\":50,\"isAvailable\":true,\"allergens\":[],\"variants\":[],\"photos\":[]}" | json_field '["id"]')
curl -s -o /dev/null -X POST "$API/public/table/order" -H "Authorization: Bearer $S1"   -H 'Content-Type: application/json' -d "{\"items\":[{\"itemId\":\"$ITEM\",\"quantity\":1}]}"
A_ORDER=$(curl -s "$API/businesses/$A_BID/orders?scope=open" -H "Authorization: Bearer $A_TOKEN"   | python3 -c "import sys,json;d=json.load(sys.stdin);print(d[0]['id'] if d else '')")

if [ -n "$A_ORDER" ]; then
  # Two Paid taps at once: exactly one may win.
  ( curl -s -o /dev/null -w '%{http_code}' -X POST "$API/businesses/$A_BID/orders/$A_ORDER/paid"       -H "Authorization: Bearer $A_TOKEN" -H 'Content-Type: application/json' -d '{"mode":"upi"}' > /tmp/iso_s1 ) &
  ( curl -s -o /dev/null -w '%{http_code}' -X POST "$API/businesses/$A_BID/orders/$A_ORDER/paid"       -H "Authorization: Bearer $A_TOKEN" -H 'Content-Type: application/json' -d '{"mode":"cash"}' > /tmp/iso_s2 ) &
  wait
  OKS=$(cat /tmp/iso_s1 /tmp/iso_s2 | grep -o '2[0-9][0-9]' | wc -l)
  if [ "$OKS" -eq 1 ]; then
    echo "  ok    double Paid tap: exactly one wins"
  else
    echo "  RACE  double Paid tap: $OKS succeeded"
    FAILURES=$((FAILURES + 1))
  fi

  # A's real bill, requested through B's business id: refused whole.
  DAY=$(date -u +%Y-%m-%d)
  A_BILL=$(curl -s "$API/businesses/$A_BID/bills?from=$(date -u -d yesterday +%Y-%m-%d 2>/dev/null || echo $DAY)&to=$(date -u -d tomorrow +%Y-%m-%d 2>/dev/null || echo $DAY)"     -H "Authorization: Bearer $A_TOKEN" | python3 -c "import sys,json;b=json.load(sys.stdin)['bills'];print(b[0]['id'] if b else '')")
  probe "tenant B pulls A's real bill PDF" -X POST "$API/businesses/$B_BID/bills/export/pdfs" -H "Authorization: Bearer $B_TOKEN"     -H 'Content-Type: application/json' -d "{\"billIds\":[\"$A_BILL\"]}"
  probe "owner sets status paid without a mode" -X PATCH "$API/businesses/$A_BID/orders/$A_ORDER/status"     -H "Authorization: Bearer $A_TOKEN" -H 'Content-Type: application/json' -d '{"status":"paid"}'
else
  echo "  skip  paid-flow checks (could not place an order on table 1)"
fi

echo
echo "Platform admin — the one boundary that is crossed on purpose:"

# An ordinary owner must not reach the admin area at all.
probe "owner lists all merch orders"       "$API/admin/merch/orders" -H "Authorization: Bearer $A_TOKEN"
probe "owner reads an admin merch order"   "$API/admin/merch/orders/00000000-0000-0000-0000-000000000000" -H "Authorization: Bearer $A_TOKEN"
probe "owner pulls admin print artwork"    "$API/admin/merch/orders/00000000-0000-0000-0000-000000000000/artwork" -H "Authorization: Bearer $A_TOKEN"
probe "owner edits an admin merch order" -X PATCH "$API/admin/merch/orders/00000000-0000-0000-0000-000000000000"   -H "Authorization: Bearer $A_TOKEN" -H 'Content-Type: application/json' -d '{"status":"shipped"}'
probe "table session reaches the admin area" "$API/admin/merch/orders" -H "Authorization: Bearer $S1"
probe "no token on the admin area"           "$API/admin/merch/orders"

# Tenant B must not read tenant A's merch requests either.
probe "tenant B reads A's merch orders"    "$API/businesses/$A_BID/merch-orders" -H "Authorization: Bearer $B_TOKEN"

# The admin's reach is deliberately narrow: merch, plus business identity and
# tables to fulfil. Everything else must still be closed to us.
ADMIN_TOKEN=$(curl -s -X POST "$API/auth/login" -H 'Content-Type: application/json'   -d "{\"identifier\":\"${SEED_ADMIN_EMAIL:-admin@irad.solutions}\",\"pin\":\"${SEED_ADMIN_PIN:-204815}\",\"country\":\"IN\"}"   | json_field '["accessToken"]' 2>/dev/null || echo "")

if [ -n "$ADMIN_TOKEN" ]; then
  probe "admin reads a business's sales"     "$API/businesses/$A_BID/bills?from=2020-01-01&to=2020-12-31" -H "Authorization: Bearer $ADMIN_TOKEN"
  probe "admin reads a business's analytics" "$API/businesses/$A_BID/analytics?from=2020-01-01&to=2020-12-31" -H "Authorization: Bearer $ADMIN_TOKEN"
  probe "admin reads a business's menu"      "$API/businesses/$A_BID/menu" -H "Authorization: Bearer $ADMIN_TOKEN"
  probe "admin reads a business's orders"    "$API/businesses/$A_BID/orders" -H "Authorization: Bearer $ADMIN_TOKEN"
  probe "admin reads a business's bills"     "$API/businesses/$A_BID/bills" -H "Authorization: Bearer $ADMIN_TOKEN"
  probe "admin reads a business's ratings"   "$API/businesses/$A_BID/ratings" -H "Authorization: Bearer $ADMIN_TOKEN"

  ADMIN_LIST=$(curl -s -o /dev/null -w '%{http_code}' "$API/admin/merch/orders" -H "Authorization: Bearer $ADMIN_TOKEN")
  if [ "$ADMIN_LIST" = "200" ]; then
    echo "  ok    admin can list merch orders                  -> 200"
  else
    echo "  BROKEN admin cannot list merch orders              -> $ADMIN_LIST"
    FAILURES=$((FAILURES + 1))
  fi
else
  echo "  skip  admin checks (seed not run: pnpm db:seed)"
fi

echo
if [ "$FAILURES" -eq 0 ]; then
  echo "PASS — no cross-tenant access."
  exit 0
fi
echo "FAIL — $FAILURES path(s) leaked." >&2
exit 1
