import { grantInventoryToAdmins, importAllCopies } from './copy-import'
import type { Sql } from './sql'

// Cloud database migrations (Postgres on Neon, ADR-016). Same as in the hub (ADR-012):
// TypeScript code with the SQL as text, numbered, and one already applied is never edited
// (checked by its fingerprint). Applied with `pnpm --filter @pos/cloud migrate`, not from the
// Worker.

export interface CloudMigration {
  version: number
  name: string
  sql: string
  /**
   * Data moved after the SQL, in the same transaction and as the owner (task 1.11b: the copies
   * become records). Not part of the fingerprint: it runs once, with the migration.
   */
  data?: (tx: Sql) => Promise<void>
}

const initial = `
-- Rows are only added: the database rejects updates and deletes (nothing is deleted, ADR-005).
CREATE FUNCTION append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '%: solo se agregan filas, no se cambian ni se borran', TG_TABLE_NAME;
END $$;

CREATE TABLE restaurants (
  id text PRIMARY KEY CHECK (length(id) = 26),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A code to register a hub: handed out when installing the register PC, expires and works once.
-- Only its fingerprint is stored.
CREATE TABLE registration_codes (
  fingerprint text PRIMARY KEY,
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  hub_id text,
  CHECK ((used_at IS NULL) = (hub_id IS NULL))
);

-- A location's register PC. Its credential is stored only as a fingerprint; revoking voids it.
CREATE TABLE hubs (
  id text PRIMARY KEY CHECK (length(id) = 26),
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  location_id text NOT NULL CHECK (length(location_id) = 26),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  instance text NOT NULL CHECK (length(instance) BETWEEN 1 AND 100),
  credential_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  -- Up to which hub sequence everything is in the cloud, with no gaps from 1.
  contiguous_sequence bigint NOT NULL DEFAULT 0 CHECK (contiguous_sequence >= 0)
);
CREATE INDEX hubs_by_restaurant ON hubs (restaurant_id);

-- The events of every restaurant, as each hub accepted them (ADR-005 and ADR-007). The key is
-- (restaurant_id, id): resending an event does not duplicate it. The sequence column is the order
-- of arrival in the cloud (not the commit order between concurrent transactions: to read "what is
-- new" use (hub_id, hub_sequence)); hub_sequence is the one its hub gave it.
CREATE TABLE events (
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  id text NOT NULL CHECK (length(id) = 26),
  hub_id text NOT NULL REFERENCES hubs (id),
  type text NOT NULL,
  aggregate_type text NOT NULL,
  aggregate_id text NOT NULL,
  hub_sequence bigint NOT NULL CHECK (hub_sequence >= 1),
  business_day date NOT NULL,
  received_at timestamptz NOT NULL,
  content jsonb NOT NULL,
  fingerprint text NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now(),
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  PRIMARY KEY (restaurant_id, id)
);
CREATE INDEX events_by_hub ON events (hub_id, hub_sequence);
CREATE INDEX events_by_day ON events (restaurant_id, business_day, type);
CREATE INDEX events_by_aggregate ON events (restaurant_id, aggregate_id);
CREATE TRIGGER events_append_only BEFORE UPDATE OR DELETE ON events
  FOR EACH ROW EXECUTE FUNCTION append_only();

-- An id that already existed arrived with different content: the stored one is not overwritten;
-- it is kept for review (ADR-007: conflicts are not discarded, a person resolves them).
CREATE TABLE divergent_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  event_id text NOT NULL,
  hub_id text NOT NULL REFERENCES hubs (id),
  content jsonb NOT NULL,
  fingerprint text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, event_id, fingerprint)
);
CREATE TRIGGER divergent_events_append_only BEFORE UPDATE OR DELETE ON divergent_events
  FOR EACH ROW EXECUTE FUNCTION append_only();

-- What the API can do. The role it connects with (faro_api, created by hand in Neon with its
-- password) is granted this role; it never bypasses row-level security. Roles are server-wide:
-- if it already exists, it is not created again.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'faro_data') THEN
    CREATE ROLE faro_data NOLOGIN NOBYPASSRLS;
  END IF;
END $$;
-- Whoever migrates can also switch to this role (the API does it in each restaurant transaction).
GRANT faro_data TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO faro_data;
GRANT SELECT, INSERT ON restaurants TO faro_data;
-- Only the columns the API changes: a bug cannot touch the rest.
GRANT SELECT, INSERT, UPDATE (used_at, hub_id) ON registration_codes TO faro_data;
GRANT SELECT, INSERT, UPDATE (credential_hash, revoked_at, contiguous_sequence) ON hubs TO faro_data;
GRANT SELECT, INSERT ON events, divergent_events TO faro_data;

-- Row-level security: a restaurant's events are only seen and written inside a transaction
-- that stated which restaurant it is for (set_config('faro.restaurant_id', …, true)).
ALTER TABLE events ENABLE ROW LEVEL SECURITY;
ALTER TABLE divergent_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY events_of_restaurant ON events TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));
CREATE POLICY divergent_events_of_restaurant ON divergent_events TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));
`

