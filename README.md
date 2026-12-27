# timezone-audit-skill

Find the date and time bugs that only show at night, in another country, on the 31st or when the clocks change. An agent skill, and a tool that runs your tests on those days.

Works with Claude Code, Codex, Copilot, OpenCode and other agents that read `SKILL.md`. The tools read JavaScript, TypeScript and Python and also work without an agent.

[![test](https://github.com/anasbalochh/timezone-audit-skill/actions/workflows/test.yml/badge.svg)](https://github.com/anasbalochh/timezone-audit-skill/actions/workflows/test.yml)

## For humans

### Do your tests pass on 31 January?

These two pass today, here:

```js
test('a plan is renewed in the next month', () => {
  const now = new Date()
  assert.equal(nextMonth(now).getMonth(), (now.getMonth() + 1) % 12)
})
test('a birthday stays on its day', () => {
  assert.equal(new Date('2008-05-04').getDate(), 4)
})
```

Run them in four time zones and on seven difficult days:

```
$ node travel.mjs -- node --test

As it is: ended with 0

same       in UTC
BROKEN     in America/Los_Angeles (ended with 1)
    ✖ a birthday stays on its day
      3 !== 4
same       in Asia/Kolkata
same       in Pacific/Auckland
…
BROKEN     31 January (ended with 1)
    ✖ a plan is renewed in the next month
      2 !== 1
same       29 February
```

(Output shortened.) The time zone changes for everything that runs in Node.js. The clock moves in Node.js programs, their child processes and workers, such as `node --test`. Jest gives each test file a context of its own with the real clock, so there only the time zones count. Nothing to install, nothing to change in your project: [travel.mjs](skills/timezone-audit/scripts/travel.mjs).

### Let your agent look for the rest

```
audit our date and time code
why is this report off by one day for our American customers?
the clocks change next week, is our booking code ready?
```

You get a report like this:

> | # | Level | Problem | Where |
> |---|---|---|---|
> | 1 | Critical | Money report converts time zone backwards on an untyped column | reports/money.js:9-10 |
> | 6 | Critical | Billing day drifts permanently for 29th/30th/31st joiners | plans/members.js:17 |
> | 7 | High | Weekly lesson shifts an hour across DST | lessons/book.js:19-23 |
> | 13 | High | `weekStart` gives next Monday on a Sunday | lib/days.js:16 |

From [a real report](bench/results/parlo-skill-2.md), shortened. Each problem comes with an example, a moment and a place, and a fix.

### Does it work?

Two small apps with planted mistakes, audited by Claude Code with Claude Sonnet 5, three times each:

| | With the skill | Without |
|---|---|---|
| App 1, 24 mistakes | **19, 22, 14** | 10, 7, 11 |
| App 2, 16 mistakes | **11, 13, 12** | 11, 9, 9 |

The second app is the fairer test: it's older than the skill. There the skill helps a bit, not a lot. An audit with it takes 7 to 11 minutes and costs $0.76 to $1.55, two to three times as much as without. [All reports, the answers and what went wrong](bench/README.md).

### What it asks

[39 questions](skills/timezone-audit/references/questions.md) that the agent has to answer with a line of your code:

| | |
|---|---|
| **Which day is it?** | "Today" on a server is tomorrow for half of your users |
| **Moments, days, times on the wall** | Birthdays that move by a day, 9:00 that becomes 8:00 |
| **Adding** | One month after 31 January, dates that drift from the 31st to the 28th |
| **Counting** | 0 days left on the last day, ages divided by 365 |
| **When the clocks change** | 2:30 doesn't exist on one night and comes twice on another |
| **Jobs and reminders** | Cron in UTC that promises "8 in the morning", people born on 29 February |
| **Weeks, months, years** | Mondays that follow on a Sunday, week 53 |
| **Reading and showing** | Mails in the time of the server, `mm` for months, calendar files |

## For agents

### Install

Any agent, with the [skills](https://github.com/vercel-labs/skills) command:

```bash
npx skills add anasbalochh/timezone-audit-skill
```

Claude Code, as a plugin:

```
/plugin marketplace add anasbalochh/timezone-audit-skill
/plugin install timezone-audit@timezone-audit-skill
```

By hand: copy the folder `skills/timezone-audit` into the skills folder of your agent.

| Agent | Skills folder |
|---|---|
| Claude Code | `~/.claude/skills/` |
| Codex | `~/.codex/skills/` |
| GitHub Copilot | `~/.copilot/skills/`, or `.github/skills/` in a repository |
| OpenCode | `~/.config/opencode/skills/` |
| Antigravity | `~/.gemini/config/skills/` |

The tools need Node.js 22 or newer and have no dependencies.

### Files

| File | What it is |
|---|---|
| [SKILL.md](skills/timezone-audit/SKILL.md) | The steps of an audit |
| [references/questions.md](skills/timezone-audit/references/questions.md) | The 39 questions, and dates to try |
| [scripts/travel.mjs](skills/timezone-audit/scripts/travel.mjs) | Runs a command in other time zones and on difficult days |
| [scripts/scan.mjs](skills/timezone-audit/scripts/scan.mjs) | Maps the date code and finds what can be seen without running it |
| [bench/](bench) | The apps with planted mistakes, the answers and the reports |

### The tools on their own

```bash
# every place that reads the clock, makes a day, adds a month, names a zone … and 21 kinds of mistakes
node skills/timezone-audit/scripts/scan.mjs path/to/project

# your tests, elsewhere and on other days
node skills/timezone-audit/scripts/travel.mjs -- npm test

# one moment, one place
node skills/timezone-audit/scripts/travel.mjs --at 2026-10-25T00:30Z --zone Europe/Berlin -- node try.mjs
```

Both end with an error if they find something serious, so they can run in CI. To accept a finding of the scanner, write why on the line above it:

```js
// audit-ignore: utc-day because the job and its log both count days in UTC
const day = new Date().toISOString().slice(0, 10)
```

What they can't do: `travel.mjs` moves the clock only in Node.js. Programs in other languages get the time zone, on Linux and Mac. The scanner sees a small part of the mistakes.

## Contributing

A false alarm or a bug that it missed is the most useful thing to report: open an issue with the code. Run our tests with `npm test`.

## License

[MIT](LICENSE)
