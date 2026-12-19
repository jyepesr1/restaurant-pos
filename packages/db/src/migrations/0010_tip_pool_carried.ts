// Closing of the Phase 1 money items: a register PC installed from the cloud (task 1.12) downloads
// the events from the day before on, so it did not know the tip pool's balance. At installation the
// cloud gives it what each earlier business day still had to pay out of the pool
// (DINERO.md#fondo-de-propinas, `tipDays` of @pos/core); it is kept here as it came and is never
// changed: the pool is these days plus what this PC recorded from `history_from` on.
export const sql = `
CREATE TABLE tip_pool_carried (
  restaurant_id TEXT NOT NULL REFERENCES restaurants (id),
  business_day TEXT NOT NULL CHECK (business_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  -- Signed: a day whose tips were refunded after they were paid out owes them.
  pending INTEGER NOT NULL CHECK (pending <> 0 AND abs(pending) <= 9007199254740991),
  PRIMARY KEY (restaurant_id, business_day)
) STRICT;
CREATE TRIGGER tip_pool_carried_no_update BEFORE UPDATE ON tip_pool_carried
BEGIN SELECT RAISE(ABORT, 'tip_pool_carried: lo que trajo la nube no se modifica'); END;
CREATE TRIGGER tip_pool_carried_no_delete BEFORE DELETE ON tip_pool_carried
BEGIN SELECT RAISE(ABORT, 'tip_pool_carried: lo que trajo la nube no se borra'); END;
`
