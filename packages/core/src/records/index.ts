import { CATALOG_OPERATIONS } from './catalog'
import type { AnyOperation } from './operation'
import { SETTINGS_OPERATIONS } from './settings'
import { STAFF_OPERATIONS } from './staff'

export * from './catalog'
export * from './content'
export * from './entities'
export * from './inventory'
export * from './operation'
export * from './record-set'
export * from './settings'
export * from './staff'

/** Every edit of the restaurant's data, by name: the same in the cloud and in the hub. */
export const OPERATIONS: Readonly<Record<string, AnyOperation>> = {
  ...CATALOG_OPERATIONS,
  ...SETTINGS_OPERATIONS,
  ...STAFF_OPERATIONS,
}

export const operationNamed = (name: string): AnyOperation | undefined =>
  Object.hasOwn(OPERATIONS, name) ? OPERATIONS[name] : undefined
