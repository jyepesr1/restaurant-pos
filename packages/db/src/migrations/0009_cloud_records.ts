// Task 1.11b (ADR-021): the cloud owns the restaurant's data (menu, configuration, staff, floor
// plan, printers and card terminals). A hub connected to the cloud keeps the records it downloaded
// as they are in its own tables, with its own versions (what the devices and the copied-price
// check use), and here the cloud's version of each one: a record comes down again only when the
// cloud has a newer one. How far it downloaded goes in `counters` (`cloud_records`). Numbered 9:
// 7 and 8 are taken by tasks developed at the same time.
export const sql = `
CREATE TABLE cloud_records (
  restaurant_id TEXT NOT NULL REFERENCES restaurants (id),
  entity TEXT NOT NULL CHECK (length(entity) BETWEEN 1 AND 40),
  id TEXT NOT NULL CHECK (length(id) = 26),
  version INTEGER NOT NULL CHECK (version >= 1),
  PRIMARY KEY (restaurant_id, entity, id)
) STRICT;
`