// The owner's panel (task 1.11c-1, docs/PANEL.md): restaurant slug, hub heartbeat, the orders each
// event touches, the hub's read-only snapshots, the people who can sign in to the panel, panel
// sessions and sign-in attempts.
const panel = `
-- The short name the panel asks for at sign-in (\`la-spritzzeria\`). The existing restaurants get
-- one from their name, without accents, in lowercase with dashes; a repeated one carries the end
-- of its id. The API always gives one (createRestaurant); without it a restaurant has no panel.
ALTER TABLE restaurants ADD COLUMN slug text;
WITH base AS (
  SELECT id, created_at,
    coalesce(nullif(trim(both '-' from left(regexp_replace(lower(translate(name,
      'ÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇáàäâãéèëêíìïîóòöôõúùüûñç',
      'AAAAAEEEEIIIIOOOOOUUUUNCaaaaaeeeeiiiiooooouuuunc')), '[^a-z0-9]+', '-', 'g'), 50)), ''),
      'restaurante') AS slug
  FROM restaurants
), numbered AS (
  SELECT id, slug, row_number() OVER (PARTITION BY slug ORDER BY created_at, id) AS n FROM base
)
UPDATE restaurants r
SET slug = CASE WHEN n.n = 1 THEN n.slug ELSE n.slug || '-' || lower(right(r.id, 6)) END
FROM numbered n WHERE n.id = r.id;
ALTER TABLE restaurants ADD CONSTRAINT restaurants_slug_key UNIQUE (slug);
ALTER TABLE restaurants ADD CONSTRAINT restaurants_slug_format
  CHECK (length(slug) <= 60 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$');

-- Heartbeat: when the hub last called, and up to which sequence it has (what is missing in the
-- cloud is hub_max_sequence minus contiguous_sequence).
ALTER TABLE hubs ADD COLUMN last_seen_at timestamptz;
ALTER TABLE hubs ADD COLUMN hub_max_sequence bigint CHECK (hub_max_sequence >= 0);
CREATE INDEX hubs_by_location ON hubs (restaurant_id, location_id);

-- The orders (aggregates) each event touches, as in the hub: moving items or merging tables
-- touches several (\`ordersOf()\` of @pos/sync). Reports read an order's events from here.
CREATE TABLE event_aggregates (
  restaurant_id text NOT NULL,
  event_id text NOT NULL,
  aggregate_id text NOT NULL,
  hub_id text NOT NULL REFERENCES hubs (id),
  hub_sequence bigint NOT NULL CHECK (hub_sequence >= 1),
  PRIMARY KEY (restaurant_id, aggregate_id, event_id),
  FOREIGN KEY (restaurant_id, event_id) REFERENCES events (restaurant_id, id)
);
CREATE TRIGGER event_aggregates_append_only BEFORE UPDATE OR DELETE ON event_aggregates
  FOR EACH ROW EXECUTE FUNCTION append_only();
-- The events already stored carry their full content: aggregate_id, related and affects.
INSERT INTO event_aggregates (restaurant_id, event_id, aggregate_id, hub_id, hub_sequence)
SELECT e.restaurant_id, e.id, a.aggregate_id, e.hub_id, e.hub_sequence
FROM events e
CROSS JOIN LATERAL (
  SELECT e.aggregate_id
  UNION
  SELECT x #>> '{}' FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(e.content -> 'related') = 'array' THEN e.content -> 'related' ELSE '[]' END
  ) x WHERE jsonb_typeof(x) = 'string'
  UNION
  SELECT x #>> '{}' FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(e.content -> 'affects') = 'array' THEN e.content -> 'affects' ELSE '[]' END
  ) x WHERE jsonb_typeof(x) = 'string'
) a (aggregate_id)
WHERE a.aggregate_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'
ON CONFLICT DO NOTHING;

-- A register shift's charges (payments, voids and refunds), as the hub looks them up.
CREATE INDEX events_by_shift ON events (restaurant_id, (content #>> '{data,register_shift_id}'))
  WHERE type IN ('PaymentRecorded', 'PaymentVoided', 'RefundRecorded');

-- The last read-only snapshot of each thing that still lives in the hub (catalog, config,
-- people, roles), per restaurant and location.
CREATE TABLE snapshots (
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  location_id text NOT NULL CHECK (length(location_id) = 26),
  kind text NOT NULL CHECK (kind IN ('catalog', 'config', 'people', 'roles', 'remote_users')),
  fingerprint text NOT NULL,
  content jsonb NOT NULL,
  hub_id text NOT NULL REFERENCES hubs (id),
  uploaded_at timestamptz NOT NULL,
  PRIMARY KEY (restaurant_id, location_id, kind)
);

-- Who can sign in to the panel (ADR-013, amendment of 29-oct-2026): active people with a username
-- and password whose role has remote_access. Replaced whole with each snapshot.
CREATE TABLE remote_users (
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  location_id text NOT NULL CHECK (length(location_id) = 26),
  user_id text NOT NULL CHECK (length(user_id) = 26),
  username text NOT NULL,
  name text NOT NULL,
  verifier text NOT NULL,
  permissions text[] NOT NULL,
  PRIMARY KEY (restaurant_id, location_id, user_id),
  UNIQUE (restaurant_id, location_id, username)
);

-- A panel session: the cookie carries id.secret; only the secret's SHA-256 is stored, and the
-- fingerprint of the verifier it signed in with (another password ends the session).
CREATE TABLE panel_sessions (
  id text PRIMARY KEY CHECK (length(id) = 26),
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  user_id text NOT NULL,
  secret_hash text NOT NULL,
  verifier_fingerprint text NOT NULL,
  created_at timestamptz NOT NULL,
  last_used_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX panel_sessions_by_user ON panel_sessions (restaurant_id, user_id);

-- Failed panel sign-ins, per user and per IP: a wait that grows with each failure.
CREATE TABLE panel_attempts (
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  key text NOT NULL CHECK (length(key) BETWEEN 1 AND 200),
  failures integer NOT NULL CHECK (failures >= 0),
  last_failure_at timestamptz NOT NULL,
  blocked_until timestamptz NOT NULL,
  PRIMARY KEY (restaurant_id, key)
);

-- The cookie only brings the session id: this says which restaurant it is from (and nothing
-- else), so the rest is read under that restaurant's row-level security.
CREATE FUNCTION panel_session_restaurant(session_id text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT restaurant_id FROM panel_sessions WHERE id = session_id $$;
REVOKE ALL ON FUNCTION panel_session_restaurant(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION panel_session_restaurant(text) TO faro_data;

-- A hub's credential fingerprint is not read by the API role: the credential is checked through
-- this function, which returns only the active hub that owns it.
REVOKE SELECT ON hubs FROM faro_data;
GRANT SELECT (id, restaurant_id, location_id, name, instance, created_at, revoked_at,
              contiguous_sequence, last_seen_at, hub_max_sequence) ON hubs TO faro_data;
CREATE FUNCTION hub_by_credential(hash text)
  RETURNS TABLE (id text, restaurant_id text, location_id text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT h.id, h.restaurant_id, h.location_id FROM hubs h
        WHERE h.credential_hash = hash AND h.revoked_at IS NULL $$;
REVOKE ALL ON FUNCTION hub_by_credential(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hub_by_credential(text) TO faro_data;

GRANT UPDATE (last_seen_at, hub_max_sequence) ON hubs TO faro_data;
GRANT SELECT, INSERT ON event_aggregates TO faro_data;
GRANT SELECT, INSERT, UPDATE (fingerprint, content, hub_id, uploaded_at) ON snapshots TO faro_data;
GRANT SELECT, INSERT, DELETE ON remote_users TO faro_data;
GRANT SELECT, INSERT, UPDATE (last_used_at, revoked_at) ON panel_sessions TO faro_data;
-- Old attempts (more than a day without failures) are cleared when signing in.
GRANT SELECT, INSERT, DELETE, UPDATE (failures, last_failure_at, blocked_until) ON panel_attempts TO faro_data;

ALTER TABLE event_aggregates ENABLE ROW LEVEL SECURITY;
ALTER TABLE snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE remote_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE panel_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE panel_attempts ENABLE ROW LEVEL SECURITY;
CREATE POLICY event_aggregates_of_restaurant ON event_aggregates TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));
CREATE POLICY snapshots_of_restaurant ON snapshots TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));
CREATE POLICY remote_users_of_restaurant ON remote_users TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));
CREATE POLICY panel_sessions_of_restaurant ON panel_sessions TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));
CREATE POLICY panel_attempts_of_restaurant ON panel_attempts TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));
`

