import { atom, read, update } from 'claude-code'
import type { AgentInfo, AgentStatus, ElementConstructor, EngineInterface, Register, SessionPromptCache, SessionUsage, TextProps } from 'claude-code'

import type { Active, Armed, Grant, Held, Hit, Implementers, Latches, MainSession, Pending, Reading, Samples, Sections, Told } from '../types'
import { contextOf, deadlineOf, EDITS, idleOf, isIdle, isWarm, newestFirst, newestIdle, notesOf, refresh } from './agents'
import { DARK, contextRise, contextRule, follow, isKept, isSamples, keepOf, latch, lookbackOf, record, span, usageRate, usageRule } from './burst'
import { AUTO_COMPACT, compact, fit, readingsOf, report } from './band'
import type { BandInput, Readings, Span, WindowReading } from './band'
import { ladders } from './config'
import type { Ladders, Tuning } from './config'
import { duration, isSameReset } from './forecast'
import { freshOf, panelRows } from './panel'
import { commitShared, pathsOf, readHistory, tenth } from './state'
import type { Derived, Paths, SessionEntry, Shared } from './state'
import { status } from './status'
import { clockAt } from './summary'
import {
  audible,
  contextHit,
  effective,
  isKind,
  KINDS,
  line,
  nowLine,
  paceHit,
  sameGate,
  sameLevels,
  signed,
  windowOf,
} from './levels'

const NOTHING: Active = { context: null, pace: null }
const EMPTY: Pending = { change: 0, levels: [], bursts: [] }
const UNTOLD: Told = { context: null, pace: null }

const levels = atom({ plugin: 'headroom', key: 'levels' } as const, NOTHING, { shape: 'levels-2' })
const pending = atom({ plugin: 'headroom', key: 'pending' } as const, EMPTY, { shape: 'pending-3' })
const told = atom({ plugin: 'headroom', key: 'told' } as const, UNTOLD, { shape: 'told-3' })
const armedFor = atom({ plugin: 'headroom', key: 'armedFor' } as const, null as Armed | null, { shape: 'armed-2' })
const grant = atom({ plugin: 'headroom', key: 'grant' } as const, 'pending' as Grant, { shape: 'grant-2' })
const reading = atom({ plugin: 'headroom', key: 'reading' } as const, null as Reading | null)
const history = atom({ plugin: 'headroom', key: 'history' } as const, null as Shared['history'] | null, { shape: 'history-1' })
const pane = atom({ plugin: 'headroom', key: 'pane' } as const, false)
const sections = atom({ plugin: 'headroom', key: 'sections' } as const, { summary: false, help: false } as Sections)
const samples = atom({ plugin: 'headroom', key: 'samples' } as const, {} as Samples)
const trail = atom({ plugin: 'headroom', key: 'trail' } as const, [] as number[])
const latches = atom({ plugin: 'headroom', key: 'latches' } as const, {} as Latches)
const calls = atom({ plugin: 'headroom', key: 'calls' } as const, 0)
const held = atom({ plugin: 'headroom', key: 'held' } as const, {} as Held)
const implementers = atom({ plugin: 'headroom', key: 'implementers' } as const, {} as Implementers)
const tick = atom({ plugin: 'headroom', key: 'tick' } as const, 0)
const main = atom({ plugin: 'headroom', key: 'main' } as const, { status: 'idle', cache: null } as MainSession)

const offset = (ms: number): number => new Date(ms).getTimezoneOffset()

/** The run-out text for the window a pace hit came from. */
const outOf = (hit: Hit, readings: Readings): string | undefined => {
  if (hit.ladder !== 'pace') {
    return undefined
  }

  const out = readings.windows.find(one => one.limit.kind === KINDS.find(kind => windowOf(kind).label === hit.window))?.out ?? null

  return out === null ? undefined : duration(out)
}

const activeOf = (readings: Readings, last: Held, config: Ladders): Active => ({
  context: contextHit(readings.context.figure?.percent, config.context, last, config.tuning),
  pace: paceHit(
    readings.windows.map(one => ({ limit: one.limit, pace: one.pace?.value ?? null })),
    config.pace,
    last,
    config.tuning,
  ),
})

const linesOf = (active: Active, readings: Readings): Pending['levels'] =>
  Object.values(audible(active))
    .filter((hit): hit is Hit => hit !== null)
    .map(hit => ({ hit, text: line(hit, outOf(hit, readings)) }))

const loud = (active: Active, readings: Readings): string =>
  linesOf(active, readings)
    .map(one => one.text)
    .join('\n')

const withoutContext = ({ change, levels, bursts }: Pending): Pending => ({
  change,
  levels: levels.filter(one => one.hit.ladder !== 'context'),
  bursts: bursts.filter(one => one.ladder !== 'context'),
})

let unsaved: Pending | null = null
let amending: Promise<void> = Promise.resolve()

const amend = ($: EngineInterface, change: (prev: Pending) => Pending): Promise<void> => {
  amending = amending.then(async () => {
    let next = unsaved

    try {
      await update($, pending, prev => {
        next = change(unsaved ?? prev)

        return next
      })
      unsaved = null
    } catch (error) {
      unsaved = next
      $.ui.log(`headroom: the lines that wait for Claude could not be written: ${String(error)}`, { to: 'debug' })
    }
  })

  return amending
}

const SAMPLES_KEY = 'samples'
const KEPT_KEY = 'burst'

let saved = ''

const remember = async ($: EngineInterface, found: Shared['history'] | null): Promise<void> => {
  if (found !== null && JSON.stringify(found) !== JSON.stringify(await read($, history))) {
    await update($, history, () => found)
  }
}

const bandOf = async ($: EngineInterface, config: Ladders, last: Reading | null): Promise<BandInput> => ({
  reading: last,
  history: (await read($, history)) ?? {},
  samples: await read($, samples),
  trail: await read($, trail),
  latches: await read($, latches),
  held: await read($, held),
  implementers: await read($, implementers),
  main: await read($, main),
  config,
  now: await $.clock.now(),
  offset,
})

const cacheFrom = (cache: SessionPromptCache | undefined): MainSession['cache'] =>
  cache === undefined ? null : { isWarm: cache.isWarm, expiresAt: cache.expiresAt ?? null, ttl: cache.ttl, recacheTokens: cache.recacheTokens ?? null }

