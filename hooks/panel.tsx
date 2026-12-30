import type { Color, RenderPropsOf, SessionContextBreakdown } from 'claude-code'

import type { Fresh, LevelName, Sections } from '../types'
import { boundOf, deadlineOf, idleOf, newestFirst, SHOWN, thousands, verdictOf } from './agents'
import { COLORS, fit, pad, plain, readingsOf, width } from './band'
import type { BandInput, Readings, Span, WindowReading } from './band'
import type { Ladders } from './config'
import { duration, two } from './forecast'
import { signed, timingOf } from './levels'
import { localOf, summary } from './summary'

/** What the panel draws from: the band's input, the `fresh` figure, whether auto-compact is on, the body width in columns, where the pane sits (`dock` stacks the cards), which sections are open and whether asks are off. */
export type PanelInput = {
  band: BandInput
  fresh: Fresh | null
  isAutoCompactOn: boolean
  columns: number
  placement: RenderPropsOf['Pane']['placement']
  sections: Sections
  isAsksOff: boolean
}

const MIN = 60_000
const DAY = 86_400_000
const LABEL = 10
const GAP = 5
const SAMPLE = 9
const WIDE = 65
const FOOTER = 38

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const clock = (ms: number, { now, offset }: Readings): string => {
  const { time, weekday, isToday } = localOf(ms, now, offset)

  return isToday ? time : `${WEEKDAYS[weekday]} ${time}`
}

const fact = (label: string, value: Span): Span[] => [{ text: pad(label, LABEL), color: 'subtle' }, value]

const cellsOf = (columns: number): number => Math.min(24, Math.max(8, columns - 6))

const merged = (spans: readonly Span[]): Span[] =>
  spans.reduce<Span[]>((all, span) => {
    const last = all.at(-1)

    if (last !== undefined && last.color === span.color) {
      return [...all.slice(0, -1), { ...last, text: last.text + span.text }]
    }

    return [...all, span]
  }, [])

/** A bar of `cells` cells: `▰` up to the percent used in `color`, then `▰` up to the projected use at the reset in `subtle` (in `error` past 100%), then `▱` in `subtle`, with `◆` in place of the cell at the share of the window's time gone (`mark`, 0 to 1). */
export const bar = (cells: number, parts: { used: number; atReset: number | null; mark: number | null; color: Color }): Span[] => {
  const share = (percent: number): number => Math.round((cells * percent) / 100)
  const used = share(parts.used)
  const ends = share(parts.atReset ?? 0)
  const projected: Color = (parts.atReset ?? 0) > 100 ? 'error' : 'subtle'
  const mark = parts.mark === null ? -1 : Math.min(cells - 1, Math.floor(cells * parts.mark))
  const all: Span[] = Array.from({ length: cells }, (_, i) => {
    if (i === mark) {
      return { text: '◆' }
    }

    return i < used ? { text: '▰', color: parts.color } : i < ends ? { text: '▰', color: projected } : { text: '▱', color: 'subtle' }
  })

  return merged(all)
}

const gone = (one: WindowReading, elapsed: number): string => {
  const minutes = Math.floor(elapsed / MIN)

  return one.label === '5h' ? `${Math.floor(minutes / 60)}h${two(minutes % 60)} of 5h` : `day ${Math.floor(elapsed / DAY) + 1} of 7`
}

const levelOf = (one: WindowReading, readings: Readings): Span => {
  if (one.resetAt !== null) {
    return { text: `reset at ${clock(one.resetAt, readings)}` }
  }

  if (one.pace !== null) {
    return { text: `${one.pace.level} · ${signed(one.pace.value)} pace`, color: COLORS[one.pace.level] }
  }

  return { text: one.warmsUntil === null ? 'n/a' : `warming up · ${duration(one.warmsUntil - readings.now)} left` }
}

const runsOut = (one: WindowReading, readings: Readings): string => {
  if (one.resetAt !== null) {
    return '·'
  }

  if (one.out !== null) {
    return clock(readings.now + one.out, readings)
  }

  return one.projection === null ? '--' : '·'
}