// A register PC from the cloud (task 1.12, ADR-018): accounts with an email for whoever
// administers, the full copy of each location's data and the chain of hubs of a location.
const accounts = `
-- Whoever administers one or more restaurants signs in with an email that is unique in all of
-- Faro. Only the password's scrypt verifier is stored. A Faro admin creates the account with a
-- temporary password (must_change_password) and restores it the same way.
CREATE TABLE accounts (
  id text PRIMARY KEY CHECK (length(id) = 26),
  email text NOT NULL UNIQUE
    CHECK (length(email) BETWEEN 3 AND 254 AND email = lower(email) AND email ~ '^[^[:space:]@]+@[^[:space:]@]+$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  password_hash text NOT NULL,
  must_change_password boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  password_changed_at timestamptz NOT NULL DEFAULT now()
);

-- The restaurants an account administers (all their locations). Taking it away is revoking it.
CREATE TABLE account_restaurants (
  account_id text NOT NULL REFERENCES accounts (id),
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  PRIMARY KEY (account_id, restaurant_id)
);
CREATE INDEX account_restaurants_by_restaurant ON account_restaurants (restaurant_id);

-- What a good sign-in gives: a ticket that lasts minutes, to choose the location and register the
-- register PC. Only its SHA-256 is stored; registering a hub uses it up.
CREATE TABLE account_tickets (
  hash text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts (id),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  hub_id text
);
CREATE INDEX account_tickets_by_account ON account_tickets (account_id);

-- Failed account sign-ins, per email and per IP: a wait that grows with each failure.
CREATE TABLE account_attempts (
  key text PRIMARY KEY CHECK (length(key) BETWEEN 1 AND 300),
  failures integer NOT NULL CHECK (failures >= 0),
  last_failure_at timestamptz NOT NULL,
  blocked_until timestamptz NOT NULL
);

-- The full copy of a location's data, as its hub has it: menu, floor plan, configuration,
-- stations, printers, card terminals, staff and roles, with the PINs and passwords only as
-- scrypt verifiers. A new register PC of the location starts from here.
CREATE TABLE location_copies (
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  location_id text NOT NULL CHECK (length(location_id) = 26),
  fingerprint text NOT NULL,
  content jsonb NOT NULL,
  hub_id text NOT NULL REFERENCES hubs (id),
  uploaded_at timestamptz NOT NULL,
  PRIMARY KEY (restaurant_id, location_id)
);

-- A location's hubs form a chain: a new register PC replaces the previous one (revoked) and goes on
-- with its sequence, from the last one the cloud had with no gaps (start_sequence).
ALTER TABLE hubs ADD COLUMN predecessor_id text REFERENCES hubs (id);
ALTER TABLE hubs ADD COLUMN start_sequence bigint NOT NULL DEFAULT 0 CHECK (start_sequence >= 0);
ALTER TABLE hubs ADD COLUMN account_id text REFERENCES accounts (id);

GRANT SELECT, INSERT, UPDATE (name, password_hash, must_change_password, password_changed_at)
  ON accounts TO faro_data;
GRANT SELECT, INSERT, UPDATE (revoked_at) ON account_restaurants TO faro_data;
GRANT SELECT, INSERT, UPDATE (used_at, hub_id) ON account_tickets TO faro_data;
GRANT SELECT, INSERT, DELETE, UPDATE (failures, last_failure_at, blocked_until)
  ON account_attempts TO faro_data;
GRANT SELECT, INSERT, UPDATE (fingerprint, content, hub_id, uploaded_at) ON location_copies TO faro_data;
GRANT SELECT (predecessor_id, start_sequence, account_id) ON hubs TO faro_data;

ALTER TABLE location_copies ENABLE ROW LEVEL SECURITY;
CREATE POLICY location_copies_of_restaurant ON location_copies TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));
`

