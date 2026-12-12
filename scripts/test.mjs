// Runs Vitest from a folder whose drive letter is upper case.
// On Windows, terminals that open the project as "c:\..." (lower case) make Vitest load two copies of
// itself, and every test file fails with "Vitest failed to find the current suite". Starting it from
// "C:\..." avoids that. On other systems this just runs Vitest.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const upper = (path) => (process.platform === 'win32' ? path.replace(/^[a-z]:/, (drive) => drive.toUpperCase()) : path)

const require = createRequire(import.meta.url)
const vitest = upper(join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs'))
const result = spawnSync(process.execPath, [vitest, 'run', ...process.argv.slice(2)], { cwd: upper(process.cwd()), stdio: 'inherit' })
process.exit(result.status ?? 1)
