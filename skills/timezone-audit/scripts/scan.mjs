#!/usr/bin/env node
// Maps the date and time code of a project and finds the mistakes that can be seen without running it.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const HELP = `Usage: node scan.mjs [project folder] [--json] [--all]

Prints a map of the date and time code and what looks wrong in it. Reads JavaScript, TypeScript and Python,
and the date columns in SQL and Prisma files. --all prints the whole map, not only the first places of each kind.
Exit code 1 if something of level HIGH was found. To accept a finding, write on the line above it:
  // audit-ignore: utc-day because ...`

const SKIP_DIR = /^(node_modules|\.git|dist|build|out|vendor|coverage|\.next|\.nuxt|\.venv|venv|site-packages|__pycache__|\.claude|target|public)$/
const CODE = /\.(m?[jt]sx?|c[jt]s|vue|svelte|py)$/
const OTHER = /\.(sql|prisma|ya?ml|toml|env)$|^(Dockerfile|crontab|package\.json|vercel\.json|\.env[\w.]*)$/
const NOT_APP = /(^|\/)(tests?|__tests__|__mocks__|spec|fixtures|e2e|examples?|docs)\/|\.(test|spec|stories|d)\.|\.min\.js$|(^|\/)(test_[^/]*|[^/]*_test)\.py$|-lock\.|(^|\/)pnpm-lock/

const RULES = {
  'minutes-for-month': ['HIGH', '"mm" means minutes in this library: the month is "MM"'],
  'weekday-for-day': ['HIGH', 'getDay() is the day of the week, 0 to 6. The day of the month is getDate()'],
  'week-with-wrong-year': ['HIGH', 'An ISO week needs its own year: 1 January 2027 is in week 53 of 2026'],
  'no-am-pm': ['HIGH', 'A 12-hour clock without am or pm: 15:00 is shown as 03:00'],
  'seconds-as-milliseconds': ['HIGH', 'Date.now() is in milliseconds and this value in seconds'],
  'local-called-utc': ['HIGH', 'The local time of the computer gets a Z, which says that it is UTC'],
  'zone-backwards': ['HIGH', 'This column has no time zone, so "at time zone" takes it for local time and moves it in the wrong direction. Write: at time zone \'UTC\' at time zone …'],
  'pytz-in-constructor': ['HIGH', 'With pytz this gives the offset of the year 1900 or so, such as -4:56 for New York: use localize() or zoneinfo'],
  'next-month-fails': ['HIGH', 'replace(month=…) fails in December, and on days that the next month does not have'],
  'utc-day': ['MEDIUM', 'The date of today in UTC. In New York it is already tomorrow from 7 or 8 in the evening'],
  'month-overflow': ['MEDIUM', 'One month after 31 January becomes 3 March'],
  'leap-day-fails': ['MEDIUM', 'replace(year=…) fails on 29 February'],
  'year-as-365-days': ['MEDIUM', 'Years counted in days are wrong around a birthday, by a day for every leap year'],
  'last-second-missing': ['MEDIUM', 'The day ends at 23:59:59 here, and what happens in its last second is left out'],
  'fixed-offset': ['MEDIUM', 'A fixed offset is wrong for half of the year where the clocks change'],
  'clock-shifted-by-hand': ['MEDIUM', 'Moves the time by an offset: the result is a wrong moment, and the offset can be that of another day'],
  'time-through-text': ['MEDIUM', 'Turns a local time into text and reads it back: wrong moment, and wrong or doubled when the clocks change'],
  'naive-utc': ['MEDIUM', 'utcnow() has no time zone: timestamp(), astimezone() and comparisons take it for local time'],
  'sunday-goes-forward': ['MEDIUM', 'getDay() is 0 on a Sunday, so this gives the Monday that follows'],
  'zone-of-the-server': ['MEDIUM', 'The server writes a time without timeZone: people get the time of the server'],
  'cron-misses-months': ['MEDIUM', 'Not every month has this day, so the job is skipped'],
}

const KINDS = {
  now: 'Reads the clock',
  day: 'Makes a day out of a moment, or the start or end of a day',
  add: 'Adds or subtracts days, weeks, months or years',
  diff: 'Counts days, months or years between two dates',
  parse: 'Reads a date out of text',
  show: 'Shows a date',
  zone: 'Names a time zone or an offset',
  cron: 'Runs at a time of the day',
  column: 'Stores a date',
}

const lineAt = (text, index) => { let line = 1; for (let i = text.indexOf('\n'); i !== -1 && i < index; i = text.indexOf('\n', i + 1)) line++; return line }