// One way to sign in (task 1.15, ADR-019): everyone but the waiters has a Faro account, the same
// one at the register, in the panel and to install a PC. An account is a member of one or more
// restaurants, with the person it is in each one.
const members = `
-- An account's membership in a restaurant: the person (user_id) it is there, who created it (Faro,
-- or that restaurant's register PC) and since when it is confirmed. A register PC that gives a
-- person an email that already had an account leaves it unconfirmed until that person signs in
-- once with their Faro password there: an account is never linked by its email alone.
ALTER TABLE account_restaurants ADD COLUMN user_id text
  CHECK (user_id IS NULL OR length(user_id) = 26);
ALTER TABLE account_restaurants ADD COLUMN source text NOT NULL DEFAULT 'faro'
  CHECK (source IN ('faro', 'hub'));
ALTER TABLE account_restaurants ADD COLUMN confirmed_at timestamptz;
UPDATE account_restaurants SET confirmed_at = created_at;
CREATE UNIQUE INDEX account_restaurants_by_user ON account_restaurants (restaurant_id, user_id)
  WHERE user_id IS NOT NULL AND revoked_at IS NULL;
GRANT UPDATE (user_id, source, confirmed_at) ON account_restaurants TO faro_data;

-- Who has a Faro account in each location and with which permissions (the hub's «members»
-- snapshot, replaced whole with each one). No verifier: the panel checks the account's own password.
CREATE TABLE restaurant_members (
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  location_id text NOT NULL CHECK (length(location_id) = 26),
  user_id text NOT NULL CHECK (length(user_id) = 26),
  email text NOT NULL CHECK (length(email) BETWEEN 3 AND 254 AND email = lower(email)),
  name text NOT NULL,
  permissions text[] NOT NULL,
  PRIMARY KEY (restaurant_id, location_id, user_id)
);
CREATE INDEX restaurant_members_by_email ON restaurant_members (email);
GRANT SELECT, INSERT, DELETE ON restaurant_members TO faro_data;
ALTER TABLE restaurant_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY restaurant_members_of_restaurant ON restaurant_members TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));

-- A panel session opened with an account (ADR-019): its password, not a location's verifier, keeps
-- it alive, and it stays in the location where it was opened (location_id). Without account_id it
-- is one opened with a username from before.
ALTER TABLE panel_sessions ADD COLUMN account_id text REFERENCES accounts (id);
ALTER TABLE panel_sessions ADD COLUMN location_id text CHECK (location_id IS NULL OR length(location_id) = 26);

ALTER TABLE snapshots DROP CONSTRAINT snapshots_kind_check;
ALTER TABLE snapshots ADD CONSTRAINT snapshots_kind_check
  CHECK (kind IN ('catalog', 'config', 'people', 'roles', 'remote_users', 'members'));
`

