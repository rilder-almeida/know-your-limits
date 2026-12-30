import type { Color, ContextCategory, SessionContextBreakdown } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'

import { compact, fit, GLYPHS, plain, readingsOf, width } from './band'
import type { BandInput, Readings, Span, WindowReading } from './band'
import { ladders } from './config'
import { agentsCard, bar, freshOf, HELP, panelRows, sessionCard, windowCard } from './panel'
import type { PanelInput } from './panel'
import { summary } from './summary'
import type { Implementer, MainSession, Reading } from '../types'

const MIN = 60_000
const HOUR = 3_600_000
const NOW = Date.UTC(2026, 11, 29, 12)
const iso = (ms: number) => new Date(ms).toISOString()
const ZERO = () => 0
const WEST = () => 180
const FIRE = '\u{F0238}'
const IDLE: MainSession = { status: 'idle', cache: null }

const readingsAt = (now: number, offset: (ms: number) => number): Readings => ({
  now,
  offset,
  main: IDLE,
  context: { figure: null, isBurst: false, rise: null },
  windows: [],
})

const input = (context: number | undefined, rateLimits: Reading['rateLimits']): BandInput => ({
  reading: { context, rateLimits },
  history: {},
  samples: {},
  trail: [],
  latches: {},
  held: {},
  implementers: {},
  main: IDLE,
  config: ladders({}),
  now: NOW,
  offset: ZERO,
})

const implementer = (id: string, label: string, context: number, lastAt: number | null, reportedAt: number): Implementer => ({
  id,
  label,
  began: 165_000,
  context,
  lastAt,
  ttlMs: 5 * MIN,
  reportedAt,
  calledAt: 0,
})

const panel = (band: BandInput, fresh: PanelInput['fresh']): PanelInput => ({
  band,
  fresh,
  isAutoCompactOn: false,
  columns: 34,
  placement: 'dock',
  sections: { summary: false, help: false },
  isAsksOff: false,
})

const HOT = Date.UTC(2026, 11, 29, 14, 36)
const HOT_RESET = HOT + 94 * MIN
const WEEK = Date.UTC(2026, 11, 29, 5)
const WEEK_RESET = WEEK + 108 * HOUR
const WARMING = Date.UTC(2026, 11, 29, 15, 46)
const WARMING_RESET = WARMING + 282 * MIN
const LATE = Date.UTC(2026, 11, 29, 15)

const hot: WindowReading = {
  limit: { kind: 'five_hour', percentUsed: 75, resetsAt: iso(HOT_RESET) },
  label: '5h',
  isKnown: true,
  resetAt: null,
  warmsUntil: null,
  projection: { atReset: 122, rate: 0.5 / MIN, outIn: 50 * MIN },
  pace: { value: 58, level: 'hot', range: '<100%', reset: HOT_RESET },
  out: 50 * MIN,
  isBurst: false,
  burst: null,
}

const week: WindowReading = {
  limit: { kind: 'seven_day', percentUsed: 31, resetsAt: iso(WEEK_RESET) },
  label: '7d',
  isKnown: true,
  resetAt: null,
  warmsUntil: null,
  projection: { atReset: 78, rate: 0, outIn: null },
  pace: { value: -22, level: 'ok', range: '<20%', reset: WEEK_RESET },
  out: null,
  isBurst: false,
  burst: null,
}

const warming: WindowReading = {
  limit: { kind: 'five_hour', percentUsed: 12, resetsAt: iso(WARMING_RESET) },
  label: '5h',
  isKnown: true,
  resetAt: null,
  warmsUntil: WARMING + 12 * MIN,
  projection: { atReset: 58, rate: 0, outIn: null },
  pace: null,
  out: null,
  isBurst: false,
  burst: null,
}

const used = (count: number) => '▰'.repeat(count)
const empty = (count: number) => '▱'.repeat(count)

