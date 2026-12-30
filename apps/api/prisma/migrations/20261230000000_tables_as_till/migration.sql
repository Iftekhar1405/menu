-- The Tables page as a till: part quantities, notes, staff changes to an order
-- already placed, and paper only when it is wanted.
--
-- Functions are copied from their current definitions, with only what is
-- described here changed.

-- Half a plate, a quarter kilo. float8 rather than numeric so every reader
-- still gets a plain number; quantities are rounded to two places on the way
-- in, and money is always worked out in numeric.
ALTER TABLE order_items              ALTER COLUMN quantity TYPE float8;
ALTER TABLE order_item_cancellations ALTER COLUMN quantity TYPE float8;
ALTER TABLE bill_lines               ALTER COLUMN quantity TYPE float8;

ALTER TABLE order_items
  ADD COLUMN note       text,
  -- When staff last changed it. A bill older than this is out of date.
  ADD COLUMN changed_at timestamptz(6),
  ADD CONSTRAINT order_items_quantity_positive CHECK (quantity > 0);

-- What the kitchen's paper for this round says: what was ordered ('sent'),
-- nothing at all ('skipped'), or something since changed ('changed').
ALTER TABLE order_rounds
  ADD COLUMN kot_state text NOT NULL DEFAULT 'sent',
  ADD CONSTRAINT order_rounds_kot_state_known CHECK (kot_state IN ('sent', 'skipped', 'changed'));

