import { describe, expect, test } from 'claude-code/testing'

import type { BandInput } from './band'
import { ladders } from './config'
import { status } from './status'
import type { Fresh, Implementer, Latch } from '../types'

const MIN = 60_000
const HOUR = 60 * MIN
const NOW = Date.UTC(2026, 11, 29, 14, 36)
const iso = (ms: number) => new Date(ms).toISOString()
const FIVE = iso(NOW + 94 * MIN)
const WEEK = iso(NOW + 104 * HOUR)
const LIT: Latch = { isOn: true, belowSince: null, litAt: NOW, told: null }

const base: BandInput = {
  reading: { context: 12, rateLimits: [] },
  history: {},
  samples: {},
  trail: [],
  latches: {},
  held: {},
  implementers: {},
  main: { status: 'idle', cache: null },
  config: ladders({}),
  now: NOW,
  offset: () => 0,
}

const implementer = (id: string, label: string, context: number, lastAt: number): Implementer => ({
  id,
  label,
  began: 165_000,
  context,
  lastAt,
  ttlMs: HOUR,
  reportedAt: NOW - MIN,
  calledAt: 0,
})

type Row = { name: string; band: Partial<BandInput>; fresh: Fresh | null; idle: Implementer[]; isAutoCompactOn: boolean; expected: string[] }

