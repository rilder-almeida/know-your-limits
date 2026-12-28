import { describe, expect, test } from 'claude-code/testing'

import { readingsOf } from './band'
import type { BandInput, Readings } from './band'
import { ladders } from './config'
import { clockAt, localOf, summary } from './summary'
import type { Latches, Reading, Samples } from '../types'

const MIN = 60_000
const HOUR = 3_600_000
const NOW = Date.UTC(2026, 10, 25, 12)
const at = (ms: number) => new Date(NOW + ms).toISOString()

const band = (
  context: number | undefined,
  rateLimits: Reading['rateLimits'],
  trail: number[] = [],
  samples: Samples = {},
  latches: Latches = {},
  history: BandInput['history'] = {},
): BandInput => ({ reading: { context, rateLimits }, history, samples, trail, latches, held: {}, implementers: {}, main: { status: 'idle', cache: null }, config: ladders({}), now: NOW, offset: () => 0 })

const LIT = { isOn: true, belowSince: null, litAt: NOW - 5 * MIN, told: null }

const TIGHT_5H = { kind: 'five_hour', percentUsed: 61, resetsAt: at(137 * MIN) }
const TIGHT_7D = { kind: 'seven_day', percentUsed: 44, resetsAt: at(114.82 * HOUR) }
const CALM_5H = { kind: 'five_hour', percentUsed: 46, resetsAt: at(2.5 * HOUR) }
const CALM_7D = { kind: 'seven_day', percentUsed: 52, resetsAt: at(84 * HOUR) }
const CALM_7D_LASTS = { kind: 'seven_day', percentUsed: 20, resetsAt: at(84 * HOUR) }
const SPIKE: Samples = {
  five_hour: {
    resetsAt: TIGHT_5H.resetsAt,
    samples: [
      { at: NOW - 20 * MIN, used: 41 },
      { at: NOW, used: 61 },
    ],
  },
}

