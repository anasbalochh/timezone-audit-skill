import { runJobs } from './jobs/queue.js'
import { sendReminders } from './jobs/reminders.js'
import { renewMemberships } from './billing/renew.js'
import { withLock } from './lib/lock.js'
const log = (error) => console.error(error)
setInterval(() => runJobs().catch(log), 2_000)
setInterval(() => withLock('reminders', sendReminders).catch(log), 60_000)
setInterval(() => withLock('renewals', renewMemberships).catch(log), 60 * 60_000)