describe('windowCard', () => {
  test('[Success] When: a window card is drawn ; Should: give its six rows under its heading and color its bar', () => {
    for (const row of [
      {
        name: '[Success] When: the 5h window runs hot past its reset ; Should: draw the hot card of the design',
        one: hot,
        now: HOT,
        offset: ZERO,
        columns: 25,
        expected: ['5h window', `${used(13)}◆${used(5)}  75%`, 'level     hot · +58% pace', 'at reset  →122%', 'runs out  15:26', 'gone      3h26 of 5h', 'resets    16:10'],
        bar: [{ text: used(13), color: 'claude' }, { text: '◆' }, { text: used(5), color: 'error' }, { text: '  75%' }],
      },
      {
        name: '[Success] When: the local clock sits three hours behind UTC ; Should: draw the times on the local clock',
        one: hot,
        now: HOT,
        offset: WEST,
        columns: 25,
        expected: ['5h window', `${used(13)}◆${used(5)}  75%`, 'level     hot · +58% pace', 'at reset  →122%', 'runs out  12:26', 'gone      3h26 of 5h', 'resets    13:10'],
        bar: [{ text: used(13), color: 'claude' }, { text: '◆' }, { text: used(5), color: 'error' }, { text: '  75%' }],
      },
      {
        name: '[Success] When: under ten minutes past the hour are gone in the 5h window ; Should: pad the minutes to two digits',
        one: hot,
        now: HOT_RESET - 235 * MIN,
        offset: ZERO,
        columns: 34,
        expected: ['5h window', `${used(5)}◆${used(18)}  75%`, 'level     hot · +58% pace', 'at reset  →122%', 'runs out  13:05', 'gone      1h05 of 5h', 'resets    16:10'],
        bar: [{ text: used(5), color: 'claude' }, { text: '◆' }, { text: used(12), color: 'claude' }, { text: used(6), color: 'error' }, { text: '  75%' }],
      },
      {
        name: '[Success] When: the 7d window lasts to a reset on another day ; Should: draw the day of the window and the weekday of the reset',
        one: week,
        now: WEEK,
        offset: ZERO,
        columns: 24,
        expected: ['7d window', `${used(6)}◆${used(7)}${empty(4)}  31%`, 'level     ok · -22% pace', 'at reset  →78%', 'runs out  ·', 'gone      day 3 of 7', 'resets    Sat 17:00'],
        bar: [{ text: used(6), color: 'inactive' }, { text: '◆' }, { text: `${used(7)}${empty(4)}`, color: 'subtle' }, { text: '  31%' }],
      },
      {
        name: '[Success] When: the window reset with no reading since ; Should: keep six rows with an empty dim bar and no mark',
        one: { ...hot, limit: { kind: 'five_hour', percentUsed: 61, resetsAt: iso(HOT - 26 * MIN) }, resetAt: HOT - 26 * MIN, projection: null, pace: null, out: null },
        now: HOT,
        offset: ZERO,
        columns: 24,
        expected: ['5h window', `${empty(18)}  --`, 'level     reset at 14:10', 'at reset  --', 'runs out  ·', 'gone      --', 'resets    --'],
        bar: [{ text: empty(18), color: 'subtle' }, { text: '  --' }],
      },
      {
        name: '[Success] When: the window warms up with history ; Should: say the time left in the warm-up and draw the projection',
        one: warming,
        now: WARMING,
        offset: ZERO,
        columns: 34,
        expected: ['5h window', `▰◆${used(12)}${empty(10)}  12%`, 'level     warming up · 12m left', 'at reset  →58%', 'runs out  ·', 'gone      0h18 of 5h', 'resets    20:28'],
        bar: [{ text: '▰', color: 'inactive' }, { text: '◆' }, { text: '▰', color: 'inactive' }, { text: `${used(11)}${empty(10)}`, color: 'subtle' }, { text: '  12%' }],
      },
      {
        name: '[Success] When: the window warms up without history ; Should: name the missing history in the heading and draw -- for the projections',
        one: { ...warming, projection: null },
        now: WARMING,
        offset: ZERO,
        columns: 34,
        expected: ['5h window (no history)', `▰◆▰${empty(21)}  12%`, 'level     warming up · 12m left', 'at reset  --', 'runs out  --', 'gone      0h18 of 5h', 'resets    20:28'],
        bar: [{ text: '▰', color: 'inactive' }, { text: '◆' }, { text: '▰', color: 'inactive' }, { text: empty(21), color: 'subtle' }, { text: '  12%' }],
      },
      {
        name: '[Success] When: the window is past 100% used with a projection past 100% ; Should: keep the bar at its cells in the over color with the mark inside',
        one: {
          ...hot,
          limit: { kind: 'five_hour', percentUsed: 104, resetsAt: iso(LATE + 10 * MIN) },
          projection: { atReset: 140, rate: 0, outIn: 0 },
          pace: { value: 100, level: 'over', range: '>100%', reset: LATE + 10 * MIN },
          out: 0,
        },
        now: LATE,
        offset: ZERO,
        columns: 34,
        expected: ['5h window', `${used(23)}◆  104%`, 'level     over · +100% pace', 'at reset  →140%', 'runs out  15:00', 'gone      4h50 of 5h', 'resets    15:10'],
        bar: [{ text: used(23), color: 'error' }, { text: '◆' }, { text: '  104%' }],
      },
      {
        name: '[Success] When: the window has no readable reset ; Should: draw n/a for its level and -- for its times',
        one: { ...hot, limit: { kind: 'five_hour', percentUsed: 40 }, projection: null, pace: null, out: null },
        now: HOT,
        offset: ZERO,
        columns: 24,
        expected: ['5h window', `${used(7)}${empty(11)}  40%`, 'level     n/a', 'at reset  --', 'runs out  --', 'gone      --', 'resets    --'],
        bar: [{ text: used(7), color: 'inactive' }, { text: empty(11), color: 'subtle' }, { text: '  40%' }],
      },
      {
        name: '[Success] When: the card is 12 columns wide ; Should: keep the bar at 8 cells and cut every longer row',
        one: week,
        now: WEEK,
        offset: ZERO,
        columns: 12,
        expected: ['7d window', '▰▰◆▰▰▰▱▱  3…', 'level     o…', 'at reset  →…', 'runs out  ·', 'gone      d…', 'resets    S…'],
        bar: [{ text: '▰▰', color: 'inactive' }, { text: '◆' }, { text: '▰▰▰▱▱', color: 'subtle' }, { text: '  3…' }],
      },
      {
        name: '[Success] When: the card is narrower than a row ; Should: cut the row with an ellipsis',
        one: warming,
        now: WARMING,
        offset: ZERO,
        columns: 24,
        expected: ['5h window', `▰◆▰▰▰▰▰▰▰▰${empty(8)}  12%`, 'level     warming up · …', 'at reset  →58%', 'runs out  ·', 'gone      0h18 of 5h', 'resets    20:28'],
        bar: [{ text: '▰', color: 'inactive' }, { text: '◆' }, { text: '▰▰▰▰▰▰▰▰▱▱▱▱▱▱▱▱', color: 'subtle' }, { text: '  12%' }],
      },
    ] satisfies { name: string; one: WindowReading; now: number; offset: (ms: number) => number; columns: number; expected: string[]; bar: Span[] }[]) {
      const card = windowCard(row.one, readingsAt(row.now, row.offset), row.columns)

      expect(card.map(plain), row.name).toEqual(row.expected)
      expect(card[1], row.name).toEqual(row.bar)
    }
  })
})

describe('bar', () => {
  test('[Success] When: a bar is drawn ; Should: give its used, projection, empty and mark cells in their colors', () => {
    for (const row of [
      {
        name: '[Success] When: the bar has 8 cells ; Should: draw used, projection, empty and the mark',
        cells: 8,
        parts: { used: 50, atReset: 75, mark: 0.25, color: 'warning' },
        expected: [{ text: '▰▰', color: 'warning' }, { text: '◆' }, { text: '▰', color: 'warning' }, { text: '▰▰▱▱', color: 'subtle' }],
      },
      {
        name: '[Success] When: the bar has 18 cells and the projection passes 100% ; Should: draw the projection in the error color',
        cells: 18,
        parts: { used: 75, atReset: 122, mark: 206 / 300, color: 'claude' },
        expected: [{ text: used(12), color: 'claude' }, { text: '◆' }, { text: used(1), color: 'claude' }, { text: used(4), color: 'error' }],
      },
      {
        name: '[Success] When: the bar has 24 cells and the mark sits in the projection ; Should: draw the mark inside the projection',
        cells: 24,
        parts: { used: 31, atReset: 78, mark: 60 / 168, color: 'inactive' },
        expected: [{ text: used(7), color: 'inactive' }, { text: '▰', color: 'subtle' }, { text: '◆' }, { text: `${used(10)}${empty(5)}`, color: 'subtle' }],
      },
      {
        name: '[Success] When: no time is gone ; Should: draw the mark on the first cell',
        cells: 8,
        parts: { used: 0, atReset: null, mark: 0, color: 'inactive' },
        expected: [{ text: '◆' }, { text: empty(7), color: 'subtle' }],
      },
      {
        name: '[Success] When: the whole window is gone ; Should: draw the mark on the last cell',
        cells: 8,
        parts: { used: 100, atReset: null, mark: 1, color: 'error' },
        expected: [{ text: used(7), color: 'error' }, { text: '◆' }],
      },
      {
        name: '[Success] When: there is no mark and no projection ; Should: draw only used and empty cells',
        cells: 8,
        parts: { used: 0, atReset: null, mark: null, color: 'inactive' },
        expected: [{ text: empty(8), color: 'subtle' }],
      },
    ] satisfies { name: string; cells: number; parts: { used: number; atReset: number | null; mark: number | null; color: Color }; expected: Span[] }[]) {
      expect(bar(row.cells, row.parts), row.name).toEqual(row.expected)
    }
  })
})

