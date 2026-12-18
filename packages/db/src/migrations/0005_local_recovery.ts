// Task 1.15, second review: a temporary password of this PC alone (`local_override`) has two
// origins, and only one of them may reach the cloud. Third review: the sessions opened with one
// are marked.
// - `staff`: whoever administers the staff gave it without internet. When the cloud is reachable
//   again it becomes the Faro one if the account is in no other restaurant (ADR-019).
// - `recovery`: `pnpm reset-admin` on this PC. It never leaves this PC: when the cloud is reachable
//   it is forgotten and the Faro password counts (Faro restores that one with `admin reset-password`).
// The ones that already exist have no known origin: before this migration both the staff screen
// and `reset-admin` (for an admin with email) set them. They stay on this PC (`recovery`): taking
// one for the staff's would upload a recovery as the admin's Faro password. Whoever got one from
// the staff screen signs in with their Faro password once the cloud is reachable.
export const sql = `
ALTER TABLE user_credentials ADD COLUMN local_override_kind TEXT
  CHECK (local_override_kind IS NULL OR local_override_kind IN ('staff', 'recovery'));
UPDATE user_credentials SET local_override_kind = 'recovery' WHERE local_override IS NOT NULL;
-- A session opened with that temporary password (third review): when it is forgotten, refused or
-- expires, those sessions close; they never proved the Faro password.
ALTER TABLE sessions ADD COLUMN local_override INTEGER NOT NULL DEFAULT 0
  CHECK (local_override IN (0, 1));
`
