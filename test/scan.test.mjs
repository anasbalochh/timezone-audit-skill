import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { scan } from '../skills/timezone-audit/scripts/scan.mjs'

function project(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), 'timezone-audit-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.join(root, path.dirname(file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  return root
}
const rules = (t, files) => scan(project(t, files)).findings.map(({ rule }) => rule)
/** Each line of code has to give this one finding, or none. */
function lines(t, file, rule, wrong, right) {
  for (const code of wrong) assert.deepEqual(rules(t, { [file]: code }), [rule], code)
  for (const code of right) assert.deepEqual(rules(t, { [file]: code }), [], code)
}

test('formats', (t) => {
  lines(t, 'a.ts', 'minutes-for-month', ["format(day, 'yyyy-mm-dd')", "dayjs(day).format('DD/mm/YYYY')"], ["format(day, 'yyyy-MM-dd HH:mm')", "const hint = 'dd/mm/yyyy'", "format(day, 'dd.MM. mm')"])
  lines(t, 'a.ts', 'no-am-pm', ["format(day, 'hh:mm')", "moment(day).format('YYYY-MM-DD hh:mm:ss')"], ["format(day, 'hh:mm a')", "format(day, 'h:mmaaa')", "format(day, 'HH:mm')"])
  lines(t, 'a.ts', 'week-with-wrong-year', ["format(day, \"yyyy-'W'II\")", "import dayjs from 'dayjs'\ndayjs(day).format('YYYY-[W]WW')"], ["format(day, \"RRRR-'W'II\")", "import dayjs from 'dayjs'\ndayjs(day).format('GGGG-[W]WW')"])
  lines(t, 'a.py', 'week-with-wrong-year', ["day.strftime('%Y-W%V')"], ["day.strftime('%G-W%V')", "day.strftime('%Y-%m-%d')"])
  lines(t, 'a.py', 'no-am-pm', ["day.strftime('%I:%M')"], ["day.strftime('%I:%M %p')"])
})

test('JavaScript that is wrong wherever it runs', (t) => {
  lines(t, 'a.js', 'weekday-for-day', ['const s = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDay()}`'], ['const s = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`', 'if (d.getDay() === 0) close()'])
  lines(t, 'a.js', 'seconds-as-milliseconds', ['if (Date.now() > payload.exp) out()', 'if (token.exp < Date.now()) out()', 'show(new Date(payload.exp))'], ['if (Date.now() >= payload.exp * 1000) out()', 'if (payload.exp < Date.now() / 1000) out()', 'if (Date.now() > row.expiresAt) out()', 'if (Date.now() > config.expires_at) out()'])
})

test('JavaScript that is wrong on some days or in some places', (t) => {
  lines(t, 'a.js', 'utc-day', ['const today = new Date().toISOString().slice(0, 10)', "const now = new Date()\nsave(now.toISOString().split('T')[0])"], ['log(new Date().toISOString())', 'const name = `export-${new Date().toISOString().slice(0, 10)}.csv`', 'save(order.createdAt.toISOString().slice(0, 10))'])
  lines(t, 'a.js', 'month-overflow', ['end.setMonth(end.getMonth() + 1)', 'const end = new Date(a.getFullYear(), a.getMonth() + 1, a.getDate())'], ['end.setDate(1)\nend.setMonth(end.getMonth() + 1)', 'end.setMonth(end.getMonth() + 1, 1)', 'end.setMonth(5)', 'const end = new Date(a.getFullYear(), a.getMonth() + 1, 0)'])
  lines(t, 'a.js', 'year-as-365-days', ['const age = Math.floor((now - born) / (365.25 * DAY))'], ['const maxAge = 60 * 60 * 24 * 365', 'const perDay = price / 365'])
  lines(t, 'a.js', 'last-second-missing', ['end.setHours(23, 59, 59)', 'const to = `${day}T23:59:59Z`'], ['end.setHours(23, 59, 59, 999)', 'const to = `${day}T23:59:59.999Z`'])
  lines(t, 'a.js', 'fixed-offset', ["show({ timeZone: 'EST' })", 'const at = `${day}T09:00:00-05:00`'], ["show({ timeZone: 'America/New_York' })", 'const at = `${day}T09:00:00+00:00`'])
  lines(t, 'a.js', 'clock-shifted-by-hand', ['const local = new Date(d.getTime() + d.getTimezoneOffset() * 60000)'], ['input.value = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)'])
  lines(t, 'a.js', 'time-through-text', ["const there = new Date(now.toLocaleString('en-US', { timeZone: zone }))"], ["show(now.toLocaleString('en-US', { timeZone: zone }))"])
})

test('Python', (t) => {
  lines(t, 'a.py', 'local-called-utc', ["x = datetime.now().isoformat() + 'Z'", "x = f'{datetime.now().isoformat()}Z'"], ["x = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')"])
  lines(t, 'a.py', 'pytz-in-constructor', ["x = datetime(2026, 1, 5, 9, tzinfo=pytz.timezone('America/New_York'))", "NY = pytz.timezone('America/New_York')\nx = day.replace(tzinfo=NY)"], ["x = pytz.timezone('America/New_York').localize(day)", "x = day.replace(tzinfo=ZoneInfo('America/New_York'))"])
  lines(t, 'a.py', 'next-month-fails', ['x = day.replace(month=day.month + 1)'], ['x = day.replace(day=1)', 'x = day.replace(month=1)'])
  lines(t, 'a.py', 'leap-day-fails', ['x = day.replace(year=day.year + 1)'], ['x = day.replace(year=2026, month=1, day=1)', 'try:\n    x = day.replace(year=year)\nexcept ValueError:\n    x = None'])
  lines(t, 'a.py', 'naive-utc', ['x = datetime.utcnow()', 'x = datetime.datetime.utcfromtimestamp(s)'], ['x = datetime.now(timezone.utc)', 'x = datetime.utcnow().replace(tzinfo=timezone.utc)'])
  lines(t, 'a.py', 'year-as-365-days', ['age = (today - born).days // 365'], ['days = (today - born).days'])
  lines(t, 'a.py', 'last-second-missing', ['end = datetime.combine(day, time(23, 59, 59))'], ['end = datetime.combine(day, time.max)', 'end = x.replace(hour=23, minute=59, second=59, microsecond=999999)'])
  lines(t, 'a.py', 'fixed-offset', ['tz = timezone(timedelta(hours=-5))'], ["tz = ZoneInfo('America/New_York')"])
})

