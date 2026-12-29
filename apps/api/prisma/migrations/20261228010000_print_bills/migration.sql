-- Bills on the shop's printer, through the queue its kitchen tickets use.
--
-- The ticket is order_events.data.bill. It names the bill and holds no price:
-- the paper is made when the machine it is for asks for it.

ALTER TABLE print_stations
  -- Where bills come out, in a shop with several printer PCs.
  ADD COLUMN prints_bills boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX print_stations_one_for_bills
  ON print_stations (business_id) WHERE prints_bills AND revoked_at IS NULL;

-- "Print again" and "Dismiss" take a bill as they do a KOT. Otherwise as in
-- 20261223011000_print_agent and 20261224000000_print_problems.
CREATE OR REPLACE FUNCTION request_print(p_business_id uuid, p_station_id uuid, p_event_id bigint)
RETURNS TABLE (id bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT app_may_use_business(p_business_id) THEN
    RAISE EXCEPTION 'not your business' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM print_stations s
                  WHERE s.id = p_station_id AND s.business_id = p_business_id
                    AND s.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'no such station' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM order_events e
                  WHERE e.id = p_event_id AND e.business_id = p_business_id
                    AND (e.data ? 'kot' OR e.data ? 'void' OR e.data ? 'bill')) THEN
    RAISE EXCEPTION 'no such ticket' USING ERRCODE = 'no_data_found';
  END IF;

  -- Pressing again makes the open request a new one: a machine with this
  -- ticket stuck in its queue goes by whether it was asked since.
  RETURN QUERY
  INSERT INTO print_requests AS r (business_id, station_id, event_id, requested_by)
  VALUES (p_business_id, p_station_id, p_event_id, app_current_user_id())
  ON CONFLICT (station_id, event_id) WHERE fulfilled_at IS NULL
    DO UPDATE SET created_at = now(), requested_by = EXCLUDED.requested_by
  RETURNING r.id;
END;
$$;

CREATE OR REPLACE FUNCTION dismiss_print_problem(p_business_id uuid, p_event_id bigint)
RETURNS TABLE (id bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT app_may_use_business(p_business_id) THEN
    RAISE EXCEPTION 'not your business' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM order_events e
                  WHERE e.id = p_event_id AND e.business_id = p_business_id
                    AND (e.data ? 'kot' OR e.data ? 'void' OR e.data ? 'bill')) THEN
    RAISE EXCEPTION 'no such ticket' USING ERRCODE = 'no_data_found';
  END IF;

  RETURN QUERY
  INSERT INTO print_dismissals AS d (event_id, business_id, dismissed_by)
  VALUES (p_event_id, p_business_id, app_current_user_id())
  ON CONFLICT (event_id) DO UPDATE SET at = now(), dismissed_by = EXCLUDED.dismissed_by
  RETURNING d.event_id;
END;
$$;