const remoteActions = `
-- The panel's actions on the location (task 1.11d, ADR-020): each command the cloud sent to the
-- register PC through its channel, who asked, until when it is valid and how it ended. The hub is
-- the one that decides (status applied or rejected, with its reason); not_delivered: the location
-- had no connection and nothing was sent. A command still «sent» after expires_at was not applied
-- in time: the panel shows it as expired (computed when read, no timer).
CREATE TABLE remote_commands (
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  id text NOT NULL CHECK (length(id) = 26),
  location_id text NOT NULL CHECK (length(location_id) = 26),
  kind text NOT NULL CHECK (kind IN ('product_availability', 'close_sessions', 'block_user',
                                     'unblock_user', 'authorization_decision')),
  data jsonb NOT NULL,
  requested_by text NOT NULL CHECK (length(requested_by) = 26),
  requested_by_name text NOT NULL CHECK (length(requested_by_name) <= 120),
  session_id text NOT NULL CHECK (length(session_id) = 26),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('sent', 'not_delivered', 'applied', 'rejected')),
  reason text CHECK (reason IS NULL OR length(reason) <= 60),
  message text CHECK (message IS NULL OR length(message) <= 300),
  hub_id text REFERENCES hubs (id),
  finished_at timestamptz,
  PRIMARY KEY (restaurant_id, id)
);
CREATE INDEX remote_commands_recent ON remote_commands (restaurant_id, location_id, created_at DESC);
GRANT SELECT, INSERT, UPDATE (status, reason, message, hub_id, finished_at) ON remote_commands TO faro_data;
ALTER TABLE remote_commands ENABLE ROW LEVEL SECURITY;
CREATE POLICY remote_commands_of_restaurant ON remote_commands TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));

-- A waiter's request for a remote authorization (void what was sent, cancel, discount, comp, pass
-- the table), as the hub uploads it: created and each time its status changes. The hub is the
-- authority: it issues the approval, and decides when the request expired or was canceled. A final
-- status is never changed back.
CREATE TABLE authorization_requests (
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  id text NOT NULL CHECK (length(id) = 26),
  location_id text NOT NULL CHECK (length(location_id) = 26),
  hub_id text NOT NULL REFERENCES hubs (id),
  action text NOT NULL CHECK (action IN ('void_sent_item', 'cancel_order', 'apply_discount',
                                         'comp', 'reassign_table')),
  aggregate_id text NOT NULL CHECK (length(aggregate_id) = 26),
  summary jsonb NOT NULL,
  requested_by text NOT NULL CHECK (length(requested_by) = 26),
  requested_by_name text NOT NULL CHECK (length(requested_by_name) <= 120),
  device_name text NOT NULL CHECK (length(device_name) <= 80),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'canceled', 'expired')),
  decided_by text CHECK (decided_by IS NULL OR length(decided_by) = 26),
  decided_by_name text CHECK (decided_by_name IS NULL OR length(decided_by_name) <= 120),
  decided_at timestamptz,
  reason text CHECK (reason IS NULL OR length(reason) <= 200),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (restaurant_id, id)
);
CREATE INDEX authorization_requests_recent
  ON authorization_requests (restaurant_id, location_id, created_at DESC);
GRANT SELECT, INSERT, UPDATE (status, decided_by, decided_by_name, decided_at, reason, updated_at)
  ON authorization_requests TO faro_data;
ALTER TABLE authorization_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY authorization_requests_of_restaurant ON authorization_requests TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));
`

// The cloud owns the restaurant's data (task 1.11b, ADR-021): the menu, the configuration, the
// staff and roles, and each location's floor plan, printers and card terminals. Each record is a
// row of the hub's table of the same name (`content`, without its id, restaurant and version);
// every change takes the next number of the restaurant's counter and leaves its history.
const records = `
CREATE TABLE record_counters (
  restaurant_id text PRIMARY KEY REFERENCES restaurants (id),
  version bigint NOT NULL DEFAULT 0 CHECK (version >= 0)
);

-- The location's records have it (floor plan, printers, card terminals); the restaurant's do not.
CREATE TABLE records (
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  entity text NOT NULL CHECK (entity IN ('restaurants', 'locations', 'zones', 'dining_tables',
    'floor_plan_elements', 'roles', 'role_permissions', 'users', 'user_credentials', 'taxes',
    'stations', 'categories', 'products', 'variants', 'modifier_groups',
    'product_modifier_groups', 'modifiers', 'product_stations', 'printers', 'card_terminals')),
  id text NOT NULL CHECK (length(id) = 26),
  location_id text CHECK (location_id IS NULL OR length(location_id) = 26),
  version bigint NOT NULL CHECK (version > 0),
  content jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (restaurant_id, entity, id)
);
-- What a hub downloads: everything after the last version it has.
CREATE INDEX records_by_version ON records (restaurant_id, version);

-- Each change of a record, as it was and as it ended up: who, from where and when. Only added.
CREATE TABLE record_changes (
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  version bigint NOT NULL CHECK (version > 0),
  entity text NOT NULL,
  id text NOT NULL CHECK (length(id) = 26),
  location_id text CHECK (location_id IS NULL OR length(location_id) = 26),
  before jsonb,
  after jsonb NOT NULL,
  user_id text CHECK (user_id IS NULL OR length(user_id) = 26),
  -- panel: an edit from the panel; hub: one the register forwarded; copy: brought from a hub's copy
  -- (the migration, or a hub from before 1.11b); system: the cloud itself.
  origin text NOT NULL CHECK (origin IN ('panel', 'hub', 'copy', 'system')),
  hub_id text REFERENCES hubs (id),
  done_at timestamptz NOT NULL,
  PRIMARY KEY (restaurant_id, version)
);
CREATE INDEX record_changes_of_record ON record_changes (restaurant_id, entity, id, version);
CREATE TRIGGER record_changes_append_only BEFORE UPDATE OR DELETE ON record_changes
  FOR EACH ROW EXECUTE FUNCTION append_only();

-- The product photos (R2, docs/integraciones/cloudflare-fotos.md): the bucket is never listed;
-- this is the manifest. The name is the content's fingerprint (the same as in the hub).
CREATE TABLE photos (
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  name text NOT NULL CHECK (name ~ '^[a-f0-9]{24}\\.(webp|jpg|png)$'),
  bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 1048576),
  etag text NOT NULL CHECK (length(etag) BETWEEN 1 AND 200),
  uploaded_at timestamptz NOT NULL,
  hub_id text REFERENCES hubs (id),
  user_id text CHECK (user_id IS NULL OR length(user_id) = 26),
  PRIMARY KEY (restaurant_id, name)
);

GRANT SELECT, INSERT, UPDATE (version) ON record_counters TO faro_data;
GRANT SELECT, INSERT, UPDATE (location_id, version, content, updated_at) ON records TO faro_data;
GRANT SELECT, INSERT ON record_changes TO faro_data;
GRANT SELECT, INSERT ON photos TO faro_data;

ALTER TABLE record_counters ENABLE ROW LEVEL SECURITY;
CREATE POLICY record_counters_of_restaurant ON record_counters TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));
ALTER TABLE records ENABLE ROW LEVEL SECURITY;
CREATE POLICY records_of_restaurant ON records TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));
ALTER TABLE record_changes ENABLE ROW LEVEL SECURITY;
CREATE POLICY record_changes_of_restaurant ON record_changes TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));
ALTER TABLE photos ENABLE ROW LEVEL SECURITY;
CREATE POLICY photos_of_restaurant ON photos TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));
`

