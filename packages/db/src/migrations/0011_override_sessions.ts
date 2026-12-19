// Task 1.15, fourth review (Codex): migration 0005 started marking the sessions opened with a
// temporary password of this PC alone (`sessions.local_override`), but the sessions already open
// when a hub updated from version 4 stayed unmarked, so forgetting that password did not close
// them. Which password each one was opened with is not known: every session still open from
// before 0005 of someone who still has a temporary password of this PC is marked. At worst a
// session opened with the real password closes too, and its person signs in again.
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
`
