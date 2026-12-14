// Fails CI if the number of TypeScript or ESLint errors goes UP.
//
// The codebase has older type/lint errors that predate CI (see
// baseline.json). Failing on all of them would make every run red, so this
// ratchets instead: new errors fail the check, and when you fix some, lower
// the numbers in baseline.json so they can't creep back.
//
// Run locally: node scripts/ci/check-baseline.mjs
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const baselinePath = new URL('./baseline.json', import.meta.url)
const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))

function run(cmd, args) {
  return spawnSync(cmd, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === 'win32',
  })
}

const tsc = run('npx', ['tsc', '--noEmit', '--pretty', 'false'])
const tscLines = `${tsc.stdout}${tsc.stderr}`
  .split('\n')
  .filter((line) => line.includes('error TS'))
const typeErrors = tscLines.length

const eslint = run('npx', ['eslint', '.', '--format', 'json'])
let lintErrors
let lintMessages = []
try {
  const results = JSON.parse(eslint.stdout)
  lintErrors = results.reduce((sum, r) => sum + r.errorCount, 0)
  lintMessages = results.flatMap((r) =>
    r.messages
      .filter((m) => m.severity === 2)
      .map((m) => `${r.filePath}:${m.line}:${m.column} ${m.message}`),
  )
} catch {
  console.error('Could not read ESLint output:\n', eslint.stderr)
  process.exit(1)
}

let failed = false
function report(label, count, allowed, lines) {
  if (count > allowed) {
    failed = true
    console.error(
      `✖ ${label}: ${count} (allowed ${allowed}). This change added ${count - allowed}.`,
    )
    console.error(lines.join('\n'))
  } else if (count < allowed) {
    console.log(
      `✔ ${label}: ${count}, down from ${allowed}. Lower it in scripts/ci/baseline.json to lock that in.`,
    )
  } else {
    console.log(`✔ ${label}: ${count} (no new ones)`)
  }
}

report('TypeScript errors', typeErrors, baseline.typeErrors, tscLines)
report('ESLint errors', lintErrors, baseline.lintErrors, lintMessages)
process.exit(failed ? 1 : 0)
