import { homedir, platform } from 'node:os'
import { join } from 'node:path'

// `pnpm test-register`: a register PC for tests on a Mac (or Linux), set up like the Windows
// installer (faro-hub.xml): it installs itself from the cloud with a Faro account the first time,
// and keeps its data in its own folder, apart from `pnpm dev` and the pilot's old data on this
// computer. `pnpm test-register seed` loads La Spritzzería's menu, floor and sample staff into it
// (with the register closed). Each variable can still be set by hand.

const defaultDataDir =
  platform() === 'darwin'
    ? join(homedir(), 'Library', 'Application Support', 'Faro', 'test-register')
    : join(homedir(), '.local', 'share', 'faro', 'test-register')

process.env.DATA_DIR ||= defaultDataDir
process.env.FARO_SETUP ||= 'cloud'
process.env.NODE_ENV ||= 'production'
// 4000 is `pnpm dev` and 4100 the e2e tests: this one can run next to them.
process.env.PORT ||= '4200'

console.log(`Test register: data in ${process.env.DATA_DIR}`)

if (process.argv[2] === 'seed') await import('./seed/main')
else await import('./main')
