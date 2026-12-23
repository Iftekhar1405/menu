-- Shop PCs that print without anyone being logged in to them.
--
-- A machine is still a print_stations row. What is new is how it proves who
-- it is: a token it was given once, in exchange for a short code the owner
-- read off the settings page.

ALTER TABLE print_stations
  ADD COLUMN platform      text,
  ADD COLUMN app_version   text,
  -- What the machine last said about its printer, for the owner's list.
  ADD COLUMN printer_state text,
  ADD COLUMN printer_error text;

ALTER TABLE print_receipts
  -- False when trying again cannot help until somebody does something.
  ADD COLUMN retryable boolean NOT NULL DEFAULT true,
  -- What was written on this copy: none, duplicate or reprint.
  ADD COLUMN label     text    NOT NULL DEFAULT 'none',
  ADD CONSTRAINT print_receipts_label_check CHECK (label IN ('none', 'duplicate', 'reprint'));

-- Apart from print_stations because kitchen staff may read that table, and
-- the settings page is sent every column of it.
CREATE TABLE print_station_tokens (
  station_id uuid PRIMARY KEY REFERENCES print_stations(id) ON DELETE CASCADE,
  -- SHA-256, hex. The token itself is never stored.
  token_hash text NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT print_station_tokens_token_hash_key UNIQUE (token_hash)
);

CREATE TABLE print_pairing_codes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  -- Set: move this machine to another PC. Null: add a machine called `name`.
  station_id  uuid REFERENCES print_stations(id) ON DELETE CASCADE,
  name        text,
  code_hash   text NOT NULL,
  expires_at  timestamptz(6) NOT NULL,
  used_at     timestamptz(6),
  created_at  timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT print_pairing_codes_code_hash_key UNIQUE (code_hash),
  CONSTRAINT print_pairing_codes_target_check CHECK ((station_id IS NULL) <> (name IS NULL))
);
CREATE INDEX print_pairing_codes_business_idx ON print_pairing_codes (business_id, created_at);

-- Failures only. A code is eight characters; this is what keeps it from
-- being guessed.
CREATE TABLE print_pairing_attempts (
  id      bigserial PRIMARY KEY,
  ip_hash text NOT NULL,
  at      timestamptz(6) NOT NULL DEFAULT now()
);
CREATE INDEX print_pairing_attempts_ip_idx ON print_pairing_attempts (ip_hash, at);
CREATE INDEX print_pairing_attempts_at_idx ON print_pairing_attempts (at);

-- "Print again", held until a copy comes out. Not a new ticket: another
-- attempt at the same one.
CREATE TABLE print_requests (
  id           bigserial PRIMARY KEY,
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  station_id   uuid NOT NULL REFERENCES print_stations(id) ON DELETE CASCADE,
  event_id     bigint NOT NULL REFERENCES order_events(id) ON DELETE CASCADE,
  requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz(6) NOT NULL DEFAULT now(),
  fulfilled_at timestamptz(6)
);
-- However many times the button is pressed, one is open at a time.
CREATE UNIQUE INDEX print_requests_open_key
  ON print_requests (station_id, event_id) WHERE fulfilled_at IS NULL;
CREATE INDEX print_requests_station_event_idx ON print_requests (station_id, event_id);
CREATE INDEX print_requests_business_idx ON print_requests (business_id, created_at);

-- ─── RLS ────────────────────────────────────────────────────────────────────

ALTER TABLE print_station_tokens   ENABLE ROW LEVEL SECURITY;
ALTER TABLE print_pairing_codes    ENABLE ROW LEVEL SECURITY;
ALTER TABLE print_pairing_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE print_requests         ENABLE ROW LEVEL SECURITY;

CREATE POLICY print_pairing_codes_owner ON print_pairing_codes
  USING      (business_id IN (SELECT id FROM businesses WHERE owner_id = app_current_user_id()))
  WITH CHECK (business_id IN (SELECT id FROM businesses WHERE owner_id = app_current_user_id()));
CREATE POLICY print_requests_owner ON print_requests
  USING      (business_id IN (SELECT id FROM businesses WHERE owner_id = app_current_user_id()))
  WITH CHECK (business_id IN (SELECT id FROM businesses WHERE owner_id = app_current_user_id()));
CREATE POLICY print_requests_kitchen_read ON print_requests FOR SELECT
  USING (business_id IN (SELECT app_staff_business_ids()));

-- The hardening migration grants menu_app everything on a new table, so what
-- it may not do has to be taken away by name.
REVOKE ALL ON print_station_tokens, print_pairing_attempts FROM menu_app;
REVOKE ALL ON SEQUENCE print_pairing_attempts_id_seq FROM menu_app;
REVOKE DELETE ON print_pairing_codes FROM menu_app;
REVOKE INSERT, DELETE ON print_requests FROM menu_app;