const liveBandOf = async ($: EngineInterface, config: Ladders, usage: Pick<SessionUsage, 'context' | 'rateLimits' | 'promptCache'>): Promise<BandInput> => {
  const band = await bandOf($, config, readingOf(usage))

  return { ...band, main: { ...band.main, cache: cacheFrom(usage.promptCache) } }
}

const keepMain = async ($: EngineInterface, change: Partial<MainSession>): Promise<boolean> => {
  try {
    const was = await read($, main)

    if (JSON.stringify({ ...was, ...change }) === JSON.stringify(was)) {
      return false
    }

    await update($, main, prev => ({ ...prev, ...change }))

    return true
  } catch (error) {
    $.ui.log(`headroom: the main session could not be kept: ${String(error)}`, { to: 'debug' })

    return false
  }
}

const readingOf = (usage: Pick<SessionUsage, 'context' | 'rateLimits'>): Reading => ({
  context: usage.context.percent,
  rateLimits: [...usage.rateLimits],
})

const loadStored = async <T,>(
  $: EngineInterface,
  key: string,
  isValid: (value: unknown) => value is T,
  name: string,
  verb: 'is' | 'are',
): Promise<T | undefined> => {
  const value = await $.store.get(key).catch((error: unknown) => {
    $.ui.log(`headroom: its stored ${name} could not be read: ${String(error)}`, { to: 'debug' })

    return undefined
  })

  if (value === undefined) {
    return undefined
  }

  if (!isValid(value)) {
    $.ui.log(`headroom: its stored ${name} ${verb} unreadable: ${JSON.stringify(value)}`, { to: 'debug' })

    return undefined
  }

  return value
}

const usageLine = (kind: string, rate: number, tuning: Tuning): string =>
  `headroom: ${isKind(kind) ? windowOf(kind).label : kind} burst, ${Math.round(rate * 3_600_000)}% per hour over the last ${span(lookbackOf(kind, tuning) ?? 0)}`

const contextLine = (rise: number, count: number): string =>
  `headroom: context burst, up ${rise}% in the last ${count} tool call${count === 1 ? '' : 's'}`

let timer: { cancel: () => void } | null = null

const isSameAs = (armed: Armed | null, resetsAt: string | undefined, config: Ladders): boolean =>
  armed !== null && resetsAt !== undefined && isSameReset(Date.parse(armed.resetsAt), Date.parse(resetsAt), config.tuning)

const wake = async ($: EngineInterface, config: Ladders) => {
  timer = null
  const armed = await read($, armedFor)

  await update($, armedFor, () => null)
  const usage = await $.session.usage()
  const hot = usage.rateLimits.find(limit => limit.kind === 'five_hour')

  if (hot?.resetsAt !== undefined && isSameAs(armed, hot.resetsAt, config) && Date.parse(hot.resetsAt) > (await $.clock.now())) {
    await arm($, config, hot.resetsAt, hot.percentUsed)

    return
  }

  const band = await liveBandOf($, config, usage)
  const fresh = report(band)
  const mine = resets

  const submitted = await $.prompt.submit({ text: `headroom: the 5h window reset. Fresh reading:\n${fresh}`, wait: false })

  if (submitted.drop !== undefined) {
    $.ui.log(`headroom: wake dropped: ${submitted.drop}`, { to: 'debug' })

    return
  }

  const readings = readingsOf(band)
  const active = activeOf(readings, band.held, config)

  await enqueue(() =>
    hear($, mine, was => ({
      ...(was.pace === '5h' ? { pace: null } : {}),
      ...saidOf(audible(active), backOf(was, active, readings)),
    })),
  )
}

const arm = async ($: EngineInterface, config: Ladders, resetsAt: string, used: number) => {
  const wait = Date.parse(resetsAt) + config.tuning.wakeDelay - (await $.clock.now())

  timer?.cancel()
  await update($, armedFor, () => ({ resetsAt, used }))
  timer = $.clock.after(Math.max(0, wait), () => {
    wake($, config).catch((error: unknown) => {
      $.ui.log(`headroom: wake failed: ${String(error)}`, { to: 'debug' })
    })
  })
}

type Live = { active: Active; grant: Grant; epoch: number }

type View = { active: Active; lit: Latches; readings: Readings | null }

let live: Live | null = null
let loading: Promise<Live> | null = null

const load = async ($: EngineInterface): Promise<Live> => {
  live = { active: await read($, levels), grant: await read($, grant), epoch: 0 }

  return live
}

const current = ($: EngineInterface) => {
  loading ??= load($).catch((error: unknown) => {
    loading = null
    $.ui.log(`headroom: its stored levels could not load: ${String(error)}`, { to: 'debug' })

    throw error
  })

  return loading
}

const actionOf = (state: Live) =>
  state.grant === 'blocked' ? 'block' : effective(state.active)

const isGating = ($: EngineInterface, state: Live | null): boolean => {
  try {
    return state !== null && actionOf(state) === 'block'
  } catch (error) {
    $.ui.log(`headroom: its stored levels are unreadable: ${String(error)}`, { to: 'debug' })

    return false
  }
}

const answerOf = (answer: string): Grant | null =>
  answer === 'Continue' ? 'granted' : answer === 'Block' ? 'blocked' : null

