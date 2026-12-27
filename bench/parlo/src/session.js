import { query } from './lib/db.js'

export async function session(req, res, next) {
  const token = req.headers.authorization?.slice(7)
  const [link] = await query('select * from login_links where token = $1 and expires_at > now()', [token ?? ''])
  if (!link) return res.status(401).end()
  ;[req.student] = await query('select * from students where id = $1', [link.student_id])
  ;[req.teacher] = await query('select * from teachers where email = $1', [req.student.email])
  ;[req.school] = await query('select * from schools where id = $1', [req.student.school_id])
  next()
}
