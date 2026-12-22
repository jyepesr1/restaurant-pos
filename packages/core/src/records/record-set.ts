import type { FieldValue, RecordEntity, RecordRow } from './entities'

// The restaurant's records in memory, for the editing rules (task 1.11b, ADR-021). The cloud loads
// them from Postgres and the hub (when it is not connected to the cloud) from SQLite; the rules
// read and change them here, and the store saves what changed: the version, the history and the
// author are the store's job. Nothing is deleted: a record is archived with `active: 0`.

/** A record that the rules created or changed, with the fields that changed. */
export interface RecordWrite {
  entity: RecordEntity
  id: string
  /** Created by this edit: `fields` has all its fields. Otherwise only the ones that changed. */
  created: boolean
  fields: RecordRow
}

/** The edit refuses: the message is for the person, in Spanish. Nothing is applied. */
export class EditError extends Error {}

/** The edit was made on data that changed meanwhile (optimistic concurrency, ADR-021). */
export class EditConflict extends Error {
  constructor(
    message = 'Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.',
  ) {
    super(message)
  }
}

export class RecordSet {
  private readonly rows = new Map<RecordEntity, Map<string, RecordRow>>()
  /** Which entity each id is: an id belongs to a single record type. */
  private readonly entityOf = new Map<string, RecordEntity>()
  private readonly created = new Set<string>()
  private readonly changed = new Map<string, Set<string>>()
  /** Each changed field's stored value: a field that ends as it was does not count. */
  private readonly original = new Map<string, RecordRow>()
  private readonly order: { entity: RecordEntity; id: string }[] = []

  constructor(records: Iterable<{ entity: RecordEntity; row: RecordRow }> = []) {
    for (const { entity, row } of records) this.load(entity, row)
  }

  /** Adds a stored record (not a change). */
  load(entity: RecordEntity, row: RecordRow) {
    const id = String(row.id)
    this.table(entity).set(id, { ...row })
    if (entity !== 'user_credentials') this.entityOf.set(id, entity)
  }

  private table(entity: RecordEntity): Map<string, RecordRow> {
    let t = this.rows.get(entity)
    if (!t) {
      t = new Map()
      this.rows.set(entity, t)
    }
    return t
  }

  get(entity: RecordEntity, id: string): RecordRow | undefined {
    return this.rows.get(entity)?.get(id)
  }

  /** The entity of a known id, or undefined. */
  kindOf(id: string): RecordEntity | undefined {
    return this.entityOf.get(id)
  }

  /** All records of an entity, archived ones included, in the order they were loaded. */
  all(entity: RecordEntity): RecordRow[] {
    return [...(this.rows.get(entity)?.values() ?? [])]
  }

  /** The active ones. */
  active(entity: RecordEntity): RecordRow[] {
    return this.all(entity).filter((r) => r.active === 1)
  }

  /** Creates a record (active unless it says otherwise). */
  insert(entity: RecordEntity, id: string, fields: RecordRow) {
    // A person's credentials have the person's id (`user_credentials`): unique only among them.
    const credentials = entity === 'user_credentials'
    if (credentials ? this.table(entity).has(id) : this.entityOf.has(id))
      throw new Error(`The id ${id} already exists`)
    const row: RecordRow = credentials ? { id, ...fields } : { id, active: 1, ...fields }
    this.table(entity).set(id, row)
    if (!credentials) this.entityOf.set(id, entity)
    const key = `${entity}:${id}`
    this.created.add(key)
    this.order.push({ entity, id })
  }

  /** Changes fields of a record; a field equal to the saved one does not count. */
  update(entity: RecordEntity, id: string, fields: RecordRow): boolean {
    const row = this.get(entity, id)
    if (!row) throw new Error(`The record ${entity} ${id} does not exist`)
    const key = `${entity}:${id}`
    let any = false
    for (const [field, value] of Object.entries(fields)) {
      if (row[field] === value) continue
      if (!this.created.has(key)) {
        let set = this.changed.get(key)
        if (!set) {
          set = new Set()
          this.changed.set(key, set)
          this.original.set(key, { ...row })
          this.order.push({ entity, id })
        }
        set.add(field)
      }
      row[field] = value as FieldValue
      any = true
    }
    return any
  }

  /** What the rules created or changed, in the order they did it. */
  writes(): RecordWrite[] {
    const out: RecordWrite[] = []
    for (const { entity, id } of this.order) {
      const key = `${entity}:${id}`
      const row = this.get(entity, id) as RecordRow
      if (this.created.has(key)) {
        out.push({ entity, id, created: true, fields: { ...row } })
        continue
      }
      const before = this.original.get(key) as RecordRow
      const fields = [...(this.changed.get(key) ?? [])].filter((f) => row[f] !== before[f])
      if (fields.length === 0) continue
      out.push({
        entity,
        id,
        created: false,
        fields: Object.fromEntries(fields.map((f) => [f, row[f] as FieldValue])),
      })
    }
    return out
  }

  /** Whether the record was created or changed by these rules (and did not end as it was). */
  touched(entity: RecordEntity, id: string): boolean {
    const key = `${entity}:${id}`
    if (this.created.has(key)) return true
    const before = this.original.get(key)
    const row = this.get(entity, id)
    return [...(this.changed.get(key) ?? [])].some((f) => row?.[f] !== before?.[f])
  }
}
