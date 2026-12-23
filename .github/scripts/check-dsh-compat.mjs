/**
 * GitHub Actions helper: compare npm's latest @deepseek-ai/dsh version with
 * the exact versions declared as tested in package.json.
 *
 * Prints the version and writes `latest=`, `needs_check=` to GITHUB_OUTPUT.
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'

const packageJson = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
)
const latest = execFileSync('npm', ['view', '@deepseek-ai/dsh', 'version'], {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'],
}).trim()
const tested = Object.keys(packageJson.compatibility?.dshReleases ?? {})
const needsCheck = !tested.includes(latest)

console.log(`latest @deepseek-ai/dsh: ${latest}`)
console.log(`tested versions: ${tested.join(', ') || '(none)'}`)
console.log(`needs_check: ${String(needsCheck)}`)

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `latest=${latest}\nneeds_check=${String(needsCheck)}\n`)
}