const WAITING: MainSession = { status: 'waiting', cache: { isWarm: true, expiresAt: NOW + 37.5 * MIN, ttl: '1h', recacheTokens: 150_000 } }
const SESSION = { ...input(52, []), main: WAITING }
const FRESH = { percent: 6, tokens: 60_000 }

describe('sessionCard', () => {
  test('[Success] When: the this session card is drawn ; Should: give its rows and color its bar by the context level', () => {
    for (const row of [
      {
        name: '[Success] When: the session waits with a warm cache ; Should: draw the card of the design',
        band: SESSION,
        fresh: FRESH,
        expected: ['this session', `${used(12)}${empty(12)}  52%`, 'level     warm · hot at 65%', 'fresh     starts at 6% (60k)', 'cache     warm <38m (1h)', 'if cold   rewrites 150k'],
        color: 'warning',
      },
      {
        name: '[Success] When: a turn runs ; Should: draw the cache as active',
        band: { ...SESSION, main: { ...WAITING, status: 'busy' } },
        fresh: FRESH,
        expected: ['this session', `${used(12)}${empty(12)}  52%`, 'level     warm · hot at 65%', 'fresh     starts at 6% (60k)', 'cache     active', 'if cold   rewrites 150k'],
        color: 'warning',
      },
      {
        name: '[Success] When: the cache is cold ; Should: draw the cache as cold',
        band: { ...SESSION, main: { status: 'waiting', cache: { isWarm: false, expiresAt: NOW + 10 * MIN, ttl: '1h', recacheTokens: 150_000 } } },
        fresh: FRESH,
        expected: ['this session', `${used(12)}${empty(12)}  52%`, 'level     warm · hot at 65%', 'fresh     starts at 6% (60k)', 'cache     cold', 'if cold   rewrites 150k'],
        color: 'warning',
      },
      {
        name: '[Success] When: the cache says warm past its deadline ; Should: draw the cache as cold',
        band: { ...SESSION, main: { status: 'waiting', cache: { isWarm: true, expiresAt: NOW - MIN, ttl: '5m', recacheTokens: 150_000 } } },
        fresh: FRESH,
        expected: ['this session', `${used(12)}${empty(12)}  52%`, 'level     warm · hot at 65%', 'fresh     starts at 6% (60k)', 'cache     cold', 'if cold   rewrites 150k'],
        color: 'warning',
      },
      {
        name: '[Success] When: the context sits below the first level ; Should: name ok and the first level',
        band: { ...SESSION, reading: { context: 30, rateLimits: [] } },
        fresh: FRESH,
        expected: ['this session', `${used(7)}${empty(17)}  30%`, 'level     ok · warm at 35%', 'fresh     starts at 6% (60k)', 'cache     warm <38m (1h)', 'if cold   rewrites 150k'],
        color: 'inactive',
      },
      {
        name: '[Success] When: the context is past the last level ; Should: name the level alone',
        band: { ...SESSION, reading: { context: 80, rateLimits: [] } },
        fresh: FRESH,
        expected: ['this session', `${used(19)}${empty(5)}  80%`, 'level     full', 'fresh     starts at 6% (60k)', 'cache     warm <38m (1h)', 'if cold   rewrites 150k'],
        color: 'error',
      },
      {
        name: '[Success] When: there is no context reading ; Should: draw an empty bar and n/a for the percent and the level',
        band: { ...SESSION, reading: null },
        fresh: FRESH,
        expected: ['this session', `${empty(24)}  n/a`, 'level     n/a', 'fresh     starts at 6% (60k)', 'cache     warm <38m (1h)', 'if cold   rewrites 150k'],
        color: 'subtle',
      },
      {
        name: '[Success] When: there is no breakdown ; Should: draw n/a for fresh',
        band: SESSION,
        fresh: null,
        expected: ['this session', `${used(12)}${empty(12)}  52%`, 'level     warm · hot at 65%', 'fresh     n/a', 'cache     warm <38m (1h)', 'if cold   rewrites 150k'],
        color: 'warning',
      },
      {
        name: '[Success] When: there is no prompt cache ; Should: draw n/a for the cache and for if cold',
        band: { ...SESSION, main: IDLE },
        fresh: FRESH,
        expected: ['this session', `${used(12)}${empty(12)}  52%`, 'level     warm · hot at 65%', 'fresh     starts at 6% (60k)', 'cache     n/a', 'if cold   n/a'],
        color: 'warning',
      },
      {
        name: '[Success] When: the tokens to write again are unknown ; Should: draw n/a for if cold',
        band: { ...SESSION, main: { status: 'waiting', cache: { isWarm: true, expiresAt: NOW + 37.5 * MIN, ttl: '1h', recacheTokens: null } } },
        fresh: FRESH,
        expected: ['this session', `${used(12)}${empty(12)}  52%`, 'level     warm · hot at 65%', 'fresh     starts at 6% (60k)', 'cache     warm <38m (1h)', 'if cold   n/a'],
        color: 'warning',
      },
    ] satisfies { name: string; band: BandInput; fresh: PanelInput['fresh']; expected: string[]; color: Color }[]) {
      const card = sessionCard(readingsOf(row.band), row.band.config, row.fresh, false, 34)

      expect(card.map(plain), row.name).toEqual(row.expected)
      expect(card[1]?.[0]?.color, row.name).toBe(row.color)
    }
  })

  test('[Success] When: auto-compact is on ; Should: end the card with a row that points to /config, in the default color', () => {
    for (const row of [
      { name: '[Success] When: the card has the 30 columns of the narrowest pair ; Should: draw the row whole', columns: 30, last: 'auto-compact on, see /config' },
      { name: '[Success] When: the dock has one column less than the row ; Should: cut it', columns: 27, last: 'auto-compact on, see /conf…' },
    ] satisfies { name: string; columns: number; last: string }[]) {
      const card = sessionCard(readingsOf(SESSION), SESSION.config, FRESH, true, row.columns)

      expect(card, row.name).toHaveLength(7)
      expect(card.at(-1), row.name).toEqual([{ text: row.last }])
    }
  })
})

