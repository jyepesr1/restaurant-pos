import { sql as initial } from './0001_initial'
import { sql as eventVerdict } from './0002_event_verdict'
import { sql as cloudSetup } from './0003_cloud_setup'
import { sql as emailSignIn } from './0004_email_sign_in'
import { sql as localRecovery } from './0005_local_recovery'
import { sql as remoteActions } from './0006_remote_actions'
import { sql as signInFailures } from './0008_sign_in_failures'
import { sql as cloudRecords } from './0009_cloud_records'
import { sql as tipPoolCarried } from './0010_tip_pool_carried'
import { sql as phase1Closing } from './0011_phase1_closing'

export interface Migration {
  version: number
  name: string
  sql: string
  /** For migrations that rebuild tables: foreign keys are turned off while they run. */
  withoutForeignKeys?: boolean
}

// Migrations are TypeScript code with the SQL as text (no .sql files) so they also work where
// there is no file system, like the cloud. A published migration is never edited: changes go in
// a new one (the runner checks it by its hash).
export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'initial', sql: initial },
  { version: 2, name: 'event_verdict', sql: eventVerdict },
  { version: 3, name: 'cloud_setup', sql: cloudSetup },
  { version: 4, name: 'email_sign_in', sql: emailSignIn, withoutForeignKeys: true },
  { version: 5, name: 'local_recovery', sql: localRecovery },
  { version: 6, name: 'remote_actions', sql: remoteActions },
  // 7 belongs to a task developed at the same time (the runner accepts the gap).
  { version: 8, name: 'sign_in_failures', sql: signInFailures },
  { version: 9, name: 'cloud_records', sql: cloudRecords },
  { version: 10, name: 'tip_pool_carried', sql: tipPoolCarried },
  { version: 11, name: 'phase1_closing', sql: phase1Closing, withoutForeignKeys: true },
]
