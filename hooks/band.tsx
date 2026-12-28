import type { Color } from 'claude-code'

import type { Held, HistoryEntry, Implementers, Latches, LevelName, MainSession, Reading, Samples } from '../types'
import { agentRows, boundOf, deadlineOf, idleOf, isWarm, newestIdle } from './agents'
import type { Ladders } from './config'
import { contextRise, lookbackOf, usageRate } from './burst'
import { duration, projectionOf } from './forecast'
import type { Projection } from './forecast'
import { summary } from './summary'
import { contextHit, isKind, KINDS, paceOf, rangeOf, stageOf, timingOf, windowHit, windowOf } from './levels'
import type { Kind, Limit } from './levels'

/** What the band draws from: the last reading, the window history, burst samples and latches, the recorded implementers, the main session's state and prompt cache, the configuration, the time and the local offset from UTC at a given time, in minutes as `Date.getTimezoneOffset` gives it. */
export type BandInput = {
  reading: Reading | null
  history: Partial<Record<Kind, readonly HistoryEntry[]>>
  samples: Samples
  trail: readonly number[]
  latches: Latches
  held: Held
  implementers: Implementers
  main: MainSession
  config: Ladders
  now: number
  offset: (ms: number) => number
}

/** A run of text in one color, bold when `isBold` is true; no color draws in the default text color. */
export type Span = { text: string; color?: Color; isBold?: boolean }

/** A window's pace with what exists only with it: its level, the bound that ends the level and the reset time in milliseconds. */
export type Pace = { value: number; level: LevelName | 'ok'; range: string; reset: number }

/** One window's reading at the band's time: its label, reset state, projection, pace, run-out (now at 100% used, for a known window whose reset lies ahead within the window's length) and burst, with, while its burst is on and a rate is known, the burst rate and the lookback it spans in milliseconds. */
export type WindowReading = {
  limit: Limit
  label: string
  isKnown: boolean
  isReset: boolean
  warmsUntil: number | null
  projection: Projection | null
  pace: Pace | null
  out: number | null
  isBurst: boolean
  burst: { rate: number; lookback: number } | null
}

/** The context reading at the band's time: its figure when there is a context percent, and the rise over the trail with the tool calls it spans while its burst is on. */
export type ContextReading = {
  figure: { percent: number; level: LevelName | 'ok'; range: string; stage: number } | null
  isBurst: boolean
  rise: { value: number; calls: number } | null
}

/** The band's time and local offset, the main session's state and prompt cache, the context reading and one reading per window: the known kinds first, 5h then 7d, then any other kind in the order the reading lists them. */
export type Readings = {
  now: number
  offset: (ms: number) => number
  main: MainSession
  context: ContextReading
  windows: readonly WindowReading[]
}

const windowReading = (band: BandInput, limit: Limit): WindowReading => {
  const { now, config } = band
  const known = isKind(limit.kind) ? windowOf(limit.kind) : undefined
  const reset = Date.parse(limit.resetsAt ?? '')
  const isBurst = band.latches[limit.kind]?.isOn === true
  const rate = isBurst ? usageRate(band.samples[limit.kind], limit, now, config.tuning) : null
  const lookback = lookbackOf(limit.kind, config.tuning)
  const history = isKind(limit.kind) ? (band.history[limit.kind] ?? []) : []
  const projection = projectionOf(limit, now, history, rate, config.tuning)
  const value = paceOf(limit, now, projection, config.tuning.warmup, Math.max(...config.pace.map(level => level.at)))
  const timing = timingOf(limit, now)
  const warmLeft = timing === null ? 0 : timing.length * config.tuning.warmup - timing.elapsed

  return {
    limit,
    label: known?.label ?? limit.kind,
    isKnown: known !== undefined,
    isReset: reset <= now,
    warmsUntil: warmLeft > 0 ? now + warmLeft : null,
    projection,
    pace:
      value === null
        ? null
        : {
            value,
            level: windowHit(limit, value, config.pace, band.held, config.tuning)?.level.name ?? 'ok',
            range: rangeOf(value, config.pace),
            reset,
          },
    out: timingOf(limit, now) !== null && limit.percentUsed >= 100 ? 0 : (projection?.outIn ?? null),
    isBurst,
    burst: rate === null || lookback === undefined ? null : { rate, lookback },
  }
}

const contextReading = (band: BandInput): ContextReading => {
  const percent = band.reading?.context
  const { config } = band

  if (percent === undefined) {
    return { figure: null, isBurst: false, rise: null }
  }

  const hit = contextHit(percent, config.context, band.held, config.tuning)
  const isBurst = band.latches.context?.isOn === true
  const value = isBurst ? contextRise(band.trail) : null

  return {
    figure: {
      percent,
      level: hit?.level.name ?? 'ok',
      range: rangeOf(percent, config.context),
      stage: stageOf(hit, config.context),
    },
    isBurst,
    rise: value === null ? null : { value, calls: band.trail.length - 1 },
  }
}