const FIX = implementer('a1', 'fix-r3', 150_000, NOW - 1.5 * MIN, NOW - 2 * MIN)
const IMPL = implementer('a2', 'impl-p2', 260_000, NOW - 10 * MIN, NOW - 5 * MIN)

describe('agentsCard', () => {
  test('[Success] When: the subagents card is drawn ; Should: give the three newest idle implementers in their colors', () => {
    for (const row of [
      {
        name: '[Success] When: two implementers are idle ; Should: draw the two implementers of the design, newest first',
        band: { ...input(52, []), implementers: { a2: IMPL, a1: FIX } },
        expected: ['subagents', '⟲ fix-r3   warm <4m', '  150k · began 165k · resume', '⟲ impl-p2  cold', '  260k · began 165k · fresh'],
        colors: [undefined, 'inactive', undefined, 'warning', undefined],
      },
      {
        name: '[Success] When: four implementers are idle ; Should: draw the three newest',
        band: {
          ...input(52, []),
          implementers: {
            a1: implementer('a1', 'one', 100_000, null, NOW - 4 * MIN),
            a2: implementer('a2', 'two', 100_000, null, NOW - 3 * MIN),
            a3: implementer('a3', 'three', 100_000, null, NOW - 2 * MIN),
            a4: implementer('a4', 'four', 100_000, null, NOW - MIN),
          },
        },
        expected: ['subagents', '⟲ four     cold', '  100k · began 165k · resume', '⟲ three    cold', '  100k · began 165k · resume', '⟲ two      cold', '  100k · began 165k · resume'],
        colors: [undefined, 'inactive', undefined, 'inactive', undefined, 'inactive', undefined],
      },
      {
        name: '[Success] When: an implementer grew past where it began with a warm cache ; Should: draw it in warning and keep resume',
        band: { ...input(52, []), implementers: { a1: implementer('a1', 'grown', 200_000, NOW - MIN, NOW - MIN) } },
        expected: ['subagents', '⟲ grown    warm <5m', '  200k · began 165k · resume'],
        colors: [undefined, 'warning', undefined],
      },
      {
        name: '[Success] When: a label has 22 characters ; Should: cut it to 15',
        band: { ...input(52, []), implementers: { a1: implementer('a1', 'implementer-piece-two-', 100_000, null, NOW - MIN) } },
        expected: ['subagents', '⟲ implementer-pie cold', '  100k · began 165k · resume'],
        colors: [undefined, 'inactive', undefined],
      },
      {
        name: '[Success] When: no implementer is idle ; Should: draw no rows',
        band: { ...input(52, []), implementers: { a1: { ...FIX, calledAt: NOW } } },
        expected: [],
        colors: [],
      },
      {
        name: '[Success] When: agents_note is off ; Should: draw no rows',
        band: { ...input(52, []), config: ladders({ agents_note: false }), implementers: { a1: FIX } },
        expected: [],
        colors: [],
      },
    ] satisfies { name: string; band: BandInput; expected: string[]; colors: (Color | undefined)[] }[]) {
      const card = agentsCard(row.band, 34)

      expect(card.map(plain), row.name).toEqual(row.expected)
      expect(
        card.map(spans => spans[0]?.color),
        row.name,
      ).toEqual(row.colors)
    }
  })
})

describe('bold', () => {
  test('[Success] When: a card or the compact row is drawn ; Should: draw only the card heading bold', () => {
    for (const row of [
      { name: '[Success] When: the 5h card is drawn ; Should: draw only 5h window bold', rows: windowCard(hot, readingsAt(HOT, ZERO), 34), bold: ['5h window'] },
      { name: '[Success] When: the 7d card is drawn ; Should: draw only 7d window bold', rows: windowCard(week, readingsAt(WEEK, ZERO), 34), bold: ['7d window'] },
      {
        name: '[Success] When: a card has no history ; Should: draw only its heading with (no history) bold',
        rows: windowCard({ ...warming, projection: null }, readingsAt(WARMING, ZERO), 34),
        bold: ['5h window (no history)'],
      },
      { name: '[Success] When: the this session card is drawn ; Should: draw only this session bold', rows: sessionCard(readingsOf(SESSION), SESSION.config, FRESH, false, 34), bold: ['this session'] },
      {
        name: '[Success] When: the subagents card is drawn ; Should: draw only subagents bold',
        rows: agentsCard({ ...input(52, []), implementers: { a2: IMPL, a1: FIX } }, 34),
        bold: ['subagents'],
      },
      { name: '[Success] When: the compact row is drawn ; Should: draw nothing bold', rows: [compact(EVERY_BURST)], bold: [] },
    ] satisfies { name: string; rows: Span[][]; bold: string[] }[]) {
      expect(
        row.rows.flatMap(spans => spans.filter(span => span.isBold === true).map(span => span.text)),
        row.name,
      ).toEqual(row.bold)
    }
  })
})

const category = (id: ContextCategory['id'], kind: ContextCategory['kind'], tokens: number): ContextCategory => ({
  ...(id === undefined ? {} : { id }),
  name: id ?? 'other',
  tokens,
  color: 'inactive',
  isDeferred: kind === 'deferred',
  kind,
})

const breakdown = (categories: ContextCategory[], rawMaxTokens: number): SessionContextBreakdown => ({
  categories,
  totalTokens: 0,
  maxTokens: rawMaxTokens,
  rawMaxTokens,
  autocompactSource: 'model-default',
  percentage: 0,
  gridRows: [],
  model: 'claude-opus-5-5',
  memoryFiles: [],
  mcpTools: [],
  agents: [],
  isAutoCompactEnabled: true,
  apiUsage: null,
})

describe('freshOf', () => {
  test('[Success] When: the fresh figure is read from a breakdown ; Should: sum the used rows but the messages', () => {
    for (const row of [
      {
        name: '[Success] When: the breakdown holds the probe categories ; Should: give 6% and 63474 tokens',
        breakdown: breakdown(
          [
            category('system_prompt', 'used', 3145),
            category('system_tools', 'used', 10_997),
            category('mcp_tools', 'used', 2898),
            category('custom_agents', 'used', 2219),
            category('memory_files', 'used', 24_223),
            category('skills', 'used', 19_992),
            category('messages', 'used', 6690),
            category('mcp_tools_deferred', 'deferred', 5000),
            category('autocompact_buffer', 'buffer', 33_000),
            category('free_space', 'free', 800_000),
          ],
          1_000_000,
        ),
        expected: { percent: 6, tokens: 63_474 },
      },
      {
        name: '[Success] When: there is no breakdown ; Should: give null',
        breakdown: undefined,
        expected: null,
      },
      {
        name: '[Success] When: a used row has no id ; Should: count it',
        breakdown: breakdown([category(undefined, 'used', 1000), category('messages', 'used', 5000)], 10_000),
        expected: { percent: 10, tokens: 1000 },
      },
    ] satisfies { name: string; breakdown: SessionContextBreakdown | undefined; expected: { percent: number; tokens: number } | null }[]) {
      expect(freshOf(row.breakdown), row.name).toEqual(row.expected)
    }
  })
})

