import cron from 'node-cron'
import { renewMembers } from '../plans/members.js'
import { sendBirthdayCards } from './birthdays.js'
import { remindOfLessons, remindOfStreaks } from './reminders.js'
import { closeDay } from '../reports/money.js'
import { mailTeachers } from './teachers.js'

// Every hour: each student gets it in their own evening
cron.schedule('0 * * * *', () => remindOfLessons())
cron.schedule('0 * * * *', () => remindOfStreaks())

cron.schedule('0 6 * * *', () => renewMembers())
cron.schedule('0 9 * * *', () => sendBirthdayCards())

// The plan of the day, at 8 in the morning in Berlin
cron.schedule('0 7 * * 1-5', () => mailTeachers())

// Close the books of the day before, at night when nobody pays
cron.schedule('30 2 * * *', () => closeDay(), { timezone: 'Europe/Berlin' })
