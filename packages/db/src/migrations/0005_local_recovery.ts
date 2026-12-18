// Task 1.15, second review: a temporary password of this PC alone (`local_override`) has two
// origins, and only one of them may reach the cloud.
// - `staff`: whoever administers the staff gave it without internet. When the cloud is reachable
//   again it becomes the Faro one if the account is in no other restaurant (ADR-019).
// - `recovery`: `pnpm reset-admin` on this PC. It never leaves this PC: when the cloud is reachable
//   it is forgotten and the Faro password counts (Faro restores that one with `admin reset-password`).
// The ones that already exist were given from the staff screen (reset-admin did not use it yet).
export const sql = `
ALTER TABLE user_credentials ADD COLUMN local_override_kind TEXT
  CHECK (local_override_kind IS NULL OR local_override_kind IN ('staff', 'recovery'));
UPDATE user_credentials SET local_override_kind = 'staff' WHERE local_override IS NOT NULL;
`
