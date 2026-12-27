const formatters = new Map()
function formatter(zone) {
  if (!formatters.has(zone)) formatters.set(zone, new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }))
  return formatters.get(zone)
}

/** What calendar and clock on the wall show at this moment. */
export function wall(moment, zone) {
  const parts = Object.fromEntries(formatter(zone).formatToParts(moment).map(({ type, value }) => [type, value]))
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}`, second: parts.second }
}

export const dayIn = (moment, zone) => wall(moment, zone).day

/** Minutes east of UTC. */
export function offsetAt(moment, zone) {
  const { day, time, second } = wall(moment, zone)
  return Math.round((Date.parse(`${day}T${time}:${second}Z`) - moment.getTime()) / 60_000)
}

/** The moment at which the wall shows this day and time. */
export function toMoment(day, time, zone) {
  const guess = new Date(`${day}T${time}:00Z`)
  return new Date(guess.getTime() - offsetAt(guess, zone) * 60_000)
}
