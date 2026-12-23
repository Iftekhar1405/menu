-- A kitchen ticket is fixed at the moment it fires.
--
-- Printing used to rebuild a ticket from order_items when a printer asked for
-- it. Cancelling deletes or shrinks those rows, so a ticket printed late, or
-- printed again, described an order the kitchen was never given, and a void
-- slip could not be written at all. The contents now go into the event that
-- causes the ticket: data.kot or data.void. The shape is KotContents in
-- packages/shared/src/kot.ts. No prices: the kitchen sees none anywhere.

-- NULL when there is nothing to list. Not granted to menu_app: it checks no
-- caller, and only the two SECURITY DEFINER functions below need it.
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
               'variant',  i.variant_snapshot) ORDER BY i.created_at, i.id)
      FROM order_items i WHERE i.round_id = r.id)) AS items
  ) x
  WHERE r.id = p_round_id AND x.items IS NOT NULL;
$$;
REVOKE EXECUTE ON FUNCTION kot_contents(uuid, jsonb) FROM PUBLIC;

-- As in 20261005092000_round_events, plus the ticket.
CREATE OR REPLACE FUNCTION order_rounds_log_status_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_data   jsonb := jsonb_build_object('seq', NEW.seq, 'kotNumber', NEW.kot_number);
  v_ticket jsonb;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NULL;
  END IF;

  -- The first move out of 'placed' is what puts a round in front of the
  -- kitchen, whichever status it lands on: staff may skip 'accepted'.
  IF OLD.status = 'placed' AND NEW.status IN ('accepted', 'preparing', 'ready') THEN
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

-- As in 20261005095000_cancel_per_round, plus the void slips. The reasoning
-- behind everything else in it is written there.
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
  v_qty       int;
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
    v_qty := (v_line->>'quantity')::int;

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

    IF v_qty IS NULL OR v_qty < 1 OR v_qty > v_item.quantity THEN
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
      UPDATE order_items SET quantity = quantity - v_qty WHERE id = v_item.id;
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