const measureNow = async (
  $: EngineInterface,
  config: Ladders,
  e: Pick<SessionUsage, 'context' | 'rateLimits'>,
  isToolCall: boolean,
  mine: number,
): Promise<View> => {
  const now = await $.clock.now()
  const previous = await read($, held)
  const last = await read($, reading)
  const keptSamples = await read($, samples)
  const recorded: Samples = Object.fromEntries(
    e.rateLimits.flatMap(limit => {
      const next = record(keptSamples[limit.kind], limit, now, config.tuning)

      return next === undefined ? [] : [[limit.kind, next]]
    }),
  )

  await update($, samples, () => ({ ...keptSamples, ...recorded }))

  const bursts: Pending['bursts'] = []
  const lit: Latches = { ...(await read($, latches)) }

  e.rateLimits.forEach(limit => {
    const rule = usageRule(limit.kind, config.tuning)

    if (rule === undefined) {
      return
    }

    const rate = usageRate(recorded[limit.kind], limit, now, config.tuning)
    const { next, tell } = latch(lit[limit.kind] ?? DARK, rate, now, rule)

    lit[limit.kind] = next

    if (tell && rate !== null) {
      bursts.push({ ladder: 'pace', text: usageLine(limit.kind, rate, config.tuning) })
    }
  })

  if (isToolCall) {
    const count = await update($, calls, prev => prev + 1)
    const kept = await update($, trail, prev => follow(prev, e.context.percent, config.tuning))
    const rise = contextRise(kept)
    const { next, tell } = latch(lit.context ?? DARK, rise, count, contextRule(config.tuning))

    lit.context = next

    if (tell && rise !== null) {
      bursts.push({ ladder: 'context', text: contextLine(rise, kept.length - 1) })
    }
  }

  await update($, latches, () => lit)

  const readings = readingsOf({ ...(await bandOf($, config, readingOf(e))), now })
  const active = activeOf(readings, previous, config)
  const standing: Held = Object.fromEntries([
    ...(active.context === null ? [] : [['context', active.context.level.name]]),
    ...readings.windows.flatMap(one => (one.pace === null || one.pace.level === 'ok' ? [] : [[one.limit.kind, one.pace.level]])),
  ])

  await update($, held, () => standing)
  const state = await current($)
  const before = state.active

  state.active = active
  const hot = e.rateLimits.find(limit => limit.kind === 'five_hour')
  const hotReset = hot?.resetsAt === undefined ? NaN : Date.parse(hot.resetsAt)

  if (
    config.wakeAt > 0 &&
    hot?.resetsAt !== undefined &&
    hotReset > now &&
    hot.percentUsed >= config.wakeAt &&
    !isSameAs(await read($, armedFor), hot.resetsAt, config)
  ) {
    await arm($, config, hot.resetsAt, hot.percentUsed)
  }

  await update($, reading, () => readingOf(e))

  const moved = e.rateLimits.some(limit => {
    const was = last?.rateLimits.find(one => one.kind === limit.kind)

    return was?.percentUsed !== limit.percentUsed || was.resetsAt !== limit.resetsAt
  })

  if (moved) {
    await $.store.set(SAMPLES_KEY, await read($, samples)).catch((error: unknown) => {
      $.ui.log(`headroom: the burst samples could not be stored: ${String(error)}`, { to: 'debug' })
    })
  }

  await update($, levels, () => active)

  if (!sameGate(before, active)) {
    state.epoch += 1
    state.grant = 'pending'
    await update($, grant, () => 'pending')
  }

  await amend($, prev => {
    const queued = { ...prev, bursts: [...prev.bursts, ...bursts] }
    const next = sameLevels(before, active) ? queued : { ...queued, change: prev.change + 1, levels: linesOf(active, readings) }

    return mine === resets ? next : withoutContext(next)
  })

  const keep = keepOf(await read($, latches), await read($, held))
  const shot = JSON.stringify(keep)

  if (shot !== saved) {
    await $.store
      .set(KEPT_KEY, keep)
      .then(() => {
        saved = shot
      })
      .catch((error: unknown) => {
        $.ui.log(`headroom: the burst state could not be stored: ${String(error)}`, { to: 'debug' })
      })
  }

  return { active, lit, readings }
}

let queue: Promise<unknown> = Promise.resolve()

const enqueue = <T,>(job: () => Promise<T>): Promise<T> => {
  const run = queue.then(job)

  queue = run.catch(() => undefined)

  return run
}

type Facts = { paths: Paths; pid: number; writer: string }

class Missing extends Error {}

const NOTE = 'headroom: the shared file'
const BREAKDOWN_NOTE = 'headroom: the context breakdown could not be read'
const MINUTE = 60_000
const DAY = 86_400_000

let facts: Facts | 'off' | null = null
let started: { procStart: string | null } | null = null
let lastShot = ''
let lastWindows = ''
let beating: { cancel: () => void } | null = null
const written = new Map<string, Facts>()

const fieldOf = (value: unknown, key: string): unknown => (value as Record<string, unknown> | null | undefined)?.[key]

const recordOf = async ($: EngineInterface, paths: Paths, pid: number): Promise<unknown> =>
  JSON.parse(await $.fs.read(`${paths.root}/sessions/${pid}.json`))

