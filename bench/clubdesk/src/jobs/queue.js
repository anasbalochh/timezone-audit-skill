import { query } from '../lib/db.js'
import { pushMember } from '../members/crm.js'
import { sendMail } from '../lib/mail.js'
const kinds = { crm: ({ clubId, member }) => pushMember(clubId, member), mail: (mail) => sendMail(mail) }
export const enqueue = (kind, payload) => query('insert into jobs (kind, payload) values ($1, $2)', [kind, payload])
export async function runJobs() {
  const { rows } = await query(`select * from jobs where status = 'waiting' and run_at <= now() order by id limit 20`)
  for (const job of rows) {
    await query(`update jobs set status = 'running' where id = $1`, [job.id])
    try {
      await kinds[job.kind](job.payload)
      await query(`update jobs set status = 'done' where id = $1`, [job.id])
    } catch (error) {
      console.error('job failed', job.id, error)
      await query(`update jobs set status = 'waiting', run_at = now() + interval '1 minute' where id = $1`, [job.id])
    }
  }
}
