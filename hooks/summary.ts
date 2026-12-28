import type { ContextReading, Readings, WindowReading } from './band'
import { span } from './burst'
import { duration } from './forecast'
import { KINDS } from './levels'

const MIN = 60_000
const HOUR = 3_600_000

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const rankOf = (kind: string): number => KINDS.findIndex(known => known === kind)

const two = (value: number): string => String(value).padStart(2, '0')

const dated = (ms: number, now: number, offset: (ms: number) => number): { time: string; isToday: boolean } => {
  const local = (at: number): Date => new Date(at - offset(at) * 60_000)
  const date = local(ms)
  const today = local(now)
  const time = `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`
  const isToday = date.toISOString().slice(0, 10) === today.toISOString().slice(0, 10)

  return { time: isToday ? time : `${WEEKDAYS[date.getUTCDay()]} at ${time}`, isToday }
}

/** The local clock text of a time: `HH:MM` today, else the weekday and `HH:MM`; the offset is minutes from UTC as `Date.getTimezoneOffset` gives it. */
export const clockAt = (ms: number, now: number, offset: (ms: number) => number): string => dated(ms, now, offset).time

const when = ({ now, offset }: Readings, ms: number): string => {
  const { time, isToday } = dated(ms, now, offset)

  return `${isToday ? 'at' : 'on'} ${time}`
}

const perHour = (rate: number): string => {
  const value = rate * HOUR

  return value >= 10 ? String(Math.round(value)) : String(Math.round(value * 10) / 10)
}

const thousands = (tokens: number): string => `${Math.round(tokens / 1000)}k`

const ending = ({ projection }: WindowReading): string => (projection === null ? '' : `, ending near ${Math.round(projection.atReset)}%`)

const warmingUp = (readings: Readings, one: WindowReading, until: number): string => {
  const left = until - readings.now
  const wait = left < HOUR ? `for ${Math.ceil(left / MIN)} more minute${left <= MIN ? '' : 's'}` : `until ${clockAt(until, readings.now, readings.offset)}`

  return `The ${one.label} window is warming up ${wait}${ending(one)}`
}

type Part = { label: string; out: number | null; head: string; burst: string }

const part = (readings: Readings, one: WindowReading): Part | null => {
  const { out, pace, burst: spike } = one
  const lone = (head: string): Part => ({ label: one.label, out: null, head, burst: '' })

  if (!one.isKnown) {
    return null
  }

  if (one.isReset) {
    return lone(`The ${one.label} window reset ${when(readings, Date.parse(one.limit.resetsAt ?? ''))}, with no reading since`)
  }

  if (pace === null) {
    return one.warmsUntil === null ? null : lone(warmingUp(readings, one, one.warmsUntil))
  }

  const { reset } = pace
  const fate =
    out === null
      ? `lasts to its reset ${when(readings, reset)}${ending(one)}`
      : `runs out ${duration(reset - readings.now - out)} before its reset, ${when(readings, readings.now + out)}`
  const burst = spike === null ? '' : ` The last ${span(spike.lookback)} burned ${perHour(spike.rate)}% per hour.`

  return {
    label: one.label,
    out,
    head: `The ${one.label} window is ${pace.level} at ${pace.value > 0 ? '+' : ''}${pace.value}% pace and ${fate}`,
    burst,
  }
}

const context = ({ figure, rise }: ContextReading): string => {
  if (figure === null) {
    return ''
  }

  const growth =
    rise === null || rise.value <= 0 ? '' : `, up ${rise.value}% in the last ${rise.calls} tool call${rise.calls === 1 ? '' : 's'}`

  return `Context is ${figure.level} at ${figure.percent}%${growth}.`
}

const cache = ({ main, now, offset }: Readings): string => {
  if (main.status === 'busy' || main.cache === null) {
    return ''
  }

  const { expiresAt, recacheTokens } = main.cache
  const rewrite = recacheTokens === null ? '' : `the next prompt writes ${thousands(recacheTokens)} to the cache again.`

  if (main.cache.isWarm && expiresAt !== null && expiresAt > now) {
    return `The session cache stays warm until ${clockAt(expiresAt, now, offset)}.${rewrite === '' ? '' : ` After that, ${rewrite}`}`
  }

  return rewrite === '' ? 'The session cache is cold.' : `The session cache is cold, so ${rewrite}`
}

/** One plain-prose diagnosis of context, the session cache and each window: level, pace, where it ends, run-out against the reset, and any burst. */
export const summary = (readings: Readings): string => {
  const parts = [...readings.windows]
    .sort((a, b) => rankOf(a.limit.kind) - rankOf(b.limit.kind))
    .map(one => part(readings, one))
    .filter((one): one is Part => one !== null)
  const early = parts.filter(one => one.out !== null)
  const tighter = early.length > 1 ? early.reduce((a, b) => ((b.out ?? 0) < (a.out ?? 0) ? b : a)) : undefined
  const windows = parts.map((one, i) => {
    const tail = tighter !== undefined && i === parts.length - 1 ? `, so ${tighter.label} is the tighter limit now` : ''

    return `${one.head}${tail}.${one.burst}`
  })

  return [context(readings.context), cache(readings), ...windows].filter(text => text !== '').join(' ')
}
