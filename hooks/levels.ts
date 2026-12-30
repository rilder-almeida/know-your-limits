import type { Answered, Action, Active, Held, Hit, Level, LevelName, Tuning } from '../types'
import type { Projection } from './forecast'

/** One rate-limit window as the engine reports it. */
export type Limit = { kind: string; percentUsed: number; resetsAt?: string }

const HOUR = 3_600_000

/** A rate-limit window kind know-your-limits knows. */
export type Kind = 'five_hour' | 'seven_day'

const WINDOWS: Record<Kind, { length: number; label: '5h' | '7d' }> = {
  five_hour: { length: 5 * HOUR, label: '5h' },
  seven_day: { length: 168 * HOUR, label: '7d' },
}

/** Whether a name is a window kind know-your-limits knows. */
export const isKind = (kind: string): kind is Kind => Object.keys(WINDOWS).includes(kind)

/** Every window kind know-your-limits knows, in the order the windows are listed. */
export const KINDS: readonly Kind[] = Object.keys(WINDOWS).filter(isKind)

const SEVERITY: readonly Action[] = ['none', 'alert', 'ask', 'block']

const ADVICE: Record<Hit['ladder'], Partial<Record<LevelName, string>>> = {
  context: {
    warm: 'consider a fresh session at the next natural stop point',
    hot: 'finish the current piece only, then start a fresh session',
    full: 'stop now and start a fresh session',
  },
  pace: {
    warm: 'spending faster than the window allows, ease off',
    hot: 'show the pace and ask before starting long work',
    over: 'start nothing new, finish the current step, then pause',
  },
}

/** Whether two reset times sit close enough to name the same window. */
export const isSameReset = (a: number, b: number, tuning: Tuning): boolean => Math.abs(a - b) <= tuning.jitter

/** The length and short label of a rate-limit window kind. */
export const windowOf = (kind: Kind): { length: number; label: '5h' | '7d' } => WINDOWS[kind]

const highest = (value: number, ladder: readonly Level[]): Level | undefined =>
  ladder.filter(level => level.at <= value).at(-1)

/** The level a value stands at: the highest it reaches, or a higher level it held before while it sits within the margin below it. */
export const settle = (value: number, ladder: readonly Level[], held: LevelName | undefined, margin: number): Level | undefined => {
  const reached = highest(value, ladder)
  const kept = ladder.find(level => level.name === held)

  return kept !== undefined && kept.at > (reached?.at ?? -Infinity) && value >= kept.at - margin ? kept : reached
}

/** The context level a fill percent stands at, the margin holding the last level, or null. */
export const contextHit = (
  percent: number | undefined,
  ladder: readonly Level[],
  held: Held,
  tuning: Tuning,
): Hit | null => {
  if (percent === undefined) {
    return null
  }

  const level = settle(percent, ladder, held.context, tuning.margin.context)

  return level === undefined ? null : { ladder: 'context', level, value: percent }
}

/** The length of a window, the time left to its reset and the time elapsed since it began, or null for an unknown kind, an unreadable reset, a reset already passed or a reset farther than the window. A timing it gives has `0 < left <= length` and `0 <= elapsed < length`. */
export const timingOf = (limit: Limit, now: number): { length: number; left: number; elapsed: number } | null => {
  const reset = limit.resetsAt === undefined ? NaN : Date.parse(limit.resetsAt)

  if (!isKind(limit.kind) || Number.isNaN(reset)) {
    return null
  }

  const { length } = windowOf(limit.kind)
  const left = reset - now

  return left <= 0 || left > length ? null : { length, left, elapsed: length - left }
}

/** How far the projected use at the reset stands above or below what is left of the window, in percent: the threshold of the last level at 100% used, warm-up included, otherwise null inside the warm-up share of the window or without a projection. */
export const paceOf = (
  limit: Limit,
  now: number,
  projection: Projection | null,
  warmup: number,
  full: number,
): number | null => {
  const timing = timingOf(limit, now)

  if (timing === null) {
    return null
  }

  if (limit.percentUsed >= 100) {
    return full
  }

  if (timing.elapsed < timing.length * warmup || projection === null) {
    return null
  }

  return Math.round((100 * (projection.atReset - limit.percentUsed)) / (100 - limit.percentUsed)) - 100
}

/** The pace level one window stands at, the margin holding its last level, or null. */
export const windowHit = (limit: Limit, pace: number | null, ladder: readonly Level[], held: Held, tuning: Tuning): Hit | null => {
  if (!isKind(limit.kind) || pace === null) {
    return null
  }

  const level = settle(pace, ladder, held[limit.kind], tuning.margin[limit.kind])

  return level === undefined ? null : { ladder: 'pace', level, value: pace, window: windowOf(limit.kind).label }
}

/** The highest pace level any window reaches, ties going to the larger value. */
export const paceHit = (
  paces: readonly { limit: Limit; pace: number | null }[],
  ladder: readonly Level[],
  held: Held,
  tuning: Tuning,
): Hit | null =>
  paces
    .map(one => windowHit(one.limit, one.pace, ladder, held, tuning))
    .reduce<Hit | null>(
      (worst, hit) =>
        hit !== null &&
        (worst === null ||
          hit.level.at > worst.level.at ||
          (hit.level.at === worst.level.at && hit.value > worst.value))
          ? hit
          : worst,
      null,
    )