const reportDays = `
-- Each business day's report summary per location (task 1.11c-3, docs/KPIS.md#sumar-períodos):
-- what the hub's report code gives for that day before its last step, so that any period is the
-- sum of its days. The version goes up with each event that can change the day (its own, or a later
-- one of an order or a shift the day read); the summary is good while computed_version = version
-- and it was computed with the current summary_format (the code) and configuration.
CREATE TABLE report_days (
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  location_id text NOT NULL CHECK (length(location_id) = 26),
  business_day date NOT NULL,
  version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
  computed_version bigint CHECK (computed_version IS NULL OR computed_version >= 1),
  summary_format integer,
  summary jsonb,
  computed_at timestamptz,
  PRIMARY KEY (restaurant_id, location_id, business_day)
);
GRANT SELECT, INSERT, UPDATE (version, computed_version, summary_format, summary, computed_at)
  ON report_days TO faro_data;
ALTER TABLE report_days ENABLE ROW LEVEL SECURITY;
CREATE POLICY report_days_of_restaurant ON report_days TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));

-- Every day that already has events, still without a summary: they are computed when asked for.
INSERT INTO report_days (restaurant_id, location_id, business_day)
SELECT DISTINCT e.restaurant_id, h.location_id, e.business_day
FROM events e JOIN hubs h ON h.id = e.hub_id
ON CONFLICT DO NOTHING;
`

const signInFailures = `
-- The failed sign-ins of each register PC (task «Caja y dinero», cierre de pendientes): what the
-- hub keeps in its own sign_in_failures, for the panel of whoever closes the register or reads the
-- reports. Never what was typed: who it was for (label), the person if the hub knew them, the
-- device and whether it locked them for a while. Rows are only appended (the same id twice is
-- the same row: the hub resends what it did not hear confirmed).
CREATE TABLE sign_in_failures (
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  id text NOT NULL CHECK (length(id) = 26),
  location_id text NOT NULL CHECK (length(location_id) = 26),
  hub_id text NOT NULL REFERENCES hubs (id),
  at timestamptz NOT NULL,
  business_day date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('pin', 'password')),
  user_id text CHECK (user_id IS NULL OR length(user_id) = 26),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  device_id text CHECK (device_id IS NULL OR length(device_id) = 26),
  device_name text CHECK (device_name IS NULL OR length(device_name) <= 80),
  locked boolean NOT NULL,
  received_at timestamptz NOT NULL,
  PRIMARY KEY (restaurant_id, id)
);
CREATE INDEX sign_in_failures_by_day
  ON sign_in_failures (restaurant_id, location_id, business_day, at DESC);
GRANT SELECT, INSERT ON sign_in_failures TO faro_data;
ALTER TABLE sign_in_failures ENABLE ROW LEVEL SECURITY;
CREATE POLICY sign_in_failures_of_restaurant ON sign_in_failures TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));
`

const faroSettings = `
-- Faro's own settings, the same for every restaurant (not a restaurant's data, so no row-level
-- security): today the WhatsApp number of Faro's support, which the screens show where they say
-- «avisa a Faro». Set by the admin console (\`admin support-whatsapp\`); an empty value is unset.
CREATE TABLE faro_settings (
  name text PRIMARY KEY CHECK (length(name) BETWEEN 1 AND 60),
  value text NOT NULL CHECK (length(value) <= 500),
  updated_at timestamptz NOT NULL
);
GRANT SELECT, INSERT, UPDATE (value, updated_at) ON faro_settings TO faro_data;
`