describe('status', () => {
  const rows: Row[] = [
    {
      name: '[Success] When: a turn runs with both windows and idle implementers ; Should: give one line per subject, 5h before 7d',
      band: {
        reading: {
          context: 67,
          rateLimits: [
            { kind: 'seven_day', percentUsed: 31, resetsAt: WEEK },
            { kind: 'five_hour', percentUsed: 75, resetsAt: FIVE },
          ],
        },
        main: { status: 'busy', cache: { isWarm: true, expiresAt: NOW + 50 * MIN, ttl: '1h', recacheTokens: 187_000 } },
      },
      fresh: { percent: 6, tokens: 63_474 },
      idle: [implementer('a1b2c3d4', 'fix-r3', 150_000, NOW - 22 * MIN), implementer('e5f6a7b8', 'impl-p1', 212_000, NOW - 3 * HOUR)],
      isAutoCompactOn: false,
      expected: [
        'context: 67% used, level hot, next level full at 75%',
        '5h window: 75% used, 109% projected at the reset, pace +37%, level warm, runs out in 1h08 (15:44), resets in 1h34 (16:10)',
        '7d window: 31% used, 81% projected at the reset, pace -27%, level ok, lasts to its reset, resets in 4d 8h (Saturday at 22:36)',
        'session cache: active, 1h lifetime, 187k to write again once cold',
        'fresh session: starts at 6% (63k)',
        'idle implementers:',
        'know-your-limits: resume fix-r3 (a1b2c3d): cheaper than a fresh agent (150k context, under the 165k it began editing at; cache warm until 15:14).',
        'know-your-limits: start a fresh agent instead of resuming impl-p1 (e5f6a7b): cheaper (212k context, past the 165k it began editing at; cache cold).',
      ],
    },
    {
      name: '[Success] When: both bursts are on with a rate, at the last level, while the cache is warm ; Should: give the rates and the cache deadline',
      band: {
        reading: { context: 80, rateLimits: [{ kind: 'five_hour', percentUsed: 75, resetsAt: FIVE }] },
        trail: [66, 70, 74, 77, 80],
        latches: { context: LIT, five_hour: LIT },
        samples: { five_hour: { resetsAt: FIVE, samples: [{ at: NOW - 20 * MIN, used: 55 }, { at: NOW, used: 75 }] } },
        main: { status: 'idle', cache: { isWarm: true, expiresAt: NOW + 50 * MIN, ttl: '1h', recacheTokens: 187_000 } },
      },
      fresh: null,
      idle: [],
      isAutoCompactOn: false,
      expected: [
        'context: 80% used, level full, the last level, burst on: up 14% in the last 4 tool calls',
        '5h window: 75% used, 169% projected at the reset, pace +276%, level over, runs out in 25m (15:01), resets in 1h34 (16:10), burst on: 60% per hour over the last 20 minutes',
        'session cache: warm until 15:26, 1h lifetime, 187k to write again once cold',
        'fresh session: no reading',
        'idle implementers: none',
      ],
    },
    {
      name: '[Success] When: both bursts are on with no rise and no rate, and the cache went cold ; Should: say only that they are on, and cold',
      band: {
        reading: { context: 50, rateLimits: [{ kind: 'five_hour', percentUsed: 75, resetsAt: FIVE }] },
        trail: [50, 50],
        latches: { context: LIT, five_hour: LIT },
        main: { status: 'idle', cache: { isWarm: true, expiresAt: NOW, ttl: '5m', recacheTokens: null } },
      },
      fresh: null,
      idle: [],
      isAutoCompactOn: false,
      expected: [
        'context: 50% used, level warm, next level hot at 65%, burst on',
        '5h window: 75% used, 109% projected at the reset, pace +37%, level warm, runs out in 1h08 (15:44), resets in 1h34 (16:10), burst on',
        'session cache: cold, 5m lifetime',
        'fresh session: no reading',
        'idle implementers: none',
      ],
    },
    {
      name: '[Success] When: no context reading came, 5h warms up with no history and 7d reset ; Should: say so on each line',
      band: {
        reading: {
          context: undefined,
          rateLimits: [
            { kind: 'five_hour', percentUsed: 3, resetsAt: iso(NOW + 290 * MIN) },
            { kind: 'seven_day', percentUsed: 40, resetsAt: iso(NOW - HOUR) },
          ],
        },
      },
      fresh: null,
      idle: [],
      isAutoCompactOn: false,
      expected: [
        'context: no reading yet',
        '5h window: 3% used, no pace yet, warming up for 20m, resets in 4h50 (19:26)',
        '7d window: reset at 13:36, no reading since',
        'session cache: no reading yet',
        'fresh session: no reading',
        'idle implementers: none',
      ],
    },
    {
      name: '[Success] When: 5h warms up with a history and the context rose over one call ; Should: give the projection and the singular call',
      band: {
        reading: { context: 30, rateLimits: [{ kind: 'five_hour', percentUsed: 3, resetsAt: iso(NOW + 290 * MIN) }] },
        history: { five_hour: [{ resetsAt: iso(NOW - HOUR), final: 60 }] },
        trail: [18, 30],
        latches: { context: LIT },
      },
      fresh: null,
      idle: [],
      isAutoCompactOn: false,
      expected: [
        'context: 30% used, level ok, next level warm at 35%, burst on: up 12% in the last 1 tool call',
        '5h window: 3% used, 64% projected at the reset, no pace yet, warming up for 20m, lasts to its reset, resets in 4h50 (19:26)',
        'session cache: no reading yet',
        'fresh session: no reading',
        'idle implementers: none',
      ],
    },
    {
      name: '[Success] When: 5h is used up and agents_note is off ; Should: read out now and leave the implementers out',
      band: { reading: { context: 12, rateLimits: [{ kind: 'five_hour', percentUsed: 100, resetsAt: FIVE }] }, config: ladders({ agents_note: false }) },
      fresh: null,
      idle: [implementer('a1b2c3d4', 'fix-r3', 150_000, NOW - 22 * MIN)],
      isAutoCompactOn: false,
      expected: [
        'context: 12% used, level ok, next level warm at 35%',
        '5h window: 100% used, 146% projected at the reset, pace +100%, level over, out now, resets in 1h34 (16:10)',
        'session cache: no reading yet',
        'fresh session: no reading',
      ],
    },
    {
      name: '[Success] When: Claude Code reports the cache cold before its deadline ; Should: read cold',
      band: { main: { status: 'waiting', cache: { isWarm: false, expiresAt: NOW + HOUR, ttl: '1h', recacheTokens: 150_000 } } },
      fresh: null,
      idle: [],
      isAutoCompactOn: false,
      expected: [
        'context: 12% used, level ok, next level warm at 35%',
        'rate-limit windows: none (no subscription)',
        'session cache: cold, 1h lifetime, 150k to write again once cold',
        'fresh session: no reading',
        'idle implementers: none',
      ],
    },
    {
      name: '[Success] When: the only window is of an unknown kind ; Should: name the kind with no pace',
      band: { reading: { context: 12, rateLimits: [{ kind: 'other', percentUsed: 30 }] } },
      fresh: null,
      idle: [],
      isAutoCompactOn: false,
      expected: ['context: 12% used, level ok, next level warm at 35%', 'other window: 30% used, no pace', 'session cache: no reading yet', 'fresh session: no reading', 'idle implementers: none'],
    },
    {
      name: '[Success] When: four implementers are idle ; Should: list all four in the order given',
      band: {},
      fresh: null,
      idle: ['a', 'b', 'c', 'd'].map(id => implementer(id.repeat(8), `impl-${id}`, 212_000, NOW - 3 * HOUR)),
      isAutoCompactOn: false,
      expected: [
        'context: 12% used, level ok, next level warm at 35%',
        'rate-limit windows: none (no subscription)',
        'session cache: no reading yet',
        'fresh session: no reading',
        'idle implementers:',
        'know-your-limits: start a fresh agent instead of resuming impl-a (aaaaaaa): cheaper (212k context, past the 165k it began editing at; cache cold).',
        'know-your-limits: start a fresh agent instead of resuming impl-b (bbbbbbb): cheaper (212k context, past the 165k it began editing at; cache cold).',
        'know-your-limits: start a fresh agent instead of resuming impl-c (ccccccc): cheaper (212k context, past the 165k it began editing at; cache cold).',
        'know-your-limits: start a fresh agent instead of resuming impl-d (ddddddd): cheaper (212k context, past the 165k it began editing at; cache cold).',
      ],
    },
    {
      name: '[Success] When: the 7d burst rate is under 10 ; Should: keep one decimal',
      band: {
        reading: { context: 12, rateLimits: [{ kind: 'seven_day', percentUsed: 54, resetsAt: WEEK }] },
        latches: { seven_day: LIT },
        samples: { seven_day: { resetsAt: WEEK, samples: [{ at: NOW - 3 * HOUR, used: 50 }, { at: NOW, used: 54 }] } },
      },
      fresh: null,
      idle: [],
      isAutoCompactOn: false,
      expected: [
        'context: 12% used, level ok, next level warm at 35%',
        '7d window: 54% used, 193% projected at the reset, pace +201%, level over, runs out in 1d 10h (Thursday at 01:06), resets in 4d 8h (Saturday at 22:36), burst on: 1.3% per hour over the last 6 hours',
        'session cache: no reading yet',
        'fresh session: no reading',
        'idle implementers: none',
      ],
    },
    {
      name: '[Success] When: there is no rate-limit window ; Should: say that there is no subscription',
      band: {},
      fresh: null,
      idle: [],
      isAutoCompactOn: false,
      expected: ['context: 12% used, level ok, next level warm at 35%', 'rate-limit windows: none (no subscription)', 'session cache: no reading yet', 'fresh session: no reading', 'idle implementers: none'],
    },
    {
      name: '[Success] When: auto-compact is on ; Should: suggest turning it off right after the context line',
      band: { reading: { context: 12, rateLimits: [{ kind: 'five_hour', percentUsed: 100, resetsAt: FIVE }] } },
      fresh: null,
      idle: [],
      isAutoCompactOn: true,
      expected: [
        'context: 12% used, level ok, next level warm at 35%',
        'auto-compact is on: know-your-limits works best with it off, see /config',
        '5h window: 100% used, 146% projected at the reset, pace +100%, level over, out now, resets in 1h34 (16:10)',
        'session cache: no reading yet',
        'fresh session: no reading',
        'idle implementers: none',
      ],
    },
  ]

  for (const row of rows) {
    test(row.name, () => {
      expect(status({ ...base, ...row.band }, row.fresh, row.idle, row.isAutoCompactOn)).toBe(row.expected.join('\n'))
    })
  }
})