/** The stage a hit stands at: 0 below the first level, then 1 per level. */
export const stageOf = (hit: Hit | null, ladder: readonly Level[]): number =>
  hit === null ? 0 : ladder.findIndex(level => level.name === hit.level.name) + 1

/** The hits whose action tells Claude: `alert` and above. */
export const audible = ({ context, pace }: Active): Active => {
  const kept = (hit: Hit | null): Hit | null => (hit !== null && atLeast(hit.level.action, 'alert') ? hit : null)

  return { context: kept(context), pace: kept(pace) }
}

/** The short reading Claude gets between level changes: each number above `ok` with its level, the next context level and the pace's run-out time; empty with none. */
export const nowLine = ({ context, pace }: Active, ladder: readonly Level[], out?: string): string => {
  const next = context === null ? undefined : ladder[ladder.findIndex(level => level.name === context.level.name) + 1]
  const parts = [
    ...(context === null ? [] : [`context ${context.value}% (${context.level.name}${next === undefined ? '' : `, ${next.name} at ${next.at}%`})`]),
    ...(pace?.ladder !== 'pace' ? [] : [`${pace.window} pace ${signed(pace.value)} (${pace.level.name})${out === undefined ? '' : `, out in ${out}`}`]),
  ]

  return parts.length === 0 ? '' : `know-your-limits: now ${parts.join(', ')}`
}

/** The bound that ends a value's level: `<65%` below the next threshold, `>75%` past the last one. */
export const rangeOf = (value: number, ladder: readonly Level[]): string => {
  const next = ladder.find(level => level.at > value)

  return next === undefined ? `>${ladder.at(-1)?.at ?? 0}%` : `<${next.at}%`
}

const rank = (action: Action): number => SEVERITY.indexOf(action)

/** The most severe action among the active levels. */
export const effective = (active: Active): Action =>
  [active.context, active.pace].reduce<Action>(
    (most, hit) =>
      hit !== null && rank(hit.level.action) > rank(most) ? hit.level.action : most,
    'none',
  )

/** Whether two readings sit on the same level of each ladder. */
export const sameLevels = (a: Active, b: Active): boolean =>
  a.context?.level.name === b.context?.level.name &&
  a.pace?.level.name === b.pace?.level.name

const gating = (hit: Hit | null): LevelName | undefined =>
  hit !== null && atLeast(hit.level.action, 'ask') ? hit.level.name : undefined

/** Whether two readings hold the same levels that ask or block. */
export const sameGate = (a: Active, b: Active): boolean =>
  gating(a.context) === gating(b.context) && gating(a.pace) === gating(b.pace)

const blocks = (active: Active): string[] =>
  [active.context, active.pace].flatMap(hit => (hit?.level.action === 'block' ? [`${hit.ladder} ${hit.level.name}`] : []))

/** Whether an answer to the first reading still holds at the second: a block that stays with no new level that blocks, else the same levels that ask or block. */
export const sameDemand = (before: Active, after: Active): boolean =>
  effective(before) === 'block' && effective(after) === 'block' ? blocks(after).every(one => blocks(before).includes(one)) : sameGate(before, after)

/** The reset time of each window, in milliseconds, by its label; `NaN` without one. */
export type Resets = Record<'5h' | '7d', number>

/** Every level name, from the mildest to the most severe. */
export const STEEPNESS: readonly LevelName[] = ['warm', 'hot', 'full', 'over']

const askingPace = ({ pace }: Active) => (pace?.ladder === 'pace' && gating(pace) !== undefined ? pace : null)

/** Whether every active level that asks was already answered: the same context level, and a pace level no higher than the answer of its window before the reset. */
export const isAnswered = (active: Active, answered: Answered, resets: Resets, tuning: Tuning): boolean => {
  const context = gating(active.context)
  const hit = askingPace(active)
  const past = hit === null ? undefined : answered.pace[hit.window]

  return (
    (context === undefined || context === answered.context) &&
    (hit === null ||
      (past !== undefined &&
        isSameReset(past.resetAt, resets[hit.window], tuning) &&
        STEEPNESS.indexOf(hit.level.name) <= STEEPNESS.indexOf(past.level)))
  )
}

/** The answers after `Continue` at the levels that asked. */
export const answer = (active: Active, answered: Answered, resets: Resets, tuning: Tuning): Answered => {
  const hit = askingPace(active)

  return {
    context: gating(active.context) ?? null,
    pace:
      hit === null || isAnswered({ context: null, pace: hit }, answered, resets, tuning)
        ? answered.pace
        : { ...answered.pace, [hit.window]: { level: hit.level.name, resetAt: resets[hit.window] } },
  }
}

/** Whether an action is at least as severe as another. */
export const atLeast = (action: Action, floor: Action): boolean =>
  rank(action) >= rank(floor)

/** A percent with its sign: `+` above zero, `-` below, none at zero. */
export const signed = (value: number): string => `${value > 0 ? '+' : ''}${value}%`

const label = (hit: Hit): string =>
  hit.ladder === 'context'
    ? `context ${hit.level.name} ${hit.value}%`
    : `${hit.window} pace ${hit.level.name} ${signed(hit.value)}`

/** The sentence know-your-limits shows and hands to the model for one level, with the run-out time on pace lines. */
export const line = (hit: Hit, out?: string): string => {
  const until = hit.ladder === 'pace' && out !== undefined ? `, out in ${out}` : ''

  return `know-your-limits: ${label(hit)}${until}: ${ADVICE[hit.ladder][hit.level.name] ?? ''}`
}