const inventory = `
-- The inventory's records (tasks 2.1 and 2.2, ADR-022) live next to the others, but no hub
-- downloads them. Only the list grows: the Worker from before goes on writing what it wrote.
ALTER TABLE records DROP CONSTRAINT records_entity_check;
ALTER TABLE records ADD CONSTRAINT records_entity_check CHECK (entity IN ('restaurants',
  'locations', 'zones', 'dining_tables', 'floor_plan_elements', 'roles', 'role_permissions',
  'users', 'user_credentials', 'taxes', 'stations', 'categories', 'products', 'variants',
  'modifier_groups', 'product_modifier_groups', 'modifiers', 'product_stations', 'printers',
  'card_terminals', 'inventory_settings', 'ingredients', 'warehouses', 'station_warehouses',
  'recipes'));

-- What moved each ingredient of each warehouse, only added: a mistake is another movement.
-- Quantities in thousandths of the ingredient's unit; money in hundredths of a peso; the average
-- as an exact fraction (docs/DINERO.md, «Inventario»). Each row keeps how the stock ended up.
CREATE TABLE stock_movements (
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  -- The restaurant's own count, 1, 2, 3… (under its lock): no one sees how much the others move.
  sequence bigint NOT NULL CHECK (sequence > 0),
  location_id text NOT NULL CHECK (length(location_id) = 26),
  warehouse_id text NOT NULL CHECK (length(warehouse_id) = 26),
  ingredient_id text NOT NULL CHECK (length(ingredient_id) = 26),
  -- Tasks 2.1 and 2.2 write the first three; the rest are for 2.3 and 2.4.
  type text NOT NULL CHECK (type IN ('initial', 'adjustment', 'cost_adjustment', 'consumption',
    'return', 'waste', 'purchase', 'transfer', 'internal_use', 'count')),
  quantity bigint NOT NULL,
  value bigint NOT NULL,
  -- What a purchase (2.4) really cost: not its value when it covers a negative stock.
  cost bigint CHECK (cost IS NULL OR cost >= 0),
  quantity_after bigint NOT NULL,
  value_after bigint NOT NULL,
  average_n bigint CHECK (average_n IS NULL OR average_n >= 0),
  average_d bigint CHECK (average_d IS NULL OR average_d > 0),
  reason text CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
  -- Where it came from: something done on the panel (its id is made by the screen), an order's
  -- event, a purchase… The same source never moves the same stock twice.
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 40),
  source_id text NOT NULL CHECK (length(source_id) = 26),
  user_id text CHECK (user_id IS NULL OR length(user_id) = 26),
  at timestamptz NOT NULL,
  saved_at timestamptz NOT NULL,
  PRIMARY KEY (restaurant_id, sequence),
  UNIQUE (restaurant_id, source, source_id, type, warehouse_id, ingredient_id),
  CHECK ((average_n IS NULL) = (average_d IS NULL)),
  CHECK (type NOT IN ('adjustment', 'cost_adjustment') OR reason IS NOT NULL)
);
CREATE UNIQUE INDEX stock_movements_one_initial
  ON stock_movements (restaurant_id, warehouse_id, ingredient_id) WHERE type = 'initial';
CREATE INDEX stock_movements_of_ingredient
  ON stock_movements (restaurant_id, location_id, ingredient_id, sequence DESC);
CREATE TRIGGER stock_movements_append_only BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION append_only();

-- What there is now, so that reading it does not walk the movements: the last movement's result,
-- written in the same transaction.
CREATE TABLE stock_balances (
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  warehouse_id text NOT NULL CHECK (length(warehouse_id) = 26),
  ingredient_id text NOT NULL CHECK (length(ingredient_id) = 26),
  location_id text NOT NULL CHECK (length(location_id) = 26),
  quantity bigint NOT NULL,
  value bigint NOT NULL,
  average_n bigint CHECK (average_n IS NULL OR average_n >= 0),
  average_d bigint CHECK (average_d IS NULL OR average_d > 0),
  -- The movement it comes from.
  sequence bigint NOT NULL,
  -- The last movement that said what it costs: with nothing left anywhere, the location's cost is
  -- the one recorded last, not the one of the warehouse that moved last.
  cost_sequence bigint,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (restaurant_id, warehouse_id, ingredient_id),
  CHECK ((average_n IS NULL) = (average_d IS NULL))
);

GRANT SELECT, INSERT ON stock_movements TO faro_data;
GRANT SELECT, INSERT, UPDATE (quantity, value, average_n, average_d, sequence, cost_sequence,
  updated_at)
  ON stock_balances TO faro_data;

ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
CREATE POLICY stock_movements_of_restaurant ON stock_movements TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));
ALTER TABLE stock_balances ENABLE ROW LEVEL SECURITY;
CREATE POLICY stock_balances_of_restaurant ON stock_balances TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));
`

const consumption = `
-- What the orders take from the stock (task 2.3, ADR-022). The movements of an order say which
-- line of which order they are of and, for whoever reads the history, what dish it was.
ALTER TABLE stock_movements
  ADD COLUMN order_id text CHECK (order_id IS NULL OR length(order_id) = 26),
  ADD COLUMN item_id text CHECK (item_id IS NULL OR length(item_id) = 26),
  -- 0 for what the event did as it was first known; 1, 2… for what an event that arrived late
  -- changed of it.
  ADD COLUMN part smallint NOT NULL DEFAULT 0 CHECK (part >= 0),
  ADD COLUMN dish text,
  ADD COLUMN units integer,
  ADD COLUMN table_id text,
  ADD COLUMN channel text,
  ADD COLUMN order_number integer,
  ADD CONSTRAINT stock_movements_of_line
    CHECK (source <> 'order' OR (order_id IS NOT NULL AND item_id IS NOT NULL));

-- The same source never moves the same stock twice: now an event moves it once per line. The
-- constraint had no name of its own.
DO $$
DECLARE old text;
BEGIN
  SELECT conname INTO STRICT old FROM pg_constraint
    WHERE conrelid = 'stock_movements'::regclass AND contype = 'u';
  EXECUTE format('ALTER TABLE stock_movements DROP CONSTRAINT %I', old);
END $$;
CREATE UNIQUE INDEX stock_movements_once ON stock_movements
  (restaurant_id, source, source_id, type, warehouse_id, ingredient_id, coalesce(item_id, ''), part);
-- Which stocks someone has written by hand: the sales may move one before anyone says what there is.
CREATE INDEX stock_movements_by_hand ON stock_movements
  (restaurant_id, location_id, ingredient_id, warehouse_id, sequence) WHERE source <> 'order';
-- The history of an ingredient shows only these if asked: few among thousands of sales.
CREATE INDEX stock_movements_not_sold ON stock_movements
  (restaurant_id, location_id, ingredient_id, sequence) WHERE type IN ('return', 'waste');

-- The orders whose events may have moved the stock and are still to be calculated: written in the
-- same transaction that stores the events, deleted in the one that records their movements. If the
-- calculation fails they stay, with when to try again: receiving events never waits for it.
CREATE TABLE stock_queue (
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  id bigint GENERATED ALWAYS AS IDENTITY,
  location_id text NOT NULL,
  order_id text NOT NULL,
  added_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  retry_at timestamptz NOT NULL,
  -- A code, never a row's values. 'before_activation' is not a failure: the order arrived with the
  -- inventory on and a time from before, and took nothing. It stays, never due, for the panel to say.
  error text CHECK (error IS NULL OR length(error) <= 100),
  PRIMARY KEY (restaurant_id, id)
);
CREATE INDEX stock_queue_of_location ON stock_queue (restaurant_id, location_id, retry_at);
-- If the notes of a batch could not be written, its events are stored anyway: from which of the
-- hub's numbers on the orders are still to be noted.
ALTER TABLE hubs ADD COLUMN stock_missed_from bigint;
GRANT SELECT (stock_missed_from), UPDATE (stock_missed_from) ON hubs TO faro_data;

-- The recipes as they were at some moment: the current ones, minus what changed since.
CREATE INDEX record_changes_by_time ON record_changes (restaurant_id, done_at);

GRANT SELECT, INSERT, DELETE, UPDATE (attempts, retry_at, error) ON stock_queue TO faro_data;
ALTER TABLE stock_queue ENABLE ROW LEVEL SECURITY;
CREATE POLICY stock_queue_of_restaurant ON stock_queue TO faro_data
  USING (restaurant_id = current_setting('faro.restaurant_id', true))
  WITH CHECK (restaurant_id = current_setting('faro.restaurant_id', true));
`