const HELP_LINES = [
  'help                       [h]',
  '',
  'bar',
  '▰▰▰      used',
  '▰▰▰      where this pace ends',
  '▰▰▰      this pace runs out',
  '▱▱▱      left',
  '◆        time gone in the window',
  '→78%     use at the reset',
  '',
  'card',
  'fresh    where new sessions start',
  '',
  'row',
  '●●○○     context level',
  '│        splits context, windows',
  '▲12%     faster than lasts',
  '▼22%     slower, it lasts',
  '▲12%!    level: ! !! !!!',
  '⧗ 1h44   runs out in',
  '↵ <38m   your cache is warm',
  '⟲ <4m    idle subagent cache',
  '+2       more idle, warm',
  `${FIRE}        burst`,
  '--       reset, no reading',
  'n/a      warming up, no level yet',
  '\u{F009A}        may ask or block tools',
  '\u{F009B}        asks and blocks nothing',
  '',
  'marks',
  '·        none, or between items',
  '…        cut to fit',
  '▸ ▾      section closed, open',
  '',
  'levels',
  'ok  warm  hot  full / over',
  '',
  'keys',
  's        summary',
  'h        help',
  'a        asks on or off',
  'Esc      close',
  '',
  'settings',
  '/config  rows of this mod',
]

const BELLS = { on: '\u{F009A}', off: '\u{F009B}' }

describe('HELP', () => {
  test('[Success] When: the help is drawn ; Should: give the approved text line by line', () => {
    expect(HELP(FIRE, BELLS).map(plain)).toEqual(HELP_LINES)
  })

  test('[Success] When: the help is drawn ; Should: keep every line within 34 columns', () => {
    expect(HELP(FIRE, BELLS).filter(row => [...plain(row)].length > 34)).toEqual([])
  })

  test('[Success] When: the help is drawn ; Should: draw each sample in the color it has on screen', () => {
    expect(HELP(FIRE, BELLS).map(row => row[0]?.color)).toEqual([
      undefined,
      undefined,
      undefined,
      'warning',
      'subtle',
      'error',
      'subtle',
      undefined,
      undefined,
      undefined,
      undefined,
      'subtle',
      undefined,
      undefined,
      'warning',
      'subtle',
      'inactive',
      'inactive',
      'warning',
      undefined,
      'inactive',
      'inactive',
      'inactive',
      'error',
      'inactive',
      'inactive',
      'subtle',
      'warning',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'inactive',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ])
  })

  test('[Success] When: the help is drawn ; Should: draw the title and the section headings bold, and nothing else', () => {
    expect(HELP(FIRE, BELLS).flatMap(row => row.filter(span => span.isBold === true).map(span => span.text))).toEqual([
      'help                       [h]',
      'bar',
      'card',
      'row',
      'marks',
      'levels',
      'keys',
      'settings',
    ])
  })

  test('[Success] When: a configured sign is longer than its column ; Should: keep one space before the text', () => {
    expect(HELP('burst-now!', BELLS).map(plain)).toContain('burst-now! burst')
  })

  test('[Success] When: the panel opens the help with configured signs ; Should: draw them', () => {
    const signed = { ...BOARD, config: ladders({ asks_on_symbol: '+', asks_off_symbol: '-' }) }
    const help = panelRows({ ...panel(signed, null), sections: { summary: false, help: true } }).help.map(plain)

    expect(help).toContain('+        may ask or block tools')
    expect(help).toContain('-        asks and blocks nothing')
  })

  test('[Success] When: the help draws the levels ; Should: draw each level name in its color', () => {
    expect(HELP(FIRE, BELLS)[35]).toEqual([
      { text: 'ok', color: 'inactive' },
      { text: '  ' },
      { text: 'warm', color: 'warning' },
      { text: '  ' },
      { text: 'hot', color: 'claude' },
      { text: '  ' },
      { text: 'full / over', color: 'error' },
    ])
  })
})

const BOARD: BandInput = {
  ...input(52, [
    { kind: 'five_hour', percentUsed: 61, resetsAt: iso(NOW - 10 * MIN) },
    { kind: 'seven_day', percentUsed: 44, resetsAt: iso(NOW - 10 * MIN) },
  ]),
  implementers: { a1: FIX },
}
const RESET = (label: string) => [`${label} window`, `${empty(24)}  --`, 'level     reset at 11:50', 'at reset  --', 'runs out  ·', 'gone      --', 'resets    --']
const FIVE_CARD = RESET('5h')
const SEVEN_CARD = RESET('7d')
const SESSION_CARD = ['this session', `${used(12)}${empty(12)}  52%`, 'level     warm · hot at 65%', 'fresh     starts at 6% (63k)', 'cache     n/a', 'if cold   n/a']
const AGENTS_CARD = ['subagents', '⟲ fix-r3   warm <4m', '  150k · began 165k · resume']
const STACKED = [...FIVE_CARD, '', ...SEVEN_CARD, '', ...SESSION_CARD, '', ...AGENTS_CARD]
const UNKNOWN: BandInput = { ...input(52, [{ kind: 'spend_limit', percentUsed: 30, resetsAt: iso(NOW + HOUR) }]), implementers: { a1: FIX } }

