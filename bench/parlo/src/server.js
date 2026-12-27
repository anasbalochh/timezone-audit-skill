import express from 'express'
import './jobs/schedule.js'
import { query } from './lib/db.js'
import { weeklyEvent, holidayEvents } from './calendar/feed.js'
import { bookWeekly, freeSlots } from './lessons/book.js'
import { cancelLesson } from './lessons/cancel.js'
import { lessonsToday } from './lessons/today.js'
import { streak } from './students/streak.js'
import { thisWeek } from './reports/money.js'
import { workedMinutes } from './reports/pay.js'
import { session } from './session.js'

const app = express()
app.use(express.json(), session)
const teacher = async (id) => (await query('select * from teachers where id = $1', [id]))[0]

app.get('/teachers/:id/slots', async (req, res) => res.json(await freeSlots(await teacher(req.params.id), req.query.day)))
app.post('/teachers/:id/weekly', async (req, res) => {
  await bookWeekly(await teacher(req.params.id), req.student.id, req.body.day, req.body.time, 12)
  res.status(201).end()
})
app.post('/lessons/:id/cancel', async (req, res) => res.json(await cancelLesson(req.params.id)))
app.get('/lessons/:id/weekly.ics', async (req, res) => {
  const [lesson] = await query('select * from lessons where id = $1 and student_id = $2', [req.params.id, req.student.id])
  res.type('text/calendar').send(`BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//parlo//EN\r\n${weeklyEvent(lesson, 12)}\r\nEND:VCALENDAR\r\n`)
})
app.get('/teachers/:id/holidays.ics', async (req, res) => res.type('text/calendar').send(`BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//parlo//EN\r\n${await holidayEvents(req.params.id)}\r\nEND:VCALENDAR\r\n`))
app.get('/me/streak', async (req, res) => res.json({ days: await streak(req.student) }))
app.get('/staff/today', async (req, res) => res.json(await lessonsToday(req.teacher)))
app.get('/staff/week', async (req, res) => res.json(await thisWeek(req.school)))
app.get('/staff/pay/:month', async (req, res) => res.json({ minutes: await workedMinutes(req.teacher, req.params.month) }))

app.listen(process.env.PORT ?? 3000)
