// A register PC from the cloud (task 1.12, ADR-018).
//
// `restaurants.pin_salt`: the salt of the PIN verifiers (scrypt). It is the same for all the
// restaurant's people, so a PIN can be looked up without knowing whose it is, and it travels in the
// location's copy: a new register PC accepts everyone's PIN of always without the old PC's key. The
// hub creates it on startup if it is missing.
//
// `hub_settings`: what this hub knows about itself that is not synced (from which business day it
// has the whole history, after being installed from the cloud).
//
// `events_contiguous_sequence`: a hub installed from the cloud has only part of the history, with
// the location's sequence numbers. The events it downloads (fingerprint `imported`) keep theirs,
// with gaps; its own go on right after the location's last one (`counters.sequence_start`), and
// from there with no gaps, as always (docs/SYNC.md).
export const sql = `
ALTER TABLE restaurants ADD COLUMN pin_salt TEXT
  CHECK (pin_salt IS NULL OR (length(pin_salt) BETWEEN 16 AND 64 AND pin_salt NOT GLOB '*[^A-Za-z0-9_-]*'));

CREATE TABLE hub_settings (
  restaurant_id TEXT NOT NULL REFERENCES restaurants (id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  value TEXT NOT NULL,
  PRIMARY KEY (restaurant_id, name)
) STRICT;

DROP TRIGGER events_contiguous_sequence;
CREATE TRIGGER events_contiguous_sequence BEFORE INSERT ON events
WHEN NEW.content_hash <> 'imported' AND NEW.sequence <> max(
  coalesce((SELECT max(sequence) FROM events WHERE restaurant_id = NEW.restaurant_id), 0),
  coalesce((SELECT value FROM counters WHERE restaurant_id = NEW.restaurant_id AND name = 'sequence_start'), 0)
) + 1
BEGIN SELECT RAISE(ABORT, 'events: la secuencia debe ser la siguiente, sin huecos'); END;
`
