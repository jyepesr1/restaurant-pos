// Closing of phase 1 (sync, hub and cloud). Two changes:
//
// 1. Task 1.15, fourth review (Codex): migration 0005 started marking the sessions opened with a
// temporary password of this PC alone (`sessions.local_override`), but the sessions already open
// when a hub updated from version 4 stayed unmarked, so forgetting that password did not close
// them. Which password each one was opened with is not known: every session still open from
// before 0005 of someone who still has a temporary password of this PC is marked. At worst a
// session opened with the real password closes too, and its person signs in again.
//
// 2. An event may have several conflicts, one of each type (it stored a single one: a price that
//    did not match on a locked table went into the lock's words, and the register could not
//    filter it as a price). And a new type, `sold_out`: a product added while it was sold out,
//    from a device that did not know (the hub accepted it without a word). SQLite cannot change a
//    UNIQUE or CHECK constraint: the table is rebuilt with the same rows.
//
// Numbered 11: 10 is taken by a task developed at the same time (the runner accepts the gap).
export const sql = `
UPDATE sessions SET local_override = 1
WHERE closed_at IS NULL
  AND local_override = 0
  AND start < (SELECT applied_at FROM migrations WHERE version = 5)
  AND EXISTS (
    SELECT 1 FROM user_credentials c
    WHERE c.restaurant_id = sessions.restaurant_id AND c.user_id = sessions.user_id
      AND c.local_override IS NOT NULL
  );

CREATE TABLE conflicts_new (
  id TEXT NOT NULL PRIMARY KEY CHECK (length(id) = 26),
  restaurant_id TEXT NOT NULL REFERENCES restaurants (id),
  type TEXT NOT NULL CHECK (type IN ('duplicate_table', 'table_locked', 'item_not_found',
    'item_already_sent', 'item_already_voided', 'item_moved', 'order_closed', 'price_mismatch',
    'sold_out')),
  event_id TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  description TEXT NOT NULL,
  detected_at TEXT NOT NULL,
  resolved_at TEXT,
  resolution TEXT,
  UNIQUE (restaurant_id, event_id, type)
) STRICT;
INSERT INTO conflicts_new SELECT id, restaurant_id, type, event_id, aggregate_id, description,
  detected_at, resolved_at, resolution FROM conflicts;
DROP TABLE conflicts;
ALTER TABLE conflicts_new RENAME TO conflicts;
`
