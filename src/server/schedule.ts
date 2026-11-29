import { Temporal } from "@js-temporal/polyfill"
import type { Schedule } from "../model.js"

export function localInstant(local: string, timezone: string): number | null {
  const wall = Temporal.PlainDateTime.from(local)
  const zoned = wall.toZonedDateTime(timezone, { disambiguation: "earlier" })
  return zoned.toPlainDateTime().equals(wall) ? zoned.epochMilliseconds : null
}

export function scheduleAnchor(schedule: Schedule, now: number): number {
  const { rule, timezone } = schedule
  if (rule.type !== "interval" || !rule.local) return now
  const at = localInstant(rule.local, timezone)
  if (at === null) throw new Error("The start time does not exist in this time zone.")
  return at
}

/** The first occurrence strictly after the reference instant. */
export function nextOccurrence(schedule: Schedule, anchor: number, after: number): number | null {
  const { rule, timezone } = schedule
  if (rule.type === "once") {
    const at = localInstant(rule.local, timezone)
    return at !== null && at > after ? at : null
  }
  if (rule.type === "interval") {
    if (anchor > after) return anchor
    const interval = rule.every * (rule.unit === "hour" ? 3600000 : 60000)
    return anchor + (Math.floor((after - anchor) / interval) + 1) * interval
  }

  const date = Temporal.Instant.fromEpochMilliseconds(after)
    .toZonedDateTimeISO(timezone)
    .toPlainDate()
  for (let offset = 0; offset <= 14; offset++) {
    const day = date.add({ days: offset })
    if (rule.type === "weekly" && day.dayOfWeek !== rule.weekday) continue
    const at = localInstant(day.toPlainDateTime(rule.time).toString(), timezone)
    if (at !== null && at > after) return at
  }
  throw new Error("Could not calculate the next scheduled time.")
}
