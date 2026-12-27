# The benchmark

Two small apps with planted date and time mistakes were audited by Claude Code with Claude Sonnet 5, each time in a fresh copy. The agent never had the answers. The reports are as it wrote them, and were compared with the answers by hand. If a finding names the place and the consequence, it counts, also if it shares a row with another one.

| App | With the skill | Without |
|---|---|---|
| [parlo](parlo), 24 mistakes ([answers](answers-parlo.md)) | 19, 22, 14 | 10, 7, 11 |
| [clubdesk](clubdesk), 16 mistakes ([answers](answers-clubdesk.md)) | 11, 13, 12 | 11, 9, 9 |

**The second row is the fairer one.** clubdesk was written before the skill existed. parlo was written after the questions, and I improved the skill after the first runs on it, see below.

| Run | Found | Time | Cost |
|---|---|---|---|
| parlo [skill 1](results/parlo-skill-1.md), [2](results/parlo-skill-2.md), [3](results/parlo-skill-3.md) | 19, 22, 14 | 513, 647, 669 s | $1.01, $0.76, $1.55 |
| parlo [plain 1](results/parlo-plain-1.md), [2](results/parlo-plain-2.md), [3](results/parlo-plain-3.md) | 10, 7, 11 | 238, 172, 218 s | $0.38, $0.32, $0.40 |
| clubdesk [skill 1](results/clubdesk-skill-1.md), [2](results/clubdesk-skill-2.md), [3](results/clubdesk-skill-3.md) | 11, 13, 12 | 409, 415, 493 s | $0.95, $0.78, $0.89 |
| clubdesk [plain 1](results/clubdesk-plain-1.md), [2](results/clubdesk-plain-2.md), [3](results/clubdesk-plain-3.md) | 11, 9, 9 | 211, 177, 198 s | $0.54, $0.50, $0.36 |

The requests were "Audit the date and time code of this project. Your last message is the report." for parlo and "Find the date and time zone bugs in this project. Your last message is the report." for clubdesk.

## The first round on parlo

The first version of the skill found [15](results/parlo-first-1.md), [13](results/parlo-first-2.md), [21](results/parlo-first-3.md), [16](results/parlo-first-4.md) and [9](results/parlo-first-5.md) of 24.

- In runs 1 and 2 the permissions of my test kept the agent from running Node.js, so it had neither the scanner nor a way to try things. Runs 4 and 5 replaced them.
- In run 5 the agent never opened the list of questions. It found 9, about as many as without the skill.

After that the skill got a rule that there is no audit without the questions, a step that compares every promise in the text with the code, and three more rules for the scanner. All later runs opened the questions.

## What the reports got wrong

- **"Free until the end of the day before."** The code of parlo wants 24 hours. Only two reports found it, and several with the skill call it correct.
- **The offset at the wrong moment** (parlo 1) was found more often without the skill than with it.
- **A false alarm:** two reports with the skill say that reminders never reach people in zones with half hours. They do, at 18:30.
- **"Consistent".** One report with the skill calls the token in clubdesk fine, which expires after 3.6 seconds instead of an hour.

## What this doesn't show

- They are small apps, and I planted the mistakes. Yours may be harder or easier.
- Three runs for each number are few, and they differ a lot.
- The skill takes about twice the time and costs two to three times as much.
