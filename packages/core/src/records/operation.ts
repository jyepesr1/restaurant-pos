import type { z } from 'zod'
import type { Permission } from '../access/permissions'
import type { RecordSet } from './record-set'

// An edit of the restaurant's data (task 1.11b, ADR-021): the same rules run in the cloud (the
// panel's edits and the register's, which the hub forwards) and in a hub that is not connected to
// the cloud. Each operation validates its data, says which permission it needs and changes the
// records in a `RecordSet`; the store (Postgres or SQLite) saves what changed, with its version,
// its history and its author, all or nothing. Operations are synchronous: the hub runs them inside
// its SQLite transaction, and the cloud loads what they read (open tables, the records) first.

/** What the operation needs from where it runs, besides the records. */
export interface EditContext {
  restaurantId: string
  /** The location the edit is for: its floor plan, printers and card terminals are the loaded ones. */
  locationId: string
  /** ISO time of the edit. */
  now: string
  /** Who edits (`null`: the system). Nobody blocks or demotes themselves by mistake. */
  userId: string | null
  /** Whether a table has an open order (it cannot be archived). Without it, none does. */
  occupiedTable?: (tableId: string) => boolean
  /** Accepts printers on this same machine and on any port: only the hub's test printer. */
  allowLocalPrinters?: boolean
  /** What the stock movements say of each ingredient or warehouse; only the cloud has them. */
  stock?: StockFacts
  secrets: Secrets
}

/** What editing the inventory needs to know of its movements, which are not records. */
export interface StockFacts {
  /** Whether an ingredient has ever moved, in any location: its unit no longer changes. */
  hasMoved(ingredientId: string): boolean
  /**
   * Whether any recipe used it before, although none does now: an order that arrives late takes the
   * recipe of when it was sent. The cloud only looks it up for the ingredients being edited.
   */
  wasInRecipe(ingredientId: string): boolean
  /** Whether there is any of an ingredient left, or anything in a warehouse (or it is negative). */
  hasStock(id: string): boolean
}

/**
 * The credentials an operation creates. The PIN verifier is deterministic (the restaurant's salt):
 * it finds whose PIN it is and whether it is free; passwords get a random salt.
 */
export interface Secrets {
  /** A new random PIN (not trivial). */
  newPin(): string
  /** The PIN's verifier with the restaurant's salt (`restaurants.pin_salt`). */
  pinVerifier(pin: string): string
  /** A password's verifier (scrypt, random salt). */
  passwordHash(password: string): string
}

/** What an operation leaves besides the records it changed. */
export interface EditEffects {
  /** People whose sessions must close (role changed, archived, new way to sign in). */
  closeSessions?: string[]
  /**
   * Faro accounts to create or link (ADR-019): someone was given an email and a temporary
   * password. Only the cloud does it; a hub without the cloud uploads them as today (`pending`).
   */
  accounts?: { userId: string; email: string; name: string; verifier: string }[]
}

export interface EditOutcome<R = unknown> {
  /** What the screen gets back (the new id, a PIN shown only this time…). */
  result: R
  effects: EditEffects
}

export interface Operation<D = unknown, R = unknown> {
  /** The data as the screen sends it. */
  schema: z.ZodType<D>
  /** The permission it needs (it may depend on the data: prices only, or the whole menu). */
  permission: (data: D) => Permission
  apply: (set: RecordSet, data: D, ctx: EditContext) => EditOutcome<R>
}

/** An operation with its types erased, for the registry. */
// biome-ignore lint/suspicious/noExplicitAny: each operation has its own data and result types.
export type AnyOperation = Operation<any, any>

/** Helper that keeps each operation's types. */
export const operation = <D, R>(op: Operation<D, R>): Operation<D, R> => op