describe('panelRows', () => {
  test('[Success] When: the panel is laid out ; Should: stack or pair the cards by placement and width, with help and summary when open', () => {
    for (const row of [
      {
        name: '[Success] When: the pane docks at 71 columns ; Should: stack the cards with a blank row between',
        band: BOARD,
        placement: 'dock',
        isAutoCompactOn: false,
        columns: 71,
        sections: { summary: false, help: false },
        cards: STACKED,
        help: [],
        summary: '',
      },
      {
        name: '[Success] When: the pane sits inline at 64 columns ; Should: stack the cards',
        band: BOARD,
        placement: 'inline',
        isAutoCompactOn: false,
        columns: 64,
        sections: { summary: false, help: false },
        cards: STACKED,
        help: [],
        summary: '',
      },
      {
        name: '[Success] When: the pane sits inline at 65 columns ; Should: pair the cards 30 columns wide, 5 spaces apart',
        band: BOARD,
        placement: 'inline',
        isAutoCompactOn: false,
        columns: 65,
        sections: { summary: false, help: false },
        cards: [
          ...FIVE_CARD.map((text, i) => `${text.padEnd(35)}${SEVEN_CARD[i]}`),
          '',
          ...SESSION_CARD.map((text, i) => `${text.padEnd(35)}${AGENTS_CARD[i] ?? ''}`),
        ],
        help: [],
        summary: '',
      },
      {
        name: '[Success] When: the pane sits inline at 156 columns with both sections open ; Should: pair the cards, give the help and the summary',
        band: BOARD,
        placement: 'inline',
        isAutoCompactOn: false,
        columns: 156,
        sections: { summary: true, help: true },
        cards: [
          ...FIVE_CARD.map((text, i) => `${text.padEnd(80)}${SEVEN_CARD[i]}`),
          '',
          ...SESSION_CARD.map((text, i) => `${text.padEnd(80)}${AGENTS_CARD[i] ?? ''}`),
        ],
        help: HELP_LINES,
        summary: summary(readingsOf(BOARD)),
      },
      {
        name: '[Success] When: the engine lists 7d before 5h ; Should: draw the 5h card first',
        band: {
          ...BOARD,
          reading: {
            context: 52,
            rateLimits: [
              { kind: 'seven_day', percentUsed: 44, resetsAt: iso(NOW - 10 * MIN) },
              { kind: 'five_hour', percentUsed: 61, resetsAt: iso(NOW - 10 * MIN) },
            ],
          },
        },
        placement: 'dock',
        isAutoCompactOn: false,
        columns: 71,
        sections: { summary: false, help: false },
        cards: STACKED,
        help: [],
        summary: '',
      },
      {
        name: '[Success] When: no rate-limit window is known ; Should: start with the this session card',
        band: UNKNOWN,
        placement: 'dock',
        isAutoCompactOn: false,
        columns: 71,
        sections: { summary: false, help: false },
        cards: [...SESSION_CARD, '', ...AGENTS_CARD],
        help: [],
        summary: '',
      },
      {
        name: '[Success] When: auto-compact is on and the cards sit in pairs ; Should: end the this session card with the row, below the subagents card',
        band: BOARD,
        placement: 'inline',
        isAutoCompactOn: true,
        columns: 65,
        sections: { summary: false, help: false },
        cards: [
          ...FIVE_CARD.map((text, i) => `${text.padEnd(35)}${SEVEN_CARD[i]}`),
          '',
          ...[...SESSION_CARD, 'auto-compact on, see /config'].map((text, i) => `${text.padEnd(35)}${AGENTS_CARD[i] ?? ''}`),
        ],
        help: [],
        summary: '',
      },
      {
        name: '[Success] When: auto-compact is on and the summary is open ; Should: give the summary with no auto-compact text',
        band: BOARD,
        placement: 'dock',
        isAutoCompactOn: true,
        columns: 71,
        sections: { summary: true, help: false },
        cards: [...FIVE_CARD, '', ...SEVEN_CARD, '', ...SESSION_CARD, 'auto-compact on, see /config', '', ...AGENTS_CARD],
        help: [],
        summary: summary(readingsOf(BOARD)),
      },
    ] satisfies { name: string; band: BandInput; placement: PanelInput['placement']; isAutoCompactOn: boolean; columns: number; sections: PanelInput['sections']; cards: string[]; help: string[]; summary: string }[]) {
      const rows = panelRows({ ...panel(row.band, { percent: 6, tokens: 63_474 }), placement: row.placement, isAutoCompactOn: row.isAutoCompactOn, columns: row.columns, sections: row.sections })

      expect(rows.cards.map(plain), row.name).toEqual(row.cards)
      expect(rows.help.map(plain), row.name).toEqual(row.help)
      expect(rows.summary, row.name).toBe(row.summary)
    }
  })

  test('[Success] When: the sections are open or closed ; Should: label each footer button with its glyph', () => {
    for (const row of [
      { name: '[Success] When: both sections are closed ; Should: label both with the closed glyph', sections: { summary: false, help: false }, isAsksOff: false, columns: 71, footer: { summary: '▸ summary', help: '▸ help', asks: 'asks on', isSplit: false } },
      { name: '[Success] When: only the summary is open ; Should: label it with the open glyph', sections: { summary: true, help: false }, isAsksOff: false, columns: 71, footer: { summary: '▾ summary', help: '▸ help', asks: 'asks on', isSplit: false } },
      { name: '[Success] When: only the help is open ; Should: label it with the open glyph', sections: { summary: false, help: true }, isAsksOff: false, columns: 71, footer: { summary: '▸ summary', help: '▾ help', asks: 'asks on', isSplit: false } },
      { name: '[Success] When: both sections are open ; Should: label both with the open glyph', sections: { summary: true, help: true }, isAsksOff: false, columns: 71, footer: { summary: '▾ summary', help: '▾ help', asks: 'asks on', isSplit: false } },
      { name: '[Success] When: asks are off at 38 columns ; Should: name it and keep one line', sections: { summary: false, help: false }, isAsksOff: true, columns: 38, footer: { summary: '▸ summary', help: '▸ help', asks: 'asks off', isSplit: false } },
      { name: '[Success] When: the panel has 37 columns ; Should: give the asks button its own line', sections: { summary: false, help: false }, isAsksOff: true, columns: 37, footer: { summary: '▸ summary', help: '▸ help', asks: 'asks off', isSplit: true } },
    ] satisfies { name: string; sections: PanelInput['sections']; isAsksOff: boolean; columns: number; footer: { summary: string; help: string; asks: string; isSplit: boolean } }[]) {
      const rows = panelRows({ ...panel(BOARD, null), placement: 'dock', columns: row.columns, sections: row.sections, isAsksOff: row.isAsksOff })

      expect(rows.footer, row.name).toEqual(row.footer)
    }
  })
})