CREATE OR REPLACE FUNCTION kot_contents(p_round_id uuid, p_items jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'token',      o.daily_number,
    'tableLabel', t.label,
    'kotNumber',  r.kot_number,
    'seq',        r.seq,
    'isRunning',  o.is_running,
    'note',       o.note,
    'at',         to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'items',      x.items)
  FROM order_rounds r
  JOIN orders o ON o.id = r.order_id
  JOIN tables t ON t.id = o.table_id
  CROSS JOIN LATERAL (
    SELECT COALESCE(p_items, (
      SELECT jsonb_agg(jsonb_build_object(
               'quantity', i.quantity,
               'name',     i.name_snapshot,
               'variant',  i.variant_snapshot,
               'note',     i.note) ORDER BY i.created_at, i.id)
      FROM order_items i WHERE i.round_id = r.id)) AS items
  ) x
  WHERE r.id = p_round_id AND x.items IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION order_rounds_log_status_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_data   jsonb := jsonb_build_object('seq', NEW.seq, 'kotNumber', NEW.kot_number);
  v_ticket jsonb;
  -- Set by the API, for one transaction, when staff unticked Print KOT.
  v_quiet  bool := COALESCE(current_setting('app.skip_kitchen_paper', true), '') = 'on';
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NULL;
  END IF;

  -- The first move out of 'placed' is what puts a round in front of the
  -- kitchen, whichever status it lands on: staff may skip 'accepted'.
  IF v_quiet THEN
    NULL;
  ELSIF OLD.status = 'placed' AND NEW.status IN ('accepted', 'preparing', 'ready') THEN
    v_ticket := kot_contents(NEW.id);
    IF v_ticket IS NOT NULL THEN
      v_data := v_data || jsonb_build_object('kot', v_ticket);
    END IF;
  ELSIF OLD.status <> 'placed' AND NEW.status = 'cancelled' THEN
    v_ticket := kot_contents(NEW.id);
    IF v_ticket IS NOT NULL THEN
      v_data := v_data || jsonb_build_object('void', v_ticket);
    END IF;
  END IF;

  INSERT INTO order_events (order_id, business_id, round_id, kind, data, actor_id)
  VALUES (
    NEW.order_id, NEW.business_id, NEW.id,
    'round.' || NEW.status::text,
    v_data,
    -- Set by the API before it writes; null for anything the database did
    -- on its own, which is honest: we do not know who.
    NULLIF(current_setting('app.current_user_id', true), '')::uuid
  );
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION place_table_round(
  p_table_id    uuid,
  p_business_id uuid,
  p_lines       jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_id    uuid;
  v_round_id    uuid;
  v_seq         int;
  v_kot         int;
  v_day         date := CURRENT_DATE;
  v_daily       int;
  v_line        jsonb;
  v_item        record;
  v_variant     record;
  v_price       numeric(10,2);
  v_variant_name text;
  v_quantity    float8;
  v_active      bool;
  v_running_enabled bool;
  v_window      int;
  v_is_running  bool := false;
BEGIN
  IF jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'Add something to the order first' USING ERRCODE = 'check_violation';
  END IF;

  SELECT is_active INTO v_active
  FROM tables WHERE id = p_table_id AND business_id = p_business_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'That table no longer exists' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT v_active THEN
    RAISE EXCEPTION 'This table is no longer taking orders' USING ERRCODE = 'check_violation';
  END IF;

  -- Serialise rounds for this table only. Other tables are unaffected.
  -- This is what makes the seq MAX below safe, and only that: seq is unique
  -- per order, so a per-table lock covers it. kot_number is unique per
  -- business and is locked separately, inside next_kot_number.
  PERFORM pg_advisory_xact_lock(hashtext(p_table_id::text));

  -- WARNING: the open-status list here is one of the hand-written copies.
  -- See apps/api/src/orders/transitions.ts.
  SELECT id INTO v_order_id
  FROM orders
  WHERE table_id = p_table_id
    AND status IN ('placed','accepted','preparing','ready');

  IF FOUND THEN
    SELECT COALESCE(MAX(seq), 0) + 1 INTO v_seq
    FROM order_rounds WHERE order_id = v_order_id;

    -- Deliberately absent: the UPDATE that used to reset orders.status to
    -- 'placed'. The new round carries its own status, and the trigger from
    -- 20261005091000_derive_order_status recomputes orders.status from the
    -- rounds the moment the round below is inserted. Writing it here would
    -- be a second, conflicting source of truth.

    -- Carry the running flag so notifications can say "Ordered again" on
    -- later rounds too — the table came back, which is always worth noting.
    SELECT is_running INTO v_is_running FROM orders WHERE id = v_order_id;

  ELSE
    SELECT running_order_enabled, running_order_window_mins
      INTO v_running_enabled, v_window
      FROM businesses WHERE id = p_business_id;

    IF v_running_enabled THEN
      SELECT true INTO v_is_running
        FROM orders
       WHERE table_id = p_table_id
         -- 'paid' as well as 'completed': a table that settled inside the
         -- window and ordered again is the same returning table. Without it,
         -- paying promptly would cost the diner their running order.
         AND status IN ('completed', 'paid')
         AND completed_at IS NOT NULL
         AND completed_at > now() - make_interval(mins => v_window)
       LIMIT 1;
    END IF;

    v_daily := next_daily_number(p_business_id, v_day);
    v_seq   := 1;
    INSERT INTO orders (id, business_id, table_id, status, business_day, daily_number, is_running, placed_at, updated_at)
    VALUES (gen_random_uuid(), p_business_id, p_table_id, 'placed', v_day, v_daily, COALESCE(v_is_running, false), now(), now())
    RETURNING id INTO v_order_id;
  END IF;

  -- Takes a business-and-day lock of its own, which the table lock above
  -- cannot substitute for: a KOT number is unique across the whole venue, so
  -- the other table's diner has to be made to wait too. Reached with the
  -- table lock already held, which fixes the acquisition order at
  -- table-then-business for every path through this function.
  v_kot := next_kot_number(p_business_id, v_day);

  INSERT INTO order_rounds
    (id, business_id, order_id, seq, business_day, kot_number, status, placed_at)
  VALUES
    (gen_random_uuid(), p_business_id, v_order_id, v_seq, v_day, v_kot, 'placed', now())
  RETURNING id INTO v_round_id;

  -- created_at is the wall clock, not now(): now() is the same for every line
  -- of a round, and the lines then came back shuffled.
  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines)
  LOOP
    v_quantity := round((v_line->>'quantity')::numeric, 2)::float8;
    IF v_quantity IS NULL OR v_quantity <= 0 OR v_quantity > 99 THEN
      RAISE EXCEPTION 'Choose a quantity up to 99' USING ERRCODE = 'check_violation';
    END IF;

    SELECT id, name, price INTO v_item
    FROM menu_items
    WHERE id = (v_line->>'itemId')::uuid
      AND business_id = p_business_id
      AND is_available;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'One of those dishes is no longer available'
        USING ERRCODE = 'check_violation';
    END IF;

    v_variant_name := NULL;

    IF v_line->>'variantId' IS NOT NULL THEN
      SELECT name, price INTO v_variant
      FROM menu_item_variants
      WHERE id = (v_line->>'variantId')::uuid AND item_id = v_item.id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'That size is no longer available' USING ERRCODE = 'check_violation';
      END IF;

      v_price := v_variant.price;
      v_variant_name := v_variant.name;
    ELSE
      IF v_item.price IS NULL THEN
        RAISE EXCEPTION 'Choose a size for %', v_item.name USING ERRCODE = 'check_violation';
      END IF;
      v_price := v_item.price;
    END IF;

    INSERT INTO order_items
      (id, order_id, business_id, menu_item_id, name_snapshot, variant_snapshot,
       unit_price, quantity, note, round_id, created_at)
    VALUES
      (gen_random_uuid(), v_order_id, p_business_id, v_item.id, v_item.name,
       v_variant_name, v_price, v_quantity,
       NULLIF(btrim(COALESCE(v_line->>'note', '')), ''), v_round_id, clock_timestamp());
  END LOOP;

  -- Log the round. There is no AFTER INSERT event trigger on order_rounds
  -- precisely so that this stays the one place a round's arrival is logged,
  -- with the item list the notification service reads.
  --
  -- is_running is included so that service can say "Ordered again" on every
  -- round from a returning table, not just the first one.
  --
  -- 'batch' is kept alongside 'seq', set to the same value, for one release:
  -- NotificationsService and the diner's timeline still read it, and they
  -- move over in Task 11.
  INSERT INTO order_events (order_id, business_id, round_id, kind, data)
  SELECT
    v_order_id,
    p_business_id,
    v_round_id,
    CASE WHEN v_seq = 1 THEN 'placed' ELSE 'round_added' END,
    jsonb_build_object(
      'seq', v_seq,
      'batch', v_seq,
      'kotNumber', v_kot,
      'isRunning', COALESCE(v_is_running, false),
      'items', COALESCE(jsonb_agg(jsonb_build_object(
        'name', CASE WHEN i.variant_snapshot IS NULL
                     THEN i.name_snapshot
                     ELSE i.name_snapshot || ' (' || i.variant_snapshot || ')' END,
        'quantity', i.quantity
      ) ORDER BY i.created_at), '[]'::jsonb)
    )
  FROM order_items i
  WHERE i.round_id = v_round_id;

  UPDATE orders SET updated_at = now() WHERE id = v_order_id;

  RETURN get_table_order(p_table_id);