export const CLOUD_MIGRATIONS: readonly CloudMigration[] = [
  { version: 1, name: 'initial', sql: initial },
  { version: 2, name: 'panel', sql: panel },
  { version: 3, name: 'accounts', sql: accounts },
  { version: 4, name: 'members', sql: members },
  { version: 5, name: 'remote_actions', sql: remoteActions },
  // 6 and 7 are other branches' (they are applied by number, whatever the order: see `migrate`).
  { version: 8, name: 'records', sql: records, data: importAllCopies },
  { version: 9, name: 'report_days', sql: reportDays },
  { version: 10, name: 'sign_in_failures', sql: signInFailures },
  // 11 is another branch's (the runner accepts the gap).
  { version: 12, name: 'faro_settings', sql: faroSettings },
  { version: 13, name: 'inventory', sql: inventory, data: grantInventoryToAdmins },
  { version: 14, name: 'consumption', sql: consumption },
]

/** 64-bit FNV-1a fingerprint of the SQL (the same idea as in `@pos/db`). */
export function sqlFingerprint(sql: string): string {
  let hash = 0xcbf29ce484222325n
  for (const byte of new TextEncoder().encode(sql)) {
    hash ^= BigInt(byte)
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn
  }
  return hash.toString(16).padStart(16, '0')
}

const CREATE_REGISTRY = `
  CREATE TABLE IF NOT EXISTS migrations (
    version integer PRIMARY KEY,
    name text NOT NULL,
    fingerprint text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )
`

/**
 * Applies the missing migrations, each in its own transaction. Fails if an applied one changed.
 * Returns the applied versions.
 */
export async function migrate(
  sql: Sql,
  migrations: readonly CloudMigration[] = CLOUD_MIGRATIONS,
): Promise<number[]> {
  // Increasing numbers from 1, without repeating one. A gap is allowed: branches developed at the
  // same time take their own numbers (6 and 7 in one, 8 in another, 9 in a third), and each is
  // applied once by its number, whichever arrives first (tasks 1.11b and 1.11c-3).
  migrations.forEach((m, i) => {
    const previous = migrations[i - 1]
    if (
      !Number.isSafeInteger(m.version) ||
      (previous ? m.version <= previous.version : m.version !== 1)
    )
      throw new Error(`Migrations must be numbered 1, 2, 3… in order: "${m.name}" is out of order`)
  })
  const byVersion = new Map(migrations.map((m) => [m.version, m] as const))
  await sql.query(CREATE_REGISTRY)
  const appliedMigrations = await sql.query<{ version: number; name: string; fingerprint: string }>(
    'SELECT version, name, fingerprint FROM migrations ORDER BY version',
  )
  for (const row of appliedMigrations) {
    const m = byVersion.get(row.version)
    if (m && sqlFingerprint(m.sql) !== row.fingerprint)
      throw new Error(
        `Migration ${row.version} ("${row.name}") changed after it was applied. Published migrations are not edited: create a new one.`,
      )
  }
  const doneVersions: number[] = []
  for (const m of migrations) {
    const applied = await sql.transaction(async (tx) => {
      // The registry is locked: two concurrent processes do not apply the same migration.
      await tx.query('LOCK TABLE migrations IN EXCLUSIVE MODE')
      const [row] = await tx.query('SELECT 1 FROM migrations WHERE version = $1', [m.version])
      if (row) return false
      await tx.execute(m.sql)
      if (m.data) await m.data(tx)
      await tx.query('INSERT INTO migrations (version, name, fingerprint) VALUES ($1, $2, $3)', [
        m.version,
        m.name,
        sqlFingerprint(m.sql),
      ])
      return true
    })
    if (applied) doneVersions.push(m.version)
  }
  return doneVersions
}