test('jobs on days that some months do not have', (t) => {
  lines(t, 'a.js', 'cron-misses-months', ["cron.schedule('0 9 31 * *', send)"], ["cron.schedule('0 9 1 * *', send)", "cron.schedule('30 9 * * 1', send)", "cron.schedule('0 9 31 12 *', send)"])
  assert.deepEqual(rules(t, { 'vercel.json': '{"crons":[{"path":"/api/bill","schedule":"0 0 29 * *"}]}' }), ['cron-misses-months'])
})

test('comments, tests and accepted findings are left out', (t) => {
  const code = 'const today = new Date().toISOString().slice(0, 10)'
  assert.deepEqual(rules(t, { 'a.js': `// ${code}`, 'a.test.js': code, 'node_modules/x/a.js': code }), [])
  assert.deepEqual(rules(t, { 'a.js': `// audit-ignore: utc-day because it names a file\n${code}` }), [])
  assert.deepEqual(rules(t, { 'a.js': `// audit-ignore: utc-day\n${code}` }), ['utc-day'])
})

test('the map', (t) => {
  const root = project(t, {
    'package.json': '{"dependencies":{"date-fns":"^4.1.0"}}',
    'a.ts': "import { addMonths } from 'date-fns'\nconst end = addMonths(new Date(), 1)\nshow(end.toLocaleDateString('en', { timeZone: user.zone }))",
    'db.sql': 'create table a (\n  id int,\n  starts_at timestamp not null,\n  update_count int\n);',
    Dockerfile: 'FROM node:24\nENV TZ=Europe/Berlin',
  })
  const { map, libraries, files, findings } = scan(root)
  assert.deepEqual(libraries, ['date-fns'])
  assert.deepEqual([files, findings.length], [3, 0])
  assert.deepEqual(map.add.map(({ line }) => line), [2])
  assert.deepEqual(map.column.map(({ file, line }) => `${file}:${line}`), ['db.sql:3'])
  assert.deepEqual(map.zone.map(({ file, line }) => `${file}:${line}`), ['a.ts:3', 'Dockerfile:2'].sort((a, b) => map.zone.findIndex((z) => a.startsWith(z.file)) - map.zone.findIndex((z) => b.startsWith(z.file))))
})

test('the command', (t) => {
  const script = fileURLToPath(new URL('../skills/timezone-audit/scripts/scan.mjs', import.meta.url))
  const run = (root) => spawnSync(process.execPath, [script, root], { encoding: 'utf8' })
  assert.match(run(project(t, { 'a.js': '1' })).stdout, /No date or time code/)
  const bad = run(project(t, { 'a.js': "format(new Date(), 'yyyy-mm-dd')" }))
  assert.equal(bad.status, 1)
  assert.match(bad.stdout, /HIGH {2}minutes-for-month.*\n {2}a\.js:1/)
})

test('dates in SQL inside of the code are on the map', (t) => {
  const { map } = scan(project(t, { 'a.js': "query(`select * from a\n  where at::date = current_date\n  and b > now() - interval '30 days'`)" }))
  assert.deepEqual([map.day, map.now, map.add].map((places) => places.map(({ line }) => line)), [[2], [2, 3], [3]])
})

test('weeks, servers and columns', (t) => {
  lines(t, 'a.js', 'sunday-goes-forward', ['const monday = add(day, 1 - day.getDay())', 'd.setDate(d.getDate() - d.getDay() + 1)'], ['const monday = add(day, 1 - (day.getDay() || 7))', 'const sunday = add(day, -day.getDay())', 'const monday = add(day, (1 - day.getDay() - 7) % 7)'])
  lines(t, 'jobs/a.js', 'zone-of-the-server', ["send(at.toLocaleTimeString('en'))", "send(at.toLocaleString('en', { hour: '2-digit' }))"], ["send(at.toLocaleTimeString('en', { timeZone: user.zone }))", "send(at.toLocaleDateString('en'))", 'send(sum.toLocaleString())', "send(at.toLocaleTimeString('en', options))"])
  assert.deepEqual(rules(t, { 'components/a.js': "show(at.toLocaleTimeString('en'))" }), [])
  const table = (type) => ({ 'db.sql': `create table a (\n  id int,\n  paid_at ${type} not null default now()\n);` })
  const code = (sql) => ({ 'a.js': `query(\`select ${sql} from a\`)` })
  assert.deepEqual(rules(t, { ...table('timestamp'), ...code("paid_at at time zone $1") }), ['zone-backwards'])
  assert.deepEqual(rules(t, { ...table('timestamp'), ...code("paid_at at time zone 'UTC' at time zone $1") }), [])
  assert.deepEqual(rules(t, { ...table('timestamptz'), ...code('paid_at at time zone $1') }), [])
})