describe('summary', () => {
  test('[Success] When: the summary is written ; Should: describe the context and each known window', () => {
    for (const row of [
      {
        name: '[Success] When: one window lasts and one runs out ; Should: say which lasts and which runs out',
        input: band(31, [CALM_5H, CALM_7D]),
        expected: 'Context is ok at 31%. The 5h window is ok at -15% pace and lasts to its reset at 14:30, ending near 92%. The 7d window is ok at +8% pace and runs out 6h27 before its reset, on Saturday at 17:32.',
      },
      {
        name: '[Success] When: both windows run out early ; Should: name the tighter limit',
        input: band(52, [TIGHT_5H, TIGHT_7D]),
        expected: 'Context is warm at 52%. The 5h window is warm at +31% pace and runs out 32m before its reset, at 13:44. The 7d window is hot at +70% pace and runs out 1d 23h before its reset, on Saturday at 07:41, so 5h is the tighter limit now.',
      },
      {
        name: '[Success] When: a 5h burst and a context burst are on ; Should: report the rise and the burst rate',
        input: band(52, [TIGHT_5H, TIGHT_7D], [41, 52], SPIKE, { context: LIT, five_hour: LIT }),
        expected: 'Context is warm at 52%, up 11% in the last 1 tool call. The 5h window is over at +251% pace and runs out 1h38 before its reset, at 12:39. The last 20 minutes burned 60% per hour. The 7d window is hot at +70% pace and runs out 1d 23h before its reset, on Saturday at 07:41, so 5h is the tighter limit now.',
      },
      {
        name: '[Success] When: a burst would not empty the window ; Should: report the rate without a run-out',
        input: band(31, [{ kind: 'five_hour', percentUsed: 46, resetsAt: at(30 * MIN) }], [], {
          five_hour: { resetsAt: at(30 * MIN), samples: [{ at: NOW - 20 * MIN, used: 26 }, { at: NOW, used: 46 }] },
        }, { five_hour: LIT }),
        expected: 'Context is ok at 31%. The 5h window is ok at -44% pace and lasts to its reset at 12:30, ending near 76%. The last 20 minutes burned 60% per hour.',
      },
      {
        name: '[Success] When: the windows come in reverse order ; Should: describe 5h before 7d',
        input: band(52, [TIGHT_7D, TIGHT_5H]),
        expected: 'Context is warm at 52%. The 5h window is warm at +31% pace and runs out 32m before its reset, at 13:44. The 7d window is hot at +70% pace and runs out 1d 23h before its reset, on Saturday at 07:41, so 5h is the tighter limit now.',
      },
      {
        name: '[Success] When: a window has history ; Should: say its pace from the projection',
        input: band(10, [{ kind: 'five_hour', percentUsed: 50, resetsAt: at(2 * HOUR) }], [], {}, {}, {
          five_hour: [17, 17, 17, 17].map(final => ({ resetsAt: at(-HOUR), final })),
        }),
        expected: 'Context is ok at 10%. The 5h window is ok at -51% pace and lasts to its reset at 14:00, ending near 74%.',
      },
      {
        name: '[Success] When: there is no subscription ; Should: describe the context only',
        input: band(52, []),
        expected: 'Context is warm at 52%.',
      },
      {
        name: '[Success] When: the context is unknown ; Should: describe the windows only',
        input: band(undefined, [CALM_5H]),
        expected: 'The 5h window is ok at -15% pace and lasts to its reset at 14:30, ending near 92%.',
      },
      {
        name: '[Success] When: a window is young ; Should: say it is warming up with no projection',
        input: band(10, [{ kind: 'five_hour', percentUsed: 3, resetsAt: at(4.8 * HOUR) }]),
        expected: 'Context is ok at 10%. The 5h window is warming up for 18 more minutes.',
      },
      {
        name: '[Success] When: the warm-up is 0 and nothing has elapsed ; Should: say nothing of a warm-up',
        input: { ...band(10, [{ kind: 'five_hour', percentUsed: 0, resetsAt: at(5 * HOUR) }]), config: ladders({ pace_warmup_percent: 0 }) },
        expected: 'Context is ok at 10%.',
      },
      {
        name: '[Success] When: a window spends at an even pace ; Should: print the pace without a sign',
        input: band(10, [{ kind: 'five_hour', percentUsed: 50, resetsAt: at(2.5 * HOUR) }]),
        expected: 'Context is ok at 10%. The 5h window is ok at 0% pace and lasts to its reset at 14:30, ending near 100%.',
      },
      {
        name: '[Success] When: a window kind is unknown ; Should: leave it out',
        input: band(10, [{ kind: 'spend_limit', percentUsed: 30, resetsAt: at(HOUR) }]),
        expected: 'Context is ok at 10%.',
      },
      {
        name: '[Success] When: the offset is west of UTC ; Should: print local clock times',
        input: { ...band(52, [TIGHT_5H]), offset: () => 180 },
        expected: 'Context is warm at 52%. The 5h window is warm at +31% pace and runs out 32m before its reset, at 10:44.',
      },
      {
        name: '[Success] When: a window lasts to its reset ; Should: end with the use it reaches there',
        input: band(10, [{ kind: 'seven_day', percentUsed: 20, resetsAt: at(84 * HOUR) }]),
        expected: 'Context is ok at 10%. The 7d window is ok at -75% pace and lasts to its reset on Sunday at 00:00, ending near 40%.',
      },
      {
        name: '[Success] When: a window reset with no reading since ; Should: say when it reset and that no reading came',
        input: band(10, [{ kind: 'five_hour', percentUsed: 30, resetsAt: at(-110 * MIN) }]),
        expected: 'Context is ok at 10%. The 5h window reset at 10:10, with no reading since.',
      },
      {
        name: '[Success] When: a window reset on an earlier day ; Should: name the day of the reset',
        input: band(10, [{ kind: 'seven_day', percentUsed: 30, resetsAt: at(-30 * HOUR) }]),
        expected: 'Context is ok at 10%. The 7d window reset on Tuesday at 06:00, with no reading since.',
      },
      {
        name: '[Success] When: a window warms up and has history ; Should: say the minutes left and where it ends',
        input: band(10, [{ kind: 'five_hour', percentUsed: 12, resetsAt: at(282 * MIN) }], [], {}, {}, {
          five_hour: [17, 17, 17, 17].map(final => ({ resetsAt: at(-HOUR), final })),
        }),
        expected: 'Context is ok at 10%. The 5h window is warming up for 12 more minutes, ending near 57%.',
      },
      {
        name: '[Success] When: a window has one minute of warm-up left ; Should: say 1 more minute',
        input: band(10, [{ kind: 'five_hour', percentUsed: 12, resetsAt: at(271 * MIN) }]),
        expected: 'Context is ok at 10%. The 5h window is warming up for 1 more minute.',
      },
      {
        name: '[Success] When: a window has less than a minute of warm-up left ; Should: round up to 1 more minute',
        input: band(10, [{ kind: 'five_hour', percentUsed: 12, resetsAt: at(270.5 * MIN) }]),
        expected: 'Context is ok at 10%. The 5h window is warming up for 1 more minute.',
      },
      {
        name: '[Success] When: a window has an hour of warm-up left ; Should: name the clock time instead of minutes',
        input: band(10, [{ kind: 'seven_day', percentUsed: 5, resetsAt: at((10080 - 948) * MIN) }]),
        expected: 'Context is ok at 10%. The 7d window is warming up until 13:00.',
      },
      {
        name: '[Success] When: a window has 5 hours of warm-up left on the same day ; Should: name the clock time',
        input: band(10, [{ kind: 'seven_day', percentUsed: 5, resetsAt: at((10080 - 708) * MIN) }]),
        expected: 'Context is ok at 10%. The 7d window is warming up until 17:00.',
      },
      {
        name: '[Success] When: a window has 12 hours of warm-up left past midnight ; Should: name the weekday and the clock time',
        input: band(10, [{ kind: 'seven_day', percentUsed: 5, resetsAt: at((10080 - 288) * MIN) }]),
        expected: 'Context is ok at 10%. The 7d window is warming up until Thursday at 00:00.',
      },
      {
        name: '[Success] When: a 7d window warms up and has history ; Should: name the day and where it ends',
        input: band(10, [{ kind: 'seven_day', percentUsed: 5, resetsAt: at((10080 - 288) * MIN) }], [], {}, {}, {
          seven_day: [30, 30, 30, 30].map(final => ({ resetsAt: at(-HOUR), final })),
        }),
        expected: 'Context is ok at 10%. The 7d window is warming up until Thursday at 00:00, ending near 46%.',
      },
      {
        name: '[Success] When: a window has an unreadable reset ; Should: leave it out',
        input: band(10, [{ kind: 'five_hour', percentUsed: 30, resetsAt: 'soon' }]),
        expected: 'Context is ok at 10%.',
      },
      {
        name: '[Success] When: the session awaits the person and the cache is warm with a rewrite size ; Should: say until when it stays warm and what the next prompt writes',
        input: { ...band(31, []), main: { status: 'waiting', cache: { isWarm: true, expiresAt: NOW + 172 * MIN, ttl: '1h', recacheTokens: 150_000 } } },
        expected: 'Context is ok at 31%. The session cache stays warm until 14:52. After that, the next prompt writes 150k to the cache again.',
      },
      {
        name: '[Success] When: the cache is warm without a rewrite size ; Should: say only until when it stays warm',
        input: { ...band(31, []), main: { status: 'idle', cache: { isWarm: true, expiresAt: NOW + 172 * MIN, ttl: '1h', recacheTokens: null } } },
        expected: 'Context is ok at 31%. The session cache stays warm until 14:52.',
      },
      {
        name: '[Success] When: the cache is cold with a rewrite size ; Should: say the next prompt writes it again',
        input: { ...band(31, []), main: { status: 'idle', cache: { isWarm: false, expiresAt: null, ttl: '5m', recacheTokens: 150_000 } } },
        expected: 'Context is ok at 31%. The session cache is cold, so the next prompt writes 150k to the cache again.',
      },
      {
        name: '[Success] When: the cache is cold without a rewrite size ; Should: say only that it is cold',
        input: { ...band(31, []), main: { status: 'idle', cache: { isWarm: false, expiresAt: null, ttl: '5m', recacheTokens: null } } },
        expected: 'Context is ok at 31%. The session cache is cold.',
      },
      {
        name: '[Success] When: the cache says warm but its deadline passed ; Should: say it is cold',
        input: { ...band(31, []), main: { status: 'idle', cache: { isWarm: true, expiresAt: NOW - MIN, ttl: '5m', recacheTokens: 150_000 } } },
        expected: 'Context is ok at 31%. The session cache is cold, so the next prompt writes 150k to the cache again.',
      },
      {
        name: '[Success] When: the cache is not warm but has a future deadline ; Should: say it is cold',
        input: { ...band(31, []), main: { status: 'idle', cache: { isWarm: false, expiresAt: NOW + 172 * MIN, ttl: '5m', recacheTokens: null } } },
        expected: 'Context is ok at 31%. The session cache is cold.',
      },
      {
        name: '[Success] When: the cache says warm with no deadline ; Should: say it is cold',
        input: { ...band(31, []), main: { status: 'idle', cache: { isWarm: true, expiresAt: null, ttl: '5m', recacheTokens: null } } },
        expected: 'Context is ok at 31%. The session cache is cold.',
      },
      {
        name: '[Success] When: a turn is running with a warm cache ; Should: say nothing of the cache',
        input: { ...band(31, []), main: { status: 'busy', cache: { isWarm: true, expiresAt: NOW + 172 * MIN, ttl: '1h', recacheTokens: 150_000 } } },
        expected: 'Context is ok at 31%.',
      },
      {
        name: '[Success] When: a turn is running with a cold cache ; Should: say nothing of the cache',
        input: { ...band(31, []), main: { status: 'busy', cache: { isWarm: false, expiresAt: null, ttl: '5m', recacheTokens: 150_000 } } },
        expected: 'Context is ok at 31%.',
      },
      {
        name: '[Success] When: the session has no cache ; Should: say nothing of the cache',
        input: { ...band(31, []), main: { status: 'idle', cache: null } },
        expected: 'Context is ok at 31%.',
      },
      {
        name: '[Success] When: context, cache and both windows are there ; Should: order them context, cache, 5h, 7d',
        input: { ...band(52, [CALM_7D_LASTS, TIGHT_5H]), main: { status: 'waiting', cache: { isWarm: true, expiresAt: NOW + 172 * MIN, ttl: '1h', recacheTokens: 150_000 } } },
        expected: 'Context is warm at 52%. The session cache stays warm until 14:52. After that, the next prompt writes 150k to the cache again. The 5h window is warm at +31% pace and runs out 32m before its reset, at 13:44. The 7d window is ok at -75% pace and lasts to its reset on Sunday at 00:00, ending near 40%.',
      },
    ] satisfies { name: string; input: BandInput; expected: string }[]) {
      expect(summary(readingsOf(row.input)), row.name).toBe(row.expected)
    }
  })

  test('[Success] When: a context burst is lit while its rise eased ; Should: report the growth or none', () => {
    for (const row of [
      {
        name: '[Success] When: the trail rose by 1 ; Should: report up 1% in the last 1 tool call',
        input: band(45, [], [44, 45], {}, { context: LIT }),
        expected: 'Context is warm at 45%, up 1% in the last 1 tool call.',
      },
      {
        name: '[Success] When: the trail fell by 1 ; Should: report no growth',
        input: band(45, [], [46, 45], {}, { context: LIT }),
        expected: 'Context is warm at 45%.',
      },
      {
        name: '[Success] When: the trail holds one figure ; Should: report no growth',
        input: band(45, [], [45], {}, { context: LIT }),
        expected: 'Context is warm at 45%.',
      },
    ] satisfies { name: string; input: BandInput; expected: string }[]) {
      expect(summary(readingsOf(row.input)), row.name).toBe(row.expected)
    }
  })

  test('[Success] When: a spike has its latch out ; Should: not report the burst', () => {
    const spike = band(52, [TIGHT_5H], [41, 52], SPIKE)

    expect(summary(readingsOf(spike))).toBe(
      'Context is warm at 52%. The 5h window is warm at +31% pace and runs out 32m before its reset, at 13:44.',
    )
  })

  test('[Success] When: a window kind is unknown but carries a pace ; Should: leave it out', () => {
    const limit = { kind: 'spend_limit', percentUsed: 30, resetsAt: at(HOUR) }
    const readings: Readings = {
      now: NOW,
      offset: () => 0,
      main: { status: 'idle', cache: null },
      context: { figure: null, isBurst: false, rise: null },
      windows: [{ limit, label: 'spend_limit', isKnown: false, resetAt: null, warmsUntil: null, projection: null, pace: { value: 12, level: 'ok', range: '<20%', reset: NOW + HOUR }, out: null, isBurst: false, burst: null }],
    }

    expect(summary(readings)).toBe('')
  })

  test('[Success] When: there is no reading yet ; Should: give an empty summary', () => {
    const none = { ...band(10, []), reading: null }

    expect(summary(readingsOf(none))).toBe('')
  })

  test('[Success] When: a context burst spans several calls ; Should: count them', () => {
    const several = band(45, [], [30, 33, 36, 39, 42, 45], {}, { context: LIT })

    expect(summary(readingsOf(several))).toBe('Context is warm at 45%, up 15% in the last 5 tool calls.')
  })
})