const STRESS_LATCH = { isOn: true, belowSince: null, litAt: NOW - 5 * MIN, told: null }
const NO_WINDOWS = input(52, [])
const ONE_RESET = input(52, [
  { kind: 'five_hour', percentUsed: 61, resetsAt: iso(NOW - 10 * MIN) },
  { kind: 'seven_day', percentUsed: 44, resetsAt: iso(NOW + 84 * HOUR) },
])
const EVERY_BURST: BandInput = {
  ...input(52, [
    { kind: 'five_hour', percentUsed: 61, resetsAt: iso(NOW + 137 * MIN) },
    { kind: 'seven_day', percentUsed: 44, resetsAt: iso(NOW + 114.82 * HOUR) },
  ]),
  trail: [41, 52],
  latches: { context: STRESS_LATCH, five_hour: STRESS_LATCH, seven_day: STRESS_LATCH },
  samples: {
    five_hour: { resetsAt: iso(NOW + 137 * MIN), samples: [{ at: NOW - 20 * MIN, used: 40 }, { at: NOW, used: 61 }] },
    seven_day: { resetsAt: iso(NOW + 114.82 * HOUR), samples: [{ at: NOW - 2 * HOUR, used: 30 }, { at: NOW, used: 44 }] },
  },
  main: WAITING,
}
const THREE_AGENTS: BandInput = {
  ...EVERY_BURST,
  implementers: {
    a1: implementer('a1', 'implementer-one', 200_000, NOW - MIN, NOW - MIN),
    a2: implementer('a2', 'implementer-two', 200_000, NOW - 2 * MIN, NOW - 2 * MIN),
    a3: implementer('a3', 'implementer-six', 200_000, NOW - 3 * MIN, NOW - 3 * MIN),
  },
}
const CLOSED = { summary: false, help: false }
const OPEN = { summary: true, help: true }
const STRESS_FRESH = { percent: 6, tokens: 63_474 }

const nonAscii = (text: string): string[] => [...text].filter(char => (char.codePointAt(0) ?? 0) > 0x7e)

describe('width', () => {
  test('[Success] When: every surface is drawn at every width from 24 to 200 ; Should: keep every row but the summary within its width', () => {
    for (const row of [
      { name: '[Success] When: there are no rate-limit windows, docked ; Should: fit every row', band: NO_WINDOWS, placement: 'dock', sections: CLOSED },
      { name: '[Success] When: there are no rate-limit windows, inline ; Should: fit every row', band: NO_WINDOWS, placement: 'inline', sections: CLOSED },
      { name: '[Success] When: a window reset, docked ; Should: fit every row', band: ONE_RESET, placement: 'dock', sections: CLOSED },
      { name: '[Success] When: a window reset, inline ; Should: fit every row', band: ONE_RESET, placement: 'inline', sections: CLOSED },
      { name: '[Success] When: every burst is on, docked ; Should: fit every row', band: EVERY_BURST, placement: 'dock', sections: CLOSED },
      { name: '[Success] When: every burst is on, inline ; Should: fit every row', band: EVERY_BURST, placement: 'inline', sections: CLOSED },
      { name: '[Success] When: three subagents have 15-character labels, docked ; Should: fit every row', band: THREE_AGENTS, placement: 'dock', sections: CLOSED },
      { name: '[Success] When: three subagents have 15-character labels, inline ; Should: fit every row', band: THREE_AGENTS, placement: 'inline', sections: CLOSED },
      { name: '[Success] When: the summary and the help are open, docked ; Should: fit every row', band: THREE_AGENTS, placement: 'dock', sections: OPEN },
      { name: '[Success] When: the summary and the help are open, inline ; Should: fit every row', band: THREE_AGENTS, placement: 'inline', sections: OPEN },
    ] satisfies { name: string; band: BandInput; placement: PanelInput['placement']; sections: PanelInput['sections'] }[]) {
      let failure: string | null = null

      for (let columns = 24; columns <= 200 && failure === null; columns++) {
        const rows = panelRows({ band: row.band, fresh: STRESS_FRESH, isAutoCompactOn: true, isAsksOff: true, columns, placement: row.placement, sections: row.sections })
        const over = [...rows.help, ...rows.cards].map(plain).find(text => width(text) > columns)
        const band = plain(fit(compact(row.band), columns - 4))
        const footer = `s: ${rows.footer.summary}   h: ${rows.footer.help}${rows.footer.isSplit ? '' : `   a: ${rows.footer.asks}`}`

        if (width(footer) > columns) {
          failure = `${columns}: ${footer}`
        } else {
          failure = over === undefined ? (width(band) > columns - 4 ? `${columns - 4}: ${band}` : null) : `${columns}: ${over}`
        }
      }

      expect(failure, row.name).toBeNull()
    }
  })
})

const WIDE_RANGES: readonly (readonly [number, number])[] = [
  [0x1100, 0x115F], [0x231A, 0x231B], [0x2329, 0x232A], [0x23E9, 0x23EC], [0x23F0, 0x23F0], [0x23F3, 0x23F3], [0x25FD, 0x25FE], [0x2614, 0x2615], [0x2630, 0x2637], [0x2648, 0x2653], [0x267F, 0x267F], [0x268A, 0x268F], [0x2693, 0x2693], [0x26A1, 0x26A1], [0x26AA, 0x26AB], [0x26BD, 0x26BE], [0x26C4, 0x26C5], [0x26CE, 0x26CE], [0x26D4, 0x26D4], [0x26EA, 0x26EA], [0x26F2, 0x26F3], [0x26F5, 0x26F5], [0x26FA, 0x26FA], [0x26FD, 0x26FD], [0x2705, 0x2705], [0x270A, 0x270B], [0x2728, 0x2728], [0x274C, 0x274C], [0x274E, 0x274E], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797], [0x27B0, 0x27B0], [0x27BF, 0x27BF], [0x2B1B, 0x2B1C], [0x2B50, 0x2B50], [0x2B55, 0x2B55], [0x2E80, 0x2E99], [0x2E9B, 0x2EF3], [0x2F00, 0x2FD5], [0x2FF0, 0x303E], [0x3041, 0x3096], [0x3099, 0x30FF], [0x3105, 0x312F], [0x3131, 0x318E], [0x3190, 0x31E5], [0x31EF, 0x321E], [0x3220, 0x3247], [0x3250, 0xA48C], [0xA490, 0xA4C6], [0xA960, 0xA97C], [0xAC00, 0xD7A3], [0xF900, 0xFAFF], [0xFE10, 0xFE19], [0xFE30, 0xFE52], [0xFE54, 0xFE66], [0xFE68, 0xFE6B], [0xFF01, 0xFF60], [0xFFE0, 0xFFE6], [0x16FE0, 0x16FE4], [0x16FF0, 0x16FF6], [0x17000, 0x18CDA], [0x18CFF, 0x18D20], [0x18D80, 0x18DF2], [0x18E00, 0x19191], [0x191A0, 0x191D2], [0x1AFF0, 0x1AFF3], [0x1AFF5, 0x1AFFB], [0x1AFFD, 0x1AFFE], [0x1B000, 0x1B128], [0x1B132, 0x1B132], [0x1B150, 0x1B152], [0x1B155, 0x1B155], [0x1B164, 0x1B168], [0x1B170, 0x1B2FB], [0x1D300, 0x1D356], [0x1D360, 0x1D376], [0x1F004, 0x1F004], [0x1F0CF, 0x1F0CF], [0x1F18E, 0x1F18E], [0x1F191, 0x1F19A], [0x1F1AE, 0x1F1AE], [0x1F200, 0x1F202], [0x1F210, 0x1F23B], [0x1F240, 0x1F248], [0x1F250, 0x1F251], [0x1F260, 0x1F265], [0x1F300, 0x1F320], [0x1F32D, 0x1F335], [0x1F337, 0x1F37C], [0x1F37E, 0x1F393], [0x1F3A0, 0x1F3CA], [0x1F3CF, 0x1F3D3], [0x1F3E0, 0x1F3F0], [0x1F3F4, 0x1F3F4], [0x1F3F8, 0x1F43E], [0x1F440, 0x1F440], [0x1F442, 0x1F4FC], [0x1F4FF, 0x1F53D], [0x1F54B, 0x1F54E], [0x1F550, 0x1F567], [0x1F57A, 0x1F57A], [0x1F595, 0x1F596], [0x1F5A4, 0x1F5A4], [0x1F5FB, 0x1F64F], [0x1F680, 0x1F6C5], [0x1F6CC, 0x1F6CC], [0x1F6D0, 0x1F6D2], [0x1F6D5, 0x1F6D9], [0x1F6DC, 0x1F6DF], [0x1F6EB, 0x1F6EC], [0x1F6F4, 0x1F6FC], [0x1F7DA, 0x1F7DA], [0x1F7E0, 0x1F7EB], [0x1F7F0, 0x1F7F0], [0x1F90C, 0x1F93A], [0x1F93C, 0x1F945], [0x1F947, 0x1F9FF], [0x1FA70, 0x1FA7C], [0x1FA80, 0x1FAC6], [0x1FAC8, 0x1FAC8], [0x1FACC, 0x1FADD], [0x1FADF, 0x1FAEB], [0x1FAEF, 0x1FAFA], [0x20000, 0x2FFFD], [0x30000, 0x3FFFD]
]