const resolveFacts = async ($: EngineInterface): Promise<Facts> => {
  const paths = pathsOf({
    configDir: await $.env.get('CLAUDE_CONFIG_DIR'),
    home: await $.env.get('HOME'),
    userProfile: await $.env.get('USERPROFILE'),
  })

  if (paths === null) {
    throw new Missing('no folder variable is set')
  }

  const pid = Number((await $.process.hookEnv()).CLAUDE_PID)

  if (!Number.isInteger(pid)) {
    throw new Missing('CLAUDE_PID is not a whole number')
  }

  const writer = fieldOf(JSON.parse(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`)), 'version')

  if (typeof writer !== 'string') {
    throw new Missing('plugin.json has no version')
  }

  return { paths, pid, writer }
}

const factsOf = async ($: EngineInterface): Promise<Facts | null> => {
  if (facts === 'off') {
    return null
  }

  try {
    facts ??= await resolveFacts($)

    return facts
  } catch (error) {
    $.ui.log(`${NOTE} could not be set up: ${String(error)}`, { to: 'debug' })

    if (error instanceof Missing) {
      facts = 'off'
      beating?.cancel()
      beating = null
    }

    return null
  }
}

const procStartOf = async ($: EngineInterface, known: Facts): Promise<string | null> => {
  try {
    if (started === null) {
      const isThere = await $.fs.exists(`${known.paths.root}/sessions/${known.pid}.json`)
      const procStart = isThere ? fieldOf(await recordOf($, known.paths, known.pid), 'procStart') : null

      started = { procStart: procStart === undefined || procStart === null ? null : String(procStart) }
    }

    return started.procStart
  } catch (error) {
    $.ui.log(`${NOTE} could not read its Claude Code record: ${String(error)}`, { to: 'debug' })

    return null
  }
}

const staleOf = async ($: EngineInterface, known: Facts, now: number) => {
  const days = await $.settings.read({ key: 'cleanupPeriodDays' })

  return async (entry: SessionEntry, id: string): Promise<boolean> => {
    if (!(await $.fs.exists(`${known.paths.root}/sessions/${entry.pid}.json`))) {
      return true
    }

    return (
      fieldOf(await recordOf($, known.paths, entry.pid), 'sessionId') !== id ||
      (typeof days === 'number' && now - Date.parse(entry.aliveAt) > days * DAY)
    )
  }
}

const HOUR = 3_600_000

const windowsShotOf = (windows: readonly WindowReading[]): string =>
  JSON.stringify(
    windows.filter(one => isKind(one.limit.kind)).map(({ limit, pace }) => [limit.kind, Math.floor(limit.percentUsed), limit.resetsAt, pace?.level ?? null]),
  )

const derivedOf = (one: WindowReading, now: number, litAt: number | null): Derived => ({
  atReset: one.projection === null ? null : tenth(one.projection.atReset),
  rate: one.projection === null ? null : tenth(one.projection.rate * HOUR),
  pace: one.pace?.value ?? null,
  level: one.pace?.level ?? null,
  outAt: one.out === null ? null : new Date(now + one.out).toISOString(),
  burst: one.burst === null || litAt === null ? null : { rate: tenth(one.burst.rate * HOUR), since: new Date(litAt).toISOString() },
})

const cacheOf = ({ status, cache }: MainSession, now: number): SessionEntry['cache'] => {
  if (cache === null) {
    return { state: null, expiresAt: null, lifetime: null, rewrites: null }
  }

  if (status === 'busy') {
    return { state: 'active', expiresAt: null, lifetime: cache.ttl, rewrites: cache.recacheTokens }
  }

  return {
    state: cache.isWarm && isWarm(cache.expiresAt, now) ? 'warm' : 'cold',
    expiresAt: cache.expiresAt === null ? null : new Date(cache.expiresAt).toISOString(),
    lifetime: cache.ttl,
    rewrites: cache.recacheTokens,
  }
}

const shotOf = (active: Active, lit: Latches, session: MainSession, now: number): string => {
  const { state, expiresAt, lifetime } = cacheOf(session, now)

  return JSON.stringify({
    state: session.status,
    cache: { state, expiresAt, lifetime },
    level: active.context?.level.name ?? 'ok',
    bursts: [lit.context?.isOn ?? false, ...KINDS.map(kind => lit[kind]?.isOn ?? false)],
  })
}

const shareNow = async (
  $: EngineInterface,
  config: Ladders,
  known: Facts | null,
  context: SessionUsage['context'],
  view: View,
  isBeat: boolean,
): Promise<void> => {
  if (known === null) {
    return
  }

  const id = await $.session.id()
  const now = await $.clock.now()
  const mainNow = await read($, main)
  const shot = shotOf(view.active, view.lit, mainNow, now)
  const { readings } = view
  const windowsShot = readings === null ? lastWindows : windowsShotOf(readings.windows)

  if (!isBeat && shot === lastShot && windowsShot === lastWindows) {
    return
  }

  written.set(id, known)
  const usage = await usageWithBreakdown($)
  const stamp = new Date(now).toISOString()
  const session: SessionEntry = {
    pid: known.pid,
    procStart: await procStartOf($, known),
    cwd: await $.session.cwd(),
    startedAt: new Date(usage.startedAt).toISOString(),
    aliveAt: stamp,
    updatedAt: stamp,
    state: mainNow.status,
    context: {
      percent: context.percent ?? null,
      tokens: context.tokens ?? null,
      window: context.window,
      level: view.active.context?.level.name ?? 'ok',
      fresh: freshOf(usage.context.breakdown),
      burst: view.lit.context?.isOn ?? false,
    },
    cache: cacheOf(mainNow, now),
  }
  const windows =
    readings === null
      ? {}
      : Object.fromEntries(
          readings.windows.flatMap(one =>
            one.limit.resetsAt === undefined
              ? []
              : [[one.limit.kind, { used: one.limit.percentUsed, resetsAt: one.limit.resetsAt, derived: derivedOf(one, readings.now, view.lit[one.limit.kind]?.litAt ?? null) }]],
          ),
        )

  const wrote = await commitShared(
    $,
    known.paths,
    { id, session, windows, now, isBeat },
    isBeat ? await staleOf($, known, now) : () => Promise.resolve(false),
    known.writer,
    config.tuning,
  )

  if (wrote !== null) {
    lastShot = shot
    lastWindows = windowsShot
  }

  await remember($, wrote)

  heartbeat($, config)
}

const heartbeat = ($: EngineInterface, config: Ladders): void => {
  if (facts === 'off') {
    return
  }

  beating ??= $.clock.every(MINUTE, () => {
    enqueue(async () => {
      const latest = await $.session.usage()

      await shareNow($, config, await factsOf($), latest.context, { active: await read($, levels), lit: await read($, latches), readings: null }, true)
    }).catch((error: unknown) => {
      $.ui.log(`${NOTE} heartbeat failed: ${String(error)}`, { to: 'debug' })
    })
  })
}

const shareAfterState = async ($: EngineInterface, config: Ladders): Promise<void> => {
  const usage = await $.session.usage()

  await shareNow($, config, await factsOf($), usage.context, { active: await read($, levels), lit: await read($, latches), readings: null }, false)
}

const leave = async ($: EngineInterface, config: Ladders, known: Facts, id: string): Promise<void> => {
  lastShot = ''
  await remember(
    $,
    await commitShared(
      $,
      known.paths,
      { id, session: null, windows: {}, now: await $.clock.now(), isBeat: false },
      () => Promise.resolve(false),
      known.writer,
      config.tuning,
    ),
  )
}

const measure = (
  $: EngineInterface,
  config: Ladders,
  e: Pick<SessionUsage, 'context' | 'rateLimits' | 'promptCache'>,
  isToolCall = false,
  mine = resets,
) =>
  enqueue(async () => {
    if (await keepMain($, { cache: cacheFrom(e.promptCache) })) {
      await rearm($, config)
    }
    const known = await factsOf($)

    if (known !== null && (await read($, history)) === null) {
      await remember(
        $,
        await readHistory($, known.paths).catch((error: unknown) => {
          $.ui.log(`${NOTE} could not be read for its history: ${String(error)}`, { to: 'debug' })

          return null
        }),
      )
    }

    const view = await measureNow($, config, e, isToolCall, mine)

    await shareNow($, config, known, e.context, view, false).catch((error: unknown) => {
      $.ui.log(`${NOTE} could not be updated: ${String(error)}`, { to: 'debug' })
    })
  })

const begin = async ($: EngineInterface, id: string) => {
  if ((await read($, implementers))[id] !== undefined) {
    return
  }

  const info = (await $.agent.list()).find(one => one.id === id)

  if (info === undefined) {
    return
  }

  const seed = refresh({ id, label: '', began: contextOf(info), context: 0, lastAt: null, ttlMs: 0, reportedAt: 0, calledAt: 0 }, info, 0)

  await update($, implementers, all => ({ [id]: seed, ...all }))
}

const DONE: readonly AgentStatus[] = ['idle', 'completed', 'failed', 'killed']

const restingOf = (all: Implementers, listed: readonly AgentInfo[], reporter?: string): Implementers =>
  Object.fromEntries(
    Object.entries(idleOf(all)).filter(([key]) => {
      const listedAs = listed.find(other => other.id === key)?.status

      return key === reporter || listedAs === undefined || DONE.includes(listedAs)
    }),
  )

const notesFor = async ($: EngineInterface, id: string): Promise<string> => {
  const listed = await $.agent.list()
  const now = await $.clock.now()
  const info = listed.find(one => one.id === id)
  const all = await update($, implementers, prev => {
    const mine = prev[id]

    if (mine === undefined) {
      return prev
    }

    return { ...prev, [id]: info === undefined ? { ...mine, reportedAt: now } : refresh(mine, info, now) }
  })

  return notesOf(restingOf(all, listed, id), now, ms => clockAt(ms, now, offset))
}

let ticking: { cancel: () => void } | null = null
let tracks = 0

const waitOf = async ($: EngineInterface, config: Ladders): Promise<number | null> => {
  const newest = config.agentsNote ? newestIdle(await read($, implementers)) : undefined
  const { status, cache } = await read($, main)
  const now = await $.clock.now()
  const waits = [newest === undefined ? null : deadlineOf(newest), status === 'busy' || cache?.isWarm !== true ? null : cache.expiresAt]
    .filter((deadline): deadline is number => deadline !== null && isWarm(deadline, now))
    .map(deadline => deadline - now)
    .map(left => (left < MINUTE ? left : (left % MINUTE) + 1))

  return waits.length === 0 ? null : Math.min(...waits)
}

const redraw = async ($: EngineInterface, config: Ladders, mine: number): Promise<void> => {
  const usage = await $.session.usage().catch((error: unknown) => {
    $.ui.log(`headroom: the prompt cache could not be read: ${String(error)}`, { to: 'debug' })

    return undefined
  })

  if (usage !== undefined) {
    await keepMain($, { cache: cacheFrom(usage.promptCache) })
  }
  await update($, tick, n => n + 1)

  if (mine === tracks) {
    await track($, config)
  }

  await enqueue(() => shareAfterState($, config)).catch((error: unknown) => {
    $.ui.log(`${NOTE} could not be updated: ${String(error)}`, { to: 'debug' })
  })
}

const rearm = ($: EngineInterface, config: Ladders): Promise<void> =>
  track($, config).catch((error: unknown) => {
    $.ui.log(`headroom: the band redraw could not be armed: ${String(error)}`, { to: 'debug' })
  })

const track = async ($: EngineInterface, config: Ladders): Promise<void> => {
  tracks += 1
  const mine = tracks
  const wait = await waitOf($, config).catch((error: unknown) => {
    if (mine === tracks) {
      ticking?.cancel()
      ticking = null
    }

    throw error
  })

  if (mine !== tracks) {
    return
  }

  ticking?.cancel()
  ticking =
    wait === null
      ? null
      : $.clock.after(wait, () => {
          redraw($, config, mine).catch((error: unknown) => {
            $.ui.log(`headroom: the band could not be redrawn: ${String(error)}`, { to: 'debug' })
          })
        })
}

const stamp = async ($: EngineInterface, config: Ladders, id: string) => {
  const one = (await read($, implementers))[id]

  if (one === undefined || !isIdle(one)) {
    return
  }

  const now = await $.clock.now()

  await update($, implementers, prev => {
    const mine = prev[id]

    return mine === undefined ? prev : { ...prev, [id]: { ...mine, calledAt: now } }
  })
  await track($, config)
}

const REF = / \[[^\]]*\]$/

const resumed = async ($: EngineInterface, config: Ladders, to: unknown) => {
  if (typeof to !== 'string') {
    return
  }

  const all = await read($, implementers)
  const key = to.replace(REF, '')
  const ids = all[key] !== undefined ? [key] : (await $.agent.list()).filter(one => one.name === key).map(one => one.id)

  for (const id of ids) {
    await stamp($, config, id)
  }
}

const take = async ($: EngineInterface): Promise<Pending> => {
  let taken = EMPTY

  await amend($, prev => {
    taken = prev

    return { ...EMPTY, change: prev.change }
  })

  return taken
}

const giveBack = ($: EngineInterface, mine: number, taken: Pending) =>
  amend($, prev => {
    const { change, levels, bursts } = mine === resets ? taken : withoutContext(taken)

    return { ...prev, levels: change === prev.change ? [...levels, ...prev.levels] : prev.levels, bursts: [...bursts, ...prev.bursts] }
  })

const STEP = 5

const backOf = (was: Told, active: Active, readings: Readings): { context: string | null; pace: string | null } => {
  const { figure } = readings.context
  const one = readings.windows.find(window => window.label === was.pace)
  const isYoung = one !== undefined && (one.resetAt !== null || one.warmsUntil !== null)

  return {
    context: was.context === null || active.context !== null || figure === null ? null : `headroom: context back to ok, ${figure.percent}%`,
    pace:
      active.pace !== null || one === undefined
        ? null
        : one.pace !== null
          ? `headroom: ${one.label} pace back to ok, ${signed(one.pace.value)}`
          : isYoung
            ? `headroom: ${one.label} window reset, no pace yet`
            : null,
  }
}

const saidOf = (given: Active, back: ReturnType<typeof backOf>): Partial<Told> => ({
  ...(back.context !== null ? { context: null } : given.context !== null ? { context: given.context.value } : {}),
  ...(back.pace !== null ? { pace: null } : given.pace?.ladder === 'pace' ? { pace: given.pace.window } : {}),
})

let resets = 0

const hear = ($: EngineInterface, mine: number, saying: (was: Told) => Partial<Told>) =>
  update($, told, was => (mine === resets ? { ...was, ...saying(was) } : was))

const NO_RETURNS = { context: null, pace: null } as const

type Moment = 'prompt' | 'tool'

const between = async ($: EngineInterface, config: Ladders, moment: Moment, changed: Active): Promise<{ lines: string[]; said: Partial<Told> }> => {
  const readings = readingsOf(await liveBandOf($, config, await $.session.usage()))
  const active = activeOf(readings, await read($, held), config)
  const was = { ...(await read($, told)), ...saidOf(changed, NO_RETURNS) }
  const heard = audible(active)
  const isDue = heard.context !== null && (was.context === null || heard.context.value >= was.context + STEP)
  const isChange = changed.context !== null || changed.pace !== null
  const now: Active =
    moment === 'prompt'
      ? { context: changed.context === null ? heard.context : null, pace: changed.pace === null ? heard.pace : null }
      : { context: !isChange && isDue ? heard.context : null, pace: null }
  const back = backOf(was, active, readings)

  return {
    lines: [back.context, back.pace, nowLine(now, config.context, now.pace === null ? undefined : outOf(now.pace, readings))].filter(
      (text): text is string => text !== null && text !== '',
    ),
    said: saidOf({ context: changed.context ?? now.context, pace: changed.pace ?? now.pace }, back),
  }
}

type Given = { text: string; settle: (hasEntered: boolean) => Promise<void> }

const tell = ($: EngineInterface, config: Ladders, moment: Moment): Promise<Given | null> => {
  const mine = resets

  return enqueue(async () => {
    const taken = await take($)
    const hitOn = (ladder: Hit['ladder']): Hit | null => taken.levels.find(one => one.hit.ladder === ladder)?.hit ?? null
    const changed: Active = { context: hitOn('context'), pace: hitOn('pace') }
    const { lines, said } = await between($, config, moment, changed).catch((error: unknown) => {
      $.ui.log(`headroom: the reading for Claude could not be made: ${String(error)}`, { to: 'debug' })

      return { lines: [], said: saidOf(changed, NO_RETURNS) }
    })

    if (mine !== resets) {
      await giveBack($, mine, taken)

      return null
    }

    const all = [...taken.levels.map(one => one.text), ...lines, ...taken.bursts.map(one => one.text)]

    if (all.length === 0) {
      return null
    }

    const returned = { ...(said.context === null ? { context: null } : {}), ...(said.pace === null ? { pace: null } : {}) }
    let before = UNTOLD

    const isKept = await hear($, mine, was => {
      before = was

      return moment === 'prompt' ? returned : said
    }).then(
      () => true,
      async (error: unknown) => {
        $.ui.log(`headroom: the record of what Claude was told could not be written: ${String(error)}`, { to: 'debug' })
        await giveBack($, mine, taken)

        return false
      },
    )

    if (!isKept) {
      return null
    }

    return {
      text: all.join('\n'),
      settle: async hasEntered => {
        if (hasEntered) {
          await hear($, mine, () => said)

          return
        }

        await giveBack($, mine, taken)
        await hear($, mine, now => ({
          ...(said.context === null && now.context === null ? { context: before.context } : {}),
          ...(said.pace === null && now.pace === null ? { pace: before.pace } : {}),
        }))
      },
    }
  })
}

const STATUS_TOOL = 'mcp__headroom__headroom_status'

const usageWithBreakdown = ($: EngineInterface): Promise<SessionUsage> =>
  $.session.usage({ breakdown: 'summary' }).catch((error: unknown) => {
    $.ui.log(`${BREAKDOWN_NOTE}: ${String(error)}`, { to: 'debug' })

    return $.session.usage()
  })

const isAutoCompactOn = (usage: SessionUsage | undefined): boolean => usage?.context.breakdown?.isAutoCompactEnabled === true

const reportNow = async ($: EngineInterface, config: Ladders): Promise<string> => {
  const usage = await usageWithBreakdown($)
  const text = report(await liveBandOf($, config, usage))

  return isAutoCompactOn(usage) ? `${text}\n\n${AUTO_COMPACT}` : text
}

const statusNow = async ($: EngineInterface, config: Ladders): Promise<string> => {
  const usage = await usageWithBreakdown($)
  const band = await liveBandOf($, config, usage)
  const idle = config.agentsNote ? newestFirst(restingOf(band.implementers, await $.agent.list())) : []

  return status(band, freshOf(usage.context.breakdown), idle, isAutoCompactOn(usage))
}

const PANE = { id: 'headroom', title: 'headroom', focus: true, closeOnEscape: true } as const

const SECTIONS = ['summary', 'help'] as const

const openPane = ($: EngineInterface): Promise<boolean> =>
  $.ui.open(PANE).then(
    async opened => {
      await update($, pane, () => true)

      return opened.isPlaced
    },
    (error: unknown) => {
      $.ui.log(`headroom: the panel could not open: ${String(error)}`, { to: 'debug' })

      return false
    },
  )

const closePane = ($: EngineInterface): Promise<void> =>
  $.ui.close({ id: PANE.id }).then(
    () => syncPane($),
    (error: unknown) => {
      $.ui.log(`headroom: the panel could not close: ${String(error)}`, { to: 'debug' })
    },
  )

const loadSections = async ($: EngineInterface): Promise<void> => {
  for (const name of SECTIONS) {
    await $.store.get(name).then(
      value => update($, sections, prev => ({ ...prev, [name]: value === true })),
      (error: unknown) => {
        $.ui.log(`headroom: the ${name} section could not be read: ${String(error)}`, { to: 'debug' })
      },
    )
  }
}

const isPaneListed = ($: EngineInterface): Promise<boolean | undefined> =>
  $.ui.panes().then(
    panes => panes.some(one => one.id === PANE.id),
    (error: unknown) => {
      $.ui.log(`headroom: the open panes could not be read: ${String(error)}`, { to: 'debug' })

      return undefined
    },
  )

const loadPane = async ($: EngineInterface): Promise<void> => {
  const isOpen = (await isPaneListed($)) ?? false

  await update($, pane, () => isOpen)
}

const syncPane = async ($: EngineInterface): Promise<void> => {
  const isOpen = await isPaneListed($)

  if (isOpen !== undefined) {
    await update($, pane, () => isOpen)
  }
}

const flip = async ($: EngineInterface, name: (typeof SECTIONS)[number]): Promise<void> => {
  const next = await update($, sections, prev => ({ ...prev, [name]: !prev[name] }))

  await $.store.set(name, next[name]).catch((error: unknown) => {
    $.ui.log(`headroom: the ${name} section could not be stored: ${String(error)}`, { to: 'debug' })
  })
}

const row = (Text: ElementConstructor<TextProps>, spans: readonly Span[], key: string) => (
  <Text key={key} wrap="truncate-end">
    {spans.length === 0
      ? ' '
      : spans.map((span, j) => (
          <Text key={`${key}-${j}`} color={span.color} bold={span.isBold} wrap="truncate-end">
            {span.text}
          </Text>
        ))}
  </Text>
)

export const register: Register = (on, options) => {
  const config = ladders(options)
  let asking: { epoch: number; answer: Promise<Grant | null> } | null = null

  on('session.start', async ($, e, next) => {
    const kept = (await loadStored($, SAMPLES_KEY, isSamples, 'burst samples', 'are')) ?? {}

    await update($, samples, () => kept)

    const state = await loadStored($, KEPT_KEY, isKept, 'burst state', 'is')

    if (state !== undefined) {
      const restored = keepOf(state.latches, state.held)

      saved = JSON.stringify(restored)
      await update($, latches, () => restored.latches)
      await update($, held, () => restored.held)
    }

    await loadSections($)
    await loadPane($)

    const armed = await read($, armedFor)

    if (armed !== null) {
      const now = await $.clock.now()
      const limits = await $.session.usage().then(
        usage => usage.rateLimits,
        (error: unknown) => {
          $.ui.log(`headroom: the usage read at session start failed: ${String(error)}`, { to: 'debug' })

          return []
        },
      )
      const hot = limits.find(limit => limit.kind === 'five_hour' && isSameAs(armed, limit.resetsAt, config))
      const latest = Math.max(Date.parse(armed.resetsAt), Date.parse(hot?.resetsAt ?? armed.resetsAt))
      const isStillDue = config.wakeAt > 0 && armed.used >= config.wakeAt && latest + config.tuning.wakeDelay > now

      if (isStillDue) {
        await arm($, config, armed.resetsAt, armed.used)
      } else {
        await update($, armedFor, () => null)
      }
    }

    await $.command.register({
      name: 'headroom',
      description: 'Show context, rate-limit windows, pace and run-out time',
    })

    await $.tool
      .register({
        name: 'headroom_status',
        description:
          "Returns headroom's current reading of the main session: context level, pace and run-out of the 5h and 7d rate-limit windows, session cache, where a fresh session starts, and whether to resume each idle subagent that edited files. Read-only, no input. Call it before dispatching subagents, at each stop point while the context level is above ok, and before choosing between resuming a subagent and starting a fresh one.",
        isDeferred: false,
      })
      .catch((error: unknown) => {
        $.ui.log(`headroom: the status tool could not be registered: ${String(error)}`, { to: 'debug' })
      })

    await rearm($, config)
    heartbeat($, config)

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    tracks += 1
    ticking?.cancel()
    ticking = null

    if (e.reason === 'clear') {
      timer?.cancel()
      timer = null
      await update($, armedFor, () => null)
    }

    if (e.reason === 'clear' || e.reason === 'resume') {
      resets += 1
      await amend($, withoutContext)
      await update($, told, () => UNTOLD)
    } else {
      beating?.cancel()
      beating = null
    }

    const known = written.get(e.sessionId)

    if (known !== undefined) {
      written.delete(e.sessionId)
      await enqueue(() => leave($, config, known, e.sessionId))
    }

    return next(e)
  })

  on('session.state', async ($, e, next) => {
    if (await keepMain($, { status: e.status })) {
      await rearm($, config)
    }
    await enqueue(() => shareAfterState($, config)).catch((error: unknown) => {
      $.ui.log(`${NOTE} could not be updated: ${String(error)}`, { to: 'debug' })
    })

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    await measure($, config, e)

    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    if (e.tool === 'AskUserQuestion' || e.tool === STATUS_TOOL || e.agentId !== undefined) {
      return next(e)
    }

    const state = await current($)
    const last = await read($, reading)
    const readings = readingsOf(await bandOf($, config, last))

    for (;;) {
      const action = actionOf(state)
      const reason = loud(state.active, readings)

      if (action === 'block') {
        return { deny: reason }
      }

      if (action !== 'ask' || (await $.session.surfaces()).length === 0) {
        return next(e)
      }

      const asked = state.epoch

      if (state.grant === 'granted') {
        return next(e)
      }

      if (asking?.epoch !== asked) {
        asking = {
          epoch: asked,
          answer: $.ui
            .ask(`${reason}\nBlock tools until this level changes?`, ['Continue', 'Block'])
            .then(answerOf)
            .catch((error: unknown) => {
              $.ui.log(`headroom: the ask got no answer: ${String(error)}`, { to: 'debug' })

              return null
            }),
        }
      }

      const chosen = await asking.answer

      if (state.epoch !== asked) {
        continue
      }

      asking = null

      if (chosen === null) {
        return next(e)
      }

      state.grant = chosen
      await update($, grant, () => chosen)
    }
  }).catch(($, e, next) => {
    if (next.called) {
      return next(e)
    }

    if (isGating($, live)) {
      return {
        deny: 'headroom: its guard failed while block was on, so tools stay blocked. Try again, or run /plugin disable headroom.',
      }
    }

    $.ui.log('headroom: its guard failed with no ask or block level active, so the call runs', {
      to: 'debug',
    })

    return next(e)
  })

  on('tool.call', { agentId: /./ }, async ($, e, next) => {
    const id = e.agentId

    if (id !== undefined) {
      if (EDITS.includes(e.tool)) {
        await begin($, id).catch((error: unknown) => {
          $.ui.log(`headroom: the implementer could not be recorded: ${String(error)}`, { to: 'debug' })
        })
      }

      await stamp($, config, id).catch((error: unknown) => {
        $.ui.log(`headroom: the tool call could not be stamped: ${String(error)}`, { to: 'debug' })
      })
    }

    return next(e)
  })

  on('tool.call', { tool: STATUS_TOOL }, $ =>
    enqueue(() => statusNow($, config)).then(
      result => ({ result }),
      (error: unknown) => {
        $.ui.log(`headroom: the status tool could not read the session: ${String(error)}`, { to: 'debug' })

        return { deny: `headroom: the session could not be read: ${String(error)}` }
      },
    ),
  )

  on('tool.call', { tool: 'SendMessage' }, async ($, e, next) => {
    const result = await next(e)

    if (e.agentId === undefined && e.tool === 'SendMessage' && result.deny === undefined && result.isError !== true) {
      await resumed($, config, e.to).catch((error: unknown) => {
        $.ui.log(`headroom: the resumed agent could not be stamped: ${String(error)}`, { to: 'debug' })
      })
    }

    return result
  })

  on('agent.report', async ($, e, next) => {
    const result = await next(e)
    const notes = await notesFor($, e.agentId).catch((error: unknown) => {
      $.ui.log(`headroom: the resume note could not be made: ${String(error)}`, { to: 'debug' })

      return ''
    })

    await rearm($, config)

    if (result.consumed !== undefined || e.parentAgentId !== undefined || !config.agentsNote || notes === '') {
      return result
    }

    return { ...result, text: `${result.text}\n\n${notes}` }
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.turnId !== undefined) {
      return next(e)
    }

    const given = await tell($, config, 'prompt')

    if (given === null) {
      return next(e)
    }

    let hasEntered = false

    try {
      const entered = await next({ ...e, context: [...(e.context ?? []), given.text] })

      hasEntered = entered.drop === undefined

      return entered
    } finally {
      await given.settle(hasEntered).catch((error: unknown) => {
        $.ui.log(`headroom: the record of what a prompt gave Claude could not be settled: ${String(error)}`, { to: 'debug' })
      })
    }
  })

  on('classic.PostToolUse', async ($, e, next) => {
    const ran = await next(e)
    const mine = resets

    await $.session
      .usage()
      .then(usage => measure($, config, usage, true, mine))
      .catch((error: unknown) => {
        $.ui.log(`headroom: the reading after a tool could not be taken: ${String(error)}`, { to: 'debug' })
      })
    const given = e.agent_id === undefined ? await tell($, config, 'tool') : null

    if (given === null) {
      return ran
    }

    return { ...ran, additionalContext: [...(ran.additionalContext ?? []), given.text] }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }

    const below = await next(e).catch((error: unknown) => {
      $.ui.log(`headroom: nothing drew beneath the band: ${String(error)}`, { to: 'debug' })

      return undefined
    })
    await read($, tick)
    const band = await bandOf($, config, await read($, reading))
    const isOpen = await read($, pane)
    const { Box, Text, Button } = $.ui.resolve(e)
    const mine = (
      <Box key="band-head" flexDirection="row">
        {row(Text, fit(compact(band), e.props.bodyColumns - 4), 'band')}
        <Box flexGrow={1} />
        <Button key="panel" plain label={isOpen ? '[-]' : '[+]'} onPress={() => (isOpen ? closePane($) : openPane($))} />
      </Box>
    )

    return below === undefined ? mine : <Box flexDirection="column">{mine}{below}</Box>
  })

  on('ui.close', { id: PANE.id }, async ($, e, next) => {
    const closed = await next(e)

    await syncPane($)

    return closed
  })

  on('ui.render', { component: 'Pane', requestId: PANE.id }, async ($, e) => {
    await read($, tick)
    const usage = await $.session.usage({ breakdown: 'summary' }).catch((error: unknown) => {
      $.ui.log(`${BREAKDOWN_NOTE}: ${String(error)}`, { to: 'debug' })

      return undefined
    })
    const open = await read($, sections)
    const drawn = panelRows({
      band: await bandOf($, config, await read($, reading)),
      fresh: freshOf(usage?.context.breakdown),
      isAutoCompactOn: isAutoCompactOn(usage),
      columns: e.props.bodyColumns,
      placement: e.props.placement,
      sections: open,
    })
    const { Box, Text, Button } = $.ui.resolve(e)

    return (
      <Box flexDirection="column" flexGrow={1}>
        <Text key="pane-title" bold wrap="truncate-end">
          headroom
        </Text>
        <Box key="pane-body" flexDirection="column" flexGrow={1} overflowY="scroll">
          {[...drawn.help, ...(drawn.help.length === 0 ? [] : [[]]), ...drawn.cards].map((spans, i) => row(Text, spans, `pane-${i}`))}
          {drawn.summary === '' ? null : (
            <Box key="pane-summary" flexDirection="column">
              <Text wrap="truncate-end"> </Text>
              <Text color="subtle" wrap="wrap">
                {drawn.summary}
              </Text>
            </Box>
          )}
        </Box>
        <Box key="pane-footer" flexDirection="row">
          <Button key="summary" hotkey="s" plain label={drawn.footer.summary} onPress={() => flip($, 'summary')} />
          <Text wrap="truncate-end">{'   '}</Text>
          <Button key="help" hotkey="h" plain label={drawn.footer.help} onPress={() => flip($, 'help')} />
        </Box>
      </Box>
    )
  })

  on('command.run', { command: 'headroom' }, $ =>
    enqueue(async () => ((await openPane($)) ? {} : { text: await reportNow($, config), isTextDisplayOnly: true as const })),
  )
}