-- ─── Doors ──────────────────────────────────────────────────────────────────

-- Called before anyone is known, so it trusts nothing but the code.
--
-- Every refusal is returned, never raised: raising would roll back the
-- record of the failed attempt, and with it the limit.
CREATE OR REPLACE FUNCTION redeem_pairing_code(
  p_code_hash text, p_token_hash text, p_ip_hash text,
  p_platform text, p_app_version text)
RETURNS TABLE (ok boolean, reason text, station_id uuid, station_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_code    print_pairing_codes;
  v_station print_stations;
BEGIN
  -- One at a time per address, or a burst sent together all counts the same
  -- nine failures and walks past the limit.
  PERFORM pg_advisory_xact_lock(hashtext('pairing:' || p_ip_hash));
  DELETE FROM print_pairing_attempts a WHERE a.at < now() - interval '1 day';

  IF (SELECT count(*) FROM print_pairing_attempts a
       WHERE a.ip_hash = p_ip_hash AND a.at > now() - interval '10 minutes') >= 10 THEN
    RETURN QUERY SELECT false, 'rate_limited'::text, NULL::uuid, NULL::text;
    RETURN;
  END IF;

  -- The claim: a second machine with the same code waits here, then finds
  -- used_at set.
  UPDATE print_pairing_codes c SET used_at = now()
   WHERE c.code_hash = p_code_hash AND c.used_at IS NULL AND c.expires_at > now()
  RETURNING c.* INTO v_code;

  IF v_code.id IS NOT NULL AND v_code.station_id IS NULL THEN
    INSERT INTO print_stations (business_id, name, platform, app_version, updated_at)
    VALUES (v_code.business_id, v_code.name, p_platform, p_app_version, now())
    RETURNING * INTO v_station;
  ELSIF v_code.id IS NOT NULL THEN
    -- business_id again: the policy on codes checks the code's business, and
    -- says nothing about whose machine station_id names.
    UPDATE print_stations s
       SET platform = p_platform, app_version = p_app_version,
           printer_state = NULL, printer_error = NULL, updated_at = now()
     WHERE s.id = v_code.station_id AND s.business_id = v_code.business_id
       AND s.revoked_at IS NULL
    RETURNING s.* INTO v_station;
  END IF;

  IF v_station.id IS NULL THEN
    INSERT INTO print_pairing_attempts (ip_hash) VALUES (p_ip_hash);
    RETURN QUERY SELECT false, 'invalid'::text, NULL::uuid, NULL::text;
    RETURN;
  END IF;

  INSERT INTO print_station_tokens AS t (station_id, token_hash)
  VALUES (v_station.id, p_token_hash)
  ON CONFLICT ON CONSTRAINT print_station_tokens_pkey
    DO UPDATE SET token_hash = EXCLUDED.token_hash, created_at = now();

  RETURN QUERY SELECT true, NULL::text, v_station.id, v_station.name;
END;
$$;

-- Who a device token belongs to. A revoked machine is still found, so it can
-- be told it was removed rather than that its token is wrong.
CREATE OR REPLACE FUNCTION find_print_device(p_token_hash text)
RETURNS TABLE (station_id uuid, business_id uuid, owner_id uuid, revoked boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.id, s.business_id, b.owner_id, s.revoked_at IS NOT NULL
  FROM print_station_tokens t
  JOIN print_stations s ON s.id = t.station_id
  JOIN businesses b     ON b.id = s.business_id
  WHERE t.token_hash = p_token_hash;
$$;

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
                    AND (e.data ? 'kot' OR e.data ? 'void')) THEN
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

REVOKE EXECUTE ON FUNCTION redeem_pairing_code(text, text, text, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION find_print_device(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION request_print(uuid, uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION redeem_pairing_code(text, text, text, text, text) TO menu_app;
GRANT EXECUTE ON FUNCTION find_print_device(text) TO menu_app;
GRANT EXECUTE ON FUNCTION request_print(uuid, uuid, bigint) TO menu_app;

-- Supabase grants its browser-facing roles EXECUTE on new functions directly,
-- which revoking from PUBLIC does not undo. Through them anyone could redeem
-- codes with an address of their own choosing, past the limit. The roles do
-- not exist on a plain Postgres.
DO $$
DECLARE v_role text;
BEGIN
  FOR v_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION redeem_pairing_code(text, text, text, text, text), find_print_device(text), request_print(uuid, uuid, bigint) FROM %I', v_role);
    EXECUTE format('REVOKE ALL ON print_station_tokens, print_pairing_codes, print_pairing_attempts, print_requests FROM %I', v_role);
  END LOOP;
END;
$$;