/** Replaces comments with spaces, so that places stay the same. Strings are kept. */
export function withoutComments(text, extension) {
  const pattern = extension === 'py' ? /("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|#[^\n]*/g : /(`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|\/\*[\s\S]*?\*\/|(?<![:\\])\/\/[^\n]*/g
  return text.replace(pattern, (all, string) => string ?? all.replace(/[^\n]/g, ' '))
}

function load(root) {
  const files = []
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name)
      if (entry.isDirectory()) { if (!SKIP_DIR.test(entry.name)) walk(full); continue }
      const file = path.relative(root, full).replaceAll('\\', '/')
      const code = CODE.test(entry.name)
      if (!entry.isFile() || !(code || OTHER.test(entry.name)) || NOT_APP.test(file) || statSync(full).size > 1_000_000) continue
      const raw = readFileSync(full, 'utf8')
      const kind = !code ? 'other' : file.endsWith('.py') ? 'py' : 'js'
      files.push({ file, raw, kind, text: code ? withoutComments(raw, kind) : raw })
    }
  }
  walk(root)
  return files
}

const DAY_MS = String.raw`(?:24\s*\*\s*(?:60\s*\*\s*60|3_?600)\s*\*\s*1_?000|1_?000\s*\*\s*60\s*\*\s*60\s*\*\s*24|60\s*\*\s*60\s*\*\s*24\s*\*\s*1_?000|86_?400_?000|864e5|86_?400\s*\*\s*1_?000|24\s*\*\s*36e5|\b(?:MS_?PER_?DAY|MS_?IN_?DAY|DAY_?(?:IN_?)?MS|ONE_?DAY(?:_?MS)?|DAY|dayMs|msPerDay)\b)`
const PLACES = {
  js: {
    now: /\bnew Date\(\s*\)|\bDate\.now\(\)|\b(?:dayjs|moment)(?:\.utc)?\(\s*\)|\bDateTime\.(?:now|utc|local)\(\s*\)|\bTemporal\.Now\.\w+/g,
    day: /\.set(?:UTC)?Hours\(\s*(?:0|23)\b|\b(?:start|end)Of(?:Day|Today|Week|ISOWeek|Month|Year|Hour)?\(|\.toISOString\(\)\s*\.\s*(?:slice|substring|substr|split)\(|\.toDateString\(\)|T(?:00:00|23:59)/g,
    add: new RegExp(String.raw`\b(?:add|sub)(?:Days|Weeks|Months|Quarters|Years|BusinessDays)\(|\.set(?:UTC)?(?:Date|Month|FullYear)\(|\.(?:add|subtract)\(\s*[^)\n]*['"{]\s*(?:d|w|M|y|days?|weeks?|months?|years?|quarters?)\b|\.(?:plus|minus)\(\s*\{|[+-]\s*\(?\s*(?:[\w.]+\s*\*\s*)?${DAY_MS}`, 'g'),
    diff: new RegExp(String.raw`\bdifferenceIn(?:Calendar)?(?:Days|Weeks|Months|Years|BusinessDays)\(|\.diff\(|\/\s*\(?\s*${DAY_MS}`, 'g'),
    parse: /\bnew Date\(\s*(?!\))(?!Date\.now)[^)\n]{1,60}\)|\bDate\.parse\(|\bparseISO\(|\bfromISO\(|\bfromFormat\(|\b(?:dayjs|moment)(?:\.utc|\.tz)?\(\s*[^)\s]/g,
    show: /\.toLocale(?:Date|Time)?String\(|\bIntl\.DateTimeFormat\(|\.toFormat\(|(?<![\w.])format\(|\bformatInTimeZone\(/g,
    zone: /\btimeZone\s*[:=]\s*[^,}\n]+|['"](?:America|Europe|Asia|Africa|Australia|Pacific|Atlantic)\/\w+(?:\/\w+)?['"]|\bgetTimezoneOffset\(\)|\b(?:utcOffset|setZone|toZonedTime|fromZonedTime|utcToZonedTime|zonedTimeToUtc)\(|\.tz\(/g,
    cron: /\b(?:cron\.schedule|scheduleJob|new CronJob|CronJob\.from)\([^\n]{0,80}|\bcron\s*:\s*['"][^'"\n]+['"]/g,
    column: /\b(?:timestamp|timestamptz|datetime|date)\(\s*['"]\w+['"][^)\n]*\)/g,
  },
  py: {
    now: /\b(?:datetime\.)?(?:datetime|date)\.(?:now|utcnow|today)\([^)\n]*\)|\btimezone\.(?:now|localdate|localtime)\(\)|\btime\.time\(\)|\barrow\.(?:now|utcnow)\(|\bpendulum\.(?:now|today)\(/g,
    day: /\btime\.(?:min|max)\b|\.replace\(\s*hour\s*=\s*(?:0|23)\b[^)]*\)|\.date\(\)|\b__date\b|T(?:00:00|23:59)/g,
    add: /\btimedelta\(\s*(?:days|weeks)\s*=[^)\n]*\)|\btimedelta\(\s*\w+\s*\)|\brelativedelta\([^)\n]*\)|\.replace\(\s*(?:year|month|day)\s*=[^)\n]*\)/g,
    diff: /\)\s*\.days\b|\w\.days\b|\.total_seconds\(\)|\brelativedelta\(\s*\w+\s*,/g,
    parse: /\bstrptime\(|\bfromisoformat\(|\bfromtimestamp\(|\bparse_date(?:time)?\(|\bparser\.parse\(/g,
    show: /\bstrftime\(|\.isoformat\(/g,
    zone: /\bZoneInfo\([^)\n]*\)|\bpytz\.(?:timezone\([^)\n]*\)|utc)|\btzinfo\s*=[^,)\n]+|\.astimezone\([^)\n]*\)|\bTIME_ZONE\s*=[^\n]+|\bUSE_TZ\s*=[^\n]+|\btimezone\(timedelta\([^)\n]*\)/g,
    cron: /\bcrontab\([^)\n]*\)|\bCronTrigger\([^)\n]*\)|add_job\([^\n]*cron[^\n]*/g,
    column: /\b(?:DateTimeField|DateField|TimeField)\([^)\n]*\)|\bDateTime\(\s*(?:timezone\s*=\s*\w+)?\s*\)|\bColumn\(\s*(?:DateTime|Date|TIMESTAMP)\b[^)\n]*/g,
  },
  other: {
    cron: /\b(?:cron|schedule)["']?\s*:\s*["'][^"'\n]+["']/g,
    column: /^\s*["`]?\w+["`]?\s+(?:DateTime\b[^\n]*|(?:timestamp(?:tz)?|timestamp with(?:out)? time zone|datetime|date)\b[^,\n]*)/gim,
    zone: /^\s*(?:ENV\s+)?TZ\s*[=: ]\s*\S+|["' ]TZ=[\w/]+/gm,
  },
}

/** The text of the call that starts here, up to the bracket that closes it. */
function callAt(text, index) {
  const start = text.indexOf('(', index)
  let depth = 0
  for (let i = start; i < Math.min(text.length, start + 400); i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')' && --depth === 0) return text.slice(index, i + 1)
  }
  return text.slice(index, index + 120)
}

/** The patterns that are handed to a formatting function: [text, place]. */
function* formats(one) {
  for (const found of one.text.matchAll(/(?:\b(?:format|toFormat|formatInTimeZone|formatDate|lightFormat|parse|fromFormat|strptime|strftime|dayjs|moment)|\.format)\(/g)) {
    const call = callAt(one.text, found.index)
    for (const string of call.matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)) yield [string[2], found.index + string.index]
  }
}

function look(one, report) {
  const { text, kind } = one
  const each = (pattern, rule, detail = (found) => found[0]) => { for (const found of text.matchAll(pattern)) { const said = detail(found); if (said) report(rule, one, found.index, said) } }

  if (kind === 'js') {
    const moment = /from ['"](?:moment|dayjs)|require\(['"](?:moment|dayjs)/.test(text)
    for (const [format, index] of formats(one)) {
      const bare = format.replace(/'[^']*'|\[[^\]]*\]/g, '')
      if (/\b(?:yyyy|YYYY)([-/. ])mm(?:\1(?:dd|DD))?\b|\b(?:dd|DD)([-/. ])mm\2(?:yy|YY)/.test(bare)) report('minutes-for-month', one, index, format)
      if (/(^|[^a-zA-Z])hh?:mm/.test(bare) && !/[aAbB]|tt/.test(bare)) report('no-am-pm', one, index, format)
      if (moment ? /\bYYYY\W*(?:W?WW?|W)\b/.test(bare.replace(/\W/g, '-')) : /\byyyy\W*(?:II?|WW?)\b/.test(bare)) report('week-with-wrong-year', one, index, format)
    }
    for (const found of text.matchAll(/`[^`\n]*\$\{[^`\n]*`|\[[^\][\n]*getFullYear\(\)[^\][\n]*\]|getFullYear\(\)[^;\n]*/g)) {
      if (/get(?:UTC)?FullYear\(\)/.test(found[0]) && /get(?:UTC)?Month\(\)/.test(found[0]) && /get(?:UTC)?Day\(\)/.test(found[0]) && !/get(?:UTC)?Date\(\)/.test(found[0])) report('weekday-for-day', one, found.index, found[0].slice(0, 90))
    }
    each(/\bDate\.now\(\)\s*(?:[<>]=?)\s*[\w.?!]*\b(?:exp|iat|nbf)\b(?!\s*\*)|\b[\w.?!]*\b(?:exp|iat|nbf)\s*[<>]=?\s*Date\.now\(\)(?!\s*\/)|new Date\(\s*[\w.?!]*\.(?:exp|iat|nbf)\s*\)/g, 'seconds-as-milliseconds')
    each(/\b(?:new Date\(\s*\)|new Date\(Date\.now\(\)[^)\n]*\)|\b(?:now|today|todayDate|currentDate))\s*\.toISOString\(\)\s*\.\s*(?:slice\(\s*0\s*,\s*(?:10|7)\s*\)|(?:substring|substr)\(\s*0\s*,\s*(?:10|7)\s*\)|split\(\s*['"]T['"]\s*\))/g, 'utc-day', (found) => {
      // In the name of a file nobody minds
      return /file_?name|download|\.(?:csv|zip|json|pdf|xlsx|log|txt)\b/i.test(text.slice(text.lastIndexOf('\n', found.index) + 1).split('\n')[0]) ? null : found[0]
    })
    each(/(\w+)\.set(?:UTC)?Month\(([^;\n]*)\)/g, 'month-overflow', (found) => {
      const before = text.slice(Math.max(0, found.index - 200), found.index)
      if (/,/.test(found[2].replace(/\([^)]*\)/g, '')) || !/[+-]/.test(found[2])) return null
      return new RegExp(`\\b${found[1]}\\.set(?:UTC)?Date\\(\\s*1\\s*\\)`).test(before) ? null : found[0]
    })
    each(/\bnew Date\(\s*\w+\.get(?:UTC)?FullYear\(\)\s*,\s*\w+\.get(?:UTC)?Month\(\)\s*[+-]\s*\w+\s*,\s*\w+\.get(?:UTC)?Date\(\)/g, 'month-overflow')
    each(/(?:\/|\*)\s*\(?[^;\n]*\b365(?:\.25)?\b[^;\n]*/g, 'year-as-365-days', (found) => (/^\//.test(found[0]) && /Math\.(floor|trunc|round)|age|years?|adult|born|birth/i.test(text.slice(text.lastIndexOf('\n', found.index) + 1, found.index)) ? found[0].slice(0, 80) : null))
    each(/\b1\s*-\s*[\w.()]+\.get(?:UTC)?Day\(\)(?!\s*(?:\|\||\)\s*%))|get(?:UTC)?Date\(\)\s*-\s*\w+\.get(?:UTC)?Day\(\)\s*\+\s*1\b/g, 'sunday-goes-forward', (found) => (/\(\s*$/.test(text.slice(0, found.index)) && /^\s*[-+]\s*7\s*\)\s*%/.test(text.slice(found.index + found[0].length)) ? null : found[0]))
    if (/(^|\/)(jobs?|cron|workers?|server|emails?|mail(er|s)?|notifications?|reminders?|queues?|tasks)(\/|\.)/i.test(one.file) && !/^['"]use client/m.test(text)) {
      for (const found of text.matchAll(/\.toLocale(Time|Date)?String\(/g)) {
        const call = callAt(text, found.index)
        const time = found[1] === 'Time' || /\bhour\b|timeStyle/.test(call)
        if (time && !/timeZone/.test(call) && !/\.\.\.|,\s*\w+\s*\)$/.test(call)) report('zone-of-the-server', one, found.index, call)
      }
    }
    each(/\.set(?:UTC)?Hours\(\s*23\s*,\s*59\s*(?:,\s*59\s*)?\)|T23:59(?::59)?(?!\.|:|\d)/g, 'last-second-missing')
    each(/['"](?:EST|CST|MST|PST|EDT|CDT|MDT|PDT|CET|CEST|BST|IST)['"]|\.utcOffset\(\s*['"]?[+-]?\d[^)]*\)|['"`][^'"`\n]*T[\d:.${}\w]*[+-](?!00:?00)\d\d:?\d\d['"`]/g, 'fixed-offset')
    each(/[^\n;]*getTimezoneOffset\(\)\s*\*\s*6(?:0_?000|0\s*\*\s*1000|e4)[^\n;]*/g, 'clock-shifted-by-hand', (found) => {
      // Fine if it is only used to write the local time, as for <input type="datetime-local">
      return /toISOString\(\)/.test(text.slice(found.index, found.index + found[0].length + 80)) ? null : found[0].trim().slice(0, 100)
    })
    each(/new Date\(\s*[\w.()]*\.toLocaleString\([^\n]*timeZone[^\n]*/g, 'time-through-text', (found) => found[0].slice(0, 100))
  }

  if (kind === 'py') {
    for (const [format, index] of formats(one)) {
      if (/%[Yy].*%V|%V.*%Y/.test(format) && !format.includes('%G')) report('week-with-wrong-year', one, index, format)
      if (format.includes('%I') && !format.includes('%p')) report('no-am-pm', one, index, format)
    }
    each(/\b(?:datetime\.)?datetime\.now\(\s*\)\s*\.(?:isoformat\([^)]*\)\s*\+\s*f?['"]Z|strftime\(\s*['"][^'"]*Z['"])|\{\s*(?:datetime\.)?datetime\.now\(\)\.isoformat\(\)\s*\}Z/g, 'local-called-utc')
    each(/\btzinfo\s*=\s*pytz\.timezone\([^)]*\)/g, 'pytz-in-constructor')
    const zones = [...text.matchAll(/^\s*(\w+)\s*=\s*pytz\.timezone\(/gm)].map(([, name]) => name)
    if (zones.length) each(new RegExp(`\\btzinfo\\s*=\\s*(?:${zones.join('|')})\\b`, 'g'), 'pytz-in-constructor')
    each(/\.replace\(\s*month\s*=\s*[^)\n]*[+-]\s*\d+[^)\n]*\)/g, 'next-month-fails')
    each(/\.replace\(\s*year\s*=\s*[^)\n]*\)/g, 'leap-day-fails', (found) => (/day\s*=/.test(found[0]) || /except ValueError/.test(text.slice(found.index, found.index + 200)) ? null : found[0]))
    each(/\b(?:datetime\.)?datetime\.(?:utcnow\(\)|utcfromtimestamp\([^)\n]*\))/g, 'naive-utc', (found) => (/^\s*\.replace\(\s*tzinfo/.test(text.slice(found.index + found[0].length)) ? null : found[0]))
    each(/\.days\s*(?:\/\/?)\s*365(?:\.25)?/g, 'year-as-365-days')
    each(/\btime\(\s*23\s*,\s*59\s*(?:,\s*59\s*)?\)|hour\s*=\s*23\s*,\s*minute\s*=\s*59(?![^)\n]*microsecond)[^)\n]*|T23:59(?::59)?(?!\.|:|\d)/g, 'last-second-missing')
    each(/\btimezone\(\s*(?:datetime\.)?timedelta\(\s*hours\s*=\s*-?[1-9][^)\n]*\)|timezone\(\s*['"](?:EST|MST|HST)['"]\)|ZoneInfo\(\s*['"](?:EST|MST|HST)['"]\)/g, 'fixed-offset')
  }

  // minute hour day month weekday, in any kind of file
  for (const found of text.matchAll(/["'`]((?:[\d*,/-]+\s+)?[\d*,/-]+\s+[\d*,/-]+\s+(\d[\d,-]*)\s+([\d*,/-]+|[A-Z]{3})\s+[\d*?,/A-Z-]+)["'`]/g)) {
    if (/\b(29|30|31)\b/.test(found[2]) && found[3] === '*') report('cron-misses-months', one, found.index, found[1])
  }
}

// Dates in SQL, also inside of strings in the code
const SQL = {
  now: /\bcurrent_(?:date|timestamp)\b|\bnow\(\)/gi,
  day: /::date\b|\bdate_trunc\(|\bto_char\(/gi,
  add: /\binterval\s+'[^'\n]+'/gi,
  zone: /\bat time zone\b|\bconvert_tz\(/gi,
}

export function scan(root) {
  const files = load(root)
  const findings = []
  const report = (rule, one, index, detail) => {
    // A pattern may begin with the line break or spaces before the code
    const line = lineAt(one.text, index + (one.text.slice(index).match(/^\s*/)?.[0].length ?? 0))
    if (new RegExp(`audit-ignore:\\s*${rule}\\b\\s+\\S+`).test(one.raw.split('\n')[line - 2] ?? '')) return
    if (findings.some((other) => other.rule === rule && other.file === one.file && other.line === line)) return
    findings.push({ level: RULES[rule][0], rule, file: one.file, line, detail: detail.trim().replace(/\s+/g, ' ') })
  }
  // Columns that are a timestamp without a zone in every table that has them
  const columns = new Map()
  for (const { text } of files.filter(({ file }) => file.endsWith('.sql'))) {
    for (const [, name, type] of text.matchAll(/[\s("`](\w+)["`]?\s+(timestamptz|timestamp\s+with\s+time\s+zone|timestamp)\b/gi)) columns.set(name, (columns.get(name) ?? true) && /^timestamp$/i.test(type))
  }
  const bare = [...columns].filter(([, without]) => without).map(([name]) => name)
  if (bare.length) for (const one of files) {
    for (const found of one.text.matchAll(new RegExp(`\\b(?:${bare.join('|')})["\`]?\\s+at time zone\\s+(?!['"]?utc)[^\\s,)]+`, 'gi'))) report('zone-backwards', one, found.index, found[0])
  }
  const map = Object.fromEntries(Object.keys(KINDS).map((kind) => [kind, []]))
  for (const one of files) {
    look(one, report)
    for (const kind of Object.keys(KINDS)) {
      const seen = new Set()
      const places = [PLACES[one.kind][kind], SQL[kind]].flatMap((pattern) => (pattern ? [...one.text.matchAll(pattern)] : [])).sort((a, b) => a.index - b.index)
      for (const found of places) {
        const line = lineAt(one.text, found.index + found[0].match(/^\s*/)[0].length)
        if (seen.has(line)) continue
        seen.add(line)
        map[kind].push({ file: one.file, line, code: one.text.split('\n')[line - 1].trim().slice(0, 110) })
      }
    }
  }
  const all = files.filter(({ kind }) => kind !== 'other').map(({ text }) => text).join('\n') + files.filter(({ file }) => file.endsWith('package.json')).map(({ text }) => text).join('\n')
  const libraries = ['date-fns-tz', '@date-fns/tz', 'date-fns', 'dayjs', 'moment-timezone', 'moment', 'luxon', '@js-joda/core', 'temporal-polyfill', '@js-temporal/polyfill', 'pytz', 'zoneinfo', 'dateutil', 'arrow', 'pendulum'].filter((name) => new RegExp(`['"]${name.replace(/[/-]/g, '\\$&')}(?:['"/])|(?:import|from)\\s+${name.replace(/[/-]/g, '\\$&')}\\b`).test(all))
  const rank = { HIGH: 0, MEDIUM: 1 }
  findings.sort((a, b) => rank[a.level] - rank[b.level] || a.rule.localeCompare(b.rule) || a.file.localeCompare(b.file) || a.line - b.line)
  return { files: new Set(Object.values(map).flat().map(({ file }) => file)).size, libraries, map, findings }
}

function print({ files, libraries, map, findings }, all) {
  if (!files) { console.log('No date or time code found.'); return }
  console.log(`MAP  ${files} files with date or time code. Libraries: ${libraries.join(', ') || 'none'}`)
  for (const [kind, places] of Object.entries(map)) {
    if (!places.length) continue
    console.log(`\n${KINDS[kind]} (${places.length})`)
    for (const { file, line, code } of places.slice(0, all ? Infinity : 15)) console.log(`  ${file}:${line}  ${code}`)
    if (!all && places.length > 15) console.log(`  … ${places.length - 15} more with --all`)
  }
  let last = ''
  for (const { level, rule, file, line, detail } of findings) {
    if (rule !== last) console.log(`\n${level}  ${rule}: ${RULES[rule][1]}`)
    last = rule
    console.log(`  ${file}:${line}  ${detail}`)
  }
  console.log(`\n${findings.length} findings. Most mistakes can't be found this way. Next: read references/questions.md and answer each question for the places above.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) console.log(HELP)
  else {
    const result = scan(path.resolve(args.find((arg) => !arg.startsWith('-')) ?? '.'))
    if (args.includes('--json')) console.log(JSON.stringify(result, null, 2))
    else print(result, args.includes('--all'))
    if (result.findings.some(({ level }) => level === 'HIGH')) process.exitCode = 1
  }
}