const rankOf = (kind: string): number => (isKind(kind) ? KINDS.indexOf(kind) : KINDS.length)

/** Every reading the surfaces draw from, built once from the band's input. */
export const readingsOf = (band: BandInput): Readings => ({
  now: band.now,
  offset: band.offset,
  main: band.main,
  context: contextReading(band),
  windows: [...(band.reading?.rateLimits ?? [])].sort((a, b) => rankOf(a.kind) - rankOf(b.kind)).map(limit => windowReading(band, limit)),
})

const LEFT = 26
const LABEL = 11
const COLUMN = 17

/** The color each level draws in; `ok` draws in `inactive`. */
export const COLORS: Record<LevelName | 'ok', Color> = {
  ok: 'inactive',
  warm: 'warning',
  hot: 'claude',
  full: 'error',
  over: 'error',
}

const MARKS: Record<LevelName | 'ok', string> = {
  ok: '',
  warm: '!',
  hot: '!!',
  over: '!!!',
  full: '!!!',
}

const subtle = (text: string): Span => ({ text, color: 'subtle' })

/** The text of a row, its colors dropped. */
export const plain = (spans: readonly Span[]): string => spans.map(span => span.text).join('')

/** Every glyph the band and the panel draw beyond ASCII; the burst symbol comes from the configuration. */
export const GLYPHS: readonly string[] = ['●', '○', '│', '▲', '▼', '⧗', '↵', '⟲', '▰', '▱', '◆', '→', '·', '…', '▸', '▾']

/** The columns a drawn string takes, counted in code points. */
export const width = (text: string): number => [...text].length

/** Cuts a row to at most `columns` columns, keeping each span's color and boldness and ending a cut row with `…`. */
export const fit = (spans: readonly Span[], columns: number): Span[] => {
  if (width(plain(spans)) <= columns) {
    return [...spans]
  }

  const kept: Span[] = []
  let room = Math.max(0, columns - 1)

  for (const span of spans) {
    if (room === 0) {
      break
    }

    const text = [...span.text].slice(0, room).join('')

    room -= width(text)
    kept.push({ ...span, text })
  }

  const last = kept.pop()

  return [...kept, { ...last, text: `${last?.text ?? ''}…` }]
}

/** The text followed by spaces up to `to` columns; a longer text stays whole. */
export const pad = (text: string, to: number): string => text + ' '.repeat(Math.max(0, to - width(text)))

type Column = { label: string; used: string; pace: string; level: string; color: Color; out: string; isBurst: boolean }

/** A percent with its sign: `+` above zero, `-` below, none at zero. */
export const signed = (pace: number): string => `${pace > 0 ? '+' : ''}${pace}%`

const outText = (out: number | null): string => (out === null ? '·' : duration(out))

const windows = (readings: Readings): Column[] =>
  readings.windows
    .filter(one => one.isKnown)
    .map(one =>
      one.isReset
        ? { label: one.label, used: '--', pace: '--', level: 'reset', color: COLORS.ok, out: '·', isBurst: one.isBurst }
        : {
            label: one.label,
            used: `${one.limit.percentUsed}%`,
            pace: one.pace === null ? 'n/a' : signed(one.pace.value),
            level: one.pace === null ? '·' : `${one.pace.level} ${one.pace.range}`,
            color: COLORS[one.pace?.level ?? 'ok'],
            out: outText(one.out),
            isBurst: one.isBurst,
          },
    )

const context = ({ figure, isBurst }: ContextReading) => ({
  percent: figure?.percent,
  stage: figure?.stage ?? -1,
  level: figure === null ? 'ok' : `${figure.level} ${figure.range}`,
  color: COLORS[figure?.level ?? 'ok'],
  isBurst,
})

const marked = (text: string, isBurst: boolean, symbol: string): string => (isBurst ? `${text} ${symbol}` : text)

const arrowOf = (pace: Pace): string => `${pace.value < 0 ? '▼' : '▲'}${Math.abs(pace.value)}%${MARKS[pace.level]}`

const paceSpan = (one: WindowReading): Span => {
  if (one.isReset) {
    return { text: '--', color: COLORS.ok }
  }

  return one.pace === null ? { text: 'n/a', color: COLORS.ok } : { text: arrowOf(one.pace), color: COLORS[one.pace.level] }
}

const resume = (band: BandInput): Span | null => {
  const newest = band.config.agentsNote ? newestIdle(band.implementers) : undefined
  const bound = newest === undefined ? null : boundOf(deadlineOf(newest), band.now)

  if (newest === undefined || bound === null) {
    return null
  }

  const isPast = newest.context > newest.began
  const warm = Object.values(idleOf(band.implementers)).filter(one => one.id !== newest.id && isWarm(deadlineOf(one), band.now)).length

  return { text: `   ⟲ ${bound}${isPast ? '!' : ''}${warm > 0 ? ` +${warm}` : ''}`, color: isPast ? COLORS.warm : COLORS.ok }
}