describe('summary of the design examples', () => {
  const NONE: Readings['context'] = { figure: null, isBurst: false, rise: null }
  const IDLE = { status: 'idle', cache: null } as const
  const window = (over: Partial<Readings['windows'][number]>): Readings['windows'][number] => ({
    limit: { kind: 'five_hour', percentUsed: 0, resetsAt: at(HOUR) },
    label: '5h',
    isKnown: true,
    resetAt: null,
    warmsUntil: null,
    projection: null,
    pace: null,
    out: null,
    isBurst: false,
    burst: null,
    ...over,
  })
  const lasting = window({
    limit: { kind: 'seven_day', percentUsed: 30, resetsAt: new Date(Date.UTC(2026, 10, 28, 17)).toISOString() },
    label: '7d',
    projection: { atReset: 78, rate: 0, outIn: null },
    pace: { value: -22, level: 'ok', range: '<20%', reset: Date.UTC(2026, 10, 28, 17) },
  })
  const warming = (over: Partial<Readings['windows'][number]>) => window({ warmsUntil: NOW + 12 * MIN, ...over })

  test('[Success] When: a reading carries the numbers of a design example ; Should: print the example sentence word for word', () => {
    for (const row of [
      {
        name: '[Success] When: a 7d window lasts to its reset on Saturday ; Should: end with ending near 78%',
        readings: { now: NOW, offset: () => 0, main: IDLE, context: NONE, windows: [lasting] },
        expected: 'The 7d window is ok at -22% pace and lasts to its reset on Saturday at 17:00, ending near 78%.',
      },
      {
        name: '[Success] When: a window would end at 77.6% ; Should: round to ending near 78%',
        readings: { now: NOW, offset: () => 0, main: IDLE, context: NONE, windows: [{ ...lasting, projection: { atReset: 77.6, rate: 0, outIn: null } }] },
        expected: 'The 7d window is ok at -22% pace and lasts to its reset on Saturday at 17:00, ending near 78%.',
      },
      {
        name: '[Success] When: a 5h window reset at 16:10 with no reading since ; Should: say so',
        readings: {
          now: Date.UTC(2026, 10, 25, 17),
          offset: () => 0,
          main: IDLE,
          context: NONE,
          windows: [window({ resetAt: Date.UTC(2026, 10, 25, 16, 10), limit: { kind: 'five_hour', percentUsed: 30, resetsAt: new Date(Date.UTC(2026, 10, 25, 16, 10)).toISOString() } })],
        },
        expected: 'The 5h window reset at 16:10, with no reading since.',
      },
      {
        name: '[Success] When: a 5h window warms up with a projection ; Should: say 12 more minutes and ending near 58%',
        readings: { now: NOW, offset: () => 0, main: IDLE, context: NONE, windows: [warming({ projection: { atReset: 58, rate: 0, outIn: null } })] },
        expected: 'The 5h window is warming up for 12 more minutes, ending near 58%.',
      },
      {
        name: '[Success] When: a 5h window warms up without a projection ; Should: say 12 more minutes only',
        readings: { now: NOW, offset: () => 0, main: IDLE, context: NONE, windows: [warming({})] },
        expected: 'The 5h window is warming up for 12 more minutes.',
      },
      {
        name: '[Success] When: a 5h window has 1 minute of warm-up left ; Should: say 1 more minute',
        readings: { now: NOW, offset: () => 0, main: IDLE, context: NONE, windows: [warming({ warmsUntil: NOW + MIN })] },
        expected: 'The 5h window is warming up for 1 more minute.',
      },
      {
        name: '[Success] When: a 7d window warms up until 19:30 the same day ; Should: say until 19:30',
        readings: { now: NOW, offset: () => 0, main: IDLE, context: NONE, windows: [window({ label: '7d', warmsUntil: Date.UTC(2026, 10, 25, 19, 30) })] },
        expected: 'The 7d window is warming up until 19:30.',
      },
      {
        name: '[Success] When: a 7d window warms up until Tuesday with a projection ; Should: say until Tuesday at 02:30 and ending near 58%',
        readings: {
          now: Date.UTC(2026, 10, 23, 12),
          offset: () => 0,
          main: IDLE,
          context: NONE,
          windows: [window({ label: '7d', warmsUntil: Date.UTC(2026, 10, 24, 2, 30), projection: { atReset: 58, rate: 0, outIn: null } })],
        },
        expected: 'The 7d window is warming up until Tuesday at 02:30, ending near 58%.',
      },
      {
        name: '[Success] When: context, cache, a 5h window that runs out and a 7d window that lasts are all there ; Should: print the design paragraph character for character',
        readings: {
          now: NOW,
          offset: () => 0,
          main: { status: 'waiting', cache: { isWarm: true, expiresAt: NOW + 172 * MIN, ttl: '1h', recacheTokens: 150_000 } },
          context: { figure: { percent: 52, level: 'warm', range: '<65%', stage: 1 }, isBurst: false, rise: null },
          windows: [
            window({
              limit: { kind: 'five_hour', percentUsed: 40, resetsAt: new Date(Date.UTC(2026, 10, 25, 16, 10)).toISOString() },
              projection: { atReset: 120, rate: 0, outIn: 206 * MIN },
              pace: { value: 30, level: 'hot', range: '<100%', reset: Date.UTC(2026, 10, 25, 16, 10) },
              out: 206 * MIN,
            }),
            lasting,
          ],
        },
        expected:
          'Context is warm at 52%. The session cache stays warm until 14:52. After that, the next prompt writes 150k to the cache again. The 5h window is hot at +30% pace and runs out 44m before its reset, at 15:26. The 7d window is ok at -22% pace and lasts to its reset on Saturday at 17:00, ending near 78%.',
      },
    ] satisfies { name: string; readings: Readings; expected: string }[]) {
      expect(summary(row.readings), row.name).toBe(row.expected)
    }
  })
})

