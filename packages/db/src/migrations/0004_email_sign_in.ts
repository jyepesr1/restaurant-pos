// One way to sign in (task 1.15, ADR-019): everyone but the waiters signs in with the email and
// password of their Faro account; PINs are only for waiters and for the supervisor who authorizes.
//
// `user_credentials` is rebuilt (SQLite cannot make `pin_hash` nullable in place):
// - `email`: the person's Faro account (unique in all of Faro, lowercase). Unique among the
//   restaurant's current people. Whoever has one has no PIN and no username.
// - `pin_hash`/`pin_generated_at`: now optional. In the same pass the PIN of everyone who signs in
//   with a password is cleared: since ADR-019 only the supervisor authorizes with a PIN.
// - `account_link`: how the person's account stands with the cloud. `local`: no email (a waiter, or
//   someone from before ADR-019 who still signs in with a username); `pending`: created here with a
//   temporary password, waiting to go up; `linked`: the cloud's account, whose verifier this PC
//   keeps; `needs_confirmation`: the email already had an account, so the person must sign in once
//   with their Faro password (an account is never linked by its email alone).
// - `must_change_password`: a temporary password; the person must put their own.
// - `local_override`: a temporary password set without internet, valid only on this PC until the
//   cloud is reachable again (never travels in the copy).
// - `cloud_password_at`: when the cloud's password changed, as the cloud said it: the members
//   download only replaces a verifier with a newer one.
//
// `roles.system_key`: the hub recognizes the built-in roles by this key, not by their name, so
// «Administrador» can become «Administrador del sistema». Filled here from the names of before.
export const sql = `
DROP TRIGGER users_pin_validity;
DROP TRIGGER users_with_password_insert;
DROP TRIGGER users_with_password_update;
DROP INDEX pin_unique_among_current;
DROP INDEX username_unique_among_current;

CREATE TABLE user_credentials_new (
  user_id TEXT NOT NULL PRIMARY KEY REFERENCES users (id),
  restaurant_id TEXT NOT NULL REFERENCES restaurants (id),
  pin_hash TEXT,
  pin_generated_at TEXT,
  current INTEGER NOT NULL DEFAULT 1 CHECK (current IN (0, 1)),
  username TEXT
    CHECK (username IS NULL OR (length(username) BETWEEN 3 AND 40
      AND username = lower(username))),
  password_hash TEXT,
  password_changed_at TEXT,
  email TEXT
    CHECK (email IS NULL OR (length(email) BETWEEN 3 AND 254 AND email = lower(email)
      AND email = trim(email) AND email GLOB '?*@?*.?*' AND email NOT GLOB '*[ ]*')),
  account_link TEXT NOT NULL DEFAULT 'local'
    CHECK (account_link IN ('local', 'pending', 'linked', 'needs_confirmation')),
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1)),
  local_override TEXT,
  cloud_password_at TEXT,
  CHECK ((pin_hash IS NULL) = (pin_generated_at IS NULL)),
  -- Whoever has an email has neither a PIN nor a username (ADR-019).
  CHECK (email IS NULL OR (pin_hash IS NULL AND username IS NULL)),
  CHECK ((email IS NULL) = (account_link = 'local')),
  CHECK (local_override IS NULL OR email IS NOT NULL),
  -- Someone always has a way in: a PIN, an email or a username.
  CHECK (pin_hash IS NOT NULL OR email IS NOT NULL OR username IS NOT NULL)
) STRICT;

INSERT INTO user_credentials_new (user_id, restaurant_id, pin_hash, pin_generated_at, current,
  username, password_hash, password_changed_at)
SELECT user_id, restaurant_id,
  CASE WHEN username IS NULL THEN pin_hash END,
  CASE WHEN username IS NULL THEN pin_generated_at END,
  current, username, password_hash, password_changed_at
FROM user_credentials;

DROP TABLE user_credentials;
ALTER TABLE user_credentials_new RENAME TO user_credentials;

CREATE UNIQUE INDEX pin_unique_among_current ON user_credentials (restaurant_id, pin_hash)
  WHERE current = 1 AND pin_hash IS NOT NULL;
CREATE UNIQUE INDEX username_unique_among_current
  ON user_credentials (restaurant_id, username)
  WHERE current = 1 AND username IS NOT NULL;
CREATE UNIQUE INDEX email_unique_among_current
  ON user_credentials (restaurant_id, email)
  WHERE current = 1 AND email IS NOT NULL;

-- Archiving or reactivating a user carries their credential along.
CREATE TRIGGER users_pin_validity AFTER UPDATE OF active ON users
BEGIN UPDATE user_credentials SET current = NEW.active WHERE user_id = NEW.id; END;
-- A password goes with a username or an email: one without the other lets nobody in.
CREATE TRIGGER users_with_password_insert BEFORE INSERT ON user_credentials
WHEN (NEW.username IS NULL AND NEW.email IS NULL) <> (NEW.password_hash IS NULL)
BEGIN SELECT RAISE(ABORT, 'user_credentials: usuario y contraseña van juntos'); END;
CREATE TRIGGER users_with_password_update BEFORE UPDATE ON user_credentials
WHEN (NEW.username IS NULL AND NEW.email IS NULL) <> (NEW.password_hash IS NULL)
BEGIN SELECT RAISE(ABORT, 'user_credentials: usuario y contraseña van juntos'); END;

ALTER TABLE roles ADD COLUMN system_key TEXT
  CHECK (system_key IS NULL OR system_key IN ('admin', 'supervisor', 'cashier', 'reports', 'waiter'));
UPDATE roles SET system_key = CASE name
    WHEN 'Administrador' THEN 'admin'
    WHEN 'Cajero' THEN 'cashier'
    WHEN 'Reportes' THEN 'reports'
    WHEN 'Mesero' THEN 'waiter'
  END
WHERE system = 1 AND hidden = 0
  AND name IN ('Administrador', 'Cajero', 'Reportes', 'Mesero')
  AND id = (SELECT r.id FROM roles r WHERE r.restaurant_id = roles.restaurant_id
            AND r.system = 1 AND r.hidden = 0 AND r.name = roles.name
            ORDER BY r.created_at, r.id LIMIT 1);
CREATE UNIQUE INDEX roles_by_system_key ON roles (restaurant_id, system_key)
  WHERE system_key IS NOT NULL;
`
