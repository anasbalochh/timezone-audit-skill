// Days of the calendar are texts: '2026-05-04'
export const DAY = 24 * 60 * 60 * 1000
const utc = (day) => new Date(`${day}T00:00:00Z`)
const text = (date) => date.toISOString().slice(0, 10)

export const addDays = (day, count) => text(new Date(utc(day).getTime() + count * DAY))
export const daysBetween = (from, to) => (utc(to) - utc(from)) / DAY

export function addMonths(day, count) {
  const [year, month, date] = day.split('-').map(Number)
  const last = new Date(Date.UTC(year, month + count, 0)).getUTCDate()
  return text(new Date(Date.UTC(year, month - 1 + count, Math.min(date, last))))
}

/** The Monday of the week. */
export const weekStart = (day) => addDays(day, 1 - utc(day).getUTCDay())

/** '2026-W19' */
export function weekName(day) {
  const thursday = addDays(day, 4 - (utc(day).getUTCDay() || 7))
  const week = Math.floor(daysBetween(`${thursday.slice(0, 4)}-01-01`, thursday) / 7) + 1
  return `${day.slice(0, 4)}-W${String(week).padStart(2, '0')}`
}
