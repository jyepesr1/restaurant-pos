import { MIGRATIONS } from './migrations'

/** Every migration's version (1, 2, 3…): what a new database ends up with. */
export const ALL_VERSIONS = MIGRATIONS.map((m) => m.version)