END;
$$;

CREATE OR REPLACE FUNCTION get_table_order(p_table_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'id',          o.id,
    'status',      o.status,
    'isRunning',   o.is_running,
    'dailyNumber', o.daily_number,
    'placedAt',    to_char(o.placed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'tableLabel',  t.label,
    'currency',    b.currency,
    'items', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id',       i.id,
               'name',     i.name_snapshot,
               'variant',  i.variant_snapshot,
               'unitPrice', i.unit_price::text,
               'quantity', i.quantity,
               'batch',    r.seq
             ) ORDER BY r.seq, i.created_at)
      FROM order_items i
      JOIN order_rounds r ON r.id = i.round_id
      WHERE i.order_id = o.id
    ), '[]'::jsonb),
    'rounds', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id',        r.id,
               'seq',       r.seq,
               'kotNumber', r.kot_number,
               'status',    r.status,
               'placedAt',  to_char(r.placed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
               'items', COALESCE((
                 SELECT jsonb_agg(jsonb_build_object(
                          'id', i.id, 'name', i.name_snapshot,
                          'variant', i.variant_snapshot,
                          'unitPrice', i.unit_price::text,
                          'quantity', i.quantity
                        ) ORDER BY i.created_at)
                 FROM order_items i WHERE i.round_id = r.id
               ), '[]'::jsonb)
             ) ORDER BY r.seq)
      FROM order_rounds r WHERE r.order_id = o.id
    ), '[]'::jsonb),
    'events', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id',   e.id,
               'kind', e.kind,
               'at',   to_char(e.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
               -- Not the tickets: they carry the notes staff write to the kitchen.
               'data', e.data - 'kot' - 'void' - 'bill'
             ) ORDER BY e.id)
      FROM order_events e WHERE e.order_id = o.id AND e.kind <> 'item.changed'
    ), '[]'::jsonb),
    'total', COALESCE((
      SELECT round(SUM(i.unit_price * i.quantity::numeric), 2)::text
      FROM order_items i WHERE i.order_id = o.id
    ), '0')
  )
  FROM orders o
  JOIN tables t     ON t.id = o.table_id
  JOIN businesses b ON b.id = o.business_id
  WHERE o.table_id = p_table_id
    AND (
      -- Open orders: always return.
      o.status IN ('placed', 'accepted', 'preparing', 'ready')
      OR
      -- Recently closed: a diner re-scanning after their order was served
      -- should see their receipt, not an empty screen. 2h is long enough to
      -- cover a meal; after that the table has almost certainly turned over.
      -- 'paid' belongs here with 'completed': a diner who has settled and
       -- re-scans wants their receipt, not an empty screen.
      (o.status IN ('completed', 'paid', 'cancelled')
       AND o.placed_at > now() - interval '2 hours')
    )
  ORDER BY
    -- Open orders first, then most recent. A table may have a completed order
    -- from earlier and a new open one; the open one is always what is wanted.
    CASE WHEN o.status IN ('placed','accepted','preparing','ready') THEN 0 ELSE 1 END,
    o.placed_at DESC
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION cancel_table_order(
  p_table_id uuid,
  p_lines    jsonb,
  p_reason   text,
  p_remark   text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order     record;
  v_biz       record;
  v_line      jsonb;
  v_item      record;
  v_targets   jsonb := p_lines;
  v_qty       float8;
  v_remark    text := NULLIF(btrim(COALESCE(p_remark, '')), '');
  v_reason    "CancellationReason";
  v_cancelled jsonb := '[]'::jsonb;
  v_round_status "OrderStatus";
  -- The rounds this call took something out of, so the sweep at the end
  -- considers those and nothing else.
  v_touched   uuid[] := '{}';
  v_order_cancelled boolean;
  -- Cancelled lines by round id, for rounds the kitchen already has a KOT for.
  v_voids     jsonb := '{}'::jsonb;
BEGIN
  BEGIN
    v_reason := p_reason::"CancellationReason";
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Choose a reason first' USING ERRCODE = 'check_violation';
  END;

  -- "Something else" is not an answer on its own, and an owner reading these
  -- back a week later needs it to be one.
  IF v_reason = 'other' AND v_remark IS NULL THEN
    RAISE EXCEPTION 'Tell us what happened' USING ERRCODE = 'check_violation';
  END IF;

  -- The same lock place_table_round takes. A cancellation and a new round
  -- arriving on one table at once would otherwise race over the same rows.
  PERFORM pg_advisory_xact_lock(hashtext(p_table_id::text));

  SELECT o.id, o.business_id, o.status, o.daily_number INTO v_order
  FROM orders o
  WHERE o.table_id = p_table_id
    AND o.status IN ('placed', 'preparing', 'ready')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'You have no open order' USING ERRCODE = 'no_data_found';
  END IF;

  SELECT cancellation_enabled, cancellation_window_mins, cancellation_statuses,
         cancellation_items_enabled, currency
    INTO v_biz
  FROM businesses WHERE id = v_order.business_id;

  IF NOT v_biz.cancellation_enabled THEN
    RAISE EXCEPTION 'Orders here cannot be cancelled from your phone. Ask a member of staff.'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Deliberately absent here: the check of v_order.status against
  -- v_biz.cancellation_statuses. It is per line now, in the loop below.

  IF v_targets IS NOT NULL AND NOT v_biz.cancellation_items_enabled THEN
    RAISE EXCEPTION 'Single dishes cannot be cancelled here — only the whole order'
      USING ERRCODE = 'check_violation';
  END IF;

  -- The whole order is every line the owner's policy still reaches, in full.
  --
  -- Expanded here rather than on the phone so a line added between the screen
  -- rendering and the tap is included rather than silently left behind — and
  -- filtered here, by the same policy the loop below applies per line, so the
  -- one advanced round does not take the request down with it. Without the
  -- join this would expand to the biryani on the pass, hit the guard in the
  -- loop, and cancel nothing at all; the diner would be told their chai
  -- cannot go because of a dish they were not asking about.
  --
  -- The loop still re-checks each line. That is not redundant: it is the only
  -- check on the p_lines path, where the ids come from the phone.
  IF v_targets IS NULL THEN
    SELECT COALESCE(
             jsonb_agg(jsonb_build_object('orderItemId', i.id, 'quantity', i.quantity)),
             '[]'::jsonb)
      INTO v_targets
    FROM order_items i
    JOIN order_rounds r ON r.id = i.round_id
    WHERE i.order_id = v_order.id
      AND r.status = ANY (v_biz.cancellation_statuses);
  END IF;

  -- Reached by an order with no lines left, and now also by a whole-order
  -- cancel where every round has moved past the owner's list. Both are the
  -- same answer to the diner: there is nothing here you can still call back.
  IF jsonb_array_length(v_targets) = 0 THEN
    RAISE EXCEPTION 'There is nothing left to cancel' USING ERRCODE = 'check_violation';
  END IF;

  FOR v_line IN SELECT * FROM jsonb_array_elements(v_targets)
  LOOP
    v_qty := round((v_line->>'quantity')::numeric, 2)::float8;

    -- Scoped to this table's own open order, so an id lifted from elsewhere
    -- resolves to nothing.
    SELECT * INTO v_item
    FROM order_items
    WHERE id = (v_line->>'orderItemId')::uuid AND order_id = v_order.id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'That dish is no longer on your order'
        USING ERRCODE = 'check_violation';
    END IF;

    -- A diner may still call back a chai that has not been started while the
    -- biryani is being made. Asking the order would refuse both or allow
    -- both, and under the derived status it is the second of those: the chai
    -- drags the whole order back to 'placed' and takes the biryani with it.
    --
    -- Read without FOR UPDATE, deliberately. The kitchen takes the round's
    -- row lock first and then the order's, through the derivation trigger;
    -- this function already holds the order's, so locking the round here
    -- would complete a deadlock cycle and hand one of the two a 40P01. The
    -- cost of not locking is a kitchen accept landing in the microseconds
    -- between this read and the DELETE below, which cancels a dish the pass
    -- has just picked up — and the pass is told, because the cancellation
    -- notification goes out either way. A deadlock is the worse trade.
    SELECT status INTO v_round_status
    FROM order_rounds WHERE id = v_item.round_id;

    IF NOT (v_round_status = ANY (v_biz.cancellation_statuses)) THEN
      RAISE EXCEPTION '% has gone too far to cancel. Ask a member of staff.',
        v_item.name_snapshot USING ERRCODE = 'check_violation';
    END IF;

    IF v_qty IS NULL OR v_qty <= 0 OR v_qty > v_item.quantity THEN
      RAISE EXCEPTION 'You cannot cancel more % than you ordered', v_item.name_snapshot
        USING ERRCODE = 'check_violation';
    END IF;

    IF now() > v_item.created_at + make_interval(mins => v_biz.cancellation_window_mins) THEN
      RAISE EXCEPTION 'The time to cancel % has passed. Ask a member of staff.',
        v_item.name_snapshot USING ERRCODE = 'check_violation';
    END IF;

    INSERT INTO order_item_cancellations
      (id, business_id, order_id, order_item_id, quantity, name_snapshot,
       variant_snapshot, unit_price, reason, remark, cancelled_by, created_at)
    VALUES
      (gen_random_uuid(), v_order.business_id, v_order.id, v_item.id, v_qty,
       v_item.name_snapshot, v_item.variant_snapshot, v_item.unit_price,
       v_reason, v_remark, 'diner', now());

    IF v_qty = v_item.quantity THEN
      DELETE FROM order_items WHERE id = v_item.id;
    ELSE
      UPDATE order_items SET quantity = round((quantity - v_qty)::numeric, 2)::float8 WHERE id = v_item.id;
    END IF;

    v_touched := v_touched || v_item.round_id;

    -- A round still at 'placed' never reached the kitchen: nothing to void.
    IF v_round_status <> 'placed' THEN
      v_voids := jsonb_set(
        v_voids, ARRAY[v_item.round_id::text],
        COALESCE(v_voids -> v_item.round_id::text, '[]'::jsonb) || jsonb_build_object(
          'quantity', v_qty,
          'name',     v_item.name_snapshot,
          'variant',  v_item.variant_snapshot));
    END IF;

    v_cancelled := v_cancelled || jsonb_build_object(
      'name',      v_item.name_snapshot,
      'variant',   v_item.variant_snapshot,
      'quantity',  v_qty,
      'unitPrice', v_item.unit_price::text
    );
  END LOOP;

  -- Before the sweep below, so the slip is logged ahead of the
  -- 'round.cancelled' it may cause. That event finds no lines left and
  -- carries no slip of its own, which is what keeps it to one.
  INSERT INTO order_events (order_id, business_id, round_id, kind, data)
  SELECT v_order.id, v_order.business_id, r.id, 'round.items_cancelled',
         jsonb_build_object('void', kot_contents(r.id, v_voids -> r.id::text))
  FROM order_rounds r
  WHERE r.order_id = v_order.id AND v_voids ? r.id::text
  ORDER BY r.seq;

  -- A round with nothing left in it is cancelled, not left open and empty.
  --
  -- Only the rounds this call emptied are considered, which is what lets this
  -- be written without a copy of the open-status list: every round reached
  -- here cleared the policy check above, so it is live by construction. A
  -- `status IN (...)` filter would be a seventh hand-written copy of that
  -- list — see the warning in apps/api/src/orders/transitions.ts — and would
  -- drift as silently as the others.
  UPDATE order_rounds
     SET status = 'cancelled', completed_at = now()
   WHERE id = ANY (v_touched)
     AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.round_id = order_rounds.id);

  -- orders.status is deliberately not written. The UPDATE above fires the
  -- trigger from 20261005091000_derive_order_status, which takes the order to
  -- 'cancelled' once its last live round goes and leaves it on whichever
  -- rounds remain otherwise — including setting completed_at. The
  -- `UPDATE orders SET status = 'cancelled', completed_at = now()` this
  -- replaces would now be a second writer of the same column.
  --
  -- The table can order again straight away either way: place_table_round
  -- finds no open order and starts a fresh one.
  UPDATE orders SET updated_at = now() WHERE id = v_order.id;

  SELECT status = 'cancelled' INTO v_order_cancelled
  FROM orders WHERE id = v_order.id;

  RETURN jsonb_build_object(
    'orderId',        v_order.id,
    'orderCancelled', v_order_cancelled,
    'dailyNumber',    v_order.daily_number,
    'tableLabel',     (SELECT label FROM tables WHERE id = p_table_id),
    'currency',       v_biz.currency,
    'reason',         v_reason::text,
    'remark',         v_remark,
    'lines',          v_cancelled,
    -- The order as it now stands. Since 20261005093000_place_round_per_round
    -- this is still populated for a cancelled order, for two hours after it
    -- was placed, so the diner who re-scans sees what happened rather than an
    -- empty screen.
    'order',          get_table_order(p_table_id)
  );
