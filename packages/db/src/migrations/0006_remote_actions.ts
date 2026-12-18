// Task 1.11d (ADR-020): the owner's panel acts on the location through the register PC.
// - A person can be blocked in the restaurant: their sessions close and they do not sign in, with
//   a PIN or with an email, until unblocked. Reversible and distinct from archiving. Who blocked,
//   when and why travel with the person (the copy and the cloud's `people`). The sessions the
//   block closed keep it (`closed_by_block`), so late events from before it are still reviewed.
// - `remote_commands`: every command the cloud sent through the channel, as it arrived, and how it
//   ended (the hub's record of the panel's actions; the result is reported until the cloud has it).
// - `remote_authorizations`: a waiter's request for a remote authorization, its 5 minutes, who
//   decided and the approval it gave (an `authorizations` row, as a PIN gives).
export const sql = `
ALTER TABLE users ADD COLUMN blocked_at TEXT;
ALTER TABLE users ADD COLUMN blocked_by TEXT REFERENCES users (id);
ALTER TABLE users ADD COLUMN blocked_reason TEXT
  CHECK (blocked_reason IS NULL OR length(blocked_reason) BETWEEN 1 AND 200);

CREATE TABLE remote_commands (
  id TEXT NOT NULL PRIMARY KEY CHECK (length(id) = 26),
  restaurant_id TEXT NOT NULL REFERENCES restaurants (id),
  kind TEXT NOT NULL,
  data TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  requested_by_name TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'received'
    CHECK (status IN ('received', 'applied', 'rejected')),
  reason TEXT,
  message TEXT,
  finished_at TEXT,
  reported_at TEXT
) STRICT;
CREATE INDEX remote_commands_unreported ON remote_commands (restaurant_id, reported_at)
  WHERE reported_at IS NULL AND status <> 'received';

CREATE TABLE remote_authorizations (
  id TEXT NOT NULL PRIMARY KEY CHECK (length(id) = 26),
  restaurant_id TEXT NOT NULL REFERENCES restaurants (id),
  session_id TEXT NOT NULL REFERENCES sessions (id),
  requested_by TEXT NOT NULL REFERENCES users (id),
  device_id TEXT NOT NULL REFERENCES devices (id),
  action TEXT NOT NULL CHECK (action IN ('void_sent_item', 'cancel_order', 'apply_discount',
                                         'comp', 'reassign_table')),
  aggregate_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  -- The order's last sequence when asked: if it changes before the event arrives, the approval
  -- no longer counts (what the panel showed is not what would be applied).
  order_sequence INTEGER NOT NULL DEFAULT 0 CHECK (order_sequence >= 0),
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'canceled', 'expired')),
  decided_by TEXT REFERENCES users (id),
  decided_by_name TEXT,
  decided_at TEXT,
  reason TEXT,
  authorization_id TEXT REFERENCES authorizations (id),
  updated_at TEXT NOT NULL,
  reported_at TEXT
) STRICT;
CREATE INDEX remote_authorizations_unreported ON remote_authorizations (restaurant_id, reported_at);

-- A session closed by a block says so: what was done in it before the block (offline) and
-- arrives later is reviewed, also once the person is unblocked (users.blocked_at is cleared then).
ALTER TABLE sessions ADD COLUMN closed_by_block INTEGER NOT NULL DEFAULT 0
  CHECK (closed_by_block IN (0, 1));

-- The approval a remote authorization gave names its request: the record says it came from the
-- panel and who decided (supervisor_id), not a PIN.
ALTER TABLE authorizations ADD COLUMN remote_request_id TEXT;
`
