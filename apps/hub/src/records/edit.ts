import { type AnyOperation, EditError } from '@pos/core'
import { inTransaction } from '@pos/db'
import type { Author } from '../access/records'
import { catalogVersion, type LocalEditOptions, runLocally } from './local'

// One way to edit the restaurant's data from the register (task 1.11b, ADR-021). A hub without the
// cloud saves here (`runLocally`). One connected to the cloud tries the edit here first without
// saving it (the same rules: whatever they refuse, or what changed after what the screen saw, is
// answered right away, also without internet), then sends it to the cloud, which keeps the only
// version, and applies what the cloud saved. Without internet nothing is saved.

/** The cloud side of the edits (`CloudRecordsSync`). */
export interface CloudEditor {
  linked(): boolean
  edit(
    operation: string,
    data: unknown,
    userId: string,
    options?: { check?: boolean },
  ): Promise<{ result: unknown; version: number; sessionIds: string[] }>
}

export interface HubEditOptions extends LocalEditOptions {
  cloud?: CloudEditor | null
}

const TRIED = Symbol('tried')

/**
 * Runs the operation `name` on this hub's data or through the cloud. With `baseVersion` (the
 * catalog version the screen loaded), a record changed after it is a conflict, here and in the
 * cloud.
 */
export async function editRecords<R>(
  o: HubEditOptions,
  name: string,
  op: AnyOperation,
  data: unknown,
  author: Author,
  options: { baseVersion?: number } = {},
): Promise<{ result: R; version: number; sessionIds: string[] }> {
  if (!o.cloud?.linked()) {
    const r = runLocally<R>(o, op, data, author, options)
    return { result: r.result, version: r.version, sessionIds: r.sessionIds }
  }
  const parsed = op.schema.parse(data)
  // Tried here and undone: the same rules and the same conflicts, before going to the cloud.
  try {
    inTransaction(o.db, () => {
      runLocally(o, op, parsed, author, options)
      throw TRIED
    })
  } catch (error) {
    if (error !== TRIED) throw error
  }
  if (!author.userId) throw new EditError('Falta quién hace el cambio')
  const r = await o.cloud.edit(name, parsed, author.userId, {
    check: options.baseVersion !== undefined,
  })
  return {
    result: r.result as R,
    version: catalogVersion(o.db, o.restaurantId),
    sessionIds: r.sessionIds,
  }
}