describe('clockAt', () => {
  test('[Success] When: a time is formatted ; Should: give the clock or the weekday and clock', () => {
    for (const row of [
      { name: '[Success] When: a time today ; Should: give HH:MM', ms: NOW + 95 * MIN, offset: 0, expected: '13:35' },
      { name: '[Success] When: a time on another day ; Should: give the weekday and HH:MM', ms: NOW + 26 * HOUR, offset: 0, expected: 'Thursday at 14:00' },
      { name: '[Success] When: an offset west of UTC ; Should: give the local time', ms: NOW, offset: 180, expected: '09:00' },
    ]) {
      expect(clockAt(row.ms, NOW, () => row.offset), row.name).toBe(row.expected)
    }
  })
})

describe('localOf', () => {
  test('[Success] When: a time is read on the local clock ; Should: give its HH:MM, its weekday and whether it falls today', () => {
    for (const row of [
      { name: '[Success] When: a time today ; Should: give HH:MM and today', ms: NOW + 95 * MIN, offset: 0, expected: { time: '13:35', weekday: 3, isToday: true } },
      { name: '[Success] When: a time on the next day ; Should: give its weekday and not today', ms: NOW + 26 * HOUR, offset: 0, expected: { time: '14:00', weekday: 4, isToday: false } },
      { name: '[Success] When: an offset west of UTC ; Should: give the local time', ms: NOW, offset: 180, expected: { time: '09:00', weekday: 3, isToday: true } },
      { name: '[Success] When: an offset west of UTC moves the time to the day before ; Should: give that weekday and not today', ms: NOW - 10 * HOUR, offset: 180, expected: { time: '23:00', weekday: 2, isToday: false } },
    ]) {
      expect(localOf(row.ms, NOW, () => row.offset), row.name).toEqual(row.expected)
    }
  })
})