END;
$$;

CREATE OR REPLACE FUNCTION generate_bill(p_order_id uuid, p_business_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_bill_id      uuid;
  v_biz          record;
  v_order        record;
  v_number       int;
  v_issued_at    timestamptz;
  v_subtotal     numeric(12,4) := 0;
  v_tax_total    numeric(12,4) := 0;
  v_service      numeric(12,4) := 0;
  v_service_tax  numeric(12,4) := 0;
  v_gross        numeric(12,4);
  v_total        numeric(10,2);
  v_line         record;
  v_rate         numeric(5,2);
  v_line_total   numeric(12,4);
  v_line_net     numeric(12,4);
  v_line_tax     numeric(12,4);
  v_pos          int := 0;
BEGIN
  SELECT * INTO v_biz FROM businesses WHERE id = p_business_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Business not found' USING ERRCODE = 'no_data_found';
  END IF;

  SELECT o.id, o.business_id, t.label AS table_label INTO v_order
  FROM orders o JOIN tables t ON t.id = o.table_id
  WHERE o.id = p_order_id AND o.business_id = p_business_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found' USING ERRCODE = 'no_data_found';
  END IF;

  -- Before looking for a bill: two people pressing at once must not both
  -- rebuild one.
  PERFORM pg_advisory_xact_lock(hashtext('bill:' || p_business_id::text));

  SELECT id, bill_number, issued_at INTO v_bill_id, v_number, v_issued_at
  FROM bills WHERE order_id = p_order_id;
  IF FOUND THEN
    -- Money has changed hands for this one. Never rebuilt, whatever the clocks say.
    IF EXISTS (SELECT 1 FROM bills WHERE id = v_bill_id AND paid_at IS NOT NULL) THEN
      RETURN v_bill_id;
    END IF;
    -- Already billed, and nothing has happened since: the same bill, unchanged.
    IF NOT EXISTS (SELECT 1 FROM order_items i
                    WHERE i.order_id = p_order_id AND (i.created_at > v_issued_at OR i.changed_at > v_issued_at))
       AND NOT EXISTS (SELECT 1 FROM order_item_cancellations c
                        WHERE c.order_id = p_order_id AND c.created_at > v_issued_at) THEN
      RETURN v_bill_id;
    END IF;
    -- The table went on ordering. Same number, because it is the same bill.
    DELETE FROM bills WHERE id = v_bill_id;
  ELSE
    SELECT COALESCE(MAX(bill_number), 0) + 1 INTO v_number
    FROM bills WHERE business_id = p_business_id;
  END IF;

  INSERT INTO bills (
    id, business_id, order_id, bill_number, table_label, issued_at, currency,
    prices_include_tax, tax_label, service_charge_rate, business_snapshot,
    receipt_footer, subtotal, tax_total, service_charge, round_off, total
  ) VALUES (
    gen_random_uuid(), p_business_id, p_order_id, v_number, v_order.table_label,
    now(), v_biz.currency, v_biz.prices_include_tax, v_biz.tax_label,
    CASE WHEN v_biz.service_charge_enabled THEN v_biz.service_charge_rate ELSE 0 END,
    jsonb_build_object(
      'name', v_biz.name, 'gstin', v_biz.gstin, 'logoPath', v_biz.logo_path,
      'addressLine1', v_biz.address_line1, 'addressLine2', v_biz.address_line2,
      'city', v_biz.city, 'state', v_biz.state, 'postalCode', v_biz.postal_code
    ),
    v_biz.receipt_footer, 0, 0, 0, 0, 0
  ) RETURNING id INTO v_bill_id;

  -- Grouped, so three biryanis ordered across two rounds print as one line.
  -- The grouping key is every column that could make two rows genuinely
  -- different things: a price change between rounds, a different size, or a
  -- different tax rate (a deleted dish falls back to the business rate).
  --
  -- Ordered by first appearance so the bill still reads in the order the
  -- table ate, then by the grouping key itself. The key is needed because
  -- first_at alone is not a total order: in rounds placed before lines were
  -- stamped one by one, every dish shares a timestamp, and the lines would
  -- otherwise come back in whatever order the plan happened to produce. A bill is a document people reprint and compare.
  FOR v_line IN
    SELECT oi.name_snapshot,
           oi.variant_snapshot,
           oi.unit_price,
           round(SUM(oi.quantity)::numeric, 2) AS quantity,
           CASE WHEN NOT v_biz.tax_enabled THEN 0
                ELSE COALESCE(MAX(mi.tax_rate), v_biz.default_tax_rate) END AS item_rate,
           MIN(oi.created_at) AS first_at
    FROM order_items oi
    LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id
    WHERE oi.order_id = p_order_id
    GROUP BY oi.name_snapshot, oi.variant_snapshot, oi.unit_price,
             CASE WHEN NOT v_biz.tax_enabled THEN 0
                  ELSE COALESCE(mi.tax_rate, v_biz.default_tax_rate) END
    ORDER BY first_at, oi.name_snapshot, oi.variant_snapshot, oi.unit_price, item_rate
  LOOP
    -- The rate is resolved in the query above, because it is part of the
    -- grouping key: two rows that resolve to the same rate have to land in one
    -- group, and a row whose dish has since been deleted still has to be
    -- billed at the business rate rather than failing.
    v_rate := v_line.item_rate;

    -- Rounded, now that 0.25 of a price can fall between two paise.
    v_line_total := round(v_line.unit_price * v_line.quantity, 2);

    IF v_biz.prices_include_tax AND v_rate > 0 THEN
      -- The menu price already contains the tax; work backwards out of it.
      v_line_net := round(v_line_total / (1 + v_rate / 100), 2);
      v_line_tax := v_line_total - v_line_net;
    ELSE
      v_line_net := v_line_total;
      v_line_tax := round(v_line_total * v_rate / 100, 2);
    END IF;

    INSERT INTO bill_lines (
      id, bill_id, business_id, name, variant, quantity, unit_price,
      line_total, line_net, tax_rate, tax_amount, position
    ) VALUES (
      gen_random_uuid(), v_bill_id, p_business_id, v_line.name_snapshot,
      v_line.variant_snapshot, v_line.quantity, v_line.unit_price,
      v_line_total, v_line_net, v_rate, v_line_tax, v_pos
    );

    v_subtotal  := v_subtotal + v_line_net;
    v_tax_total := v_tax_total + v_line_tax;
    v_pos := v_pos + 1;
  END LOOP;

  IF v_biz.service_charge_enabled AND v_biz.service_charge_rate > 0 THEN
    v_service := round(v_subtotal * v_biz.service_charge_rate / 100, 2);
    IF v_biz.tax_enabled THEN
      v_service_tax := round(v_service * v_biz.default_tax_rate / 100, 2);
      v_tax_total := v_tax_total + v_service_tax;
    END IF;
  END IF;

  v_gross := v_subtotal + v_tax_total + v_service;
  v_total := round(v_gross);

  UPDATE bills SET
    subtotal       = round(v_subtotal, 2),
    tax_total      = round(v_tax_total, 2),
    service_charge = v_service,
    -- Shown as its own line so the arithmetic on the receipt always reconciles.
    round_off      = v_total - round(v_gross, 2),
    total          = v_total
  WHERE id = v_bill_id;

  RETURN v_bill_id;
END;
$fn$;

-- A ticket staff asked for: a round's KOT as it stands now, or a slip for lines
-- taken off it. SECURITY DEFINER for kot_contents, so it checks its caller.
CREATE FUNCTION fire_round_ticket(p_business_id uuid, p_round_id uuid, p_void jsonb DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user   uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_order  uuid;
  v_ticket jsonb;
BEGIN
  SELECT r.order_id INTO v_order
  FROM order_rounds r JOIN businesses b ON b.id = r.business_id
  WHERE r.id = p_round_id AND r.business_id = p_business_id AND b.owner_id = v_user;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Round not found' USING ERRCODE = 'no_data_found';
  END IF;

  v_ticket := kot_contents(p_round_id, p_void);
  IF v_ticket IS NULL THEN
    RETURN false;
  END IF;

  IF p_void IS NULL THEN
    -- Says so on the paper when the kitchen may be holding an earlier one.
    v_ticket := v_ticket || jsonb_build_object('updated', EXISTS (
      SELECT 1 FROM order_events e WHERE e.round_id = p_round_id AND e.data ? 'kot'));
  END IF;

  INSERT INTO order_events (order_id, business_id, round_id, kind, data, actor_id)
  VALUES (v_order, p_business_id, p_round_id,
          CASE WHEN p_void IS NULL THEN 'round.kot' ELSE 'round.items_cancelled' END,
          jsonb_build_object(CASE WHEN p_void IS NULL THEN 'kot' ELSE 'void' END, v_ticket),
          v_user);
  RETURN true;
END;
$$;
REVOKE EXECUTE ON FUNCTION fire_round_ticket(uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fire_round_ticket(uuid, uuid, jsonb) TO menu_app;

-- kot_state is not the kitchen's to change either.
CREATE OR REPLACE FUNCTION order_rounds_kitchen_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM business_staff
     WHERE user_id = app_current_user_id()
       AND business_id = OLD.business_id
       AND status = 'active'
  ) THEN
    RETURN NEW;  -- not staff: the owner path is unchanged
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status
     AND NEW.status NOT IN ('accepted', 'preparing', 'ready') THEN
    RAISE EXCEPTION 'kitchen staff may not set round status to %', NEW.status
      USING ERRCODE = '42501';
  END IF;

  -- Every column except the two a kitchen write is for: status, and the
  -- accepted_at that records the one status change producing a timestamp the
  -- kitchen may produce. Compared one by one rather than through to_jsonb, so
  -- that the day someone adds a column this fails loudly instead of silently
  -- letting the new column through.
  IF NEW.id           IS DISTINCT FROM OLD.id
  OR NEW.business_id  IS DISTINCT FROM OLD.business_id
  OR NEW.order_id     IS DISTINCT FROM OLD.order_id
  OR NEW.seq          IS DISTINCT FROM OLD.seq
  OR NEW.business_day IS DISTINCT FROM OLD.business_day
  OR NEW.kot_number   IS DISTINCT FROM OLD.kot_number
  OR NEW.placed_at    IS DISTINCT FROM OLD.placed_at
  OR NEW.completed_at IS DISTINCT FROM OLD.completed_at
  OR NEW.kot_state    IS DISTINCT FROM OLD.kot_state THEN
    RAISE EXCEPTION 'kitchen staff may only change a round''s status'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END $$;
