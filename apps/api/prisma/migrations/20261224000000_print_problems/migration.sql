-- What the board needs to say that a kitchen ticket did not print.

ALTER TABLE print_stations
  -- An update the app has downloaded and is waiting for a quiet moment to install.
  ADD COLUMN pending_version text;

-- "I have dealt with it." For the whole shop, not for one machine: whoever
-- told the kitchen by mouth told it for everyone.
CREATE TABLE print_dismissals (
  event_id     bigint PRIMARY KEY REFERENCES order_events(id) ON DELETE CASCADE,
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  dismissed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  at           timestamptz(6) NOT NULL DEFAULT now()
);
CREATE INDEX print_dismissals_business_idx ON print_dismissals (business_id, at);

ALTER TABLE print_dismissals ENABLE ROW LEVEL SECURITY;
CREATE POLICY print_dismissals_owner ON print_dismissals
  USING      (business_id IN (SELECT id FROM businesses WHERE owner_id = app_current_user_id()))
  WITH CHECK (business_id IN (SELECT id FROM businesses WHERE owner_id = app_current_user_id()));
CREATE POLICY print_dismissals_kitchen_read ON print_dismissals FOR SELECT
  USING (business_id IN (SELECT app_staff_business_ids()));
REVOKE INSERT, UPDATE, DELETE ON print_dismissals FROM menu_app;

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
                    AND (e.data ? 'kot' OR e.data ? 'void')) THEN
    RAISE EXCEPTION 'no such ticket' USING ERRCODE = 'no_data_found';
  END IF;

  RETURN QUERY
  INSERT INTO print_dismissals AS d (event_id, business_id, dismissed_by)
  VALUES (p_event_id, p_business_id, app_current_user_id())
  ON CONFLICT (event_id) DO UPDATE SET at = now(), dismissed_by = EXCLUDED.dismissed_by
  RETURNING d.event_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION dismiss_print_problem(uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dismiss_print_problem(uuid, bigint) TO menu_app;

-- Supabase's browser-facing roles are granted new functions directly. They do
-- not exist on a plain Postgres.
DO $$
DECLARE v_role text;
BEGIN
  FOR v_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION dismiss_print_problem(uuid, bigint) FROM %I', v_role);
    EXECUTE format('REVOKE ALL ON print_dismissals FROM %I', v_role);
  END LOOP;
END;
$$;