const awaited = ({ main, now }: BandInput): Span | null => {
  const bound = main.status === 'busy' || main.cache?.isWarm !== true ? null : boundOf(main.cache.expiresAt, now)

  return bound === null ? null : { text: `   ↵ ${bound}`, color: COLORS.ok }
}

const agents = (band: BandInput): Span[][] => {
  const idle = idleOf(band.implementers)

  return band.config.agentsNote && Object.keys(idle).length > 0 ? [[{ text: ' ' }], ...agentRows(idle, band.now)] : []
}

/** The always-visible row: context stage dots, pace per window with its level mark and its run-out time when it runs out before the reset, `--` for a window reset with no reading since, the time left on the main session's warm prompt cache while the session awaits the person, the time left on the newest idle implementer's warm cache with `!` once it grew past the context it began editing at and `+N` for the other warm idle implementers, then the burst symbol while any burst is on. */
export const compact = (band: BandInput): Span[] => {
  const readings = readingsOf(band)
  const ctx = context(readings.context)
  const dots = [0, 1, 2, 3].map(i => (i <= ctx.stage ? '●' : '○')).join('')
  const known = readings.windows.filter(one => one.isKnown)
  const spans: Span[] = [{ text: dots, color: ctx.stage < 0 ? 'subtle' : ctx.color }]

  known.forEach((one, i) => {
    spans.push(subtle(i === 0 ? '  │  ' : '   '), subtle(`${one.label} `), paceSpan(one))

    if (one.out !== null) {
      spans.push({ text: ` ⧗ ${duration(one.out).replace(' ', '')}` })
    }
  })

  spans.push(...[awaited(band), resume(band)].filter(span => span !== null))

  if (ctx.isBurst || known.some(one => one.isBurst)) {
    spans.push({ text: `   ${band.config.symbol}`, color: 'error' })
  }

  return spans
}

/** The toggled view: the context block, then one column per window, row labels on the left, then the idle implementers after a blank row. */
export const full = (band: BandInput): Span[][] => {
  const readings = readingsOf(band)
  const ctx = context(readings.context)
  const columns = windows(readings)
  const block: Span[][] = [
    [subtle('context')],
    [subtle('now'.padEnd(7)), { text: ctx.percent === undefined ? 'n/a' : marked(`${ctx.percent}%`, ctx.isBurst, band.config.symbol) }],
    [subtle('level'.padEnd(7)), { text: ctx.level, color: ctx.color }],
  ]

  if (columns.length === 0) {
    return [...block, ...agents(band)]
  }

  const cells = (pick: (column: Column) => Span): Span[] =>
    columns.map((column, i) => {
      const cell = pick(column)

      return i === columns.length - 1 ? cell : { ...cell, text: pad(cell.text, COLUMN) }
    })
  const grid: Span[][] = [
    [subtle(''.padEnd(LABEL)), ...cells(column => subtle(column.label))],
    [subtle('now'.padEnd(LABEL)), ...cells(column => ({ text: column.used }))],
    [subtle('pace'.padEnd(LABEL)), ...cells(column => ({ text: marked(column.pace, column.isBurst, band.config.symbol), color: column.color }))],
    [subtle('level'.padEnd(LABEL)), ...cells(column => ({ text: column.level, color: column.color }))],
    [subtle('out'.padEnd(LABEL)), ...cells(column => ({ text: column.out }))],
  ]

  return [
    ...grid.map((row, i) => {
      const head = block[i] ?? []
      return [...head, subtle(`${pad('', LEFT - width(plain(head)))}│ `), ...row]
    }),
    ...agents(band),
  ]
}

const pct = (value: number): string => `${value}%`.padEnd(5)

const windowLine = (one: WindowReading): string => {
  if (one.isReset) {
    return `${one.label} reset, no reading since`
  }

  const head = `${one.label.padEnd(9)}${pct(one.limit.percentUsed)}`
  const out = `out ${outText(one.out)}`

  if (one.pace === null) {
    return `${head}${'pace n/a'.padEnd(11)}${''.padEnd(17)}${out}`
  }

  return `${head}${`pace ${signed(one.pace.value)}`.padEnd(11)}${`${one.pace.level} ${one.pace.range}`.padEnd(17)}${out}`
}

/** The text report of `/headroom` and the wake prompt: the context line, one line per window, then the summary. */
export const report = (band: BandInput): string => {
  const readings = readingsOf(band)
  const { context } = readings
  const lines = [
    context.figure === null
      ? 'context n/a'
      : `${'context'.padEnd(9)}${pct(context.figure.percent)}${context.figure.level} ${context.figure.range}`,
  ]

  if (readings.windows.length === 0) {
    lines.push('no rate-limit windows (no subscription)')
  }

  const footer = summary(readings)

  return [...lines, ...readings.windows.map(windowLine), ...(footer === '' ? [] : ['', footer])].join('\n')
}