describe('glyphs', () => {
  test('[Success] When: every surface is drawn at every width from 24 to 200 ; Should: draw no character outside ASCII that is not on the glyph list or the burst symbol', () => {
    for (const row of [
      { name: '[Success] When: there are no rate-limit windows, docked ; Should: draw only listed glyphs', band: NO_WINDOWS, placement: 'dock', sections: CLOSED },
      { name: '[Success] When: there are no rate-limit windows, inline ; Should: draw only listed glyphs', band: NO_WINDOWS, placement: 'inline', sections: CLOSED },
      { name: '[Success] When: a window reset, docked ; Should: draw only listed glyphs', band: ONE_RESET, placement: 'dock', sections: CLOSED },
      { name: '[Success] When: a window reset, inline ; Should: draw only listed glyphs', band: ONE_RESET, placement: 'inline', sections: CLOSED },
      { name: '[Success] When: every burst is on, docked ; Should: draw only listed glyphs', band: EVERY_BURST, placement: 'dock', sections: CLOSED },
      { name: '[Success] When: every burst is on, inline ; Should: draw only listed glyphs', band: EVERY_BURST, placement: 'inline', sections: CLOSED },
      { name: '[Success] When: three subagents have 15-character labels, docked ; Should: draw only listed glyphs', band: THREE_AGENTS, placement: 'dock', sections: CLOSED },
      { name: '[Success] When: three subagents have 15-character labels, inline ; Should: draw only listed glyphs', band: THREE_AGENTS, placement: 'inline', sections: CLOSED },
      { name: '[Success] When: the summary and the help are open, docked ; Should: draw only listed glyphs', band: THREE_AGENTS, placement: 'dock', sections: OPEN },
      { name: '[Success] When: the summary and the help are open, inline ; Should: draw only listed glyphs', band: THREE_AGENTS, placement: 'inline', sections: OPEN },
    ] satisfies { name: string; band: BandInput; placement: PanelInput['placement']; sections: PanelInput['sections'] }[]) {
      const strays = new Set<string>()

      for (let columns = 24; columns <= 200; columns++) {
        const rows = panelRows({ band: row.band, fresh: STRESS_FRESH, isAutoCompactOn: true, isAsksOff: true, columns, placement: row.placement, sections: row.sections })

        for (const text of [...[...rows.help, ...rows.cards, fit(compact(row.band), columns - 4)].map(plain), rows.footer.summary, rows.footer.help]) {
          nonAscii(text)
            .filter(char => !GLYPHS.includes(char) && char !== row.band.config.symbol && !Object.values(BELLS).includes(char))
            .forEach(char => strays.add(char))
        }
      }

      expect([...strays], row.name).toEqual([])
    }
  })

  test('[Success] When: glyphs are held to the East Asian Wide and Fullwidth ranges of Unicode 18.0.0 ; Should: report only the wide ones', () => {
    for (const row of [
      { name: '[Success] When: the glyph list is checked ; Should: report no wide glyph', glyphs: GLYPHS, expected: [] },
      { name: '[Success] When: the burst symbol is checked ; Should: report it narrow', glyphs: [FIRE], expected: [] },
      { name: '[Success] When: a CJK ideograph is checked ; Should: report it wide', glyphs: ['中'], expected: ['中'] },
    ] satisfies { name: string; glyphs: readonly string[]; expected: string[] }[]) {
      const wide = row.glyphs.filter(glyph => WIDE_RANGES.some(([low, high]) => (glyph.codePointAt(0) ?? 0) >= low && (glyph.codePointAt(0) ?? 0) <= high))

      expect(wide, row.name).toEqual(row.expected)
    }
  })

  test('[Success] When: the help is drawn ; Should: name every listed glyph, the burst symbol and both bells', () => {
    const text = HELP(FIRE, BELLS).map(plain).join('\n')

    expect([...GLYPHS, FIRE, BELLS.on, BELLS.off].filter(glyph => !text.includes(glyph))).toEqual([])
  })

  test('[Success] When: the help is drawn ; Should: draw no character outside ASCII that is not on the glyph list, the burst symbol or a bell', () => {
    expect(HELP(FIRE, BELLS).flatMap(row => nonAscii(plain(row))).filter(char => !GLYPHS.includes(char) && char !== FIRE && !Object.values(BELLS).includes(char))).toEqual([])
  })
})
