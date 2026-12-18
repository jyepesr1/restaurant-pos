// Task «Caja y dinero» (Phase 1): the failed sign-in attempts stay recorded on the register PC so
// the register can warn about them (a wrong PIN, a wrong password, someone locked out for a while).
// What was typed is never kept: only who it was for (the name or email typed, or the person when
// the hub knows them), from which device, and whether it locked them. Rows are only appended.
//
// It is 0008 although this branch has no 0007: another branch worked at the same time takes 0007
// (the runner accepts the gap and applies each one once, by its number).
export const sql = `
CREATE TABLE sign_in_failures (
  restaurant_id TEXT NOT NULL REFERENCES restaurants (id),
  id TEXT NOT NULL CHECK (length(id) = 26),
  at TEXT NOT NULL,
  business_day TEXT NOT NULL CHECK (business_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  kind TEXT NOT NULL CHECK (kind IN ('pin', 'password')),
  user_id TEXT REFERENCES users (id),
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  device_id TEXT,
  locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
  PRIMARY KEY (restaurant_id, id)
) STRICT;
CREATE INDEX sign_in_failures_by_day ON sign_in_failures (restaurant_id, business_day, at);
CREATE TRIGGER sign_in_failures_no_update BEFORE UPDATE ON sign_in_failures
BEGIN SELECT RAISE(ABORT, 'sign_in_failures: los registros no se modifican'); END;
CREATE TRIGGER sign_in_failures_no_delete BEFORE DELETE ON sign_in_failures
BEGIN SELECT RAISE(ABORT, 'sign_in_failures: los registros no se borran'); END;
CREATE TRIGGER sign_in_failures_no_replace BEFORE INSERT ON sign_in_failures
WHEN EXISTS (SELECT 1 FROM sign_in_failures WHERE restaurant_id = NEW.restaurant_id AND id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'sign_in_failures: los registros no se reemplazan'); END;
`
