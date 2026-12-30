import type { Fresh, Implementer, LevelName, MainSession } from '../types'
import { noteOf, thousands, warmUntil } from './agents'
import { AUTO_COMPACT, readingsOf } from './band'
import type { BandInput, ContextReading, Readings, WindowReading } from './band'
import { span } from './burst'
import type { Ladders } from './config'
import { duration } from './forecast'
import { signed, timingOf } from './levels'
import { clockAt, perHour } from './summary'

const clock = (ms: number, { now, offset }: Readings): string => clockAt(ms, now, offset)

const nextOf = (level: LevelName | 'ok', ladder: Ladders['context']): string => {
  const next = ladder[ladder.findIndex(one => one.name === level) + 1]

  return next === undefined ? 'the last level' : `next level ${next.name} at ${next.at}%`
}

const contextLine = ({ figure, isBurst, rise }: ContextReading, ladder: Ladders['context']): string => {
  if (figure === null) {
    return 'context: no reading yet'
  }

  const burst = rise === null || rise.value <= 0 ? (isBurst ? ', burst on' : '') : `, burst on: up ${rise.value}% in the last ${rise.calls} tool call${rise.calls === 1 ? '' : 's'}`

  return `context: ${figure.percent}% used, level ${figure.level}, ${nextOf(figure.level, ladder)}${burst}`
}

const windowLine = (one: WindowReading, readings: Readings): string => {
  const { limit, pace, projection, out, burst, warmsUntil } = one
  const timing = timingOf(limit, readings.now)
  const at = (ms: number): string => `in ${duration(ms)} (${clock(readings.now + ms, readings)})`

  if (one.resetAt !== null) {
    return `${one.label} window: reset at ${clock(one.resetAt, readings)}, no reading since`
  }

  return [
    `${one.label} window: ${limit.percentUsed}% used`,
    ...(projection === null ? [] : [`${Math.round(projection.atReset)}% projected at the reset`]),
    pace !== null
      ? `pace ${signed(pace.value)}, level ${pace.level}`
      : warmsUntil === null
        ? 'no pace'
        : `no pace yet, warming up for ${duration(warmsUntil - readings.now)}`,
    ...(out !== null ? [out === 0 ? 'out now' : `runs out ${at(out)}`] : projection === null ? [] : ['lasts to its reset']),
    ...(timing === null ? [] : [`resets ${at(timing.left)}`]),
    ...(burst === null ? (one.isBurst ? ['burst on'] : []) : [`burst on: ${perHour(burst.rate)}% per hour over the last ${span(burst.lookback)}`]),
  ].join(', ')
}

const cacheLine = ({ status, cache }: MainSession, readings: Readings): string => {
  if (cache === null) {
    return 'session cache: no reading yet'
  }

  const warm = warmUntil(cache.expiresAt, readings.now)
  const state =
    status === 'busy'
      ? 'active'
      : cache.isWarm && warm !== null
        ? `warm until ${clock(warm, readings)}`
        : 'cold'
  const rewrite = cache.recacheTokens === null ? '' : `, ${thousands(cache.recacheTokens)} to write again once cold`

  return `session cache: ${state}, ${cache.ttl} lifetime${rewrite}`
}

/** The reading know-your-limits gives the model: context, the auto-compact line while it is on, one line per window, the session cache, where a fresh session starts and one resume line per idle implementer given. */
export const status = (band: BandInput, fresh: Fresh | null, idle: readonly Implementer[], isAutoCompactOn: boolean): string => {
  const readings = readingsOf(band)

  return [
    contextLine(readings.context, band.config.context),
    ...(isAutoCompactOn ? [AUTO_COMPACT] : []),
    ...(readings.windows.length === 0 ? ['rate-limit windows: none (no subscription)'] : readings.windows.map(one => windowLine(one, readings))),
    cacheLine(readings.main, readings),
    `fresh session: ${fresh === null ? 'no reading' : `starts at ${fresh.percent}% (${thousands(fresh.tokens)})`}`,
    ...(!band.config.agentsNote ? [] : idle.length === 0 ? ['idle implementers: none'] : ['idle implementers:', ...idle.map(one => noteOf(one, band.now, ms => clock(ms, readings)))]),
  ].join('\n')
}