/** One window's card at `columns` columns: its heading, its bar with the percent used, then its `level`, `at reset`, `runs out`, `gone` and `resets` rows, each cut to fit. */
export const windowCard = (one: WindowReading, readings: Readings, columns: number): Span[][] => {
  const timing = timingOf(one.limit, readings.now)
  const isBare = one.warmsUntil !== null && one.projection === null
  const drawn = one.resetAt !== null
    ? bar(cellsOf(columns), { used: 0, atReset: null, mark: null, color: 'subtle' })
    : bar(cellsOf(columns), {
        used: one.limit.percentUsed,
        atReset: one.projection?.atReset ?? null,
        mark: timing === null ? null : timing.elapsed / timing.length,
        color: COLORS[one.pace?.level ?? 'ok'],
      })
  const rows: Span[][] = [
    [{ text: `${one.label} window${isBare ? ' (no history)' : ''}`, isBold: true }],
    [...drawn, { text: `  ${one.resetAt !== null ? '--' : `${one.limit.percentUsed}%`}` }],
    fact('level', levelOf(one, readings)),
    fact('at reset', { text: one.projection === null ? '--' : `→${Math.round(one.projection.atReset)}%` }),
    fact('runs out', { text: runsOut(one, readings) }),
    fact('gone', { text: timing === null ? '--' : gone(one, timing.elapsed) }),
    fact('resets', { text: timing === null ? '--' : clock(readings.now + timing.left, readings) }),
  ]

  return rows.map(row => fit(row, columns))
}

const nextOf = (level: LevelName | 'ok', ladder: Ladders['context']): string => {
  const next = ladder[ladder.findIndex(one => one.name === level) + 1]

  return next === undefined ? level : `${level} · ${next.name} at ${next.at}%`
}

const cacheOf = ({ main, now }: Readings): string => {
  if (main.status === 'busy') {
    return 'active'
  }

  if (main.cache === null) {
    return 'n/a'
  }

  const bound = main.cache.isWarm ? boundOf(main.cache.expiresAt, now) : null

  return bound === null ? 'cold' : `warm ${bound} (${main.cache.ttl})`
}

/** The `this session` card at `columns` columns: the context bar and percent, then its `level`, `fresh`, `cache` and `if cold` rows, `n/a` where a figure is missing, and a last row that points to `/config` while auto-compact is on, each cut to fit. */
export const sessionCard = (readings: Readings, config: Ladders, fresh: PanelInput['fresh'], isAutoCompactOn: boolean, columns: number): Span[][] => {
  const { figure } = readings.context
  const recache = readings.main.cache?.recacheTokens ?? null
  const rows: Span[][] = [
    [{ text: 'this session', isBold: true }],
    [
      ...bar(cellsOf(columns), { used: figure?.percent ?? 0, atReset: null, mark: null, color: COLORS[figure?.level ?? 'ok'] }),
      { text: `  ${figure === null ? 'n/a' : `${figure.percent}%`}` },
    ],
    fact('level', figure === null ? { text: 'n/a' } : { text: nextOf(figure.level, config.context), color: COLORS[figure.level] }),
    fact('fresh', { text: fresh === null ? 'n/a' : `starts at ${fresh.percent}% (${thousands(fresh.tokens)})` }),
    fact('cache', { text: cacheOf(readings) }),
    fact('if cold', { text: recache === null ? 'n/a' : `rewrites ${thousands(recache)}` }),
    ...(isAutoCompactOn ? [[{ text: 'auto-compact on, see /config' }]] : []),
  ]

  return rows.map(row => fit(row, columns))
}

/** The `subagents` card at `columns` columns: the three most recently reported idle implementers, each with its cache and, below, its context, the context it began editing at and whether to resume it; no rows with none idle or with the resume note off. */
export const agentsCard = (band: BandInput, columns: number): Span[][] => {
  const shown = band.config.agentsNote ? newestFirst(idleOf(band.implementers)).slice(0, SHOWN) : []

  if (shown.length === 0) {
    return []
  }

  const rows = shown.flatMap((one): Span[][] => {
    const bound = boundOf(deadlineOf(one), band.now)
    const isPast = one.context > one.began

    return [
      [{ text: `⟲ ${pad(one.label.slice(0, 15), 8)} ${bound === null ? 'cold' : `warm ${bound}`}`, color: isPast ? COLORS.warm : COLORS.ok }],
      [{ text: `  ${thousands(one.context)} · began ${thousands(one.began)} · ${verdictOf(one, band.now)}` }],
    ]
  })

  return [[{ text: 'subagents', isBold: true }], ...rows].map(row => fit(row, columns))
}

/** Where a fresh session starts: the breakdown's used rows but the messages, summed, and their share of the window it measures against; null with no breakdown. */
export const freshOf = (breakdown: SessionContextBreakdown | undefined): Fresh | null => {
  if (breakdown === undefined) {
    return null
  }

  const tokens = breakdown.categories.filter(one => one.kind === 'used' && one.id !== 'messages').reduce((sum, one) => sum + one.tokens, 0)

  return { percent: Math.round((100 * tokens) / breakdown.rawMaxTokens), tokens }
}

const item = (sample: string, color: Color | undefined, text: string): Span[] => [
  { text: sample, color },
  { text: `${' '.repeat(Math.max(1, SAMPLE - width(sample)))}${text}` },
]

