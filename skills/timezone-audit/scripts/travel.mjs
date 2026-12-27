#!/usr/bin/env node
// Runs a command in several time zones and on days that often break things, and shows where the result changes.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HELP = `Usage:
  node travel.mjs -- npm test
  node travel.mjs --only zones -- node try.mjs
  node travel.mjs --at 2026-10-25T00:30Z --zone Europe/Berlin -- node try.mjs

Runs the command as it is, then again in other time zones and at difficult moments.
  --only zones|days   only the time zones, or only the difficult moments
  --at <time>         your own moment (repeat for more), with --zone for the time zone of the computer
  --parallel <n>      how many at the same time (default 1: many tests share files or a port)
  --timeout <s>       for each run (default 120)

The time zone works for every program that reads TZ; on Windows mainly Node.js. The clock is only moved in Node.js, and not inside of Jest, which has its own.
Exit code 1 if a run ended differently from the first one.`

const ZONES = ['UTC', 'America/Los_Angeles', 'Asia/Kolkata', 'Pacific/Auckland'].map((zone) => ({ name: `in ${zone}`, zone, kind: 'zones' }))
export const DAYS = [
  { name: 'late evening in Los Angeles, already tomorrow in UTC', zone: 'America/Los_Angeles', at: '2026-06-16T06:30:00Z' },
  { name: 'early morning in Auckland, still yesterday in UTC', zone: 'Pacific/Auckland', at: '2026-06-15T19:30:00Z' },
  { name: 'New York, the night before the clocks go forward', zone: 'America/New_York', at: '2026-03-08T04:30:00Z' },
  { name: 'New York, the day on which the clocks go back', zone: 'America/New_York', at: '2026-11-01T04:30:00Z' },
  { name: '31 January', zone: 'UTC', at: '2026-01-31T12:00:00Z' },
  { name: '29 February', zone: 'UTC', at: '2028-02-29T12:00:00Z' },
  { name: '1 January 2027, still week 53 of 2026', zone: 'UTC', at: '2027-01-01T12:00:00Z' },
].map((one) => ({ ...one, kind: 'days' }))

/** Times and durations that differ in each run say nothing. */
export function steady(text) {
  return text.replace(/\x1b\[[\d;]*m/g, '').replaceAll('\r\n', '\n')
    .replace(/\b\d+(?:\.\d+)?\s?(ms|s|secs?|seconds)\b/g, '# $1')
    .replace(/(duration_ms|duration|Time:|Start at|Finished in|elapsed)[: ]+[\d:.]+/gi, '$1 #')
    .replace(/\bin \d+(\.\d+)?s\b/g, 'in #s').trimEnd()
}

function run(command, { zone, at }, seconds) {
  const env = { ...process.env }
  if (zone) env.TZ = zone
  if (at) {
    env.TRAVEL_TO = String(new Date(at).getTime())
    env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} --require "${fileURLToPath(new URL('./clock.cjs', import.meta.url)).replaceAll('\\', '/')}"`.trim()
  }
  const windows = process.platform === 'win32'
  const quoted = command.map((part) => (/[\s"&|<>^]/.test(part) ? `"${part.replaceAll('"', '\\"')}"` : part))
  return new Promise((resolve) => {
    const child = windows ? spawn(quoted.join(' '), { env, shell: true, windowsHide: true }) : spawn(command[0], command.slice(1), { env, detached: true })
    let out = ''
    let late = false
    const timer = setTimeout(() => {
      late = true
      if (windows) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true })
      else try { process.kill(-child.pid, 'SIGKILL') } catch { /* it has just ended */ }
    }, seconds * 1000)
    child.stdout.on('data', (data) => { out += data })
    child.stderr.on('data', (data) => { out += data })
    child.on('error', (error) => { clearTimeout(timer); resolve({ code: 'did not start', out: error.message }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: late ? 'time is up' : code, out: steady(out) }) })
  })
}

/** Lines that one text has and the other hasn't, in order. */
export function newLines(before, after) {
  const count = new Map()
  for (const line of before.split('\n')) count.set(line, (count.get(line) ?? 0) + 1)
  return after.split('\n').filter((line) => { const left = count.get(line) ?? 0; count.set(line, left - 1); return left <= 0 && line.trim() })
}

export async function travel(command, { only, at = [], zone, parallel = 1, seconds = 120 } = {}) {
  const trips = at.length ? at.map((one) => ({ name: `${one}${zone ? ` in ${zone}` : ''}`, zone, at: one, kind: 'own' })) : [...ZONES, ...DAYS].filter(({ kind }) => !only || kind === only)
  const first = await run(command, {}, seconds)
  const results = []
  let next = 0
  await Promise.all(Array.from({ length: Math.max(1, parallel) }, async () => {
    while (next < trips.length) {
      const index = next++
      const result = await run(command, trips[index], seconds)
      results[index] = { ...trips[index], ...result, state: result.code !== first.code ? 'ended differently' : result.out === first.out ? 'same' : 'other output', lines: newLines(first.out, result.out) }
    }
  }))
  return { first, results }
}

function options(args) {
  const split = args.indexOf('--')
  const own = split === -1 ? args : args.slice(0, split)
  const found = { command: split === -1 ? [] : args.slice(split + 1), at: [], help: own.includes('--help') || own.includes('-h') }
  for (let i = 0; i < own.length; i++) {
    if (own[i] === '--at') found.at.push(own[++i])
    else if (own[i] === '--zone') found.zone = own[++i]
    else if (own[i] === '--only') found.only = own[++i]
    else if (own[i] === '--parallel') found.parallel = Number(own[++i])
    else if (own[i] === '--timeout') found.seconds = Number(own[++i])
    else if (!/^(-h|--help)$/.test(own[i])) found.bad = own[i]
  }
  return found
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const found = options(process.argv.slice(2))
  const wrong = found.at.find((one) => !/(Z|[+-]\d\d:?\d\d)$/.test(one) || Number.isNaN(Date.parse(one)))
  if (found.help || !found.command.length || found.bad) { console.log(found.bad ? `Unknown: ${found.bad}\n\n${HELP}` : HELP); process.exit(found.help ? 0 : 2) }
  if (wrong) { console.log(`"${wrong}" needs a time zone, such as 2026-10-25T00:30Z`); process.exit(2) }
  const { first, results } = await travel(found.command, found)
  console.log(`As it is: ended with ${first.code}${first.code === 0 ? '' : '\n' + first.out.split('\n').slice(-12).map((line) => `    ${line}`).join('\n')}\n`)
  const shown = new Map()
  for (const { name, state, code, lines } of results) {
    console.log(`${{ same: 'same     ', 'other output': 'DIFFERENT', 'ended differently': 'BROKEN   ' }[state]}  ${name}${state === 'ended differently' ? ` (ended with ${code})` : ''}`)
    if (state === 'same') continue
    // Leave out the call stack and the counts of test runners
    const tell = [...new Set(lines.filter((line) => !/^\s+at |^\s*[\[\]{}]*,?$|^ℹ |failing tests:/.test(line)).map((line) => line.trimEnd().slice(0, 160)))]
    const all = tell.join('\n')
    if (shown.has(all)) { console.log(`    as ${shown.get(all)}`); continue }
    shown.set(all, name)
    for (const line of tell.slice(0, 10)) console.log(`    ${line}`)
    if (tell.length > 10) console.log(`    … ${tell.length - 10} more lines`)
  }
  console.log('\nDIFFERENT is only a problem if the output should not depend on where or when it runs.')
  if (results.some(({ state }) => state === 'ended differently')) process.exitCode = 1
}
