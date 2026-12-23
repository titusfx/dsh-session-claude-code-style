/**
 * GitHub Actions helper: compare the @deepseek-ai/dsh versions on npm's
 * `latest` and `next` channels with the exact versions declared as tested in
 * package.json. Watching both matters: the Desktop received rc.5 from `next`
 * while `latest` still pointed at rc.4.
 *
 * Prints the channels and writes `latest=`, `next=`, `untested=` and
 * `needs_check=` to GITHUB_OUTPUT.
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'

const packageJson = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
)
const npmArgs = ['view', '@deepseek-ai/dsh', 'dist-tags', '--json']
const npmOutput = process.platform === 'win32'
  // Node 24 can't execFileSync npm.cmd directly (EINVAL); cmd.exe handles it.
  ? execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `npm ${npmArgs.join(' ')}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    })
  : execFileSync('npm', npmArgs, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    })
const distTags = JSON.parse(npmOutput.trim())
const latest = typeof distTags.latest === 'string' ? distTags.latest : ''
const next = typeof distTags.next === 'string' ? distTags.next : ''
const tested = Object.keys(packageJson.compatibility?.dshReleases ?? {})
const untested = [...new Set([latest, next].filter(Boolean).filter(version => !tested.includes(version)))]
const needsCheck = untested.length > 0

console.log(`latest @deepseek-ai/dsh: ${latest || '(none)'}`)
console.log(`next @deepseek-ai/dsh: ${next || '(none)'}`)
console.log(`tested versions: ${tested.join(', ') || '(none)'}`)
console.log(`untested versions: ${untested.join(', ') || '(none)'}`)
console.log(`needs_check: ${String(needsCheck)}`)

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `latest=${latest}\nnext=${next}\nuntested=${untested.join(' ')}\nneeds_check=${String(needsCheck)}\n`,
  )
}