/** The help section's rows: the legend of every glyph and sample, each sample in the color it has on screen, the burst sample drawn as `symbol` and the asks button as `bells`. */
export const HELP = (symbol: string, bells: Ladders['bells']): Span[][] => [
  [{ text: 'help                       [h]', isBold: true }],
  [],
  [{ text: 'bar', isBold: true }],
  item('▰▰▰', COLORS.warm, 'used'),
  item('▰▰▰', 'subtle', 'where this pace ends'),
  item('▰▰▰', 'error', 'this pace runs out'),
  item('▱▱▱', 'subtle', 'left'),
  item('◆', undefined, 'time gone in the window'),
  item('→78%', undefined, 'use at the reset'),
  [],
  [{ text: 'card', isBold: true }],
  item('fresh', 'subtle', 'where new sessions start'),
  [],
  [{ text: 'row', isBold: true }],
  item('●●○○', COLORS.warm, 'context level'),
  item('│', 'subtle', 'splits context, windows'),
  item('▲12%', COLORS.ok, 'faster than lasts'),
  item('▼22%', COLORS.ok, 'slower, it lasts'),
  item('▲12%!', COLORS.warm, 'level: ! !! !!!'),
  item('⧗ 1h44', undefined, 'runs out in'),
  item('↵ <38m', COLORS.ok, 'your cache is warm'),
  item('⟲ <4m', COLORS.ok, 'idle subagent cache'),
  item('+2', COLORS.ok, 'more idle, warm'),
  item(symbol, 'error', 'burst'),
  item('--', COLORS.ok, 'reset, no reading'),
  item('n/a', COLORS.ok, 'warming up, no level yet'),
  item(bells.on, 'subtle', 'may ask or block tools'),
  item(bells.off, 'warning', 'asks and blocks nothing'),
  [],
  [{ text: 'marks', isBold: true }],
  item('·', undefined, 'none, or between items'),
  item('…', undefined, 'cut to fit'),
  item('▸ ▾', undefined, 'section closed, open'),
  [],
  [{ text: 'levels', isBold: true }],
  [
    { text: 'ok', color: COLORS.ok },
    { text: '  ' },
    { text: 'warm', color: COLORS.warm },
    { text: '  ' },
    { text: 'hot', color: COLORS.hot },
    { text: '  ' },
    { text: 'full / over', color: COLORS.full },
  ],
  [],
  [{ text: 'keys', isBold: true }],
  item('s', undefined, 'summary'),
  item('h', undefined, 'help'),
  item('a', undefined, 'asks on or off'),
  item('Esc', undefined, 'close'),
  [],
  [{ text: 'settings', isBold: true }],
  item('/config', undefined, 'rows of this mod'),
]

const paired = ([left, right]: [Span[][], Span[][]], columns: number): Span[][] =>
  Array.from({ length: Math.max(left.length, right.length) }, (_, i) => {
    const head = left[i] ?? []

    return [...head, { text: ' '.repeat(columns - width(plain(head)) + GAP) }, ...(right[i] ?? [])]
  })

/** What the asks button says. */
export const asksLabel = (isOff: boolean): string => (isOff ? 'asks off' : 'asks on')

/** The panel's rows: the help when open, cut to the body width; the window cards, then the `this session` and `subagents` cards, each pair side by side off the dock from 65 columns, else stacked, a blank row between; the summary when open, else empty; the labels of the footer buttons, `▸` when a section is closed and `▾` when it is open, and whether the asks button needs a line of its own. */
export const panelRows = (input: PanelInput): { help: Span[][]; cards: Span[][]; summary: string; footer: { summary: string; help: string; asks: string; isSplit: boolean } } => {
  const { band, fresh, isAutoCompactOn, columns, placement, sections, isAsksOff } = input
  const readings = readingsOf(band)
  const isWide = placement !== 'dock' && columns >= WIDE
  const card = isWide ? Math.floor((columns - GAP) / 2) : columns
  const [first, second] = readings.windows.filter(one => one.isKnown).map(one => windowCard(one, readings, card))
  const pairs: [Span[][], Span[][]][] = [
    [first ?? [], second ?? []],
    [sessionCard(readings, band.config, fresh, isAutoCompactOn, card), agentsCard(band, card)],
  ]
  const blocks = isWide ? pairs.map(pair => paired(pair, card)) : pairs.flat()

  return {
    help: sections.help ? HELP(band.config.symbol, band.config.bells).map(row => fit(row, columns)) : [],
    cards: blocks.filter(block => block.length > 0).flatMap((block, i) => (i === 0 ? block : [[], ...block])),
    summary: sections.summary ? summary(readings) : '',
    footer: { summary: `${sections.summary ? '▾' : '▸'} summary`, help: `${sections.help ? '▾' : '▸'} help`, asks: asksLabel(isAsksOff), isSplit: columns < FOOTER },
  }
}
