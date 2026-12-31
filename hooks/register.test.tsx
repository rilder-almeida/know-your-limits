import { describe, expect, mock, test } from 'claude-code/testing'
import type { AgentInfo, AgentReportInput, AgentReportResult, Args, ContextCategory, EngineInterface, Hook, On, PaneCloseInput, PaneOpenArgs, PluginOptions, Register, RenderSurface, SessionContextBreakdown, SessionPromptCache, SessionRateLimit, SessionState, SessionUsage, ToolCallResult, ToolSpec, TurnUsage } from 'claude-code'
import type { Engine, Mounted } from 'claude-code/testing'

import { register } from './register'
import { parseShared, pathsOf } from './state'
import type { SessionEntry, Shared } from './state'
import type { Armed, MainSession } from '../types'

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 10, 23, 12)
const resetIn = (ms: number) => new Date(NOW + ms).toISOString()

type Files = Record<string, { text: string; version: number }>

const putFile = (files: Files, path: string, text: string): void => {
  files[path] = { text, version: (files[path]?.version ?? 0) + 1 }
}

const MANIFEST = '{"version":"1.2.0"}'

type Disk = 'fs.exists' | 'fs.stat' | 'fs.read' | 'fs.write' | 'fs.copy' | 'fs.rename'

const diskOf = (files: Files, manifest = MANIFEST): { [E in Disk]: Hook<E> } => ({
  'fs.exists': (_, e) => ({ value: files[e.path] !== undefined }),
  'fs.stat': (_, e) =>
    files[e.path] === undefined
      ? { deny: 'ENOENT' }
      : { value: { kind: 'file' as const, size: files[e.path]?.text.length ?? 0, mtimeMs: NOW, isLink: false, version: files[e.path]?.version } },
  'fs.read': (_, e) => {
    if (e.path.endsWith('/.claude-plugin/plugin.json')) {
      return { value: manifest }
    }

    return files[e.path] === undefined ? { deny: 'ENOENT' } : { value: files[e.path]?.text ?? '' }
  },
  'fs.write': (_, e) => {
    const current = files[e.path]?.version ?? 0

    if (current !== e.ifVersion) {
      return { value: { isSet: false, version: current } }
    }

    putFile(files, e.path, e.text)

    return { value: { isSet: true, version: files[e.path]?.version ?? 0 } }
  },
  'fs.copy': (_, e) => {
    putFile(files, e.to, files[e.from]?.text ?? '')

    return { value: undefined }
  },
  'fs.rename': (_, e) => {
    putFile(files, e.to, files[e.from]?.text ?? '')
    delete files[e.from]

    return { value: undefined }
  },
})

type Simulated =
  | Disk
  | 'session.start'
  | 'session.end'
  | 'session.state'
  | 'session.measure'
  | 'session.usage'
  | 'session.id'
  | 'session.cwd'
  | 'session.surfaces'
  | 'command.register'
  | 'tool.register'
  | 'process.hookEnv'
  | 'settings.read'
  | 'store.get'
  | 'store.set'
  | 'ui.log'
  | 'classic.PostToolUse'
  | 'prompt.submit'
  | 'session.load'
  | 'tool.call'
  | 'agent.list'
  | 'agent.report'
  | 'ui.open'
  | 'ui.close'
  | 'ui.panes'

type Overrides = { [E in Simulated]?: Hook<E> }

type World = { files?: Files; stored?: Record<string, unknown>; env?: Record<string, string>; start?: Args<'session.start'> }

const HOME_DIR = '/home/person'

const STATUS = 'mcp__know-your-limits__know_your_limits_status'

const SWAPPED = 'the kit answers no swap'

const simulate = async ($: Engine, on: On, over: Overrides = {}, world: World = {}) => {
  const clock = mock.clock(on, { now: NOW })
  const logs: string[] = []
  const files = world.files ?? {}
  const env = world.env ?? { HOME: HOME_DIR }
  const store: Record<string, unknown> = { ...world.stored }
  const last: Pick<SessionUsage, 'context' | 'rateLimits' | 'promptCache'> = { context: { window: 1_000_000 }, rateLimits: [] }
  const root = pathsOf({ configDir: env.CLAUDE_CONFIG_DIR, home: env.HOME, userProfile: env.USERPROFILE })?.root
  const disk = diskOf(files)
  const opens: PaneOpenArgs[] = []
  const closes: PaneCloseInput[] = []
  const tools: ToolSpec[] = []

  if (root !== undefined) {
    putFile(files, `${root}/sessions/4242.json`, JSON.stringify({ pid: 4242, sessionId: 'sess-1', procStart: '98765', startedAt: NOW - HOUR }))
  }

  mock.env(on, env)
  on('fs.exists', over['fs.exists'] ?? disk['fs.exists'])
  on('fs.stat', over['fs.stat'] ?? disk['fs.stat'])
  on('fs.read', over['fs.read'] ?? disk['fs.read'])
  on('fs.write', over['fs.write'] ?? disk['fs.write'])
  on('fs.copy', over['fs.copy'] ?? disk['fs.copy'])
  on('fs.rename', over['fs.rename'] ?? disk['fs.rename'])
  on('session.start', over['session.start'] ?? ((_, e) => ({ cwd: e.cwd })))
  on('session.end', over['session.end'] ?? ((_, e) => ({ sessionId: e.sessionId })))
  on('session.state', over['session.state'] ?? ((_, e) => ({ status: e.status })))
  on(
    'session.measure',
    over['session.measure'] ??
      ((_, e) => {
        last.context = e.context
        last.rateLimits = e.rateLimits
        last.promptCache = e.promptCache

        return { changed: e.changed }
      }),
  )
  on('session.usage', over['session.usage'] ?? (() => ({ value: { startedAt: NOW, context: last.context, rateLimits: last.rateLimits, promptCache: last.promptCache } })))
  on('session.id', over['session.id'] ?? (() => ({ value: 'sess-1' })))
  on('session.cwd', over['session.cwd'] ?? (() => ({ value: '/work' })))
  on('session.surfaces', over['session.surfaces'] ?? (() => ({ value: ['terminal'] })))
  on('command.register', over['command.register'] ?? (() => ({ value: { command: 'know-your-limits' } })))
  on('tool.register', ($, e, next) => {
    tools.push(e)

    return (over['tool.register'] ?? (() => ({ value: { tool: STATUS } })))($, e, next)
  })
  on('process.hookEnv', over['process.hookEnv'] ?? (() => ({ value: { CLAUDE_PID: '4242' } })))
  on('settings.read', over['settings.read'] ?? (() => ({ value: { cleanupPeriodDays: undefined } })))
  on('store.get', over['store.get'] ?? ((_, e) => ({ value: store[e.key] })))
  on(
    'store.set',
    over['store.set'] ??
      ((_, e) => {
        store[e.key] = e.value

        return { value: undefined }
      }),
  )
  on(
    'ui.log',
    over['ui.log'] ??
      ((_, e) => {
        logs.push(e.text)

        return { value: undefined }
      }),
  )
  on('classic.PostToolUse', over['classic.PostToolUse'] ?? (() => ({})))
  on('session.load', over['session.load'] ?? (() => ({ skip: SWAPPED })))
  on('prompt.submit', over['prompt.submit'] ?? ((_, e) => ({ text: e.text })))
  on('tool.call', over['tool.call'] ?? (() => ({ result: {} })))
  on('agent.list', over['agent.list'] ?? (() => ({ value: [] })))
  on('agent.report', over['agent.report'] ?? ((_, e) => ({ text: e.text })))
  on('ui.open', ($, e, next) => {
    opens.push(e)

    return (over['ui.open'] ?? (() => ({ value: { isPlaced: true as const } })))($, e, next)
  })
  on('ui.close', ($, e, next) => {
    closes.push(e)

    return (over['ui.close'] ?? (() => ({ value: undefined })))($, e, next)
  })
  on('ui.panes', over['ui.panes'] ?? (() => ({ value: [] })))
  await $.session.start(world.start ?? { cwd: '/', surface: 'terminal', isInteractive: true })

  return { clock, logs, files, store, opens, closes, tools }
}

const about = (logs: readonly string[], subjects: readonly string[]): string[] =>
  logs.filter(line => subjects.some(subject => line.startsWith(subject)))

const usage =
  (percent: number | undefined, rateLimits: SessionRateLimit[]): Hook<'session.usage'> =>
  () => ({ value: { startedAt: NOW, context: { window: 1_000_000, percent }, rateLimits } })

const UNPLACED: Hook<'ui.open'> = () => ({ value: { isPlaced: false, reason: 'no-surface' } })

const run = ($: Engine) =>
  $.command.run({
    command: 'know-your-limits',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 80 },
  })

test('the command reports context, windows and pace', async ($, on) => {
  await simulate($, on, { 'ui.open': UNPLACED,
    'session.usage': usage(67, [
      { kind: 'five_hour', percentUsed: 30, resetsAt: resetIn(2.5 * HOUR) },
      { kind: 'seven_day', percentUsed: 40, resetsAt: resetIn(84 * HOUR) },
    ]),
  })

  const { text } = await run($)

  const lines = text?.split('\n') ?? []

  expect(lines.slice(0, 4)).toEqual([
    'context  67%  hot <75%',
    '5h       30%  pace -57%  ok <20%          out ·',
    '7d       40%  pace -33%  ok <20%          out ·',
    '',
  ])
  expect(lines[4]).toMatch(/^Context is hot at 67%\. The 5h window is ok at -57% pace and lasts to its reset at \d\d:\d\d, ending near \d+%\. The 7d window is ok at -33% pace and lasts to its reset on \w+ at \d\d:\d\d, ending near \d+%\.$/)
})

test('the command says why pace is missing', async ($, on) => {
  await simulate($, on, { 'ui.open': UNPLACED, 'session.usage': usage(10, []) })

  const { text } = await run($)

  expect(text).toContain('context  10%  ok <35%')
  expect(text).toContain('no rate-limit windows (no subscription)')
})

test('[Success] When: the command answers as text ; Should: end with the auto-compact line only while it is on', async ($, on) => {
  const world: { usage: ReturnType<Hook<'session.usage'>> } = { usage: { deny: 'unset' } }
  const plainUsage: ReturnType<Hook<'session.usage'>> = { value: { startedAt: NOW, context: { window: 1_000_000, percent: 10 }, rateLimits: [] } }
  const { logs } = await simulate($, on, { 'ui.open': UNPLACED, 'session.usage': (_, e) => (e.breakdown === undefined ? plainUsage : world.usage) })

  for (const row of [
    {
      name: '[Success] When: auto-compact is on ; Should: end with the line after a blank line',
      usage: { value: { startedAt: NOW, context: { window: 1_000_000, percent: 10, breakdown: PROBE }, rateLimits: [] } },
      text: `${REPORT_10}\n\n${HINT}`,
      logs: [],
    },
    {
      name: '[Success] When: auto-compact is on and there is no context figure ; Should: put the line after the bare lines',
      usage: { value: { startedAt: NOW, context: { window: 1_000_000, breakdown: PROBE }, rateLimits: [] } },
      text: `context n/a\nno rate-limit windows (no subscription)\n\n${HINT}`,
      logs: [],
    },
    {
      name: '[Success] When: auto-compact was turned off since the last run ; Should: give the report alone',
      usage: { value: { startedAt: NOW, context: { window: 1_000_000, percent: 10, breakdown: PROBE_OFF }, rateLimits: [] } },
      text: REPORT_10,
      logs: [],
    },
    {
      name: '[Success] When: the breakdown is absent ; Should: give the report alone',
      usage: plainUsage,
      text: REPORT_10,
      logs: [],
    },
    {
      name: '[Fail] When: the breakdown read fails ; Should: give the report alone and log it',
      usage: { deny: 'breakdown down' },
      text: REPORT_10,
      logs: ['know-your-limits: the context breakdown could not be read: HooksError: know-your-limits: $.session.usage: breakdown down'],
    },
  ] satisfies { name: string; usage: ReturnType<Hook<'session.usage'>>; text: string; logs: string[] }[]) {
    const seen = logs.length

    world.usage = row.usage

    expect((await run($)).text, row.name).toBe(row.text)
    expect(about(logs.slice(seen), ['know-your-limits: the context breakdown']), row.name).toEqual(row.logs)
  }
})

const BAND = {
  plugin: 'know-your-limits',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 3,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 3 },
    view: {},
  },
} as const

const submit = ($: Engine, text: string, turnId?: string) =>
  $.prompt.submit({ text, wait: false, origin: { kind: 'composer' }, ...(turnId === undefined ? {} : { turnId }) })

const harness = async ($: Engine, on: On, over: Overrides = {}, world: World = {}) => {
  const toasts: string[] = []
  const contexts: (readonly string[] | undefined)[] = []

  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
  const { logs, opens, closes, store, clock } = await simulate(
    $,
    on,
    {
      'prompt.submit': (_, e) => {
        contexts.push(e.context)

        return { text: e.text }
      },
      ...over,
    },
    world,
  )

  const measure = (percent: number | undefined, rateLimits: SessionRateLimit[] = []) =>
    $.session.measure({ context: { window: 1_000_000, percent }, rateLimits, changed: ['context'] })

  return { toasts, contexts, logs, measure, opens, closes, store, clock }
}

const WARM_50 = 'know-your-limits: context warm 50%: consider a fresh session at the next natural stop point'

test('know-your-limits shows no toast', async ($, on) => {
  const { toasts, measure } = await harness($, on)

  await measure(50)
  await measure(80, [{ kind: 'five_hour', percentUsed: 81, resetsAt: resetIn(2.5 * HOUR) }])

  expect(toasts).toEqual([])
})

test('a rise past alert queues one line', async ($, on) => {
  const { contexts, measure } = await harness($, on)

  await measure(50)
  await measure(52)
  await submit($, 'hi')

  expect(contexts).toEqual([[WARM_50]])
})

test('[Success] When: two prompts follow one level change ; Should: give the level line once, then a short reading', async ($, on) => {
  const { contexts, measure } = await harness($, on)

  await measure(50)
  await submit($, 'hi')
  await submit($, 'again')

  expect(contexts).toEqual([[WARM_50], ['know-your-limits: now context 50% (warm, hot at 65%)']])
})

test('a finished tool refreshes the level mid-turn', async ($, on) => {
  await harness($, on, { 'session.usage': usage(50, []) })

  const after = await $.classic.PostToolUse({
    tool_name: 'Bash',
    tool_input: {},
    tool_response: {},
    tool_use_id: 't1',
  })

  expect(after.additionalContext).toEqual([WARM_50])
})

test('parallel tool results raise one notice', async ($, on) => {
  await harness($, on, { 'session.usage': usage(50, []) })
  const result = (id: string) =>
    $.classic.PostToolUse({ tool_name: 'Read', tool_input: {}, tool_response: {}, tool_use_id: id })

  const ran = await Promise.all([result('t1'), result('t2'), result('t3')])

  expect(ran.flatMap(one => one.additionalContext ?? [])).toEqual([WARM_50])
})

const failFirstLoad = (on: On) => {
  const gets = { levels: 0, grant: 0 }

  on('state.get', (_, e, next) => {
    if (e.key === 'grant') {
      gets.grant += 1
    }

    if (e.key !== 'levels') {
      return next(e)
    }

    gets.levels += 1

    if (gets.levels === 1) {
      return { deny: 'disk busy' }
    }

    return next(e)
  })

  return gets
}

const toolResult = ($: Engine, id: string) =>
  $.classic.PostToolUse({ tool_name: 'Read', tool_input: {}, tool_response: {}, tool_use_id: id })

test('[Success] When: the first load of the stored levels fails and the second works ; Should: report levels again', async ($, on) => {
  failFirstLoad(on)
  const { logs } = await harness($, on, { 'session.usage': usage(50, []) })

  const first = await toolResult($, 't1')
  const second = await toolResult($, 't2')

  expect(logs.filter(text => text.includes('its stored levels could not load') && text.includes('disk busy'))).toHaveLength(1)
  expect(first.additionalContext).toEqual(['know-your-limits: now context 50% (warm, hot at 65%)'])
  expect(second.additionalContext).toEqual([WARM_50])
})

test('[Success] When: two readings wait on one retried load ; Should: load once', async ($, on) => {
  const gets = failFirstLoad(on)

  await harness($, on, { 'session.usage': usage(50, []) })
  await toolResult($, 't1')
  const before = gets.grant

  await Promise.all([toolResult($, 't2'), toolResult($, 't3')])

  expect(gets.grant - before).toBe(1)
})

test('[Success] When: a window moves ; Should: store the burst samples only then', async ($, on) => {
  const samples: unknown[] = []
  const used = { now: 40, reset: resetIn(2.5 * HOUR) }
  on('ui.toast', () => ({ value: undefined }))
  const { clock } = await simulate($, on, {
    'session.usage': () => ({
      value: {
        startedAt: NOW,
        context: { window: 1_000_000, percent: 10 },
        rateLimits: [{ kind: 'five_hour', percentUsed: used.now, resetsAt: used.reset }],
      },
    }),
    'store.set': (_, e) => {
      if (e.key === 'samples') {
        samples.push(e.value)
      }

      return { value: undefined }
    },
  })
  const result = (id: string) =>
    $.classic.PostToolUse({ tool_name: 'Read', tool_input: {}, tool_response: {}, tool_use_id: id })

  await result('t1')
  await result('t2')
  used.now = 41
  await clock.advance(60_000)
  await result('t3')
  used.reset = resetIn(3 * HOUR)
  await result('t4')

  expect(samples).toHaveLength(3)
})

test('a burst tells the model when it lights, keeps quiet in its pause, and tells again when worse', { options: { context_warm_at: 45 } }, async ($, on) => {
  const fill = { now: 30 }
  on('ui.toast', () => ({ value: undefined }))
  const { clock } = await simulate($, on, {
    'session.usage': () => ({
      value: { startedAt: NOW, context: { window: 1_000_000, percent: fill.now }, rateLimits: [] },
    }),
  })
  const notes: (readonly string[] | undefined)[] = []
  const result = async (percent: number) => {
    fill.now = percent
    await clock.advance(1_000)
    const ran = await $.classic.PostToolUse({ tool_name: 'Read', tool_input: {}, tool_response: {}, tool_use_id: `t${percent}` })

    notes.push(ran.additionalContext)
  }

  await result(30)
  await result(41)
  await result(20)
  await result(21)
  await result(22)
  await result(33)
  await result(45)

  expect(notes).toEqual([
    undefined,
    ['know-your-limits: context burst, up 11% in the last 1 tool call'],
    undefined,
    undefined,
    undefined,
    undefined,
    [
      'know-your-limits: context warm 45%: consider a fresh session at the next natural stop point\nknow-your-limits: context burst, up 25% in the last 4 tool calls',
    ],
  ])
})

test('[Success] When: a tool result took the level line ; Should: give the next prompt a short reading', async ($, on) => {
  const { contexts, measure } = await harness($, on)

  await measure(50)
  const after = await $.classic.PostToolUse({
    tool_name: 'Bash',
    tool_input: {},
    tool_response: {},
    tool_use_id: 't1',
  })
  await submit($, 'hi')

  expect(after.additionalContext).toEqual([WARM_50])
  expect(contexts).toEqual([['know-your-limits: now context 50% (warm, hot at 65%)']])
})

test('[Success] When: the context falls back to ok ; Should: tell the model once', async ($, on) => {
  const { contexts, measure } = await harness($, on)

  await measure(50)
  await submit($, 'hi')
  await measure(10)
  await submit($, 'again')
  await submit($, 'more')

  expect(contexts).toEqual([[WARM_50], ['know-your-limits: context back to ok, 10%'], undefined])
})

const HOT_67 = 'know-your-limits: context hot 67%: finish the current piece only, then start a fresh session'

test('every change into alert reaches the model', async ($, on) => {
  const { contexts, measure } = await harness($, on)

  await measure(50)
  await submit($, 'a')
  await measure(67)
  await submit($, 'b')
  await measure(50)
  await submit($, 'c')

  expect(contexts).toEqual([[WARM_50], [HOT_67], [WARM_50]])
})

test('a rise to a level set to none tells nothing', { options: { context_warm_action: 'none' } }, async ($, on) => {
  const { contexts, measure } = await harness($, on)

  await measure(50)
  await submit($, 'hi')

  expect(contexts).toEqual([undefined])
})

test('a pace line carries its run-out time', async ($, on) => {
  const { contexts, measure } = await harness($, on)

  await measure(10, [{ kind: 'five_hour', percentUsed: 62, resetsAt: resetIn(2.5 * HOUR) }])
  await submit($, 'hi')

  expect(contexts).toEqual([['know-your-limits: 5h pace hot +63%, out in 1h31: show the pace and ask before starting long work']])
})

test('[Success] When: a reading arrives ; Should: write the burst samples and no forecast key', async ($, on) => {
  const stored: unknown[] = []
  const samples: unknown[] = []
  on('ui.toast', () => ({ value: undefined }))
  await simulate($, on, {
    'store.set': (_, e) => {
      if (e.key === 'forecast') {
        stored.push(e.value)
      } else if (e.key === 'samples') {
        samples.push(e.value)
      }

      return { value: undefined }
    },
  })

  const limit = { kind: 'five_hour', percentUsed: 81, resetsAt: resetIn(2.5 * HOUR) }
  await $.session.measure({ context: { window: 1_000_000, percent: 10 }, rateLimits: [limit], changed: ['rateLimits'] })

  expect(stored).toEqual([])
  expect(samples.at(-1)).toEqual({ five_hour: { resetsAt: limit.resetsAt, samples: [{ at: NOW, used: 81 }] } })
})

test('a jump to full is one transition', async ($, on) => {
  const { contexts, measure } = await harness($, on)

  await measure(10)
  await measure(80)
  await submit($, 'hi')

  expect(contexts).toEqual([['know-your-limits: context full 80%: stop now and start a fresh session']])
})

test('no reading, no level', async ($, on) => {
  const { contexts, measure } = await harness($, on)

  await measure(undefined)
  await submit($, 'hi')

  expect(contexts).toEqual([undefined])
})

test('the band always shows, above the rows beneath it', async ($, on) => {
  const { measure } = await harness($, on)

  for (const surface of ['terminal', 'desktop'] as const) {
    await measure(10)
    const band = await $.ui.mount({ ...BAND, surface })

    expect(await band.find({ type: 'Text', text: '●○○○' })).toBeDefined()
    expect(await band.find({ type: 'Text', text: 'engine' })).toBeDefined()
    await band.unmount()
  }
})

test('[Success] When: the band is narrower than the compact row ; Should: cut the row and end it with …', async ($, on) => {
  const { measure } = await harness($, on)

  await measure(10)
  const band = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, bodyColumns: 14 } })

  expect(await band.find({ type: 'Text', text: '●…' })).toBeDefined()
  expect(await band.find({ type: 'Text', text: '●○○○' })).toBeUndefined()
  await band.unmount()
})

test('[Success] When: the band is 6 columns wide ; Should: draw the button with no error', async ($, on) => {
  const { measure, logs } = await harness($, on)

  await measure(10)
  const band = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, bodyColumns: 6 } })

  expect((await band.find({ key: 'panel' }))?.props.label).toBe('[details]')
  expect(about(logs, ['know-your-limits:'])).toEqual([])
  await band.unmount()
})

describe('the color of the button', () => {
  for (const row of [
    { name: '[Success] When: the panel is closed with the context full ; Should: color [details] as an error', presses: 0, label: '[details]' },
    { name: '[Success] When: the panel is open with the context full ; Should: color [close] as an error', presses: 1, label: '[close]' },
  ]) {
    test(row.name, async ($, on) => {
      const { measure } = await harness($, on)

      await measure(80)
      const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

      for (let i = 0; i < row.presses; i += 1) {
        await band.press({ key: 'panel' })
      }

      expect((await band.find({ type: 'Text', text: row.label }))?.props.color).toBe('error')
      await band.unmount()
    })
  }
})

const PANE = {
  plugin: 'know-your-limits',
  component: 'Pane',
  requestId: 'know-your-limits',
  props: {
    title: 'know-your-limits',
    isFocused: true,
    bodyColumns: 80,
    placement: 'inline',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const OPEN_ARGS = { id: 'know-your-limits', title: 'know-your-limits', focus: true, closeOnEscape: true, columns: 40 }

const usedRow = (id: ContextCategory['id'], tokens: number): ContextCategory => ({ id, name: id ?? 'other', tokens, color: 'inactive', isDeferred: false, kind: 'used' })

const PROBE: SessionContextBreakdown = {
  categories: [
    usedRow('system_prompt', 3145),
    usedRow('system_tools', 10_997),
    usedRow('memory_files', 49_332),
    usedRow('messages', 6690),
    { id: 'free_space', name: 'free_space', tokens: 800_000, color: 'inactive', isDeferred: false, kind: 'free' },
  ],
  totalTokens: 70_164,
  maxTokens: 1_000_000,
  rawMaxTokens: 1_000_000,
  autocompactSource: 'model-default',
  percentage: 7,
  gridRows: [],
  model: 'claude-opus-5-5',
  memoryFiles: [],
  mcpTools: [],
  agents: [],
  isAutoCompactEnabled: true,
  apiUsage: null,
}

const PROBE_OFF: SessionContextBreakdown = { ...PROBE, isAutoCompactEnabled: false }

const HINT = 'auto-compact is on: know-your-limits works best with it off, see /config'

const REPORT_10 = 'context  10%  ok <35%\nno rate-limit windows (no subscription)\n\nContext is ok at 10%.'

const labelOf = async (ui: Pick<Mounted, 'find'>, key: string): Promise<unknown> => (await ui.find({ key }))?.props.label

describe('the panel', () => {
  test('[Success] When: [details] is pressed ; Should: open the pane with focus and read [close]', async ($, on) => {
    const { measure, opens } = await harness($, on)

    await measure(10)
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect(await labelOf(band, 'panel')).toBe('[details]')
    await band.press({ key: 'panel' })

    expect(await labelOf(band, 'panel')).toBe('[close]')
    expect(opens).toEqual([OPEN_ARGS])
    await band.unmount()
  })

  test('[Success] When: [close] is pressed ; Should: close the pane and read [details]', async ($, on) => {
    const { measure, closes } = await harness($, on)

    await measure(10)
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect(await labelOf(band, 'panel')).toBe('[details]')
    await band.press({ key: 'panel' })
    await band.press({ key: 'panel' })

    expect(closes).toEqual([{ id: 'know-your-limits', origin: { kind: 'plugin' } }])
    expect(await labelOf(band, 'panel')).toBe('[details]')
    await band.unmount()
  })

  test('[Success] When: the pane is closed and [details] is pressed again ; Should: open it again and read [close]', async ($, on) => {
    const { measure, opens } = await harness($, on)

    await measure(10)
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect(await labelOf(band, 'panel')).toBe('[details]')
    await band.press({ key: 'panel' })
    await band.press({ key: 'panel' })
    const closed = await labelOf(band, 'panel')

    await band.press({ key: 'panel' })

    expect([closed, await labelOf(band, 'panel'), opens.length]).toEqual(['[details]', '[close]', 2])
    await band.unmount()
  })

  const closer: { name: string; register: Register } = {
    name: 'closer',
    register: on => {
      on('command.run', { command: 'close-it' }, async $ => {
        await $.ui.close({ id: 'know-your-limits' })

        return {}
      })
    },
  }

  test('[Success] When: the pane closes with no press of [close] ; Should: read [details]', { plugins: [closer] }, async ($, on) => {
    const listed = { isOpen: true }
    const { measure, closes } = await harness($, on, {
      'ui.panes': () => ({ value: listed.isOpen ? [{ id: 'know-your-limits', title: 'know-your-limits', isShown: true, isFocused: false, isPlaced: true }] : [] }),
      'ui.close': () => {
        listed.isOpen = false

        return { value: undefined }
      },
    })

    await measure(10)
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect(await labelOf(band, 'panel')).toBe('[close]')
    await $.command.run({ command: 'close-it', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

    expect([closes.length, await labelOf(band, 'panel')]).toEqual([1, '[details]'])
    await band.unmount()
  })

  test('[Fail] When: the close of [close] is refused ; Should: log it and keep [close]', async ($, on) => {
    const { measure, logs } = await harness($, on, { 'ui.close': () => ({ deny: 'held' }) })

    await measure(10)
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect(await labelOf(band, 'panel')).toBe('[details]')
    await band.press({ key: 'panel' })
    await band.press({ key: 'panel' })

    expect(await labelOf(band, 'panel')).toBe('[close]')
    expect(about(logs, ['know-your-limits: the panel'])).toEqual(['know-your-limits: the panel could not close: HooksError: know-your-limits: $.ui.close: held'])
    await band.unmount()
  })

  test('[Success] When: [close] is pressed and the engine still lists the pane after the close ; Should: keep [close]', async ($, on) => {
    const { measure, closes } = await harness($, on, {
      'ui.panes': () => ({ value: [{ id: 'know-your-limits', title: 'know-your-limits', isShown: true, isFocused: false, isPlaced: true }] }),
    })

    await measure(10)
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect(await labelOf(band, 'panel')).toBe('[close]')
    await band.press({ key: 'panel' })

    expect([closes.length, await labelOf(band, 'panel')]).toEqual([1, '[close]'])
    await band.unmount()
  })

  test('[Fail] When: the open panes cannot be read after the close of [close] ; Should: log it and keep [close]', async ($, on) => {
    const { measure, logs } = await harness($, on, { 'ui.panes': () => ({ deny: 'panes down' }) })

    await measure(10)
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

    await band.press({ key: 'panel' })
    const seen = logs.length

    await band.press({ key: 'panel' })

    expect(await labelOf(band, 'panel')).toBe('[close]')
    expect(about(logs.slice(seen), ['know-your-limits: the open panes'])).toEqual(['know-your-limits: the open panes could not be read: HooksError: know-your-limits: $.ui.panes: panes down'])
    await band.unmount()
  })

  test('[Fail] When: the open of [details] is refused ; Should: log it and keep [details]', async ($, on) => {
    const { measure, logs } = await harness($, on, { 'ui.open': () => ({ deny: 'no seat' }) })

    await measure(10)
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect(await labelOf(band, 'panel')).toBe('[details]')
    await band.press({ key: 'panel' })

    expect(await labelOf(band, 'panel')).toBe('[details]')
    expect(about(logs, ['know-your-limits: the panel'])).toEqual(['know-your-limits: the panel could not open: HooksError: know-your-limits: $.ui.open: no seat'])
    await band.unmount()
  })

  test('[Success] When: the mod starts again ; Should: read the button from the open panes', async ($, on) => {
    const world: { panes: ReturnType<Hook<'ui.panes'>> } = { panes: { value: [] } }
    const { measure, logs } = await harness($, on, { 'ui.panes': () => world.panes })

    await measure(10)
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

    for (const row of [
      {
        name: '[Success] When: the mod reloads while the pane is open ; Should: read [close]',
        panes: { value: [{ id: 'know-your-limits', title: 'know-your-limits', isShown: true, isFocused: false, isPlaced: true }] },
        label: '[close]',
        logs: [],
      },
      {
        name: '[Success] When: the mod reloads while the pane is open but not placed ; Should: read [close]',
        panes: { value: [{ id: 'know-your-limits', title: 'know-your-limits', isShown: false, isFocused: false, isPlaced: false }] },
        label: '[close]',
        logs: [],
      },
      {
        name: '[Success] When: the mod reloads with only another pane open ; Should: read [details]',
        panes: { value: [{ id: 'other', title: 'other', isShown: true, isFocused: false, isPlaced: true }] },
        label: '[details]',
        logs: [],
      },
      {
        name: '[Fail] When: the open panes cannot be read at a reload ; Should: log it and read [details]',
        panes: { deny: 'panes down' },
        label: '[details]',
        logs: ['know-your-limits: the open panes could not be read: HooksError: know-your-limits: $.ui.panes: panes down'],
      },
    ] satisfies { name: string; panes: ReturnType<Hook<'ui.panes'>>; label: string; logs: string[] }[]) {
      world.panes = { value: [{ id: 'know-your-limits', title: 'know-your-limits', isShown: true, isFocused: false, isPlaced: true }] }
      await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
      const seen = logs.length

      world.panes = row.panes
      await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

      expect(await labelOf(band, 'panel'), row.name).toBe(row.label)
      expect(about(logs.slice(seen), ['know-your-limits: the open panes']), row.name).toEqual(row.logs)
    }

    await band.unmount()
  })

  test('[Success] When: /know-your-limits runs ; Should: open the pane and answer by where it sits', async ($, on) => {
    const world: { open: ReturnType<Hook<'ui.open'>> } = { open: { value: { isPlaced: true } } }
    const { measure, logs, opens } = await harness($, on, { 'ui.open': () => world.open })

    await measure(10)
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

    for (const row of [
      {
        name: '[Success] When: the pane is placed ; Should: answer nothing and log nothing',
        open: { value: { isPlaced: true } },
        result: {},
        label: '[close]',
        logs: [],
      },
      {
        name: '[Success] When: the pane is open but not placed ; Should: answer the report',
        open: { value: { isPlaced: false, reason: 'no-surface' } },
        result: { text: REPORT_10, isTextDisplayOnly: true },
        label: '[close]',
        logs: [],
      },
      {
        name: '[Fail] When: the open is refused ; Should: answer the report and log it',
        open: { deny: 'no seat' },
        result: { text: REPORT_10, isTextDisplayOnly: true },
        label: '[details]',
        logs: ['know-your-limits: the panel could not open: HooksError: know-your-limits: $.ui.open: no seat'],
      },
    ] satisfies { name: string; open: ReturnType<Hook<'ui.open'>>; result: Awaited<ReturnType<typeof run>>; label: string; logs: string[] }[]) {
      await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
      const seen = { logs: logs.length, opens: opens.length }

      world.open = row.open

      expect(await run($), row.name).toEqual(row.result)
      expect(opens.slice(seen.opens), row.name).toEqual([OPEN_ARGS])
      expect(await labelOf(band, 'panel'), row.name).toBe(row.label)
      expect(about(logs.slice(seen.logs), ['know-your-limits: the panel']), row.name).toEqual(row.logs)
    }

    await band.unmount()
  })

  test('[Success] When: s and h are pressed ; Should: open both sections and store them', async ($, on) => {
    const { measure, store } = await harness($, on)

    await measure(10)
    const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })

    expect([await labelOf(pane, 'summary'), await labelOf(pane, 'help')]).toEqual(['▸ summary', '▸ help'])
    await pane.press({ key: 'summary' })
    await pane.press({ key: 'help' })
    const texts = (await pane.findAll({ type: 'Text' })).map(one => one.text)

    expect([await labelOf(pane, 'summary'), await labelOf(pane, 'help')]).toEqual(['▾ summary', '▾ help'])
    expect([store.summary, store.help]).toEqual([true, true])
    expect(texts[0]).toBe('know-your-limits')
    expect(texts.indexOf('help                       [h]')).toBeLessThan(texts.indexOf('this session'))
    expect(texts.indexOf('this session')).toBeLessThan(texts.indexOf('Context is ok at 10%.'))
    expect(texts.indexOf('help                       [h]')).toBeGreaterThan(0)
    await pane.unmount()
  })

  test('[Success] When: a section is pressed twice ; Should: close it and store false', async ($, on) => {
    const { measure, store } = await harness($, on)

    await measure(10)
    const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })

    expect(await labelOf(pane, 'summary')).toBe('▸ summary')
    await pane.press({ key: 'summary' })
    await pane.press({ key: 'summary' })

    expect([await labelOf(pane, 'summary'), store.summary]).toEqual(['▸ summary', false])
    expect(await pane.find({ type: 'Text', text: 'Context is ok at 10%.' })).toBeUndefined()
    await pane.unmount()
  })

  test('[Fail] When: the section store write fails ; Should: log it and keep the section open', async ($, on) => {
    const { measure, logs } = await harness($, on, { 'store.set': (_, e) => (e.key === 'summary' || e.key === 'help' ? { deny: 'disk full' } : { value: undefined }) })

    await measure(10)
    const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })

    expect([await labelOf(pane, 'summary'), await labelOf(pane, 'help')]).toEqual(['▸ summary', '▸ help'])

    for (const row of [
      { name: '[Fail] When: the summary cannot be stored ; Should: log it and keep the summary open', key: 'summary', label: '▾ summary', log: 'know-your-limits: the summary section could not be stored: HooksError: know-your-limits: $.store.set: disk full' },
      { name: '[Fail] When: the help cannot be stored ; Should: log it and keep the help open', key: 'help', label: '▾ help', log: 'know-your-limits: the help section could not be stored: HooksError: know-your-limits: $.store.set: disk full' },
    ]) {
      const seen = logs.length

      await pane.press({ key: row.key })

      expect(await labelOf(pane, row.key), row.name).toBe(row.label)
      expect(about(logs.slice(seen), ['know-your-limits: the']), row.name).toEqual([row.log])
    }

    await pane.unmount()
  })

  test('[Success] When: the sections are loaded at session start ; Should: open the stored ones', async ($, on) => {
    const world: { stored: Record<string, unknown>; refused: string[] } = { stored: {}, refused: [] }
    const { measure, logs } = await harness($, on, { 'store.get': (_, e) => (world.refused.includes(e.key) ? { deny: 'store down' } : { value: world.stored[e.key] }) })

    await measure(10)
    const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })

    for (const row of [
      { name: '[Success] When: summary is stored open ; Should: open the summary only', stored: { summary: true }, refused: [], labels: ['▾ summary', '▸ help'], logs: [] },
      {
        name: '[Fail] When: both reads fail ; Should: log each and keep both as they were',
        stored: { help: true },
        refused: ['summary', 'help'],
        labels: ['▾ summary', '▸ help'],
        logs: ['know-your-limits: the summary section could not be read: HooksError: know-your-limits: $.store.get: store down', 'know-your-limits: the help section could not be read: HooksError: know-your-limits: $.store.get: store down'],
      },
      { name: '[Success] When: summary is stored closed and help open ; Should: close the summary and open the help', stored: { summary: false, help: true }, refused: [], labels: ['▸ summary', '▾ help'], logs: [] },
      { name: '[Success] When: help is stored open ; Should: open the help only', stored: { help: true }, refused: [], labels: ['▸ summary', '▾ help'], logs: [] },
      { name: '[Success] When: nothing is stored ; Should: close both', stored: {}, refused: [], labels: ['▸ summary', '▸ help'], logs: [] },
    ] satisfies { name: string; stored: Record<string, unknown>; refused: string[]; labels: string[]; logs: string[] }[]) {
      const seen = logs.length

      world.stored = row.stored
      world.refused = row.refused
      await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

      expect([await labelOf(pane, 'summary'), await labelOf(pane, 'help')], row.name).toEqual(row.labels)
      expect(about(logs.slice(seen), ['know-your-limits: the summary', 'know-your-limits: the help']), row.name).toEqual(row.logs)
    }

    await pane.unmount()
  })

  test('[Success] When: the pane draws ; Should: carry truncate-end on every Text but the summary', async ($, on) => {
    const { measure } = await harness($, on, {}, { stored: { summary: true, help: true } })

    await measure(10)
    const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const texts = await pane.findAll({ type: 'Text' })

    expect(texts.filter(one => one.text === 'Context is ok at 10%.').map(one => one.props.wrap)).toEqual(['wrap'])
    expect(texts.filter(one => one.text !== 'Context is ok at 10%.' && one.props.wrap !== 'truncate-end').map(one => one.text)).toEqual([])
    expect(texts.length).toBeGreaterThan(40)
    await pane.unmount()
  })

  test('[Success] When: the band and the pane draw ; Should: draw the bold spans bold and nothing else', async ($, on) => {
    const { measure } = await harness($, on, {}, { stored: { help: true } })

    await measure(10)
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
    const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const boldOf = async (ui: Pick<Mounted, 'findAll'>) => (await ui.findAll({ type: 'Text' })).filter(one => one.props.bold === true).map(one => one.text.trimEnd())

    expect(await boldOf(band)).toEqual([])
    expect(await boldOf(pane)).toEqual(['know-your-limits', 'help                       [h]', 'bar', 'card', 'row', 'marks', 'levels', 'keys', 'settings', 'this session'])
    await pane.unmount()
    await band.unmount()
  })

  test('[Success] When: the pane draws a blank row ; Should: draw it as one space', async ($, on) => {
    const { measure } = await harness($, on, {}, { stored: { help: true } })

    await measure(10)
    const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const texts = (await pane.findAll({ type: 'Text' })).map(one => one.text)

    expect([texts.includes(' '), texts.includes('')]).toEqual([true, false])
    await pane.unmount()
  })

  test('[Success] When: the help is open ; Should: put a blank row between the help and the cards', async ($, on) => {
    const { measure } = await harness($, on, {}, { stored: { help: true } })

    await measure(10)
    const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const texts = (await pane.findAll({ type: 'Text' })).map(one => one.text.trimEnd())
    const last = texts.indexOf('/config  rows of this mod')

    expect(texts.slice(last, last + 5)).toEqual(['/config  rows of this mod', '/config', '  rows of this mod', '', 'this session'])
    await pane.unmount()
  })

  test('[Success] When: the help is closed ; Should: start the cards right under the title', async ($, on) => {
    const { measure } = await harness($, on)

    await measure(10)
    const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const texts = (await pane.findAll({ type: 'Text' })).map(one => one.text.trimEnd())

    expect(texts.slice(0, 3)).toEqual(['know-your-limits', 'this session', 'this session'])
    await pane.unmount()
  })

  test('[Success] When: the pane reads the breakdown ; Should: draw where a fresh session starts and whether auto-compact is on', async ($, on) => {
    const world: { usage: ReturnType<Hook<'session.usage'>> } = { usage: { value: { startedAt: NOW, context: { window: 1_000_000, percent: 10 }, rateLimits: [] } } }
    const { logs } = await harness($, on, { 'session.usage': (_, e) => (e.breakdown === undefined ? { value: { startedAt: NOW, context: { window: 1_000_000, percent: 10 }, rateLimits: [] } } : world.usage) })

    for (const row of [
      {
        name: '[Success] When: the breakdown is read ; Should: draw its fresh figure and the auto-compact row',
        usage: { value: { startedAt: NOW, context: { window: 1_000_000, percent: 10, breakdown: PROBE }, rateLimits: [] } },
        fresh: 'fresh     starts at 6% (63k)',
        hint: 'auto-compact on, see /config',
        logs: [],
      },
      {
        name: '[Success] When: the breakdown says auto-compact is off ; Should: draw no auto-compact row',
        usage: { value: { startedAt: NOW, context: { window: 1_000_000, percent: 10, breakdown: PROBE_OFF }, rateLimits: [] } },
        fresh: 'fresh     starts at 6% (63k)',
        hint: undefined,
        logs: [],
      },
      {
        name: '[Success] When: the breakdown is absent ; Should: draw n/a and log nothing',
        usage: { value: { startedAt: NOW, context: { window: 1_000_000, percent: 10 }, rateLimits: [] } },
        fresh: 'fresh     n/a',
        hint: undefined,
        logs: [],
      },
      {
        name: '[Fail] When: the breakdown read fails ; Should: draw n/a and log it',
        usage: { deny: 'breakdown down' },
        fresh: 'fresh     n/a',
        hint: undefined,
        logs: ['know-your-limits: the context breakdown could not be read: HooksError: know-your-limits: $.session.usage: breakdown down'],
      },
    ] satisfies { name: string; usage: ReturnType<Hook<'session.usage'>>; fresh: string; hint: string | undefined; logs: string[] }[]) {
      const seen = logs.length

      world.usage = row.usage
      const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })

      expect((await pane.find({ type: 'Text', text: /^fresh/ }))?.text.trimEnd(), row.name).toBe(row.fresh)
      expect((await pane.find({ type: 'Text', text: /^auto-compact/ }))?.text.trimEnd(), row.name).toBe(row.hint)
      expect(about(logs.slice(seen), ['know-your-limits: the context breakdown']), row.name).toEqual(row.logs)
      await pane.unmount()
    }
  })

  test('[Success] When: the band draws ; Should: draw only the compact row', async ($, on) => {
    const { measure } = await harness($, on)

    await measure(10)
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect(await labelOf(band, 'panel')).toBe('[details]')
    await band.press({ key: 'panel' })

    expect(await band.find({ type: 'Text', text: /^level/ })).toBeUndefined()
    expect(await band.find({ type: 'Text', text: 'know-your-limits' })).toBeUndefined()
    expect(await band.find({ type: 'Text', text: 'Context is ok at 10%.' })).toBeUndefined()
    expect(await band.find({ type: 'Text', text: '●○○○' })).toBeDefined()
    await band.unmount()
  })
})

test('the band yields to a survey', async ($, on) => {
  const { measure } = await harness($, on)

  await measure(50)
  const band = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, hasSurvey: true } })

  expect(await band.find({ type: 'Text', text: /●/ })).toBeUndefined()
  await band.unmount()
})

const LIMIT_80 = 'know-your-limits: context full 80%: stop now and start a fresh session'

const gate = async (
  $: Engine,
  on: On,
  answers: (string | Promise<string>)[] = [],
  surfaces: RenderSurface[] | 'broken' = ['terminal'],
  over: Overrides = {},
  stored: Record<string, unknown> = {},
) => {
  const asked: string[] = []
  const labels: string[] = []
  const ran: string[] = []

  on('ui.toast', () => ({ value: undefined }))
  const { logs, clock, store } = await simulate(
    $,
    on,
    {
      'tool.call': async (_, e) => {
        if (e.tool !== 'AskUserQuestion') {
          ran.push(e.tool_use_id ?? e.tool)

          return { result: {} }
        }

        const question = e.questions[0]?.question ?? ''
        asked.push(question)
        labels.push(...(e.questions[0]?.options.map(option => option.label) ?? []))
        const answer = await (answers.shift() ?? 'Continue')

        return answer === 'dismiss'
          ? { deny: 'dismissed' }
          : { result: { questions: e.questions, answers: { [question]: answer } } }
      },
      'session.surfaces': () => {
        if (surfaces === 'broken') {
          return { deny: 'api changed' }
        }

        return { value: surfaces }
      },
      ...over,
    },
    { stored, start: { cwd: '/', surface: surfaces === 'broken' ? 'terminal' : surfaces[0] ?? null, isInteractive: false } },
  )

  const measure = (percent: number, rateLimits: SessionRateLimit[] = []) =>
    $.session.measure({ context: { window: 1_000_000, percent }, rateLimits, changed: ['context'] })
  const call = (id: string, agentId?: string) =>
    $.tool.call({ tool: 'Bash', command: 'ls', tool_use_id: id, agentId })

  return { asked, labels, ran, logs, measure, call, clock, store }
}

test('ask confirms once per level', async ($, on) => {
  const { asked, labels, ran, measure, call } = await gate($, on, ['Continue'])

  await measure(80)
  await call('a')
  await call('b')

  expect(asked).toHaveLength(1)
  expect(asked[0]).toContain(LIMIT_80)
  expect(asked[0]).toContain('Block tools until this level changes?')
  expect(labels).toEqual(['Continue', 'Block', 'Continue, and turn asks off'])
  expect(ran).toEqual(['a', 'b'])
})

test('the Block answer blocks until the next transition', async ($, on) => {
  const { ran, measure, call } = await gate($, on, ['Block'])

  await measure(80)
  const first = await call('a')
  const second = await call('b')
  await measure(50)
  await call('c')

  expect(first.deny).toContain(LIMIT_80)
  expect(second.deny).toContain(LIMIT_80)
  expect(ran).toEqual(['c'])
})

test('a rise to another ask level asks again', async ($, on) => {
  const { asked, measure, call } = await gate($, on, ['Continue', 'Continue'])
  const hot = [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(2.5 * HOUR) }]

  await measure(10, hot)
  await call('a')
  await measure(80, hot)
  await call('b')

  expect(asked).toHaveLength(2)
})

test('[Success] When: a level blocks and the person keeps it ; Should: ask once and refuse every call', { options: { context_full_action: 'block' } }, async ($, on) => {
  const { asked, labels, ran, measure, call } = await gate($, on, ['Keep blocked'])

  await measure(80)
  const got = [await call('a'), await call('b')]

  expect(got.map(one => one.deny)).toEqual([LIMIT_80, LIMIT_80])
  expect(asked).toEqual([`${LIMIT_80}\nTools are blocked until this level changes.`])
  expect(labels).toEqual(['Keep blocked', 'Turn asks off'])
  expect(ran).toEqual([])
})

test('[Success] When: the question of a level that blocks is closed ; Should: refuse this call and the next with no other question', { options: { context_full_action: 'block' } }, async ($, on) => {
  const { asked, ran, measure, call } = await gate($, on, ['dismiss'])

  await measure(80)
  const got = [await call('a'), await call('b')]

  expect(got.map(one => one.deny)).toEqual([LIMIT_80, LIMIT_80])
  expect(asked).toHaveLength(1)
  expect(ran).toEqual([])
})

test('[Success] When: a level that blocks ends and comes back ; Should: ask again', { options: { context_full_action: 'block' } }, async ($, on) => {
  const { asked, ran, measure, call } = await gate($, on, ['Keep blocked', 'Keep blocked'])

  await measure(80)
  await call('a')
  await measure(50)
  await call('b')
  await measure(80)
  await call('c')

  expect(asked).toHaveLength(2)
  expect(ran).toEqual(['b'])
})

test('[Success] When: the person types a text at a level that blocks ; Should: refuse the call with the text and ask again at the next one', { options: { context_full_action: 'block' } }, async ($, on) => {
  const { asked, ran, measure, call } = await gate($, on, ['commit first', 'Keep blocked'])

  await measure(80)
  const got = [await call('a'), await call('b')]

  expect(got.map(one => one.deny)).toEqual(['know-your-limits: this call did not run. The person answered: commit first', LIMIT_80])
  expect(asked).toHaveLength(2)
  expect(ran).toEqual([])
})

test('[Success] When: a level blocks and no surface can ask ; Should: refuse with no question', { options: { context_full_action: 'block' } }, async ($, on) => {
  const { asked, ran, measure, call } = await gate($, on, [], [])

  await measure(80)

  expect((await call('a')).deny).toBe(LIMIT_80)
  expect(asked).toEqual([])
  expect(ran).toEqual([])
})

describe('the question of a level that blocks while another level moves', () => {
  const HOT_NOW = [{ kind: 'five_hour', percentUsed: 63, resetsAt: resetIn(2.5 * HOUR) }]
  const rows: { name: string; options: Record<string, string>; before: SessionRateLimit[]; after: SessionRateLimit[]; answers: string[]; asked: number }[] = [
    { name: '[Success] When: a pace level that asks starts and ends beside it ; Should: ask once', options: { context_full_action: 'block' }, before: [], after: HOT_NOW, answers: ['Keep blocked'], asked: 1 },
    { name: '[Success] When: a pace level that blocks starts beside it ; Should: ask once more for the new level', options: { context_full_action: 'block', pace_hot_action: 'block' }, before: [], after: HOT_NOW, answers: ['Keep blocked', 'Keep blocked'], asked: 2 },
    { name: '[Success] When: another level that blocks ends beside it ; Should: ask once', options: { context_full_action: 'block', pace_hot_action: 'block' }, before: HOT_NOW, after: [], answers: ['Keep blocked'], asked: 1 },
    { name: '[Success] When: a Block at a level that asks is followed by a level that blocks ; Should: ask for the level that blocks', options: { pace_hot_action: 'block' }, before: [], after: HOT_NOW, answers: ['Block', 'Keep blocked'], asked: 2 },
  ]

  for (const row of rows) {
    test(row.name, { options: row.options }, async ($, on) => {
      const { asked, ran, measure, call } = await gate($, on, row.answers)

      await measure(80, row.before)
      await call('a')
      await measure(80, row.after)
      await call('b')
      await measure(80, row.after)
      await call('c')

      expect(asked).toHaveLength(row.asked)
      expect(ran).toEqual([])
    })
  }

  test('[Success] When: a level that asks starts while the question is open ; Should: take the answer and ask nothing more', { options: { context_full_action: 'block' } }, async ($, on) => {
    const open = deferred()
    const { asked, ran, measure, call, clock } = await gate($, on, [open.promise])

    await measure(80)
    const waiting = call('a')
    await clock.advance(1)
    await measure(80, HOT_NOW)
    open.resolve('Keep blocked')
    await waiting
    await call('b')

    expect(asked).toHaveLength(1)
    expect(ran).toEqual([])
  })

  const slow: { name: string; key: 'store.get' | 'session.surfaces' }[] = [
    { name: '[Success] When: the level starts to block while the choice is read ; Should: ask the question of the block and refuse', key: 'store.get' },
    { name: '[Success] When: the level starts to block while the surfaces are read ; Should: ask the question of the block and refuse', key: 'session.surfaces' },
  ]

  for (const row of slow) {
    test(row.name, { options: { pace_over_action: 'block' } }, async ($, on) => {
      const door = deferred()
      const held = { key: '' }
      const wait = async (key: string): Promise<void> => {
        if (held.key === key) {
          held.key = ''
          await door.promise
        }
      }
      const { asked, ran, measure, call, clock } = await gate($, on, ['dismiss'], ['terminal'], {
        'store.get': async (_, e) => {
          if (e.key === 'asksOff') {
            await wait('store.get')
          }

          return { value: undefined }
        },
        'session.surfaces': async () => {
          await wait('session.surfaces')

          return { value: ['terminal'] }
        },
      })

      await measure(80)
      held.key = row.key
      const waiting = call('a')
      await clock.advance(1)
      await measure(80, OVERRUN)
      door.resolve('read')
      await waiting

      expect(asked).toHaveLength(1)
      expect(asked[0]).toContain('Tools are blocked until this level changes.')
      expect(ran).toEqual([])
    })
  }

  test('[Success] When: a call comes while a reading that starts a block is kept ; Should: ask once in all', { options: { pace_over_action: 'block' } }, async ($, on) => {
    const door = deferred()
    const held = { now: false }
    on('state.set', async (_, e, next) => {
      if (held.now && e.key === 'levels') {
        held.now = false
        await door.promise
      }

      return next(e)
    })
    const { asked, ran, measure, call, clock } = await gate($, on, ['Keep blocked', 'Keep blocked'])

    await measure(10)
    held.now = true
    const reading = measure(10, OVERRUN)
    await clock.advance(1)
    const waiting = call('a')
    await clock.advance(1)
    door.resolve('kept')
    await Promise.all([reading, waiting])
    await call('b')

    expect(asked).toHaveLength(1)
    expect(ran).toEqual([])
  })
})

describe('asks off', () => {
  test('[Success] When: the person continues and turns asks off ; Should: run this call and later levels with no question, and store the choice', async ($, on) => {
    const { asked, ran, measure, call, store } = await gate($, on, ['Continue, and turn asks off'])

    await measure(80)
    await call('a')
    await measure(80, OVERRUN)
    await call('b')

    expect(asked).toHaveLength(1)
    expect(ran).toEqual(['a', 'b'])
    expect(store.asksOff).toBe(true)
  })

  test('[Success] When: the person turns asks off at a level that blocks ; Should: run this call and the next', { options: { context_full_action: 'block' } }, async ($, on) => {
    const { asked, ran, measure, call, store } = await gate($, on, ['Turn asks off'])

    await measure(80)
    await call('a')
    await call('b')

    expect(asked).toHaveLength(1)
    expect(ran).toEqual(['a', 'b'])
    expect(store.asksOff).toBe(true)
  })

  test('[Success] When: two calls wait on one question that turns asks off ; Should: run both and ask once', async ($, on) => {
    const open = deferred()
    const { asked, ran, measure, call, clock } = await gate($, on, [open.promise])

    await measure(80)
    const waiting = [call('a'), call('b')]
    await clock.advance(1)
    open.resolve('Continue, and turn asks off')
    await Promise.all(waiting)

    expect(asked).toHaveLength(1)
    expect(ran.sort()).toEqual(['a', 'b'])
  })

  test('[Success] When: the level changes while the question is open and the person turns asks off ; Should: run the call and ask nothing more', async ($, on) => {
    const open = deferred()
    const { asked, ran, measure, call, clock, store } = await gate($, on, [open.promise])

    await measure(80)
    const waiting = call('a')
    await clock.advance(1)
    await measure(80, OVERRUN)
    open.resolve('Continue, and turn asks off')
    await waiting

    expect(asked).toHaveLength(1)
    expect(ran).toEqual(['a'])
    expect(store.asksOff).toBe(true)
  })

  test('[Success] When: asks were off before the session started ; Should: ask nothing and still tell Claude the level', async ($, on) => {
    const contexts: unknown[] = []
    const keepContext: Overrides = {
      'prompt.submit': (_, e) => {
        contexts.push(e.context)

        return { text: e.text }
      },
    }
    const { asked, ran, measure, call } = await gate($, on, [], ['terminal'], keepContext, { asksOff: true })

    await measure(80)
    await call('a')

    expect(asked).toEqual([])
    expect(ran).toEqual(['a'])
    await submit($, 'hi')

    expect(contexts).toEqual([[LIMIT_80]])
  })

  test('[Success] When: asks were off before a session that no surface draws ; Should: run the calls of a level that blocks', { options: { context_full_action: 'block' } }, async ($, on) => {
    const { ran, measure, call } = await gate($, on, [], [], {}, { asksOff: true })

    await measure(80)
    await call('a')

    expect(ran).toEqual(['a'])
  })

  test('[Success] When: another session turns asks off and on after a Block here ; Should: run the call while they are off and ask again after', async ($, on) => {
    const { asked, ran, measure, call, store } = await gate($, on, ['Block', 'Continue'])

    await measure(80)
    await call('a')
    store.asksOff = true
    await call('b')
    store.asksOff = false
    await call('c')

    expect(asked).toHaveLength(2)
    expect(ran).toEqual(['b', 'c'])
  })

  test('[Success] When: asks go off and on after a Continue ; Should: keep the Continue', async ($, on) => {
    const { asked, ran, measure, call, store } = await gate($, on, ['Continue'])

    await measure(80)
    await call('a')
    store.asksOff = true
    await call('b')
    store.asksOff = false
    await call('c')

    expect(asked).toHaveLength(1)
    expect(ran).toEqual(['a', 'b', 'c'])
  })

  test('[Fail] When: the stored choice cannot be read ; Should: ask as usual and log it', async ($, on) => {
    const { asked, ran, logs, measure, call } = await gate($, on, ['Continue'], ['terminal'], { 'store.get': (_, e) => (e.key === 'asksOff' ? { deny: 'disk busy' } : { value: undefined }) })

    await measure(80)
    await call('a')

    expect(asked).toHaveLength(1)
    expect(ran).toEqual(['a'])
    expect(logs).toContain('know-your-limits: the choice to turn asks off could not be read: HooksError: know-your-limits: $.store.get: disk busy')
  })

  const NO_WRITE: Overrides = { 'store.set': (_, e) => (e.key === 'asksOff' ? { deny: 'disk full' } : { value: undefined }) }
  const NOT_STORED = 'know-your-limits: the choice to turn asks off could not be stored: HooksError: know-your-limits: $.store.set: disk full'

  test('[Fail] When: the person continues and turns asks off but it cannot be stored ; Should: count as Continue and log it', async ($, on) => {
    const { asked, ran, logs, measure, call } = await gate($, on, ['Continue, and turn asks off', 'Block'], ['terminal'], NO_WRITE)

    await measure(80)
    await call('a')
    await call('b')

    expect(asked).toHaveLength(1)
    expect(ran).toEqual(['a', 'b'])
    expect(logs).toContain(NOT_STORED)
  })

  test('[Fail] When: the person turns asks off at a level that blocks but it cannot be stored ; Should: refuse the call and ask again at the next one', { options: { context_full_action: 'block' } }, async ($, on) => {
    const { asked, ran, logs, measure, call } = await gate($, on, ['Turn asks off', 'Keep blocked'], ['terminal'], NO_WRITE)

    await measure(80)
    const got = [await call('a'), await call('b')]

    expect(got.map(one => one.deny)).toEqual([LIMIT_80, LIMIT_80])
    expect(asked).toHaveLength(2)
    expect(ran).toEqual([])
    expect(logs).toContain(NOT_STORED)
  })

  test('[Fail] When: the guard fails at a level that blocks while asks are off ; Should: run the call', { options: { pace_over_action: 'block' } }, async ($, on) => {
    const broken = { now: false }
    on('state.get', (_, e, next) =>
      broken.now && e.key === 'reading' ? { value: { value: { context: 10, rateLimits: 5 }, version: 1 } } : next(e),
    )
    const { ran, measure, call } = await gate($, on, [], ['terminal'], {}, { asksOff: true })

    await measure(10, [{ kind: 'five_hour', percentUsed: 81, resetsAt: resetIn(2.5 * HOUR) }])
    broken.now = true
    const got = await call('a')

    expect(got.deny).toBeUndefined()
    expect(ran).toEqual(['a'])
  })

  test('[Success] When: the bell is pressed twice after a Block ; Should: turn asks off, turn them on, and ask again', async ($, on) => {
    const { asked, ran, measure, call, store } = await gate($, on, ['Block', 'Continue'])

    await measure(80)
    await call('a')
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect([await labelOf(band, 'asks'), (await band.find({ type: 'Text', text: '\u{F009A}' }))?.props.color]).toEqual(['asks on', 'subtle'])
    await band.press({ key: 'asks' })
    expect([await labelOf(band, 'asks'), (await band.find({ type: 'Text', text: '\u{F009B}' }))?.props.color, store.asksOff]).toEqual(['asks off', 'warning', true])
    await band.press({ key: 'asks' })
    expect([await labelOf(band, 'asks'), store.asksOff]).toEqual(['asks on', false])
    await call('b')
    await band.unmount()

    expect(asked).toHaveLength(2)
    expect(ran).toEqual(['b'])
  })

  test('[Fail] When: the bell is pressed and the choice cannot be stored ; Should: keep asks on and log it', async ($, on) => {
    const { logs, measure } = await gate($, on, [], ['terminal'], NO_WRITE)

    await measure(10)
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await band.press({ key: 'asks' })

    expect(await labelOf(band, 'asks')).toBe('asks on')
    expect(logs).toContain(NOT_STORED)
    await band.unmount()
  })

  test('[Success] When: another session changes the choice ; Should: draw the other bell after the next reading', async ($, on) => {
    const { measure, store } = await gate($, on)

    await measure(10)
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
    store.asksOff = true
    await measure(11)

    expect(await labelOf(band, 'asks')).toBe('asks off')
    await band.unmount()
  })

  test('[Success] When: the asks button of the panel is pressed ; Should: turn asks off and on and name each in the footer', async ($, on) => {
    const { measure, store } = await gate($, on)

    await measure(10)
    const panel = await $.ui.mount({ ...PANE, surface: 'terminal' })

    expect([await labelOf(panel, 'asks'), (await panel.find({ key: 'asks' }))?.props.hotkey]).toEqual(['asks on', 'a'])
    await panel.press({ key: 'asks' })
    expect([await labelOf(panel, 'asks'), store.asksOff]).toEqual(['asks off', true])
    await panel.press({ key: 'asks' })
    expect([await labelOf(panel, 'asks'), store.asksOff]).toEqual(['asks on', false])
    await panel.unmount()
  })

  test('[Success] When: the panel is narrow ; Should: still draw the asks button', async ($, on) => {
    const { measure, store } = await gate($, on)

    await measure(10)
    const panel = await $.ui.mount({ ...PANE, surface: 'terminal', props: { ...PANE.props, bodyColumns: 24 } })
    await panel.press({ key: 'asks' })

    expect(store.asksOff).toBe(true)
    await panel.unmount()
  })

  test('[Success] When: asks are turned on again at the same level ; Should: ask a new question', async ($, on) => {
    const { asked, ran, measure, call, store } = await gate($, on, ['Continue, and turn asks off', 'Block'])

    await measure(80)
    await call('a')
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await band.press({ key: 'asks' })
    await call('b')
    await band.unmount()

    expect(asked).toHaveLength(2)
    expect(ran).toEqual(['a'])
    expect(store.asksOff).toBe(false)
  })

  test('[Success] When: an old question turns asks off while a newer one is open ; Should: keep the newer question for the next call', async ($, on) => {
    const old = deferred()
    const newer = deferred()
    const { asked, ran, measure, call, clock, store } = await gate($, on, [old.promise, newer.promise])

    await measure(80)
    const first = call('a')
    await clock.advance(1)
    await measure(80, OVERRUN)
    const second = call('b')
    await clock.advance(1)
    old.resolve('Continue, and turn asks off')
    await first
    store.asksOff = false
    const third = call('c')
    await clock.advance(1)
    newer.resolve('Continue')
    await Promise.all([second, third])

    expect(asked).toHaveLength(2)
    expect(ran.sort()).toEqual(['a', 'b', 'c'])
  })

  test('[Success] When: asks were off before the session started ; Should: draw the off bell before any reading', async ($, on) => {
    await gate($, on, [], ['terminal'], {}, { asksOff: true })
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect(await labelOf(band, 'asks')).toBe('asks off')
    await band.unmount()
  })

  test('[Success] When: the stored choice is not true or false ; Should: keep asks on', async ($, on) => {
    const { asked, measure, call } = await gate($, on, ['Continue'], ['terminal'], {}, { asksOff: 'yes' })

    await measure(80)
    await call('a')

    expect(asked).toHaveLength(1)
  })

  test('[Success] When: the bell is pressed after a Block while a call reads the surfaces ; Should: run the call with no question', async ($, on) => {
    const door = deferred()
    const held = { now: false }
    const { asked, ran, measure, call, clock } = await gate($, on, ['Block'], ['terminal'], {
      'session.surfaces': async () => {
        if (held.now) {
          held.now = false
          await door.promise
        }

        return { value: ['terminal'] }
      },
    })

    await measure(80)
    await call('a')
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
    held.now = true
    const waiting = call('b')
    await clock.advance(1)
    await band.press({ key: 'asks' })
    door.resolve('read')
    await waiting
    await band.unmount()

    expect(asked).toHaveLength(1)
    expect(ran).toEqual(['b'])
  })

  const unsaved: { name: string; key: string; turnOff: boolean }[] = [
    { name: '[Fail] When: the reading that ends a Block cannot store its figures ; Should: store the end at the next reading', key: 'reading', turnOff: false },
    { name: '[Fail] When: the reading that ends a Block cannot store the levels ; Should: store the end at the next reading', key: 'levels', turnOff: false },
    { name: '[Fail] When: the end of a Block cannot be stored as asks go off ; Should: store it at the next reading', key: 'grant', turnOff: true },
  ]

  for (const row of unsaved) {
    test(row.name, async ($, on) => {
      const refuse = { key: '' }
      const kept: Record<string, unknown> = {}
      on('state.set', (_, e, next) => {
        if (e.key === refuse.key) {
          return { deny: 'disk busy' }
        }

        kept[e.key] = e.value

        return next(e)
      })
      const { measure, call, store } = await gate($, on, ['Block'])
      const read = (percent: number) => measure(percent).then(() => undefined, () => undefined)

      await measure(80)
      await call('a')
      store.asksOff = row.turnOff
      refuse.key = row.key
      await call('b')
      await read(row.turnOff ? 80 : 50)
      refuse.key = ''
      await read(row.turnOff ? 80 : 50)

      expect([kept.grant, kept.answered]).toEqual([
        { shape: 'grant-2', value: 'pending' },
        { shape: 'answered-1', value: { context: null, pace: {} } },
      ])
    })
  }

  test('[Success] When: the bell ends a Block ; Should: store the end for a mod loaded again', async ($, on) => {
    const kept: Record<string, unknown> = {}
    on('state.set', (_, e, next) => {
      kept[e.key] = e.value

      return next(e)
    })
    const { measure, call } = await gate($, on, ['Block'])

    await measure(80)
    await call('a')

    expect(kept.grant).toEqual({ shape: 'grant-2', value: 'blocked' })

    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await band.press({ key: 'asks' })
    await band.unmount()

    expect(kept.grant).toEqual({ shape: 'grant-2', value: 'pending' })
  })

  const lost: { name: string; key: string; log: string }[] = [
    { name: '[Fail] When: the bell cannot be drawn again ; Should: log it and still run the call', key: 'asksOff', log: 'know-your-limits: the asks button could not be drawn again: HooksError: know-your-limits: $.state.set: disk busy' },
    { name: '[Fail] When: the end of a Block cannot be kept ; Should: log it and still run the call', key: 'grant', log: 'know-your-limits: the end of the block could not be kept: HooksError: know-your-limits: $.state.set: disk busy' },
  ]

  for (const row of lost) {
    test(row.name, async ($, on) => {
      const refuse = { key: '' }
      on('state.set', (_, e, next) => (e.key === refuse.key ? { deny: 'disk busy' } : next(e)))
      const { ran, logs, measure, call, store } = await gate($, on, ['Block'])

      await measure(80)
      await call('a')
      refuse.key = row.key
      store.asksOff = true
      await call('b')

      expect(ran).toEqual(['b'])
      expect(logs).toContain(row.log)
    })
  }

  test('[Success] When: readings come and the choice does not change ; Should: write the drawn choice no more', async ($, on) => {
    const writes: string[] = []
    on('state.set', (_, e, next) => {
      writes.push(e.key)

      return next(e)
    })
    const { measure } = await gate($, on)

    await measure(10)
    await measure(11)

    expect(writes.filter(key => key === 'asksOff')).toEqual([])
  })

  test('[Fail] When: the guard fails at a level that blocks while asks are off ; Should: say in the log that nothing blocks now', { options: { pace_over_action: 'block' } }, async ($, on) => {
    const broken = { now: false }
    on('state.get', (_, e, next) =>
      broken.now && e.key === 'reading' ? { value: { value: { context: 10, rateLimits: 5 }, version: 1 } } : next(e),
    )
    const { logs, measure, call } = await gate($, on, [], ['terminal'], {}, { asksOff: true })

    await measure(10, OVERRUN)
    broken.now = true
    await call('a')

    expect(logs).toContain('know-your-limits: its guard failed and nothing blocks now, so the call runs')
  })

  test('[Success] When: asks are off at a level that asks ; Should: keep the level, its color and the status', async ($, on) => {
    const { measure } = await gate($, on, [], ['terminal'], {}, { asksOff: true })

    await measure(80)
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect((await band.findAll({ type: 'Text', text: '●●●●' })).map(one => one.props.color)).toContain('error')
    expect((await band.find({ type: 'Text', text: '[details]' }))?.props.color).toBe('error')
    expect(String((await askStatus($)).result)).toContain('context: 80% used, level full')
    await band.unmount()
  })

  test('[Success] When: asks are off and the 5h window passes wake_at ; Should: still arm the reset timer', { options: { wake_at: 75 } }, async ($, on) => {
    const kept: Record<string, unknown> = {}
    on('state.set', (_, e, next) => {
      kept[e.key] = e.value

      return next(e)
    })
    const { measure } = await gate($, on, [], ['terminal'], {}, { asksOff: true })

    await measure(10, OVERRUN)

    expect(kept.armedFor).toMatchObject({ value: { used: 100 } })
  })

  test('[Success] When: a sign is long ; Should: cut the row before it and keep one space on each side', { options: { asks_on_symbol: 'asking' } }, async ($, on) => {
    const { measure } = await gate($, on)

    await measure(10)
    const band = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, bodyColumns: 20 } })

    expect(await band.find({ type: 'Text', text: '●○…' })).toBeDefined()
    expect((await band.findAll({ type: 'Text' })).map(one => one.text).join('')).toContain('asking [details]')
    await band.unmount()
  })

  test('[Success] When: the signs are set ; Should: draw them on the row', { options: { asks_on_symbol: 'on', asks_off_symbol: 'off' } }, async ($, on) => {
    const { measure } = await gate($, on)

    await measure(10)
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect(await band.find({ type: 'Text', text: 'on' })).toBeDefined()
    await band.press({ key: 'asks' })
    expect(await band.find({ type: 'Text', text: 'off' })).toBeDefined()
    await band.unmount()
  })
})

test('AskUserQuestion is never gated', { options: { context_full_action: 'block' } }, async ($, on) => {
  const { asked, measure } = await gate($, on)

  await measure(80)
  const got = await $.tool.call({
    tool: 'AskUserQuestion',
    questions: [{ question: 'Go on?', header: 'Go', options: [{ label: 'Yes', description: 'go on' }, { label: 'No', description: 'stop' }], multiSelect: false }],
  })

  expect(got.deny).toBeUndefined()
  expect(asked).toEqual(['Go on?'])
})

test('subagent calls pass', { options: { context_full_action: 'block' } }, async ($, on) => {
  const { ran, measure, call } = await gate($, on)

  await measure(80)
  await call('a', 'agent-1')

  expect(ran).toEqual(['a'])
})

test('a session no surface draws never asks', async ($, on) => {
  const { asked, ran, measure, call } = await gate($, on, [], [])

  await measure(80)
  await call('a')

  expect(asked).toEqual([])
  expect(ran).toEqual(['a'])
})

test('a dismissed ask lets the call run and asks again', async ($, on) => {
  const { asked, ran, measure, call } = await gate($, on, ['dismiss', 'Continue'])

  await measure(80)
  const first = await call('a')
  await call('b')

  expect(first.deny).toBeUndefined()
  expect(asked).toHaveLength(2)
  expect(ran).toEqual(['a', 'b'])
})

test('parallel calls share one ask', async ($, on) => {
  const { asked, ran, measure, call } = await gate($, on, ['Continue'])

  await measure(80)
  await Promise.all([call('a'), call('b')])

  expect(asked).toHaveLength(1)
  expect(ran.sort()).toEqual(['a', 'b'])
})

type TimerSetup = { armed?: { seed: Armed } | { raw: unknown }; submit?: 'broken' | { drop: string }; windows?: SessionRateLimit[]; down?: { now: boolean }; promptCache?: SessionPromptCache; breakdown?: SessionContextBreakdown }

const timer = async ($: Engine, on: On, setup: TimerSetup = {}) => {
  const { armed, submit, down = { now: false } } = setup
  const windows = setup.windows ?? [{ kind: 'five_hour', percentUsed: 3, resetsAt: resetIn(5 * HOUR) }]
  const toasts: string[] = []
  const prompts: string[] = []

  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })

  const stored = armed === undefined ? undefined : 'raw' in armed ? armed.raw : { shape: 'armed-2', value: armed.seed }
  let isWritten = false
  let kept: unknown
  let replay: unknown

  on('state.get', (_, e, next) => {
    if (replay !== undefined && e.key === 'armedFor') {
      const value = replay

      replay = undefined

      return { value: { value, version: 0 } }
    }

    if (isWritten || stored === undefined || e.key !== 'armedFor') {
      return next(e)
    }

    return { value: { value: stored, version: 0 } }
  })

  on('state.set', (_, e, next) => {
    if (e.key === 'armedFor') {
      isWritten = true
    }

    if (e.key === 'armedFor' && (e.value as { value: unknown }).value !== null) {
      kept = e.value
    }

    return next(e)
  })

  const { clock, logs } = await simulate($, on, {
    'prompt.submit': (_, e) => {
      if (submit === 'broken') {
        throw new Error('host gone')
      }

      if (submit !== undefined) {
        return { drop: submit.drop }
      }

      prompts.push(e.text)

      return { text: e.text }
    },
    'session.usage': () =>
      down.now
        ? { deny: 'usage down' }
        : { value: { startedAt: NOW, context: { window: 1_000_000, percent: 20, breakdown: setup.breakdown }, rateLimits: windows, promptCache: setup.promptCache } },
  })

  const restart = () => {
    replay = kept

    return $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  }

  const measure = (percentUsed: number, resetsAt: string) =>
    $.session.measure({
      context: { window: 1_000_000, percent: 20 },
      rateLimits: [{ kind: 'five_hour', percentUsed, resetsAt }],
      changed: ['rateLimits'],
    })

  return { toasts, prompts, clock, logs, measure, restart }
}

test('[Success] When: the 5h window passes wake_at ; Should: arm the timer and wake at the reset', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, toasts, clock, measure } = await timer($, on)

  await measure(80, resetIn(HOUR))
  await clock.advance(HOUR + 60_000)

  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('5h window reset')
  expect(prompts[0]).toContain('context  20%  ok <35%')
  expect(toasts).toEqual([])
})

test('[Success] When: the timer wakes while auto-compact is on ; Should: send the reading with no auto-compact line', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock, measure } = await timer($, on, { breakdown: PROBE })

  await measure(80, resetIn(HOUR))
  await clock.advance(HOUR + 60_000)

  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('context  20%  ok <35%')
  expect(prompts[0]).not.toContain('auto-compact')
})

test('one timer per reset', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock, measure } = await timer($, on)

  await measure(80, resetIn(HOUR))
  await measure(81, resetIn(HOUR))
  await clock.advance(HOUR + 60_000)

  expect(prompts).toHaveLength(1)
})

test('wake_at 0 never arms', { options: { wake_at: 0 } }, async ($, on) => {
  const { prompts, clock, measure } = await timer($, on)

  await measure(99, resetIn(HOUR))
  await clock.advance(HOUR + 60_000)

  expect(prompts).toEqual([])
})

test('below wake_at never arms', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock, measure } = await timer($, on)

  await measure(74, resetIn(HOUR))
  await clock.advance(HOUR + 60_000)

  expect(prompts).toEqual([])
})

const ARMED = resetIn(HOUR / 2)
const HOT = [{ kind: 'five_hour', percentUsed: 80, resetsAt: ARMED }]

test('[Success] When: a reload finds the timer armed ; Should: re-arm and wake once', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock } = await timer($, on, { armed: { seed: { resetsAt: ARMED, used: 80 } }, windows: HOT })

  await clock.advance(HOUR / 2 + 60_000)

  expect(prompts).toHaveLength(1)
})

test('[Success] When: resetsAt moves 30 s later after arming ; Should: keep the armed timer and wake once', { options: { wake_at: 75 } }, async ($, on) => {
  const windows: SessionRateLimit[] = [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(HOUR) }]
  const { prompts, clock, measure } = await timer($, on, { windows })

  await measure(80, resetIn(HOUR))
  windows[0] = { kind: 'five_hour', percentUsed: 81, resetsAt: resetIn(HOUR + 30_000) }
  await measure(81, resetIn(HOUR + 30_000))
  await clock.advance(HOUR + 60_000 - 1)
  expect(prompts).toEqual([])
  await clock.advance(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: resetsAt moves 30 s earlier after arming ; Should: keep the armed timer and wake once', { options: { wake_at: 75 } }, async ($, on) => {
  const windows: SessionRateLimit[] = [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(HOUR) }]
  const { prompts, clock, measure } = await timer($, on, { windows })

  await measure(80, resetIn(HOUR))
  windows[0] = { kind: 'five_hour', percentUsed: 81, resetsAt: resetIn(HOUR - 30_000) }
  await measure(81, resetIn(HOUR - 30_000))
  await clock.advance(HOUR + 60_000 - 1)
  expect(prompts).toEqual([])
  await clock.advance(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: resetsAt moves exactly reset_jitter_minutes later after arming ; Should: keep the armed timer and wake once', { options: { wake_at: 75 } }, async ($, on) => {
  const windows: SessionRateLimit[] = [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(HOUR) }]
  const { prompts, clock, measure } = await timer($, on, { windows })

  await measure(80, resetIn(HOUR))
  windows[0] = { kind: 'five_hour', percentUsed: 81, resetsAt: resetIn(HOUR + 5 * 60_000) }
  await measure(81, resetIn(HOUR + 5 * 60_000))
  await clock.advance(HOUR + 6 * 60_000 - 1)
  expect(prompts).toEqual([])
  await clock.advance(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: resetsAt moves more than reset_jitter_minutes ; Should: re-arm for the new reset', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock, measure } = await timer($, on)
  const moved = HOUR + 6 * 60_000

  await measure(80, resetIn(HOUR))
  await measure(81, resetIn(moved))
  await clock.advance(moved + 60_000 - 1)
  expect(prompts).toEqual([])
  await clock.advance(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: a reload sees the armed reset moved within the jitter ; Should: stay armed and wake once', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock } = await timer($, on, {
    armed: { seed: { resetsAt: ARMED, used: 80 } },
    windows: [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(HOUR / 2 + 30_000) }],
  })

  await clock.advance(HOUR / 2 + 60_000)

  expect(prompts).toHaveLength(1)
})

test('[Success] When: a reload comes after the armed time but before a later reset within the jitter ; Should: stay armed and wake once after the real reset', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock } = await timer($, on, {
    armed: { seed: { resetsAt: resetIn(-30_000), used: 80 } },
    windows: [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(2 * 60_000) }],
  })

  await clock.advance(3 * 60_000 - 1)
  expect(prompts).toEqual([])
  await clock.advance(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: a reload comes before the armed time and after an earlier reset within the jitter ; Should: stay armed and wake once', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock } = await timer($, on, {
    armed: { seed: { resetsAt: resetIn(30_000), used: 80 } },
    windows: [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(-30_000) }],
  })

  await clock.advance(90_000 - 1)
  expect(prompts).toEqual([])
  await clock.advance(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: the usage read fails inside the wake ; Should: let the next reading arm the timer again', { options: { wake_at: 75 } }, async ($, on) => {
  const down = { now: false }
  const { prompts, clock, logs, measure } = await timer($, on, { down })

  await measure(80, resetIn(HOUR))
  down.now = true
  await clock.advance(HOUR + 60_000)
  down.now = false
  expect(logs.filter(text => text.includes('wake failed') && text.includes('usage down'))).toHaveLength(1)
  await measure(81, resetIn(HOUR + 3 * 60_000))
  await clock.advance(3 * 60_000 - 1)
  expect(prompts).toEqual([])
  await clock.advance(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: the timer fires while the current reset is the same reset and still ahead ; Should: re-arm for it and send no prompt yet', { options: { wake_at: 75 } }, async ($, on) => {
  const windows: SessionRateLimit[] = [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(HOUR) }]
  const { prompts, clock, measure } = await timer($, on, { windows })

  await measure(80, resetIn(HOUR))
  windows[0] = { kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(HOUR + 3 * 60_000) }
  await clock.advance(HOUR + 60_000)
  expect(prompts).toEqual([])
  await clock.advance(3 * 60_000)
  expect(prompts).toHaveLength(1)
})

test('a drawn session asks even when not interactive', async ($, on) => {
  const { asked, measure, call } = await gate($, on, ['Continue'], ['desktop'])

  await measure(80)
  await call('a')

  expect(asked).toHaveLength(1)
})

test('an alert level does not ask again', async ($, on) => {
  const { asked, ran, measure, call } = await gate($, on, ['Continue', 'Continue'])
  const tight = [{ kind: 'five_hour', percentUsed: 66, resetsAt: resetIn(2 * HOUR) }]

  await measure(80)
  await call('a')
  await measure(80, tight)
  await call('b')
  await measure(80)
  await call('c')

  expect(asked).toHaveLength(1)
  expect(ran).toEqual(['a', 'b', 'c'])
})

const deferred = () => {
  let resolve: (answer: string) => void = () => {}
  const promise = new Promise<string>(done => {
    resolve = done
  })

  return { promise, resolve }
}

const OVERRUN = [{ kind: 'five_hour', percentUsed: 100, resetsAt: resetIn(2.5 * HOUR) }]

test('an answer to an old level does not decide a new one', async ($, on) => {
  const open = deferred()
  const { asked, ran, measure, call } = await gate($, on, [open.promise, 'Continue'])

  await measure(80)
  const waiting = call('a')
  await measure(80, OVERRUN)
  open.resolve('Continue')
  await waiting

  expect(asked).toHaveLength(2)
  expect(asked[1]).toContain('pace over')
  expect(ran).toEqual(['a'])
})

const heldBy = (text: string) => `know-your-limits: this call did not run. The person answered: ${text}`

test('[Success] When: the person types another answer ; Should: hold the call, give Claude the text and ask again at the next one', async ($, on) => {
  const { asked, ran, measure, call } = await gate($, on, ['  maybe later  ', 'Continue'])

  await measure(80)
  const first = await call('a')
  await call('b')
  await call('c')

  expect(first.deny).toBe(heldBy('maybe later'))
  expect(asked).toHaveLength(2)
  expect(ran).toEqual(['b', 'c'])
})

test('[Success] When: two calls wait on a question that gets a typed text ; Should: refuse both and ask once', async ($, on) => {
  const open = deferred()
  const { asked, ran, measure, call, clock } = await gate($, on, [open.promise])

  await measure(80)
  const waiting = [call('a'), call('b')]
  await clock.advance(1)
  open.resolve('stop')
  const got = await Promise.all(waiting)

  expect(got.map(one => one.deny)).toEqual([heldBy('stop'), heldBy('stop')])
  expect(asked).toHaveLength(1)
  expect(ran).toEqual([])
})

test('[Success] When: the level changes while the question is open and the person types a text ; Should: hold the call with the text', async ($, on) => {
  const open = deferred()
  const { asked, ran, measure, call, clock } = await gate($, on, [open.promise])

  await measure(80)
  const waiting = call('a')
  await clock.advance(1)
  await measure(80, OVERRUN)
  open.resolve('commit first')

  expect((await waiting).deny).toBe(heldBy('commit first'))
  expect(asked).toHaveLength(1)
  expect(ran).toEqual([])
})

test('[Success] When: the person answers with a blank text ; Should: run the call and ask again at the next one', async ($, on) => {
  const { asked, ran, measure, call } = await gate($, on, ['   ', 'Continue'])

  await measure(80)
  const first = await call('a')
  await call('b')

  expect(first.deny).toBeUndefined()
  expect(asked).toHaveLength(2)
  expect(ran).toEqual(['a', 'b'])
})

test('[Success] When: an old question gets a typed text while a newer one is open ; Should: keep the newer question for the next call', async ($, on) => {
  const old = deferred()
  const newer = deferred()
  const { asked, ran, measure, call, clock } = await gate($, on, [old.promise, newer.promise])

  await measure(80)
  const first = call('a')
  await clock.advance(1)
  await measure(80, OVERRUN)
  const second = call('b')
  await clock.advance(1)
  old.resolve('stop')

  expect((await first).deny).toBe(heldBy('stop'))

  const third = call('c')
  await clock.advance(1)
  newer.resolve('Continue')
  await Promise.all([second, third])

  expect(asked).toHaveLength(2)
  expect(ran.sort()).toEqual(['b', 'c'])
})

const STORED_LIMIT = {
  context: { ladder: 'context', level: { name: 'full', at: 75, action: 'block' }, value: 80 },
  pace: null,
}

test('a value stored under another shape reads as no level', { options: { context_full_action: 'block' } }, async ($, on) => {
  on('state.get', (_, e, next) =>
    e.key === 'levels' ? { value: { value: STORED_LIMIT, version: 0 } } : next(e),
  )
  const { ran, call } = await gate($, on)

  const got = await call('a')

  expect(got.deny).toBeUndefined()
  expect(ran).toEqual(['a'])
})

test('a failing guard with no known level lets the call run', async ($, on) => {
  on('state.get', (_, e, next) =>
    e.key === 'levels' ? { value: { value: { shape: 'levels-1', value: null }, version: 0 } } : next(e),
  )
  const { ran, call } = await gate($, on)

  const got = await call('a')

  expect(got.deny).toBeUndefined()
  expect(ran).toEqual(['a'])
})

test('a malformed value under the same shape lets the call run', async ($, on) => {
  on('state.get', (_, e, next) =>
    e.key === 'levels'
      ? { value: { value: { shape: 'levels-2', value: { context: 'bad', pace: null } }, version: 0 } }
      : next(e),
  )
  const { ran, logs, call } = await gate($, on)

  await call('a')

  expect(ran).toEqual(['a'])
  expect(logs.some(text => text.includes('stored levels are unreadable'))).toBe(true)
})

test('a failing guard while an ask level is active lets the call run', async ($, on) => {
  const { ran, measure, call } = await gate($, on, [], 'broken')

  await measure(80)
  const got = await call('a')

  expect(got.deny).toBeUndefined()
  expect(ran).toEqual(['a'])
})

test('a failing guard while block is on keeps tools blocked', { options: { pace_over_action: 'block' } }, async ($, on) => {
  const broken = { now: false }
  on('state.get', (_, e, next) =>
    broken.now && e.key === 'reading' ? { value: { value: { context: 10, rateLimits: 5 }, version: 1 } } : next(e),
  )
  const { ran, measure, call } = await gate($, on)

  await measure(10, [{ kind: 'five_hour', percentUsed: 81, resetsAt: resetIn(2.5 * HOUR) }])
  broken.now = true
  const got = await call('a')

  expect(got.deny).toBe('know-your-limits: its guard failed while block was on, so tools stay blocked. Try again, or run /plugin disable know-your-limits.')
  expect(ran).toEqual([])
})

test('levels stored under the old names are dropped', async ($, on) => {
  on('state.get', (_, e, next) =>
    e.key === 'levels'
      ? { value: { value: { shape: 'levels-1', value: { context: { ladder: 'context', level: { name: 'critical', at: 65, action: 'ask' }, value: 66 }, pace: null } }, version: 1 } }
      : next(e),
  )
  const { asked, ran, call } = await gate($, on)

  await call('a')

  expect(asked).toEqual([])
  expect(ran).toEqual(['a'])
})

test('the command marks a window that reset since the last reading', async ($, on) => {
  await simulate($, on, { 'ui.open': UNPLACED, 'session.usage': usage(20, [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(-60_000) }]) })

  const { text } = await run($)

  expect(text).toContain('5h reset, no reading since')
  expect(text).not.toContain('80%')
})

test('the command labels a young window by its length', async ($, on) => {
  await simulate($, on, { 'ui.open': UNPLACED, 'session.usage': usage(20, [{ kind: 'five_hour', percentUsed: 3, resetsAt: resetIn(4.8 * HOUR) }]) })

  const { text } = await run($)

  expect(text).toContain('5h       3%   pace n/a')
  expect(text).toContain('out ·')
})

test('[Success] When: the 5h window stands at 99% with the defaults ; Should: arm no timer', async ($, on) => {
  const { prompts, clock, measure } = await timer($, on)

  await measure(99, resetIn(HOUR))
  await clock.advance(HOUR + 60_000)

  expect(prompts).toEqual([])
})

test('a reset already past never arms', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock, measure } = await timer($, on)

  await measure(80, resetIn(-60_000))
  await clock.advance(HOUR)

  expect(prompts).toEqual([])
})

test('a failed wake is logged', { options: { wake_at: 75 } }, async ($, on) => {
  const { clock, logs, measure } = await timer($, on, { submit: 'broken' })

  await measure(80, resetIn(HOUR))
  await clock.advance(HOUR + 60_000)

  expect(logs.some(text => text.includes('wake failed'))).toBe(true)
})

test('[Success] When: the wake prompt enters ; Should: log no wake line', { options: { wake_at: 75 } }, async ($, on) => {
  const { clock, logs, measure, prompts } = await timer($, on)

  await measure(80, resetIn(HOUR))
  await clock.advance(HOUR + 60_000)

  expect(prompts).toHaveLength(1)
  expect(about(logs, ['know-your-limits: wake'])).toEqual([])
})

test('[Fail] When: the wake prompt is dropped ; Should: log the reason at debug', { options: { wake_at: 75 } }, async ($, on) => {
  const { clock, logs, measure } = await timer($, on, { submit: { drop: 'host gone' } })

  await measure(80, resetIn(HOUR))
  await clock.advance(HOUR + 60_000)

  expect(about(logs, ['know-your-limits: wake'])).toEqual(['know-your-limits: wake dropped: host gone'])
})

test('[Success] When: a reload comes under a raised wake_at ; Should: drop the timer', { options: { wake_at: 90 } }, async ($, on) => {
  const { prompts, clock } = await timer($, on, { armed: { seed: { resetsAt: ARMED, used: 80 } }, windows: HOT })

  await clock.advance(HOUR)

  expect(prompts).toEqual([])
})

test('[Success] When: a reload comes after a reset but before its wake ; Should: wake once', { options: { wake_at: 75 } }, async ($, on) => {
  const past = resetIn(-30_000)
  const { prompts, clock } = await timer($, on, {
    armed: { seed: { resetsAt: past, used: 80 } },
    windows: [{ kind: 'five_hour', percentUsed: 80, resetsAt: past }],
  })

  await clock.advance(HOUR)

  expect(prompts).toHaveLength(1)
})

test('[Success] When: a reload comes once the wake of a past reset is due ; Should: drop the timer', { options: { wake_at: 75 } }, async ($, on) => {
  const past = resetIn(-60_000)
  const { prompts, clock } = await timer($, on, {
    armed: { seed: { resetsAt: past, used: 80 } },
    windows: [{ kind: 'five_hour', percentUsed: 80, resetsAt: past }],
  })

  await clock.advance(HOUR)

  expect(prompts).toHaveLength(0)
})

test('[Success] When: no five_hour reading comes at start and the stored reset is ahead ; Should: wake once after the reset', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock } = await timer($, on, { armed: { seed: { resetsAt: ARMED, used: 80 } }, windows: [] })

  await clock.advance(HOUR / 2 + 60_000 - 1)
  expect(prompts).toEqual([])
  await clock.advance(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: no reading comes at start and wake_at is above the stored use ; Should: send no prompt', { options: { wake_at: 90 } }, async ($, on) => {
  const { prompts, clock } = await timer($, on, { armed: { seed: { resetsAt: ARMED, used: 80 } }, windows: [] })

  await clock.advance(HOUR)

  expect(prompts).toEqual([])
})

test('[Success] When: the usage read fails at start ; Should: log it, keep the stored timer and wake once', { options: { wake_at: 75 } }, async ($, on) => {
  const down = { now: true }
  const { prompts, clock, logs } = await timer($, on, { armed: { seed: { resetsAt: ARMED, used: 80 } }, down })

  down.now = false
  await clock.advance(HOUR / 2 + 60_000)

  expect(logs.filter(text => text.includes('usage read at session start failed') && text.includes('usage down'))).toHaveLength(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: no reading comes at start and the stored wake is already due ; Should: send no prompt', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock } = await timer($, on, { armed: { seed: { resetsAt: resetIn(-60_000), used: 80 } }, windows: [] })

  await clock.advance(HOUR)

  expect(prompts).toEqual([])
})

test('[Success] When: the start reading already shows a new 5h window ; Should: wake once and prompt', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock } = await timer($, on, {
    armed: { seed: { resetsAt: resetIn(-30_000), used: 80 } },
    windows: [{ kind: 'five_hour', percentUsed: 3, resetsAt: resetIn(5 * HOUR) }],
  })

  await clock.advance(HOUR)

  expect(prompts).toHaveLength(1)
})

test('[Success] When: the stored armed value has the old string form ; Should: read it as unarmed and send no prompt', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock } = await timer($, on, { armed: { raw: ARMED }, windows: HOT })

  await clock.advance(HOUR)

  expect(prompts).toEqual([])
})

test('[Success] When: wake_at is 0 and a timer is stored ; Should: drop it and send no prompt', { options: { wake_at: 0 } }, async ($, on) => {
  const { prompts, clock } = await timer($, on, { armed: { seed: { resetsAt: ARMED, used: 80 } }, windows: [] })

  await clock.advance(HOUR)

  expect(prompts).toEqual([])
})

test('[Success] When: the stored wake is due but the same reset now reads later ; Should: wake once after the later reset', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock } = await timer($, on, {
    armed: { seed: { resetsAt: resetIn(-120_000), used: 80 } },
    windows: [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(60_000) }],
  })

  await clock.advance(2 * 60_000 - 1)
  expect(prompts).toEqual([])
  await clock.advance(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: the stored wake is due and only a seven_day reading matches its reset ; Should: send no prompt', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock } = await timer($, on, {
    armed: { seed: { resetsAt: resetIn(-120_000), used: 80 } },
    windows: [{ kind: 'seven_day', percentUsed: 80, resetsAt: resetIn(60_000) }],
  })

  await clock.advance(HOUR)

  expect(prompts).toEqual([])
})

test('[Success] When: the stored wake is due and the start reading shows a new 5h window ; Should: send no prompt', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock } = await timer($, on, {
    armed: { seed: { resetsAt: resetIn(-120_000), used: 80 } },
    windows: [{ kind: 'five_hour', percentUsed: 3, resetsAt: resetIn(5 * HOUR) }],
  })

  await clock.advance(HOUR)

  expect(prompts).toEqual([])
})

test('[Success] When: a start drops the stored timer and a later reading shows the same reset past wake_at ; Should: arm and wake once', { options: { wake_at: 90 } }, async ($, on) => {
  const { prompts, clock, measure } = await timer($, on, { armed: { seed: { resetsAt: ARMED, used: 80 } }, windows: [] })

  await measure(95, ARMED)
  await clock.advance(HOUR / 2 + 60_000)

  expect(prompts).toHaveLength(1)
})

test('[Success] When: a start re-arms the stored timer and a later start follows ; Should: keep its use and wake once', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock, restart } = await timer($, on, { armed: { seed: { resetsAt: ARMED, used: 80 } }, windows: [] })

  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  await restart()
  await clock.advance(HOUR / 2 + 60_000)

  expect(prompts).toHaveLength(1)
})

test('[Success] When: a reading arms the timer and a start follows with no reading ; Should: keep the use it armed with and wake once', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock, measure, restart } = await timer($, on, { windows: [] })

  await measure(80, resetIn(HOUR))
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  await restart()
  await clock.advance(HOUR + 60_000)

  expect(prompts).toHaveLength(1)
})

test('[Success] When: the wake re-arms for the same reset and a start follows with no reading ; Should: keep the use it re-armed with and wake once', { options: { wake_at: 75 } }, async ($, on) => {
  const windows: SessionRateLimit[] = [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(HOUR) }]
  const { prompts, clock, measure, restart } = await timer($, on, { windows })

  await measure(80, resetIn(HOUR))
  windows[0] = { kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(HOUR + 3 * 60_000) }
  await clock.advance(HOUR + 60_000)
  windows.length = 0
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  await restart()
  await clock.advance(3 * 60_000)

  expect(prompts).toHaveLength(1)
})

test('a clear cancels the timer', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock, measure } = await timer($, on)

  await measure(80, resetIn(HOUR))
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  await clock.advance(HOUR + 60_000)

  expect(prompts).toEqual([])
})

test('another end keeps the timer', { options: { wake_at: 75 } }, async ($, on) => {
  const { prompts, clock, measure } = await timer($, on)

  await measure(80, resetIn(HOUR))
  await $.session.end({ reason: 'other', sessionId: 's1', resume: { id: 's1' } })
  await clock.advance(HOUR + 60_000)

  expect(prompts).toHaveLength(1)
})

test('[Success] When: an old forecast value sits in the store ; Should: leave it unread and log nothing', async ($, on) => {
  const old: { value: unknown } = { value: undefined }
  const { logs } = await simulate($, on, { 'ui.open': UNPLACED,
    'session.usage': usage(10, [{ kind: 'five_hour', percentUsed: 81, resetsAt: resetIn(2.5 * HOUR) }]),
    'store.get': (_, e) => ({ value: e.key === 'forecast' ? old.value : undefined }),
  })

  for (const row of [
    {
      name: '[Success] When: the old forecast has its old shape ; Should: leave it unread and log nothing',
      value: { five_hour: { at: NOW - 60_000, used: 81, resetsAt: resetIn(2.5 * HOUR), rate: 1 / HOUR } },
    },
    { name: '[Success] When: the old forecast is a string ; Should: leave it unread and log nothing', value: 'x' },
    { name: '[Success] When: the old forecast is an empty map ; Should: leave it unread and log nothing', value: {} },
  ] satisfies { name: string; value: unknown }[]) {
    old.value = row.value
    logs.length = 0
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

    const { text } = await run($)

    expect(about(logs, ['know-your-limits: its stored']), row.name).toEqual([])
    expect(text, row.name).toContain('out 35m')
  }
})

test('[Success] When: the stored burst samples are not samples ; Should: log them as unreadable and start empty', async ($, on) => {
  const { logs } = await simulate($, on, { 'session.usage': usage(10, []) }, { stored: { samples: 'x' } })

  expect(logs).toContain('know-your-limits: its stored burst samples are unreadable: "x"')
})

test('[Success] When: a stored value cannot be read at start ; Should: log it and start from the default', async ($, on) => {
  const failing = { key: '' }
  const { logs } = await simulate($, on, {
    'session.usage': usage(10, []),
    'store.get': (_, e) => {
      if (e.key === failing.key) {
        return { deny: 'disk down' }
      }

      return { value: undefined }
    },
  })

  for (const row of [
    {
      name: '[Success] When: the stored burst samples cannot be read ; Should: log it as unreadable by the store',
      key: 'samples',
      log: 'know-your-limits: its stored burst samples could not be read: HooksError: know-your-limits: $.store.get: disk down',
    },
    {
      name: '[Success] When: the stored burst state cannot be read ; Should: log it as unreadable by the store',
      key: 'burst',
      log: 'know-your-limits: its stored burst state could not be read: HooksError: know-your-limits: $.store.get: disk down',
    },
  ] satisfies { name: string; key: string; log: string }[]) {
    failing.key = row.key
    logs.length = 0
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

    expect(logs, row.name).toContain(row.log)
  }
})

const MIN = 60_000
const R5 = resetIn(2.5 * HOUR)

const startWith = async ($: Engine, on: On, live: { context: number; used: number }, stored?: Record<string, unknown>) => {
  const { clock, logs, store } = await simulate(
    $,
    on,
    {
      'session.usage': () => ({
        value: {
          startedAt: NOW,
          context: { window: 1_000_000, percent: live.context },
          rateLimits: [{ kind: 'five_hour', percentUsed: live.used, resetsAt: R5 }],
        },
      }),
    },
    { stored },
  )
  const tool = async (context: number, used: number, after = 0) => {
    live.context = context
    live.used = used
    await clock.advance(after)

    return $.classic.PostToolUse({ tool_name: 'Read', tool_input: {}, tool_response: {}, tool_use_id: `t${context}-${used}` })
  }

  return { store, logs, tool }
}

const SPIKE_SAMPLES = { five_hour: { resetsAt: R5, samples: [{ at: NOW - 10 * MIN, used: 20 }] } }
const LIT_5H = { isOn: true, belowSince: null, litAt: NOW - 2 * MIN, told: { at: NOW - MIN, value: 60 / HOUR } }
const BURST_5H = 'know-your-limits: 5h burst, 60% per hour over the last 20 minutes'
const PACE_5H = 'know-your-limits: 5h pace over +114%, out in 1h10: start nothing new, finish the current step, then pause'

test('only the usage part of the burst state is stored', async ($, on) => {
  const { store, tool } = await startWith($, on, { context: 30, used: 20 })

  await tool(40, 20)
  await tool(51, 30, 10 * MIN)

  const kept = store.burst as { latches: Record<string, unknown>; held: Record<string, unknown> }

  expect(Object.keys(kept.latches)).toEqual(['five_hour'])
  expect(kept.latches.five_hour).toMatchObject({ isOn: true })
  expect(kept.held.context).toBeUndefined()
})

test('[Success] When: a window sits below every pace level ; Should: keep no level for it in the stored burst state', async ($, on) => {
  const { store, tool } = await startWith($, on, { context: 30, used: 30 })

  await tool(30, 30)

  expect((store.burst as { held: Record<string, unknown> }).held).toEqual({})
})

test('[Success] When: a stored usage burst is lit at a restart ; Should: stay quiet about the burst', async ($, on) => {
  const { tool } = await startWith($, on, { context: 30, used: 30 }, { samples: SPIKE_SAMPLES, burst: { latches: { five_hour: LIT_5H }, held: {} } })

  const ran = await tool(30, 30)

  expect(ran.additionalContext).toEqual([PACE_5H])
})

test('[Success] When: a stored usage burst is dark at a restart ; Should: light it', async ($, on) => {
  const { tool } = await startWith($, on, { context: 30, used: 30 }, { samples: SPIKE_SAMPLES, burst: { latches: {}, held: {} } })

  const ran = await tool(30, 30)

  expect(ran.additionalContext).toEqual([`${PACE_5H}\n${BURST_5H}`])
})

test('[Success] When: a reading lights the 5h burst ; Should: set the pace level of that same reading from the burst rate', async ($, on) => {
  const { tool } = await startWith($, on, { context: 30, used: 25 })

  await tool(30, 25)
  const ran = await tool(30, 40, 20 * MIN)

  expect(ran.additionalContext).toEqual([
    'know-your-limits: 5h pace hot +63%, out in 1h20: show the pace and ask before starting long work\nknow-your-limits: 5h burst, 45% per hour over the last 20 minutes',
  ])
})

test('a new session tells its own context burst', { options: { context_warm_at: 45 } }, async ($, on) => {
  const stored = { latches: { context: { isOn: true, belowSince: null, litAt: 1, told: { at: 2, value: 11 } } }, held: { context: 'warm' } }
  const { tool } = await startWith($, on, { context: 30, used: 1 }, { burst: stored })

  await tool(30, 1)
  const ran = await tool(41, 1)

  expect(ran.additionalContext).toEqual(['know-your-limits: context burst, up 11% in the last 1 tool call'])
})

test('[Success] When: one reading at 10% and then three parallel tool results at 30% ; Should: tell one context burst line with the right tool-call count', async ($, on) => {
  const fill = { now: 10 }

  await harness($, on, { 'session.usage': () => ({ value: { startedAt: NOW, context: { window: 1_000_000, percent: fill.now }, rateLimits: [] } }) })
  await toolResult($, 't1')
  fill.now = 30

  const ran = await Promise.all([toolResult($, 't2'), toolResult($, 't3'), toolResult($, 't4')])

  expect(ran.flatMap(one => one.additionalContext ?? [])).toEqual(['know-your-limits: context burst, up 20% in the last 1 tool call'])
})

test('[Success] When: one reading throws while two more wait ; Should: run the next readings and pass the error to the caller', async ($, on) => {
  const gets = { held: 0 }

  on('state.get', (_, e, next) => {
    if (e.key !== 'held') {
      return next(e)
    }

    gets.held += 1

    return gets.held === 1 ? { deny: 'disk busy' } : next(e)
  })
  const { logs } = await harness($, on, { 'session.usage': usage(50, []) })

  const ran = await Promise.all([toolResult($, 't1'), toolResult($, 't2'), toolResult($, 't3')])

  expect(logs.filter(text => text.includes('disk busy'))).toHaveLength(1)
  expect(ran.flatMap(one => one.additionalContext ?? [])).toEqual([WARM_50])
})

test('[Success] When: a stored margin holds the 7d level at a restart ; Should: keep it warm', async ($, on) => {
  await simulate($, on, { 'ui.open': UNPLACED, 'session.usage': usage(10, [{ kind: 'seven_day', percentUsed: 54, resetsAt: resetIn(84 * HOUR) }]) }, { stored: { burst: { latches: {}, held: { seven_day: 'warm' } } } })

  const { text } = await run($)

  expect(text).toContain('7d       54%  pace +17%  warm')
})

test('[Success] When: no margin is stored at a restart ; Should: drop the 7d level to ok', async ($, on) => {
  await simulate($, on, { 'ui.open': UNPLACED, 'session.usage': usage(10, [{ kind: 'seven_day', percentUsed: 54, resetsAt: resetIn(84 * HOUR) }]) }, { stored: { burst: { latches: {}, held: {} } } })

  const { text } = await run($)

  expect(text).toContain('7d       54%  pace +17%  ok')
})

test('a failed store write is tried again on the next reading', async ($, on) => {
  const writes: unknown[] = []
  const fill = { fails: true }
  const { logs } = await simulate($, on, {
    'session.usage': usage(10, [{ kind: 'five_hour', percentUsed: 30, resetsAt: R5 }]),
    'store.set': (_, e) => {
      if (e.key === 'burst') {
        writes.push(e.value)

        if (fill.fails) {
          fill.fails = false

          return { deny: 'disk busy' }
        }
      }

      return { value: undefined }
    },
  })
  const result = (id: string) =>
    $.classic.PostToolUse({ tool_name: 'Read', tool_input: {}, tool_response: {}, tool_use_id: id })

  await result('t1')
  await result('t2')
  await result('t3')

  expect(writes).toHaveLength(2)
  expect(logs.filter(text => text.includes('the burst state could not be stored') && text.includes('disk busy'))).toHaveLength(1)
})

test('a broken stored burst state is ignored and logged', async ($, on) => {
  const { logs } = await startWith($, on, { context: 30, used: 1 }, { burst: { latches: 'x' } })

  expect(logs).toContain('know-your-limits: its stored burst state is unreadable: {"latches":"x"}')
})

test('[Success] When: a stored lit burst has no lit time, as an older version wrote it ; Should: log it once as unreadable and start dark', async ($, on) => {
  const burst = { latches: { five_hour: { isOn: LIT_5H.isOn, belowSince: LIT_5H.belowSince, told: LIT_5H.told } }, held: {} }
  const { logs, tool } = await startWith($, on, { context: 30, used: 30 }, { samples: SPIKE_SAMPLES, burst })

  const ran = await tool(30, 30)

  expect(about(logs, ['know-your-limits: its stored burst state'])).toEqual([`know-your-limits: its stored burst state is unreadable: ${JSON.stringify(burst)}`])
  expect(ran.additionalContext).toEqual([`${PACE_5H}\n${BURST_5H}`])
})

const A = 'agentaaa1111'
const B = 'agentbbb2222'

const two = (value: number): string => String(value).padStart(2, '0')
const hhmm = (ms: number): string => `${two(new Date(ms).getHours())}:${two(new Date(ms).getMinutes())}`

const agent = (id: string, name: string, extra: Partial<AgentInfo> = {}): AgentInfo => ({
  id,
  name,
  description: `${name} task`,
  type: 'general-purpose',
  status: 'completed',
  kind: 'local_agent',
  taskStatus: 'completed',
  label: 'a progress summary',
  startTime: NOW - 30 * MIN,
  cwd: '/',
  tokenCount: 150_000,
  tokenSamples: [],
  hasRow: true,
  lastRequest: { at: NOW - MIN, model: 'claude-opus-5-5', cacheTtl: '5m' },
  ...extra,
})

const output = (output_tokens: number): TurnUsage => ({
  input_tokens: 0,
  output_tokens,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  model: 'claude-opus-5-5',
})

const toMain = (agentId: string, parentAgentId?: string): AgentReportInput => ({
  agentId,
  parentAgentId,
  subagentType: 'general-purpose',
  provider: { plugin: 'engine', tier: 'core' },
  status: 'completed',
  text: 'done',
})

type Step =
  | { list: AgentInfo[] | 'broken' }
  | { edit: string | null; tool?: 'Edit' | 'Read' }
  | { report: AgentReportInput; isConsumed?: boolean }
  | { advance: number }
  | { lists: number }
  | { send: string; answer: ToolCallResult }

const warmA = (context: string, began: string, until: number) =>
  `know-your-limits: resume impl-a (agentaa): cheaper than a fresh agent (${context} context, under the ${began} it began editing at; cache warm until ${hhmm(until)}).`

type NoteRow = { name: string; options: PluginOptions; steps: Step[]; expected: AgentReportResult[]; fail: { logs: string[] } | undefined }

describe('the resume note', () => {
  const subjects = ['know-your-limits: the implementer', 'know-your-limits: the resume note']
  const rows: NoteRow[] = [
    {
      name: '[Success] When: an implementer reports to the main conversation with a warm cache ; Should: append its warm note after a blank line',
      options: {},
      steps: [{ list: [agent(A, 'impl-a')] }, { edit: A }, { report: toMain(A) }],
      expected: [{ text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Success] When: a second edit comes at a larger context ; Should: keep the context of the first edit as began',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a')] },
        { edit: A },
        { list: [agent(A, 'impl-a', { tokenCount: 200_000 })] },
        { edit: A },
        { report: toMain(A) },
      ],
      expected: [
        {
          text: `done\n\nknow-your-limits: resume impl-a (agentaa) before ${hhmm(NOW + 4 * MIN)} only: after that a fresh agent is cheaper (200k context, past the 150k it began editing at).`,
        },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: the implementer has usage entries ; Should: take its output off the context',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', { tokenCount: 160_000, usage: [output(10_000)] })] }, { edit: A }, { report: toMain(A) }],
      expected: [{ text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Success] When: a non-implementer reports ; Should: append the note of the idle implementer',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'reviewer-b')] },
        { edit: A },
        { edit: B, tool: 'Read' },
        { report: toMain(A) },
        { report: toMain(B) },
      ],
      expected: [{ text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }, { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Success] When: the agent is missing from the agent list at its first edit ; Should: record no entry',
      options: {},
      steps: [{ list: [] }, { edit: A }, { list: [agent(A, 'impl-a')] }, { report: toMain(A) }],
      expected: [{ text: 'done' }],
      fail: undefined,
    },
    {
      name: '[Success] When: another hook consumed the report ; Should: append nothing',
      options: {},
      steps: [{ list: [agent(A, 'impl-a')] }, { edit: A }, { report: toMain(A), isConsumed: true }],
      expected: [{ consumed: 'kept' }],
      fail: undefined,
    },
    {
      name: '[Success] When: the report is for another agent ; Should: append no note but refresh the reporting entry',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'reviewer-b')] },
        { edit: A },
        { report: toMain(A, B) },
        { report: toMain(B) },
      ],
      expected: [{ text: 'done' }, { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Success] When: agents_note is off ; Should: deliver the report text unchanged',
      options: { agents_note: false },
      steps: [{ list: [agent(A, 'impl-a')] }, { edit: A }, { report: toMain(A) }],
      expected: [{ text: 'done' }],
      fail: undefined,
    },
    {
      name: '[Success] When: a main-conversation edit ; Should: record no entry',
      options: {},
      steps: [{ list: [agent(A, 'impl-a')] }, { edit: null }, { report: toMain(A) }],
      expected: [{ text: 'done' }],
      fail: undefined,
    },
    {
      name: '[Success] When: another implementer is still running ; Should: give it no line',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(B) },
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b', { status: 'running' })] },
        { advance: MIN },
        { report: toMain(A) },
      ],
      expected: [
        { text: 'done\n\nknow-your-limits: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ' + hhmm(NOW + 4 * MIN) + ').' },
        { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: another implementer waits on its own agent ; Should: give it no line',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(B) },
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b', { status: 'waiting' })] },
        { advance: MIN },
        { report: toMain(A) },
      ],
      expected: [
        { text: 'done\n\nknow-your-limits: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ' + hhmm(NOW + 4 * MIN) + ').' },
        { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: another implementer is listed as idle ; Should: give its line after the newest',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(B) },
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b', { status: 'idle' })] },
        { advance: MIN },
        { report: toMain(A) },
      ],
      expected: [
        { text: `done\n\nknow-your-limits: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).` },
        { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}\nknow-your-limits: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).` },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: another implementer is listed as failed ; Should: give its line after the newest',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(B) },
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b', { status: 'failed' })] },
        { advance: MIN },
        { report: toMain(A) },
      ],
      expected: [
        { text: `done\n\nknow-your-limits: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).` },
        { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}\nknow-your-limits: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).` },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: another implementer is listed as killed ; Should: give its line after the newest',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(B) },
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b', { status: 'killed' })] },
        { advance: MIN },
        { report: toMain(A) },
      ],
      expected: [
        { text: `done\n\nknow-your-limits: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).` },
        { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}\nknow-your-limits: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).` },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: another implementer is still pending ; Should: give it no line',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(B) },
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b', { status: 'pending' })] },
        { advance: MIN },
        { report: toMain(A) },
      ],
      expected: [
        { text: 'done\n\nknow-your-limits: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ' + hhmm(NOW + 4 * MIN) + ').' },
        { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: another implementer listed as done called a tool since its report ; Should: give it no line',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(B) },
        { advance: MIN },
        { edit: B, tool: 'Read' },
        { report: toMain(A) },
      ],
      expected: [
        { text: 'done\n\nknow-your-limits: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ' + hhmm(NOW + 4 * MIN) + ').' },
        { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: the main session sends to the idle implementer and the send is denied ; Should: keep its line',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'reviewer-b')] },
        { edit: A },
        { report: toMain(A) },
        { advance: MIN },
        { send: A, answer: { deny: 'refused' } },
        { report: toMain(B) },
      ],
      expected: [{ text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }, { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Success] When: the main session sends to the idle implementer and the send fails ; Should: keep its line',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'reviewer-b')] },
        { edit: A },
        { report: toMain(A) },
        { advance: MIN },
        { send: A, answer: { result: {}, isError: true } },
        { report: toMain(B) },
      ],
      expected: [{ text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }, { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Success] When: an idle implementer never reported ; Should: give it no line',
      options: {},
      steps: [{ list: [agent(A, 'impl-a'), agent(B, 'impl-b')] }, { edit: A }, { edit: B }, { report: toMain(A) }],
      expected: [{ text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Success] When: an older idle implementer is still warm ; Should: give its line after the newest',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(B) },
        { advance: MIN },
        { report: toMain(A) },
      ],
      expected: [
        { text: 'done\n\nknow-your-limits: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ' + hhmm(NOW + 4 * MIN) + ').' },
        {
          text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}\nknow-your-limits: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).`,
        },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: the reporting implementer is still listed as running ; Should: give it its line',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', { status: 'running' })] }, { edit: A }, { report: toMain(A) }],
      expected: [{ text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Success] When: the reporting implementer is gone from the agent list ; Should: keep its last numbers',
      options: {},
      steps: [{ list: [agent(A, 'impl-a')] }, { edit: A }, { report: toMain(A) }, { list: [] }, { advance: MIN }, { report: toMain(A) }],
      expected: [{ text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }, { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Success] When: an idle implementer is gone from the agent list ; Should: give it its line after the newest',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(B) },
        { list: [agent(A, 'impl-a')] },
        { advance: MIN },
        { report: toMain(A) },
      ],
      expected: [{ text: `done\n\nknow-your-limits: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).` }, { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}\nknow-your-limits: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).` }],
      fail: undefined,
    },
    {
      name: '[Success] When: the reporting implementer is gone from the agent list ; Should: still make it the newest',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(A) },
        { advance: MIN },
        { report: toMain(B) },
        { list: [] },
        { advance: MIN },
        { report: toMain(A) },
      ],
      expected: [
        { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` },
        { text: `done\n\nknow-your-limits: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).\n${warmA('150k', '150k', NOW + 4 * MIN)}` },
        { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}\nknow-your-limits: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).` },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: an implementer edits twice ; Should: read the agent list once',
      options: {},
      steps: [{ list: [agent(A, 'impl-a')] }, { edit: A }, { edit: A }, { lists: 1 }, { report: toMain(A) }],
      expected: [{ text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Fail] When: the agent list fails ; Should: run the call, deliver the report unchanged and log both',
      options: {},
      steps: [{ list: 'broken' }, { edit: A }, { report: toMain(A) }],
      expected: [{ text: 'done' }],
      fail: {
        logs: ['know-your-limits: the implementer could not be recorded: HooksError: know-your-limits: $.agent.list: list down', 'know-your-limits: the resume note could not be made: HooksError: know-your-limits: $.agent.list: list down'],
      },
    },
  ]

  for (const row of rows) {
    test(row.name, { options: row.options }, async ($, on) => {
      const listed: { now: AgentInfo[] | 'broken' } = { now: [] }
      const ran: string[] = []
      const consumes = { next: false }
      const got: AgentReportResult[] = []
      const edits: string[] = []
      const counted = { lists: 0 }
      const answers: { next: ToolCallResult } = { next: { result: {} } }

      const { clock, logs } = await simulate($, on, {
        'agent.list': () => {
          counted.lists += 1

          if (listed.now === 'broken') {
            return { deny: 'list down' }
          }

          return { value: listed.now }
        },
        'tool.call': (_, e) => {
          ran.push(e.tool_use_id ?? e.tool)

          return answers.next
        },
        'agent.report': (_, e) => (consumes.next ? { consumed: 'kept' } : { text: e.text }),
      })

      for (const [i, step] of row.steps.entries()) {
        if ('list' in step) {
          listed.now = step.list
        } else if ('edit' in step) {
          const id = `call-${i}`
          const agentId = step.edit ?? undefined

          edits.push(id)
          await (step.tool === 'Read'
            ? $.tool.call({ tool: 'Read', file_path: '/a.ts', tool_use_id: id, agentId })
            : $.tool.call({ tool: 'Edit', file_path: '/a.ts', old_string: 'a', new_string: 'b', tool_use_id: id, agentId }))
        } else if ('report' in step) {
          consumes.next = step.isConsumed === true
          got.push(await $.agent.report(step.report))
        } else if ('send' in step) {
          const id = `call-${i}`

          edits.push(id)
          answers.next = step.answer
          expect(await $.tool.call({ tool: 'SendMessage', to: step.send, message: 'go on', tool_use_id: id })).toEqual(step.answer)
          answers.next = { result: {} }
        } else if ('lists' in step) {
          expect(counted.lists).toBe(step.lists)
        } else {
          await clock.advance(step.advance)
        }
      }

      expect(ran).toEqual(edits)
      expect(got).toEqual(row.expected)
      expect(about(logs, subjects)).toEqual(row.fail?.logs ?? [])
    })
  }
})

type TickStep =
  | { endAfter: { event: 'state.get' | 'state.set'; key: string; times: number } }
  | { failAt: { key: string; times: number; before: { restart: true } | { report: string } } }
  | { list: AgentInfo[] }
  | { edit: string }
  | { call: string }
  | { send: unknown; from?: string; answer?: ToolCallResult }
  | { report: string }
  | { advance: number }
  | { end: true }
  | { start: true }
  | { look: true }
  | { count: true }
  | { refuse: { event: 'state.get' | 'state.set'; key: string } }
  | { allow: true }

type TickRow = { name: string; options: PluginOptions; steps: TickStep[]; segments: (string | null)[]; draws: number; writes: number; fail: { logs: string[] } | undefined }

const LEFT_3M12 = { lastRequest: { at: NOW - 108_000, model: 'claude-opus-5-5', cacheTtl: '5m' as const } }

describe('the resume segment over time', () => {
  const subjects = ['know-your-limits: the implementer', 'know-your-limits: the resume note', 'know-your-limits: the resumed agent', 'know-your-limits: the band', 'know-your-limits: the tool call']
  const rows: TickRow[] = [
    {
      name: '[Success] When: the bound of the idle implementer crosses two minutes ; Should: redraw the band once at each, one minute lower',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', LEFT_3M12)] },
        { edit: A },
        { report: A },
        { look: true },
        { count: true },
        { advance: 12_000 },
        { look: true },
        { advance: 1 },
        { look: true },
        { advance: 60_000 },
        { look: true },
      ],
      segments: ['⟲ <4m', '⟲ <4m', '⟲ <3m', '⟲ <2m'],
      draws: 2,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the idle implementer grew past the context it began editing at ; Should: draw the segment with its mark',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', LEFT_3M12)] },
        { edit: A },
        { list: [agent(A, 'impl-a', { ...LEFT_3M12, tokenCount: 200_000 })] },
        { report: A },
        { look: true },
        { count: true },
        { advance: 12_001 },
        { look: true },
      ],
      segments: ['⟲ <4m!', '⟲ <3m!'],
      draws: 1,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the cache of the idle implementer reaches its deadline ; Should: drop the segment then and redraw no more',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', { lastRequest: { at: NOW - 270_000, model: 'claude-opus-5-5', cacheTtl: '5m' } })] },
        { edit: A },
        { report: A },
        { look: true },
        { count: true },
        { advance: 30_000 },
        { look: true },
        { advance: 10 * MIN },
      ],
      segments: ['⟲ <1m', null],
      draws: 1,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the idle implementer calls a tool again ; Should: drop the segment and redraw no more',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { call: A }, { look: true }, { count: true }, { advance: 10 * MIN }],
      segments: ['⟲ <4m', null],
      draws: 0,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session resumes the idle implementer by its id ; Should: drop the segment and redraw no more',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { send: A }, { look: true }, { count: true }, { advance: 10 * MIN }],
      segments: ['⟲ <4m', null],
      draws: 0,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session resumes the idle implementer by its name ; Should: drop the segment and redraw no more',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { send: 'impl-a' }, { look: true }, { count: true }, { advance: 10 * MIN }],
      segments: ['⟲ <4m', null],
      draws: 0,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session resumes the idle implementer and the send is denied ; Should: keep the segment',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { count: true }, { send: A, answer: { deny: 'refused' } }, { look: true }],
      segments: ['⟲ <4m', '⟲ <4m'],
      draws: 0,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session resumes the idle implementer and the send fails ; Should: keep the segment',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { count: true }, { send: A, answer: { result: {}, isError: true } }, { look: true }],
      segments: ['⟲ <4m', '⟲ <4m'],
      draws: 0,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session resumes the idle implementer by its name with a ref suffix ; Should: drop the segment and redraw no more',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { send: 'impl-a [r1]' }, { look: true }, { count: true }, { advance: 10 * MIN }],
      segments: ['⟲ <4m', null],
      draws: 0,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session resumes the idle implementer by its id with a ref suffix ; Should: drop the segment and redraw no more',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { send: `${A} [r1]` }, { look: true }, { count: true }, { advance: 10 * MIN }],
      segments: ['⟲ <4m', null],
      draws: 0,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session resumes an implementer whose name holds brackets ; Should: drop the segment and redraw no more',
      options: {},
      steps: [{ list: [agent(A, 'fix [p2] impl', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { send: 'fix [p2] impl' }, { look: true }, { count: true }, { advance: 10 * MIN }],
      segments: ['⟲ <4m', null],
      draws: 0,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session sends to a name no implementer holds ; Should: keep the segment',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { count: true }, { send: 'reviewer-b' }, { look: true }],
      segments: ['⟲ <4m', '⟲ <4m'],
      draws: 0,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: a subagent sends to the idle implementer ; Should: keep the segment',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { advance: 1_000 }, { count: true }, { send: A, from: B }, { look: true }],
      segments: ['⟲ <4m'],
      draws: 0,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session sends a recipient that is not text ; Should: keep the segment',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { count: true }, { send: 42 }, { look: true }],
      segments: ['⟲ <4m', '⟲ <4m'],
      draws: 0,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Fail] When: the resume stamp write fails ; Should: log it, run the call and keep the segment',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', LEFT_3M12)] },
        { edit: A },
        { report: A },
        { refuse: { event: 'state.set', key: 'implementers' } },
        { advance: 1_000 },
        { count: true },
        { send: A },
        { look: true },
      ],
      segments: ['⟲ <4m'],
      draws: 0,
      writes: 1,
      fail: { logs: ['know-your-limits: the resumed agent could not be stamped: HooksError: know-your-limits: $.state.set: implementers down'] },
    },
    {
      name: '[Success] When: an agent with no entry calls a tool ; Should: leave the band undrawn',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { count: true }, { call: B }, { look: true }],
      segments: ['⟲ <4m', '⟲ <4m'],
      draws: 0,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the session ends ; Should: cancel the timer',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { end: true }, { advance: 0 }, { count: true }, { advance: 10 * MIN }],
      segments: [],
      draws: 0,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the session ends while a report arms the timer ; Should: run no timer after the end',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', LEFT_3M12)] },
        { edit: A },
        { endAfter: { event: 'state.get', key: 'implementers', times: 2 } },
        { report: A },
        { advance: 0 },
        { count: true },
        { advance: 10 * MIN },
      ],
      segments: [],
      draws: 0,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the session ends while a redraw is in flight ; Should: arm no timer after the end',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { advance: 0 }, { endAfter: { event: 'state.set', key: 'tick', times: 1 } }, { count: true }, { advance: 12_001 }, { advance: 10 * MIN }],
      segments: [],
      draws: 1,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the session starts again with a warm idle implementer ; Should: arm the timer again',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { end: true }, { start: true }, { advance: 0 }, { count: true }, { advance: 12_001 }, { look: true }],
      segments: ['⟲ <3m'],
      draws: 1,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: agents_note is off ; Should: show no segment and run no timer',
      options: { agents_note: false },
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { count: true }, { advance: 10 * MIN }],
      segments: [null],
      draws: 0,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Fail] When: the redraw write fails ; Should: log it, keep the segment and stop the timer',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { refuse: { event: 'state.set', key: 'tick' } }, { advance: 0 }, { count: true }, { advance: 12_001 }, { look: true }, { advance: 10 * MIN }],
      segments: ['⟲ <4m'],
      draws: 0,
      writes: 0,
      fail: { logs: ['know-your-limits: the band could not be redrawn: HooksError: know-your-limits: $.state.set: tick down'] },
    },
    {
      name: '[Fail] When: a read from before a session restart fails ; Should: log it and keep the timer of the new session',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', LEFT_3M12)] },
        { edit: A },
        { report: A },
        { failAt: { key: 'implementers', times: 2, before: { restart: true } } },
        { report: A },
        { advance: 0 },
        { count: true },
        { advance: 12_001 },
        { look: true },
      ],
      segments: ['⟲ <3m'],
      draws: 1,
      writes: 0,
      fail: { logs: ['know-your-limits: the band redraw could not be armed: HooksError: know-your-limits: $.state.get: implementers down'] },
    },
    {
      name: '[Fail] When: the redraw read fails after a report armed a new timer ; Should: log it and keep the new timer',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', LEFT_3M12)] },
        { edit: A },
        { report: A },
        { failAt: { key: 'implementers', times: 2, before: { report: A } } },
        { advance: 12_001 },
        { count: true },
        { advance: 60_000 },
        { look: true },
      ],
      segments: ['⟲ <2m'],
      draws: 1,
      writes: 0,
      fail: { logs: ['know-your-limits: the band could not be redrawn: HooksError: know-your-limits: $.state.get: implementers down'] },
    },
    {
      name: '[Fail] When: the stamp write fails ; Should: log it, run the call and keep the segment',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', LEFT_3M12)] },
        { edit: A },
        { report: A },
        { refuse: { event: 'state.set', key: 'implementers' } },
        { advance: 1_000 },
        { count: true },
        { call: A },
        { look: true },
      ],
      segments: ['⟲ <4m'],
      draws: 0,
      writes: 1,
      fail: { logs: ['know-your-limits: the tool call could not be stamped: HooksError: know-your-limits: $.state.set: implementers down'] },
    },
    {
      name: '[Fail] When: the implementers read fails at a later report ; Should: log both failures and leave no timer',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', LEFT_3M12)] },
        { edit: A },
        { report: A },
        { refuse: { event: 'state.get', key: 'implementers' } },
        { report: A },
        { allow: true },
        { advance: 0 },
        { count: true },
        { advance: 10 * MIN },
      ],
      segments: [],
      draws: 0,
      writes: 0,
      fail: {
        logs: [
          'know-your-limits: the resume note could not be made: HooksError: know-your-limits: $.state.get: implementers down',
          'know-your-limits: the band redraw could not be armed: HooksError: know-your-limits: $.state.get: implementers down',
        ],
      },
    },
    {
      name: '[Fail] When: the implementers read fails at a session start ; Should: log it and arm no timer',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', LEFT_3M12)] },
        { edit: A },
        { report: A },
        { end: true },
        { refuse: { event: 'state.get', key: 'implementers' } },
        { start: true },
        { allow: true },
        { advance: 0 },
        { count: true },
        { advance: 10 * MIN },
      ],
      segments: [],
      draws: 0,
      writes: 0,
      fail: { logs: ['know-your-limits: the band redraw could not be armed: HooksError: know-your-limits: $.state.get: implementers down'] },
    },
    {
      name: '[Success] When: a busy implementer calls a tool again ; Should: write nothing and arm no timer',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { advance: 1_000 }, { call: A }, { look: true }, { count: true }, { call: A }, { call: A }, { look: true }],
      segments: [null, null],
      draws: 0,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: an idle implementer calls a tool ; Should: write its call once',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { count: true }, { advance: 1_000 }, { call: A }, { call: A }, { look: true }],
      segments: ['⟲ <4m', null],
      draws: 1,
      writes: 1,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session resumes a busy implementer ; Should: write nothing',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { advance: 1_000 }, { call: A }, { look: true }, { count: true }, { send: A }, { look: true }],
      segments: [null, null],
      draws: 0,
      writes: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: an implementer that never reported calls a tool ; Should: write nothing',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { look: true }, { count: true }, { call: A }, { look: true }],
      segments: [null, null],
      draws: 0,
      writes: 0,
      fail: undefined,
    },
  ]

  for (const row of rows) {
    test(row.name, { options: row.options }, async ($, on) => {
      const listed: { now: AgentInfo[] } = { now: [] }
      const seen: (string | null)[] = []
      const drawn = { count: 0 }
      const written = { count: 0 }
      const refused: { event: string; key: string }[] = []
      const ending: { at: { event: string; key: string; times: number } | null } = { at: null }
      const endAfter = async (event: string, key: string) => {
        if (ending.at === null || ending.at.event !== event || ending.at.key !== key) {
          return
        }

        ending.at = { ...ending.at, times: ending.at.times - 1 }

        if (ending.at.times === 0) {
          ending.at = null
          await $.session.end({ reason: 'other', sessionId: 's1', resume: { id: 's1' } })
        }
      }

      const answers: { next: ToolCallResult } = { next: { result: {} } }

      on('state.set', async (_, e, next) => {
        if (e.key === 'implementers') {
          written.count += 1
        }

        if (refused.some(one => one.event === 'state.set' && one.key === e.key)) {
          return { deny: `${e.key} down` }
        }

        const result = await next(e)

        await endAfter('state.set', e.key)

        return result
      })
      const failing: { at: { key: string; times: number; before: { restart: true } | { report: string } } | null } = { at: null }

      on('state.get', async (_, e, next) => {
        if (failing.at !== null && failing.at.key === e.key) {
          failing.at = { ...failing.at, times: failing.at.times - 1 }

          if (failing.at.times === 0) {
            const { before } = failing.at

            failing.at = null

            if ('restart' in before) {
              await $.session.end({ reason: 'other', sessionId: 's1', resume: { id: 's1' } })
              await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
            } else {
              await $.agent.report(toMain(before.report))
            }

            return { deny: `${e.key} down` }
          }
        }

        if (refused.some(one => one.event === 'state.get' && one.key === e.key)) {
          return { deny: `${e.key} down` }
        }

        const result = await next(e)

        await endAfter('state.get', e.key)

        return result
      })
      on('ui.render', ($, e) => {
        drawn.count += 1
        const { Text } = $.ui.resolve(e)

        return <Text>engine</Text>
      })
      const { clock, logs } = await simulate(
        $,
        on,
        {
          'agent.list': () => ({ value: listed.now }),
          'tool.call': () => answers.next,
        },
        { env: {} },
      )
      const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
      for (const [i, step] of row.steps.entries()) {
        if ('failAt' in step) {
          failing.at = step.failAt
        } else if ('endAfter' in step) {
          ending.at = step.endAfter
        } else if ('list' in step) {
          listed.now = step.list
        } else if ('edit' in step) {
          await $.tool.call({ tool: 'Edit', file_path: '/a.ts', old_string: 'a', new_string: 'b', tool_use_id: `call-${i}`, agentId: step.edit })
        } else if ('call' in step) {
          await $.tool.call({ tool: 'Read', file_path: '/a.ts', tool_use_id: `call-${i}`, agentId: step.call })
        } else if ('send' in step) {
          answers.next = step.answer ?? { result: {} }
          expect(await $.tool.call({ tool: 'SendMessage', to: step.send, message: 'go on', tool_use_id: `call-${i}`, agentId: step.from })).toEqual(answers.next)
          answers.next = { result: {} }
        } else if ('report' in step) {
          await $.agent.report(toMain(step.report))
        } else if ('advance' in step) {
          await clock.advance(step.advance)
        } else if ('end' in step) {
          await $.session.end({ reason: 'other', sessionId: 's1', resume: { id: 's1' } })
        } else if ('start' in step) {
          await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
        } else if ('look' in step) {
          seen.push((await band.find({ type: 'Text', text: /^\s*⟲ <\d+m!?( \+\d+)?$/ }))?.text.trim() ?? null)
        } else if ('count' in step) {
          drawn.count = 0
          written.count = 0
        } else if ('allow' in step) {
          refused.length = 0
        } else {
          refused.push(step.refuse)
        }
      }

      expect(seen).toEqual(row.segments)
      expect(about(logs, subjects)).toEqual(row.fail?.logs ?? [])
      expect(written.count).toBe(row.writes)
      expect(drawn.count).toBe(row.draws)
      await band.unmount()
    })
  }
})

type CacheStep =
  | { list: AgentInfo[] }
  | { edit: string }
  | { report: string }
  | { state: SessionState['status'] }
  | { measure: SessionPromptCache }
  | { usage: SessionPromptCache }
  | { advance: number }
  | { look: true }
  | { count: true }

type CacheRow = { name: string; kept: MainSession | null; steps: CacheStep[]; segments: (string | null)[]; draws: number }

type ReadRow = CacheRow & { reads: number }

const warmFor = (ms: number): SessionPromptCache => ({ isWarm: true, expiresAt: NOW + ms, ttl: '5m', recacheTokens: 150_000 })

const playCache = async ($: Engine, on: On, kept: MainSession | null, steps: CacheStep[]) => {
  const listed: { now: AgentInfo[] } = { now: [] }
  const seen: (string | null)[] = []
  const drawn = { count: 0 }
  const reads = { count: 0 }

  on('state.get', async (_, e, next) => {
    const got = await next(e)

    reads.count += e.key === 'main' ? 1 : 0

    if (kept !== null && e.key === 'main' && got.value?.value === undefined) {
      return { value: { value: kept, version: got.value?.version ?? 0 } }
    }

    return got
  })
  on('ui.render', ($, e) => {
    drawn.count += 1
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
  const engine: { cache: SessionPromptCache | undefined } = { cache: undefined }
  const { clock, logs } = await simulate(
    $,
    on,
    {
      'agent.list': () => ({ value: listed.now }),
      'session.usage': () => ({ value: { startedAt: NOW, context: { window: 1_000_000 }, rateLimits: [], promptCache: engine.cache } }),
    },
    { env: {} },
  )
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

  for (const [i, step] of steps.entries()) {
    if ('list' in step) {
      listed.now = step.list
    } else if ('edit' in step) {
      await $.tool.call({ tool: 'Edit', file_path: '/a.ts', old_string: 'a', new_string: 'b', tool_use_id: `call-${i}`, agentId: step.edit })
    } else if ('report' in step) {
      await $.agent.report(toMain(step.report))
    } else if ('state' in step) {
      await $.session.state({ status: step.state })
    } else if ('measure' in step) {
      engine.cache = step.measure
      await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [], promptCache: step.measure, changed: ['promptCache'] })
    } else if ('usage' in step) {
      engine.cache = step.usage
    } else if ('advance' in step) {
      await clock.advance(step.advance)
    } else if ('look' in step) {
      seen.push((await band.find({ type: 'Text', text: /^\s*↵ <\d+m$/ }))?.text.trim() ?? null)
    } else {
      drawn.count = 0
      reads.count = 0
    }
  }

  return { band, seen, drawn, reads, logs }
}

describe('the main cache segment over time', () => {
  const rows: CacheRow[] = [
    {
      name: '[Success] When: the session goes idle with a warm cache ; Should: show ↵ and redraw it once a minute',
      kept: null,
      steps: [{ measure: warmFor(3 * MIN + 12_000) }, { state: 'idle' }, { look: true }, { count: true }, { advance: 12_001 }, { look: true }, { advance: 60_000 }, { look: true }],
      segments: ['↵ <4m', '↵ <3m', '↵ <2m'],
      draws: 2,
    },
    {
      name: '[Success] When: a turn starts ; Should: hide ↵',
      kept: null,
      steps: [{ measure: warmFor(3 * MIN + 12_000) }, { state: 'idle' }, { look: true }, { count: true }, { state: 'busy' }, { look: true }, { advance: 10 * MIN }],
      segments: ['↵ <4m', null],
      draws: 1,
    },
    {
      name: '[Success] When: the cache reaches its deadline while idle ; Should: drop ↵ and redraw no more',
      kept: null,
      steps: [{ measure: warmFor(30_000) }, { state: 'idle' }, { look: true }, { count: true }, { advance: 30_000 }, { look: true }, { advance: 10 * MIN }],
      segments: ['↵ <1m', null],
      draws: 1,
    },
    {
      name: '[Success] When: the mod reloads during a turn ; Should: keep busy and show no ↵ after the reload',
      kept: { status: 'busy', cache: null },
      steps: [{ measure: warmFor(3 * MIN + 12_000) }, { look: true }, { count: true }, { advance: 10 * MIN }],
      segments: [null],
      draws: 0,
    },
    {
      name: '[Success] When: an idle implementer and the main cache count down ; Should: redraw at the nearer minute boundary',
      kept: null,
      steps: [
        { list: [agent(A, 'impl-a', LEFT_3M12)] },
        { edit: A },
        { report: A },
        { measure: warmFor(5 * MIN + 40_000) },
        { state: 'idle' },
        { look: true },
        { count: true },
        { advance: 12_001 },
        { look: true },
        { advance: 28_000 },
        { look: true },
      ],
      segments: ['↵ <6m', '↵ <6m', '↵ <5m'],
      draws: 2,
    },
    {
      name: '[Success] When: the cache is not warm while idle ; Should: show no ↵ and run no timer',
      kept: null,
      steps: [{ measure: { ...warmFor(3 * MIN + 12_000), isWarm: false } }, { state: 'idle' }, { look: true }, { count: true }, { advance: 10 * MIN }],
      segments: [null],
      draws: 0,
    },
    {
      name: '[Success] When: the engine moves the deadline with no measure ; Should: read it again at the redraw and keep ↵',
      kept: null,
      steps: [{ measure: warmFor(30_000) }, { state: 'idle' }, { usage: warmFor(3 * MIN + 12_000) }, { look: true }, { count: true }, { advance: 30_000 }, { look: true }],
      segments: ['↵ <1m', '↵ <3m'],
      draws: 1,
    },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const { band, seen, drawn, logs } = await playCache($, on, row.kept, row.steps)

      expect(seen).toEqual(row.segments)
      expect(drawn.count).toBe(row.draws)
      expect(about(logs, ['know-your-limits: the band'])).toEqual([])
      await band.unmount()
    })
  }
})

describe('the main cache redraw timer filter', () => {
  const rows: ReadRow[] = [
    {
      name: '[Success] When: a measure brings the same prompt cache ; Should: leave the redraw timer as it is',
      kept: null,
      steps: [{ measure: warmFor(3 * MIN + 12_000) }, { state: 'idle' }, { look: true }, { count: true }, { measure: warmFor(3 * MIN + 12_000) }, { look: true }],
      segments: ['↵ <4m', '↵ <4m'],
      draws: 1,
      reads: 3,
    },
    {
      name: '[Success] When: the session state repeats ; Should: leave the redraw timer as it is',
      kept: null,
      steps: [{ measure: warmFor(3 * MIN + 12_000) }, { state: 'idle' }, { look: true }, { count: true }, { state: 'idle' }, { look: true }],
      segments: ['↵ <4m', '↵ <4m'],
      draws: 0,
      reads: 1,
    },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const { band, seen, drawn, reads, logs } = await playCache($, on, row.kept, row.steps)

      expect(seen).toEqual(row.segments)
      expect(drawn.count).toBe(row.draws)
      expect(reads.count).toBe(row.reads)
      expect(about(logs, ['know-your-limits: the band'])).toEqual([])
      await band.unmount()
    })
  }
})

describe('[Fail] When: the main session write is refused ; Should: log it and answer the hook', () => {
  for (const row of [
    {
      name: '[Fail] When: a state change cannot be kept ; Should: log it and answer the state hook',
      raise: ($: Engine) => $.session.state({ status: 'busy' }),
      answer: { status: 'busy' },
    },
    {
      name: '[Fail] When: a measured prompt cache cannot be kept ; Should: log it and answer the measure hook',
      raise: ($: Engine) => $.session.measure({ context: { window: 1_000_000 }, rateLimits: [], promptCache: warmFor(MIN), changed: ['promptCache'] }),
      answer: { changed: ['promptCache'] },
    },
  ] satisfies { name: string; raise: ($: Engine) => Promise<unknown>; answer: unknown }[]) {
    test(row.name, async ($, on) => {
      on('state.set', (_, e, next) => (e.key === 'main' ? { deny: 'main down' } : next(e)))
      const { logs } = await simulate($, on, {}, { env: {} })

      expect(await row.raise($)).toEqual(row.answer)
      expect(about(logs, ['know-your-limits: the main session'])).toEqual(['know-your-limits: the main session could not be kept: HooksError: know-your-limits: $.state.set: main down'])
    })
  }
})

test('[Success] When: the command reports an odd window ; Should: print its current line', async ($, on) => {
  const shown: { limit: SessionRateLimit | undefined } = { limit: undefined }

  await simulate($, on, { 'ui.open': UNPLACED,
    'session.usage': () => ({
      value: { startedAt: NOW, context: { window: 1_000_000, percent: 10 }, rateLimits: shown.limit ? [shown.limit] : [] },
    }),
  })

  for (const row of [
    {
      name: '[Success] When: the window kind is unknown ; Should: label the line by its kind',
      limit: { kind: 'spend_limit', percentUsed: 30, resetsAt: resetIn(HOUR) },
      line: 'spend_limit30%  pace n/a                    out ·',
    },
    {
      name: '[Success] When: the window has no resetsAt ; Should: print pace n/a and out ·',
      limit: { kind: 'five_hour', percentUsed: 30 },
      line: '5h       30%  pace n/a                    out ·',
    },
  ] satisfies { name: string; limit: SessionRateLimit; line: string }[]) {
    shown.limit = row.limit
    const { text } = await run($)

    expect(text?.split('\n'), row.name).toContain(row.line)
  }
})

test('[Success] When: the command reports no context figure and no windows ; Should: print only the two bare lines', async ($, on) => {
  await simulate($, on, { 'ui.open': UNPLACED, 'session.usage': usage(undefined, []) })

  const { text } = await run($)

  expect(text).toBe('context n/a\nno rate-limit windows (no subscription)')
})

test('[Success] When: a 7d pace hit asks before a tool call ; Should: give the reason with the 7d run-out', { options: { pace_hot_action: 'ask' } }, async ($, on) => {
  const { asked, measure, call } = await gate($, on, ['Continue'])

  await measure(10, [{ kind: 'seven_day', percentUsed: 62, resetsAt: resetIn(84 * HOUR) }])
  await call('a')

  expect(asked[0]).toContain('know-your-limits: 7d pace hot +63%, out in 2d 3h')
})

test('[Success] When: a window is at 100% used ; Should: give the reason with the last threshold and a run-out of 0m', async ($, on) => {
  const { asked, measure, call } = await gate($, on, ['Continue'])

  await measure(10, [{ kind: 'five_hour', percentUsed: 100, resetsAt: resetIn(2.5 * HOUR) }])
  await call('a')

  expect(asked[0]).toContain('know-your-limits: 5h pace over +100%, out in 0m: start nothing new, finish the current step, then pause')
})

test('[Success] When: a window is at 100% used inside its warm-up with no history ; Should: give the reason with the last threshold and a run-out of 0m', async ($, on) => {
  const { asked, measure, call } = await gate($, on, ['Continue'])

  await measure(10, [{ kind: 'five_hour', percentUsed: 100, resetsAt: resetIn(4.6 * HOUR) }])
  await call('a')

  expect(asked[0]).toContain('know-your-limits: 5h pace over +100%, out in 0m: start nothing new, finish the current step, then pause')
})

test('[Success] When: a pace hit asks before a tool call ; Should: give the reason with its run-out', { options: { pace_hot_action: 'ask' } }, async ($, on) => {
  const { asked, measure, call } = await gate($, on, ['Continue'])

  await measure(10, [{ kind: 'five_hour', percentUsed: 62, resetsAt: resetIn(2.5 * HOUR) }])
  await call('a')

  expect(asked[0]).toContain('know-your-limits: 5h pace hot +63%, out in 1h31:')
})

const CFG = '/cfg'
const STATE_FILE = `${CFG}/know-your-limits/state.json`
const PUBLISHED_FILE = `${CFG}/know-your-limits/know-your-limits.json`
const MINUTE = 60_000
const SHARED = ['know-your-limits: the shared file']
const RECORD = `${CFG}/sessions/4242.json`

const stored = (files: Files): Shared | null => {
  const parsed = parseShared(files[STATE_FILE]?.text ?? '')

  return parsed.kind === 'ok' ? parsed.doc : null
}

const entry = (ageMs: number, extra: Partial<SessionEntry> = {}): SessionEntry => ({
  pid: 4242,
  procStart: '98765',
  cwd: '/work',
  startedAt: new Date(NOW - HOUR).toISOString(),
  aliveAt: new Date(NOW - ageMs).toISOString(),
  updatedAt: new Date(NOW - ageMs).toISOString(),
  state: 'idle',
  context: { percent: 10, tokens: 100_000, window: 1_000_000, level: 'ok', fresh: null, burst: false },
  cache: { state: null, expiresAt: null, lifetime: null, rewrites: null },
  ...extra,
})

const record = (files: Files, pid: number, sessionId: string): void => {
  putFile(files, `${CFG}/sessions/${pid}.json`, JSON.stringify({ pid, sessionId, procStart: '98765', startedAt: NOW - HOUR }))
}

const seed = (files: Files, sessions: Record<string, SessionEntry>): void => {
  putFile(files, STATE_FILE, JSON.stringify({ version: 1, writer: '1.2.0', account: { windows: {} }, sessions, history: {} }))
}

type Sharing = {
  days?: number
  refuseWrites?: boolean
  stored?: Record<string, unknown>
  env?: Record<string, string>
  hookEnv?: Record<string, string>
  manifest?: string
  over?: Overrides
}

const aliveAtOf = (text: string | undefined): string | undefined => {
  const parsed = parseShared(text ?? '')

  return parsed.kind === 'ok' ? parsed.doc.sessions['sess-1']?.aliveAt : undefined
}

const shownOf = (text: string | undefined): string => {
  const parsed = parseShared(text ?? '')
  const own = parsed.kind === 'ok' ? parsed.doc.sessions['sess-1'] : undefined

  return JSON.stringify(own === undefined ? null : { ...own, aliveAt: '', updatedAt: '' })
}

const sharing = async ($: Engine, on: On, files: Files, extra: Sharing = {}) => {
  const counted = { writes: 0, changes: 0, shown: 0, reads: 0, settings: 0, usages: 0, stateReads: 0 }
  const who = { id: 'sess-1' }
  const live = {
    percent: 30 as number | undefined,
    limits: [] as SessionRateLimit[],
    startedAt: NOW - HOUR,
    isUsageDown: false,
    isIdDown: false,
    isHookEnvDown: false,
    isRecordTorn: false,
    refused: [] as string[],
    refusedOnce: [] as string[],
    writesRefused: 0,
    usageRefused: 0,
    promptCache: undefined as SessionPromptCache | undefined,
    breakdown: undefined as SessionContextBreakdown | undefined,
    isBreakdownDown: false,
  }
  const disk = diskOf(files, extra.manifest)
  const { hookEnv = { CLAUDE_PID: '4242' } } = extra
  const { clock, logs } = await simulate(
    $,
    on,
    {
      'process.hookEnv': () => (live.isHookEnvDown ? { deny: 'env down' } : { value: hookEnv }),
      'session.id': () => (live.isIdDown ? { deny: 'id down' } : { value: who.id }),
      'settings.read': () => {
        counted.settings += 1

        return { value: { cleanupPeriodDays: extra.days } }
      },
      'fs.read': ($, e, next) => {
        if (e.path.endsWith('/.claude-plugin/plugin.json') || e.path === RECORD) {
          counted.reads += 1
        }

        counted.stateReads += e.path === STATE_FILE ? 1 : 0

        if (live.refused.includes(e.path)) {
          return { deny: 'busy' }
        }

        if (live.refusedOnce.includes(e.path)) {
          live.refusedOnce = live.refusedOnce.filter(path => path !== e.path)

          return { deny: 'busy' }
        }

        if (live.isRecordTorn && e.path === RECORD) {
          return { value: '{"pid": 42' }
        }

        return disk['fs.read']($, e, next)
      },
      'fs.write': ($, e, next) => {
        if (e.path === STATE_FILE) {
          counted.writes += 1
          counted.changes += aliveAtOf(files[e.path]?.text) === aliveAtOf(e.text) && files[e.path] !== undefined ? 1 : 0
          counted.shown += shownOf(files[e.path]?.text) === shownOf(e.text) ? 0 : 1
        }

        if (extra.refuseWrites === true && e.path === STATE_FILE) {
          return { deny: 'disk full' }
        }

        if (live.writesRefused > 0 && e.path === STATE_FILE) {
          live.writesRefused -= 1

          return { deny: 'disk full' }
        }

        return disk['fs.write']($, e, next)
      },
      'session.usage': (_, e) => {
        counted.usages += 1

        if (e.breakdown !== undefined && live.isBreakdownDown) {
          return { deny: 'breakdown down' }
        }

        if (live.usageRefused > 0) {
          live.usageRefused -= 1

          return { deny: 'usage down' }
        }

        return live.isUsageDown
          ? { deny: 'usage down' }
          : {
              value: {
                startedAt: live.startedAt,
                context: { window: 1_000_000, tokens: 300_000, percent: live.percent, ...(e.breakdown === undefined || live.breakdown === undefined ? {} : { breakdown: live.breakdown }) },
                rateLimits: live.limits,
                promptCache: live.promptCache,
              },
            }
      },
      ...extra.over,
    },
    { files, stored: extra.stored, env: extra.env ?? { CLAUDE_CONFIG_DIR: CFG } },
  )

  return {
    logs,
    counted,
    who,
    clock,
    live,
    tool: async (percent: number, used: number, after = 0, kind: SessionRateLimit['kind'] = 'five_hour') => {
      live.percent = percent
      live.limits = [{ kind, percentUsed: used, resetsAt: resetIn(2.5 * HOUR) }]
      await clock.advance(after)

      return $.classic.PostToolUse({ tool_name: 'Read', tool_input: {}, tool_response: {}, tool_use_id: `t${percent}-${used}-${after}` })
    },
    measure: (percent: number | undefined, rateLimits: SessionRateLimit[] = []) =>
      $.session.measure({ context: { window: 1_000_000, tokens: (percent ?? 0) * 10_000, percent }, rateLimits, changed: ['context'] }),
    end: (reason: 'clear' | 'resume' | 'other') => $.session.end({ reason, sessionId: who.id, resume: { id: who.id } }),
  }
}

const FIVE = (used: number): SessionRateLimit[] => [{ kind: 'five_hour', percentUsed: used, resetsAt: resetIn(2.5 * HOUR) }]

test('[Success] When: the first measure arrives ; Should: write the session, the windows and the writer, then publish the same text', async ($, on) => {
  const files: Files = {}
  const { measure, logs } = await sharing($, on, files)

  await measure(30, FIVE(30))

  expect(stored(files)).toMatchObject({
    version: 1,
    writer: '1.2.0',
    account: { windows: { five_hour: { used: 30, resetsAt: resetIn(2.5 * HOUR), atReset: 60, rate: 12, pace: -57, level: 'ok', outAt: null, burst: null } } },
    sessions: {
      'sess-1': {
        pid: 4242,
        procStart: '98765',
        cwd: '/work',
        startedAt: new Date(NOW - HOUR).toISOString(),
        aliveAt: new Date(NOW).toISOString(),
        state: 'idle',
        context: { percent: 30, tokens: 300_000, window: 1_000_000, level: 'ok', fresh: null, burst: false },
        cache: { state: null, expiresAt: null, lifetime: null, rewrites: null },
      },
    },
  })
  expect(files[PUBLISHED_FILE]?.text).toBe(files[STATE_FILE]?.text)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: a second measure keeps the same whole points ; Should: write nothing', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs } = await sharing($, on, files)

  await measure(30, FIVE(30))
  await measure(30, FIVE(30.6))

  expect(counted.writes).toBe(1)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: a window moves from 30% to 31% ; Should: write the new point', async ($, on) => {
  const files: Files = {}
  const { measure, counted, clock, logs } = await sharing($, on, files)

  await measure(30, FIVE(30))
  await clock.advance(1000)
  await measure(30, FIVE(31))

  expect(counted.writes).toBe(2)
  expect(stored(files)?.account.windows.five_hour?.used).toBe(31)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the context level changes ; Should: write the new level', { options: { context_warm_at: 45 } }, async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs } = await sharing($, on, files)

  await measure(40)
  await measure(50)

  expect(counted.writes).toBe(2)
  expect(stored(files)?.sessions['sess-1']?.context.level).toBe('warm')
  expect(about(logs, SHARED)).toEqual([])
})

describe('the fresh figure in the shared file', () => {
  test('[Success] When: the session writes its entry ; Should: write fresh from the breakdown', async ($, on) => {
    const files: Files = {}
    const { measure, live, logs } = await sharing($, on, files)

    live.breakdown = PROBE
    await measure(30)

    expect(stored(files)?.sessions['sess-1']?.context.fresh).toEqual({ percent: 6, tokens: 63_474 })
    expect(about(logs, SHARED)).toEqual([])
  })

  test('[Success] When: only fresh changes ; Should: start no write', async ($, on) => {
    const files: Files = {}
    const { measure, live, counted, clock, logs } = await sharing($, on, files)

    live.breakdown = PROBE
    await measure(30)
    live.breakdown = { ...PROBE, categories: [...PROBE.categories, usedRow('skills', 40_000)] }
    await measure(30)
    const writes = counted.writes

    await clock.advance(MINUTE)

    expect([writes, counted.writes]).toEqual([1, 2])
    expect(stored(files)?.sessions['sess-1']?.context.fresh).toEqual({ percent: 10, tokens: 103_474 })
    expect(about(logs, SHARED)).toEqual([])
  })

  test('[Success] When: the breakdown is absent, read at a beat, or its read fails ; Should: write fresh null or the new figure and keep the entry', async ($, on) => {
    const files: Files = {}
    const { live, clock, logs } = await sharing($, on, files)

    for (const row of [
      { name: '[Success] When: the breakdown is absent ; Should: write fresh null and log nothing', breakdown: undefined, isDown: false, aliveAt: NOW + MINUTE, fresh: null, logs: [] },
      {
        name: '[Fail] When: the breakdown read fails at a write ; Should: write fresh null, keep startedAt and log one line',
        breakdown: PROBE,
        isDown: true,
        aliveAt: NOW + 2 * MINUTE,
        fresh: null,
        logs: ['know-your-limits: the context breakdown could not be read: HooksError: know-your-limits: $.session.usage: breakdown down'],
      },
      { name: '[Success] When: the breakdown is read at a beat ; Should: write its fresh figure', breakdown: PROBE, isDown: false, aliveAt: NOW + 3 * MINUTE, fresh: { percent: 6, tokens: 63_474 }, logs: [] },
    ] satisfies { name: string; breakdown: SessionContextBreakdown | undefined; isDown: boolean; aliveAt: number; fresh: SessionEntry['context']['fresh']; logs: string[] }[]) {
      const seen = logs.length

      live.breakdown = row.breakdown
      live.isBreakdownDown = row.isDown
      await clock.advance(MINUTE)
      const own = stored(files)?.sessions['sess-1']

      expect([own?.aliveAt, own?.startedAt], row.name).toEqual([new Date(row.aliveAt).toISOString(), new Date(NOW - HOUR).toISOString()])
      expect(own?.context.fresh, row.name).toEqual(row.fresh)
      expect(about(logs.slice(seen), ['know-your-limits: the context breakdown', ...SHARED]), row.name).toEqual(row.logs)
    }
  })
})

test('[Success] When: the session starts waiting on the person ; Should: write the waiting state', async ($, on) => {
  const files: Files = {}
  const { measure, logs } = await sharing($, on, files)

  await measure(30)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })

  expect(stored(files)?.sessions['sess-1']?.state).toBe('waiting')
  expect(about(logs, SHARED)).toEqual([])
})

const setFive = (files: Files, used: number, updatedAt: number): void => {
  const doc = stored(files)
  const five = doc?.account.windows.five_hour

  if (doc !== null && five !== undefined) {
    putFile(files, STATE_FILE, JSON.stringify({ ...doc, account: { windows: { five_hour: { ...five, used, updatedAt: new Date(updatedAt).toISOString() } } } }))
  }
}

test('[Success] When: a measure writes a window ; Should: stamp the window with the clock of the writer', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs } = await sharing($, on, files)

  await clock.advance(1000)
  await measure(30, FIVE(30))

  expect(stored(files)?.account.windows.five_hour?.updatedAt).toBe(new Date(NOW + 1000).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

type ShareStep = { measure: SessionPromptCache | undefined } | { state: SessionState['status'] } | { advance: number } | { count: true }

const shareStep = async ($: Engine, live: { promptCache: SessionPromptCache | undefined }, clock: { advance: (ms: number) => Promise<void> }, step: ShareStep) => {
  if ('measure' in step) {
    live.promptCache = step.measure
    await $.session.measure({ context: { window: 1_000_000, tokens: 300_000, percent: 30 }, rateLimits: [], promptCache: step.measure, changed: ['promptCache'] })
  } else if ('state' in step) {
    await $.session.state({ status: step.state })
  } else if ('advance' in step) {
    await clock.advance(step.advance)
  }
}

const CACHE_1H: SessionPromptCache = { isWarm: true, expiresAt: NOW + 38 * MIN, ttl: '1h', recacheTokens: 150_000 }

describe('[Success] When: the session has a prompt cache ; Should: write its cache part', () => {
  for (const row of [
    {
      name: '[Success] When: no measure brought a prompt cache ; Should: write every cache field as null',
      kept: null,
      steps: [{ measure: undefined }],
      state: 'idle',
      cache: { state: null, expiresAt: null, lifetime: null, rewrites: null },
    },
    {
      name: '[Success] When: the session is idle with a warm cache ; Should: write warm, its deadline, its lifetime and its rewrite',
      kept: null,
      steps: [{ measure: CACHE_1H }, { state: 'idle' }],
      state: 'idle',
      cache: { state: 'warm', expiresAt: new Date(NOW + 38 * MIN).toISOString(), lifetime: '1h', rewrites: 150000 },
    },
    {
      name: '[Success] When: a turn runs ; Should: write active with no deadline',
      kept: null,
      steps: [{ measure: CACHE_1H }, { state: 'idle' }, { state: 'busy' }],
      state: 'busy',
      cache: { state: 'active', expiresAt: null, lifetime: '1h', rewrites: 150000 },
    },
    {
      name: '[Success] When: the session waits on the person with a warm cache ; Should: write warm',
      kept: null,
      steps: [{ measure: CACHE_1H }, { state: 'waiting' }],
      state: 'waiting',
      cache: { state: 'warm', expiresAt: new Date(NOW + 38 * MIN).toISOString(), lifetime: '1h', rewrites: 150000 },
    },
    {
      name: '[Success] When: the clock passes the deadline while idle ; Should: write cold with the engine deadline',
      kept: null,
      steps: [{ measure: CACHE_1H }, { state: 'idle' }, { advance: 38 * MIN }],
      state: 'idle',
      cache: { state: 'cold', expiresAt: new Date(NOW + 38 * MIN).toISOString(), lifetime: '1h', rewrites: 150000 },
    },
    {
      name: '[Success] When: the deadline passes between two heartbeats ; Should: write cold at that moment',
      kept: null,
      steps: [{ measure: { ...CACHE_1H, expiresAt: NOW + 3 * MIN + 12_000 } }, { state: 'idle' }, { advance: 3 * MIN + 12_000 }],
      state: 'idle',
      cache: { state: 'cold', expiresAt: new Date(NOW + 3 * MIN + 12_000).toISOString(), lifetime: '1h', rewrites: 150000 },
    },
    {
      name: '[Success] When: the mod reloads during a turn ; Should: write busy and active at the next heartbeat',
      kept: { status: 'busy', cache: null },
      steps: [{ measure: CACHE_1H }, { advance: MINUTE }],
      state: 'busy',
      cache: { state: 'active', expiresAt: null, lifetime: '1h', rewrites: 150000 },
    },
    {
      name: '[Success] When: the engine says the cache is not warm before its deadline ; Should: write cold',
      kept: null,
      steps: [{ measure: { ...CACHE_1H, isWarm: false } }, { state: 'idle' }],
      state: 'idle',
      cache: { state: 'cold', expiresAt: new Date(NOW + 38 * MIN).toISOString(), lifetime: '1h', rewrites: 150000 },
    },
    {
      name: '[Success] When: the reading has a cache with no deadline ; Should: write cold with no deadline',
      kept: null,
      steps: [{ measure: { isWarm: false, ttl: '5m', recacheTokens: 150_000 } }, { state: 'idle' }],
      state: 'idle',
      cache: { state: 'cold', expiresAt: null, lifetime: '5m', rewrites: 150000 },
    },
    {
      name: '[Success] When: the reading has a warm cache with no rewrite size ; Should: write the rewrite as null',
      kept: null,
      steps: [{ measure: { isWarm: true, expiresAt: NOW + 38 * MIN, ttl: '1h' } }, { state: 'idle' }],
      state: 'idle',
      cache: { state: 'warm', expiresAt: new Date(NOW + 38 * MIN).toISOString(), lifetime: '1h', rewrites: null },
    },
  ] satisfies { name: string; kept: MainSession | null; steps: ShareStep[]; state: SessionEntry['state']; cache: SessionEntry['cache'] }[]) {
    test(row.name, async ($, on) => {
      const files: Files = {}

      on('state.get', async (_, e, next) => {
        const got = await next(e)

        if (row.kept !== null && e.key === 'main' && got.value?.value === undefined) {
          return { value: { value: row.kept, version: got.value?.version ?? 0 } }
        }

        return got
      })
      const { clock, live, logs } = await sharing($, on, files)

      for (const step of row.steps) {
        await shareStep($, live, clock, step)
      }

      const own = stored(files)?.sessions['sess-1']

      expect({ state: own?.state, cache: own?.cache }).toEqual({ state: row.state, cache: row.cache })
      expect(about(logs, SHARED)).toEqual([])
    })
  }
})

test('[Fail] When: the usage read in the redraw timer fails ; Should: log it, drop ↵ at its deadline and write cold', async ($, on) => {
  const files: Files = {}
  const { clock, live, logs } = await sharing($, on, files)
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const look = async () => (await band.find({ type: 'Text', text: /^\s*↵ <\d+m$/ }))?.text.trim() ?? null

  await shareStep($, live, clock, { measure: { ...CACHE_1H, expiresAt: NOW + 3 * MIN + 12_000 } })
  await shareStep($, live, clock, { state: 'idle' })
  live.usageRefused = 1
  await clock.advance(12_001)
  const shown = await look()
  await clock.advance(3 * MIN)

  expect([shown, await look()]).toEqual(['↵ <3m', null])
  expect(stored(files)?.sessions['sess-1']?.cache.state).toBe('cold')
  expect(about(logs, ['know-your-limits: the prompt cache'])).toEqual(['know-your-limits: the prompt cache could not be read: HooksError: know-your-limits: $.session.usage: usage down'])
  expect(about(logs, SHARED)).toEqual([])
  await band.unmount()
})

const warmUntil = (ms: number, extra: Partial<SessionPromptCache> = {}): SessionPromptCache => ({ isWarm: true, expiresAt: NOW + ms, ttl: '5m', recacheTokens: 150_000, ...extra })

describe('[Success] When: the cache moves ; Should: write only on a change the file shows', () => {
  for (const row of [
    {
      name: '[Success] When: five requests of a turn each move the deadline and the rewrite ; Should: write no change',
      steps: [
        { measure: warmUntil(MIN) },
        { state: 'busy' },
        { count: true },
        ...[1, 2, 3, 4, 5].map(i => ({ measure: warmUntil(MIN + i * 1_000, { recacheTokens: 150_000 + i }) })),
      ],
      shown: 0,
    },
    {
      name: '[Success] When: an idle measure moves the deadline ; Should: write one change',
      steps: [{ measure: warmUntil(MIN) }, { state: 'idle' }, { count: true }, { measure: warmUntil(2 * MIN) }],
      shown: 1,
    },
    {
      name: '[Success] When: an idle measure moves only the rewrite ; Should: write no change',
      steps: [{ measure: warmUntil(MIN) }, { state: 'idle' }, { count: true }, { measure: warmUntil(MIN, { recacheTokens: 160_000 }) }],
      shown: 0,
    },
    {
      name: '[Success] When: an idle measure moves the lifetime from 5m to 1h ; Should: write one change',
      steps: [{ measure: warmUntil(MIN) }, { state: 'idle' }, { count: true }, { measure: warmUntil(MIN, { ttl: '1h' }) }],
      shown: 1,
    },
    {
      name: '[Success] When: an idle warm cache goes cold ; Should: write one change and none in the ten minutes after',
      steps: [{ measure: warmUntil(3 * MIN + 12_000) }, { state: 'idle' }, { count: true }, { advance: 3 * MIN + 12_000 }, { advance: 10 * MIN }],
      shown: 1,
    },
  ] satisfies { name: string; steps: ShareStep[]; shown: number }[]) {
    test(row.name, async ($, on) => {
      const files: Files = {}
      const { clock, live, counted, logs } = await sharing($, on, files)

      for (const step of row.steps) {
        if ('count' in step) {
          counted.shown = 0
        }

        await shareStep($, live, clock, step)
      }

      expect(counted.shown).toBe(row.shown)
      expect(about(logs, SHARED)).toEqual([])
    })
  }
})

test('[Success] When: an idle session at 40 beats over a newer file window at 60 ; Should: leave the window at 60', async ($, on) => {
  const files: Files = {}
  const { measure, clock, live, logs } = await sharing($, on, files)

  live.limits = FIVE(40)
  await measure(30, FIVE(40))
  setFive(files, 60, NOW + 30_000)
  await clock.advance(MINUTE)

  expect(stored(files)?.account.windows.five_hour?.used).toBe(60)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: an idle session at 40 beats over a file window at 30 ; Should: leave the window at 30', async ($, on) => {
  const files: Files = {}
  const { measure, clock, live, logs } = await sharing($, on, files)

  live.limits = FIVE(40)
  await measure(30, FIVE(40))
  setFive(files, 30, NOW - 30_000)
  await clock.advance(MINUTE)

  expect(stored(files)?.account.windows.five_hour?.used).toBe(30)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the state changes while the file window is at 30 and the session read 40 ; Should: leave the window at 30', async ($, on) => {
  const files: Files = {}
  const { measure, live, logs } = await sharing($, on, files)

  live.limits = FIVE(40)
  await measure(30, FIVE(40))
  setFive(files, 30, NOW - 30_000)
  await $.session.state({ status: 'busy' })

  expect(stored(files)?.account.windows.five_hour?.used).toBe(30)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: 60 s pass ; Should: write a new aliveAt and remove an entry 151 s behind the newest', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs } = await sharing($, on, files)

  record(files, 9001, 'late')
  record(files, 9002, 'fresh')
  seed(files, { late: entry(151_000, { pid: 9001 }), fresh: entry(149_000, { pid: 9002 }) })
  await measure(30)
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {}).sort()).toEqual(['fresh', 'sess-1'])
  expect(stored(files)?.sessions['sess-1']?.aliveAt).toBe(new Date(NOW + MINUTE).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the record of an entry does not exist ; Should: remove that entry on the beat and log nothing', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs } = await sharing($, on, files)

  record(files, 9002, 'kept')
  seed(files, { ghost: entry(1000, { pid: 9001 }), kept: entry(1000, { pid: 9002 }) })
  await measure(30)
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {}).sort()).toEqual(['kept', 'sess-1'])
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: the record read of another live session is refused once ; Should: keep that entry on the beat and log one line', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs, live } = await sharing($, on, files)

  record(files, 9002, 'live')
  seed(files, { live: entry(1000, { pid: 9002 }) })
  live.refused = [`${CFG}/sessions/9002.json`]
  await measure(30)
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {}).sort()).toEqual(['live', 'sess-1'])
  expect(about(logs, SHARED)).toEqual(['know-your-limits: the shared file could not judge the entry of live: HooksError: know-your-limits: $.fs.read: busy'])
})

test('[Fail] When: the record of another live session is half written at a beat ; Should: keep that entry, log one line and drop nothing at the next beat', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs } = await sharing($, on, files)

  putFile(files, `${CFG}/sessions/9002.json`, '{"pid": 9002, "sessionId": "li')
  seed(files, { live: entry(1000, { pid: 9002 }) })
  await measure(30)
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {}).sort()).toEqual(['live', 'sess-1'])

  record(files, 9002, 'live')
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {}).sort()).toEqual(['live', 'sess-1'])
  expect(about(logs, SHARED)).toEqual(['know-your-limits: the shared file could not judge the entry of live: SyntaxError: JSON Parse error: Unterminated string'])
})

test('[Success] When: a record names another session ; Should: remove that entry on the beat', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs } = await sharing($, on, files)

  record(files, 9001, 'someone-else')
  seed(files, { reused: entry(1000, { pid: 9001 }) })
  await measure(30)
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {})).toEqual(['sess-1'])
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: every entry is a day old and cleanupPeriodDays is 1 ; Should: remove the other entry and keep its own', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs } = await sharing($, on, files, { days: 1 })

  record(files, 9001, 'old')
  seed(files, { 'sess-1': entry(2 * 24 * HOUR), old: entry(2 * 24 * HOUR, { pid: 9001 }) })
  await measure(30)
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {})).toEqual(['sess-1'])
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: every entry is a day old and cleanupPeriodDays is 30 ; Should: keep the other entry', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs } = await sharing($, on, files, { days: 30 })

  record(files, 9001, 'old')
  seed(files, { 'sess-1': entry(2 * 24 * HOUR), old: entry(2 * 24 * HOUR, { pid: 9001 }) })
  await measure(30)
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {}).sort()).toEqual(['old', 'sess-1'])
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the session ends for another reason ; Should: remove its entry and stop the heartbeat', async ($, on) => {
  const files: Files = {}
  const { measure, end, clock, counted, logs } = await sharing($, on, files)

  await measure(30)
  await end('other')
  const after = counted.writes

  await clock.advance(5 * MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {})).toEqual([])
  expect(counted.writes).toBe(after)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the session is cleared ; Should: remove the old entry, keep the heartbeat and write the new id at its next write', async ($, on) => {
  const files: Files = {}
  const { measure, end, clock, who, logs } = await sharing($, on, files)

  await measure(30)
  await end('clear')
  expect(Object.keys(stored(files)?.sessions ?? {})).toEqual([])

  who.id = 'sess-2'
  record(files, 4242, 'sess-2')
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {})).toEqual(['sess-2'])
  expect(stored(files)?.sessions['sess-2']?.aliveAt).toBe(new Date(NOW + MINUTE).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: the disk refuses every write ; Should: answer every hook as before and log one line per failure', async ($, on) => {
  const files: Files = {}
  const { measure, logs } = await sharing($, on, files, { refuseWrites: true })

  await measure(30, FIVE(30))
  await measure(30, FIVE(31))

  expect(about(logs, SHARED)).toHaveLength(2)
  expect(files[PUBLISHED_FILE]).toBeUndefined()
})

test('[Success] When: no measure has run ; Should: touch and read no file before the first beat, then write the entry', async ($, on) => {
  const files: Files = {}
  const { clock, counted, logs } = await sharing($, on, files)

  await clock.advance(MINUTE - 1)

  expect([counted.writes, counted.reads, about(logs, SHARED)]).toEqual([0, 0, []])

  await clock.advance(1)

  expect(Object.keys(stored(files)?.sessions ?? {})).toEqual(['sess-1'])
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: an idle session runs with no measure ; Should: have its entry after 60 s', async ($, on) => {
  const files: Files = {}
  const { clock, logs } = await sharing($, on, files)

  await clock.advance(MINUTE)

  expect(stored(files)?.sessions['sess-1']?.aliveAt).toBe(new Date(NOW + MINUTE).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the session is resumed under a new id ; Should: keep the heartbeat and write the new id at the next beat', async ($, on) => {
  const files: Files = {}
  const { measure, end, clock, who, logs } = await sharing($, on, files)

  await measure(30)
  await end('resume')
  who.id = 'sess-2'
  record(files, 4242, 'sess-2')
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {})).toEqual(['sess-2'])
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: session.start runs a second time ; Should: keep one heartbeat', async ($, on) => {
  const files: Files = {}
  const { clock, counted, logs } = await sharing($, on, files)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(MINUTE)

  expect(counted.writes).toBe(1)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: an idle session ends for another reason ; Should: stop the heartbeat it started at start', async ($, on) => {
  const files: Files = {}
  const { end, clock, counted, logs } = await sharing($, on, files)

  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {})).toEqual(['sess-1'])

  await end('other')
  const after = counted.writes

  await clock.advance(5 * MINUTE)

  expect(counted.writes).toBe(after)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: a new session writes ; Should: take startedAt from the session usage', async ($, on) => {
  const files: Files = {}
  const { measure, live, logs } = await sharing($, on, files)

  live.startedAt = NOW - 2 * HOUR
  await measure(30)

  expect(stored(files)?.sessions['sess-1']?.startedAt).toBe(new Date(NOW - 2 * HOUR).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: a new id writes after a clear ; Should: take startedAt from the new session usage', async ($, on) => {
  const files: Files = {}
  const { measure, end, clock, who, live, logs } = await sharing($, on, files)

  await measure(30)
  await clock.advance(5000)
  await end('clear')
  who.id = 'sess-2'
  record(files, 4242, 'sess-2')
  live.startedAt = NOW + 5018
  await clock.advance(1000)
  await measure(31)

  expect(stored(files)?.sessions['sess-2']?.startedAt).toBe(new Date(NOW + 5018).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: a new id writes after a resume ; Should: take startedAt from the new session usage', async ($, on) => {
  const files: Files = {}
  const { measure, end, clock, who, live, logs } = await sharing($, on, files)

  await measure(30)
  await clock.advance(5000)
  await end('resume')
  who.id = 'sess-2'
  record(files, 4242, 'sess-2')
  live.startedAt = NOW - 3 * HOUR
  await clock.advance(1000)
  await measure(31)

  expect(stored(files)?.sessions['sess-2']?.startedAt).toBe(new Date(NOW - 3 * HOUR).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: session.start runs a second time and the session writes again ; Should: keep startedAt from the session usage', async ($, on) => {
  const files: Files = {}
  const { measure, live, logs } = await sharing($, on, files)

  live.startedAt = NOW - 2 * HOUR
  await measure(30)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await measure(31)

  expect(stored(files)?.sessions['sess-1']?.startedAt).toBe(new Date(NOW - 2 * HOUR).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the context rises 11 points in one call ; Should: write the context burst', async ($, on) => {
  const files: Files = {}
  const { tool, logs } = await sharing($, on, files)

  await tool(30, 1)
  await tool(41, 1)

  expect(stored(files)?.sessions['sess-1']?.context).toMatchObject({ percent: 41, burst: true })
  expect(about(logs, SHARED)).toEqual([])
})

for (const row of [
  {
    name: '[Success] When: only a 5h usage burst goes out ; Should: write once more with the same points',
    kind: 'five_hour',
    burst: { latches: { five_hour: { isOn: true, belowSince: null, litAt: NOW - 2 * MINUTE, told: { at: NOW - MINUTE, value: 60 / HOUR } } }, held: {} },
    samples: { five_hour: { resetsAt: resetIn(2.5 * HOUR), samples: [{ at: NOW - 10 * MINUTE, used: 20 }] } },
    steps: [0, 21 * MINUTE, 6 * MINUTE],
    changes: [1, 2],
  },
  {
    name: '[Success] When: only a 7d usage burst goes out ; Should: write once more with the same points',
    options: { burst_7d_hours: 3 },
    kind: 'seven_day',
    burst: { latches: { seven_day: { isOn: true, belowSince: null, litAt: NOW - 2 * MINUTE, told: { at: NOW - MINUTE, value: 60 / HOUR } } }, held: {} },
    samples: { seven_day: { resetsAt: resetIn(2.5 * HOUR), samples: [{ at: NOW - 10 * MINUTE, used: 20 }] } },
    steps: [0, 21 * MINUTE, 46 * MINUTE],
    changes: [0, 1],
  },
] satisfies { name: string; options?: PluginOptions; kind: 'five_hour' | 'seven_day'; burst: object; samples: object; steps: [number, number, number]; changes: [number, number] }[]) {
  test(row.name, { options: row.options ?? {} }, async ($, on) => {
    const files: Files = {}
    const { burst, samples } = row
    const { tool, counted, logs } = await sharing($, on, files, { stored: { burst, samples } })

    await tool(30, 30, row.steps[0], row.kind)
    await tool(30, 30, row.steps[1], row.kind)
    const before = counted.changes

    await tool(30, 30, row.steps[2], row.kind)

    expect([before, counted.changes]).toEqual(row.changes)
    expect(about(logs, SHARED)).toEqual([])
  })
}

test('[Success] When: a limit has no reset time or an unknown kind ; Should: write no window and no extra write', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs } = await sharing($, on, files)

  await measure(30)
  await measure(30, [{ kind: 'spend_limit', percentUsed: 5, resetsAt: resetIn(HOUR) }])
  await measure(30, [{ kind: 'spend_limit', percentUsed: 9, resetsAt: resetIn(HOUR) }])

  expect(counted.writes).toBe(1)

  await measure(30, [{ kind: 'five_hour', percentUsed: 30 }])

  expect(stored(files)?.account.windows).toEqual({})
  expect(counted.writes).toBe(2)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: no context figure is known ; Should: write null for the percent and the tokens', async ($, on) => {
  const files: Files = {}
  const { clock, logs } = await sharing($, on, files)

  await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [], changed: ['context'] })
  await clock.settle()

  expect(stored(files)?.sessions['sess-1']?.context).toMatchObject({ percent: null, tokens: null, window: 1_000_000 })
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: two measures run and 60 s pass ; Should: beat once', async ($, on) => {
  const files: Files = {}
  const { measure, clock, counted, logs } = await sharing($, on, files)

  await measure(30)
  await measure(40)
  await measure(50)
  const before = counted.writes

  await clock.advance(MINUTE)

  expect(counted.writes).toBe(before + 1)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the session ended for another reason and a measure follows ; Should: start the heartbeat again', async ($, on) => {
  const files: Files = {}
  const { measure, end, clock, logs } = await sharing($, on, files)

  await measure(30)
  await end('other')
  await measure(30)
  await clock.advance(MINUTE)

  expect(stored(files)?.sessions['sess-1']?.aliveAt).toBe(new Date(NOW + MINUTE).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the record holds a number procStart ; Should: copy it as text', async ($, on) => {
  const files: Files = {}
  const { measure, logs } = await sharing($, on, files)

  putFile(files, RECORD, JSON.stringify({ sessionId: 'sess-1', procStart: 12345 }))
  await measure(30)

  expect(stored(files)?.sessions['sess-1']).toMatchObject({ procStart: '12345' })
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the record has no procStart ; Should: write a null procStart', async ($, on) => {
  const files: Files = {}
  const { measure, logs } = await sharing($, on, files)

  putFile(files, RECORD, JSON.stringify({ sessionId: 'sess-1' }))
  await measure(30)

  expect(stored(files)?.sessions['sess-1']).toMatchObject({ procStart: null })
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the record is JSON null or text ; Should: still write with a null procStart', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs } = await sharing($, on, files)

  putFile(files, RECORD, 'null')
  await measure(30)
  await clock.advance(1000)
  putFile(files, RECORD, '"x"')
  await measure(31, FIVE(31))

  expect(stored(files)?.sessions['sess-1']).toMatchObject({ procStart: null })
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: no folder variable is set ; Should: write nothing and log why', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs } = await sharing($, on, files, { env: {} })

  await measure(30)

  expect(counted.writes).toBe(0)
  expect(about(logs, SHARED)).toEqual(['know-your-limits: the shared file could not be set up: Error: no folder variable is set'])
})

test('[Fail] When: CLAUDE_PID is missing ; Should: write nothing and log why', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs } = await sharing($, on, files, { hookEnv: {} })

  await measure(30)

  expect(counted.writes).toBe(0)
  expect(about(logs, SHARED)).toEqual(['know-your-limits: the shared file could not be set up: Error: CLAUDE_PID is not a whole number'])
})

test('[Fail] When: CLAUDE_PID is missing and three minutes pass ; Should: log one line and run no beat', async ($, on) => {
  const files: Files = {}
  const { clock, counted, logs } = await sharing($, on, files, { hookEnv: {} })

  await clock.advance(3 * MINUTE)

  expect([counted.writes, counted.usages]).toEqual([0, 1])
  expect(about(logs, SHARED)).toEqual(['know-your-limits: the shared file could not be set up: Error: CLAUDE_PID is not a whole number'])
})

test('[Fail] When: no folder variable is set and three minutes pass ; Should: log one line and run no beat', async ($, on) => {
  const files: Files = {}
  const { clock, counted, logs } = await sharing($, on, files, { env: {} })

  await clock.advance(3 * MINUTE)

  expect([counted.writes, counted.usages]).toEqual([0, 1])
  expect(about(logs, SHARED)).toEqual(['know-your-limits: the shared file could not be set up: Error: no folder variable is set'])
})

test('[Fail] When: plugin.json has no version and three minutes pass ; Should: log one line and run no beat', async ($, on) => {
  const files: Files = {}
  const { clock, counted, logs } = await sharing($, on, files, { manifest: '{}' })

  await clock.advance(3 * MINUTE)

  expect([counted.writes, counted.usages]).toEqual([0, 1])
  expect(about(logs, SHARED)).toEqual(['know-your-limits: the shared file could not be set up: Error: plugin.json has no version'])
})

test('[Success] When: two measures write ; Should: read the Claude Code record once', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs } = await sharing($, on, files)

  await measure(30)
  await measure(50)

  expect([counted.writes, counted.reads]).toEqual([2, 2])
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: CLAUDE_PID is missing and two measures run ; Should: write nothing and log one line', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs } = await sharing($, on, files, { hookEnv: {} })

  await measure(30)
  await measure(50)

  expect(counted.writes).toBe(0)
  expect(about(logs, SHARED)).toEqual(['know-your-limits: the shared file could not be set up: Error: CLAUDE_PID is not a whole number'])
})

test('[Fail] When: CLAUDE_PID is missing and session.start runs again ; Should: start no beat', async ($, on) => {
  const files: Files = {}
  const { clock, counted } = await sharing($, on, files, { hookEnv: {} })

  await clock.advance(MINUTE)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(3 * MINUTE)

  expect([counted.writes, counted.usages]).toEqual([0, 1])
})

test('[Success] When: the Claude Code record does not exist ; Should: write a null procStart and keep the heartbeat', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs } = await sharing($, on, files)

  delete files[RECORD]
  await measure(30)

  expect(stored(files)?.sessions['sess-1']?.procStart).toBeNull()

  await clock.advance(MINUTE)

  expect(stored(files)?.sessions['sess-1']?.aliveAt).toBe(new Date(NOW + MINUTE).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: hookEnv refuses once, then answers ; Should: log one line, then write the entry', async ($, on) => {
  const files: Files = {}
  const { measure, live, logs } = await sharing($, on, files)

  live.isHookEnvDown = true
  await measure(30)
  live.isHookEnvDown = false
  await measure(31)

  expect(about(logs, SHARED)).toEqual(['know-your-limits: the shared file could not be set up: HooksError: know-your-limits: $.process.hookEnv: env down'])
  expect(Object.keys(stored(files)?.sessions ?? {})).toEqual(['sess-1'])
})

test('[Fail] When: the record read gives half-written text once ; Should: write a null procStart, then the record value at the next write', async ($, on) => {
  const files: Files = {}
  const { measure, clock, live, logs } = await sharing($, on, files)

  live.isRecordTorn = true
  await measure(30)

  expect(stored(files)?.sessions['sess-1']?.procStart).toBeNull()

  live.isRecordTorn = false
  await clock.advance(1000)
  await measure(30, FIVE(31))

  expect(stored(files)?.sessions['sess-1']?.procStart).toBe('98765')
  expect(about(logs, SHARED)).toHaveLength(1)
})

test('[Fail] When: plugin.json has no version ; Should: write nothing and log why', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs } = await sharing($, on, files, { manifest: '{}' })

  await measure(30)

  expect(counted.writes).toBe(0)
  expect(about(logs, SHARED)).toEqual(['know-your-limits: the shared file could not be set up: Error: plugin.json has no version'])
})

test('[Fail] When: the session id cannot be read ; Should: answer the hook and log one line', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs, live } = await sharing($, on, files)

  live.isIdDown = true
  await measure(30)

  expect(counted.writes).toBe(0)
  expect(logs.filter(line => line.startsWith('know-your-limits: the shared file could not be updated'))).toHaveLength(1)
})

test('[Fail] When: the usage read fails at the heartbeat ; Should: log the heartbeat and beat again', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs, live } = await sharing($, on, files)

  await measure(30)
  live.isUsageDown = true
  await clock.advance(MINUTE)
  live.isUsageDown = false
  await clock.advance(MINUTE)

  expect(logs.filter(line => line.startsWith('know-your-limits: the shared file heartbeat failed'))).toHaveLength(1)
  expect(stored(files)?.sessions['sess-1']?.aliveAt).toBe(new Date(NOW + 2 * MINUTE).toISOString())
})

test('[Success] When: a session ends that never wrote ; Should: touch no file', async ($, on) => {
  const files: Files = {}
  const { end, counted, logs } = await sharing($, on, files)

  await end('other')

  expect(counted.writes).toBe(0)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: several measures run ; Should: read the record and the manifest once and the settings only at a beat', async ($, on) => {
  const files: Files = {}
  const { measure, counted, clock, logs } = await sharing($, on, files)

  await measure(30)
  await measure(31)
  await measure(32)

  expect([counted.reads, counted.settings]).toEqual([2, 0])

  await clock.advance(MINUTE)

  expect(counted.settings).toBe(1)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the session ends twice ; Should: remove its entry once', async ($, on) => {
  const files: Files = {}
  const { measure, end, counted, logs } = await sharing($, on, files)

  await measure(30)
  await end('other')
  const after = counted.writes

  await end('other')

  expect(counted.writes).toBe(after)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: a window reset time moves with the same points ; Should: write the new reset time', async ($, on) => {
  const files: Files = {}
  const { measure, counted, clock, logs } = await sharing($, on, files)

  await measure(30, FIVE(30))
  await clock.advance(1000)
  await measure(30, [{ kind: 'five_hour', percentUsed: 30, resetsAt: resetIn(5 * HOUR) }])

  expect(counted.writes).toBe(2)
  expect(stored(files)?.account.windows.five_hour?.resetsAt).toBe(resetIn(5 * HOUR))
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: the usage read fails after a state change ; Should: answer the hook and log one line', async ($, on) => {
  const files: Files = {}
  const { logs, live, counted } = await sharing($, on, files)

  live.isUsageDown = true
  const result = await $.session.state({ status: 'busy' })

  expect(result).toEqual({ status: 'busy' })
  expect(counted.writes).toBe(0)
  expect(logs.filter(line => line.startsWith('know-your-limits: the shared file could not be updated'))).toHaveLength(1)
})

const SEVENTEEN = { five_hour: [4, 3, 2, 1].map(n => ({ resetsAt: resetIn(-n * 5 * HOUR), final: 17 })) }

const seedHistory = (files: Files): void => {
  putFile(files, STATE_FILE, JSON.stringify({ version: 1, writer: '1.2.0', account: { windows: {} }, sessions: {}, history: SEVENTEEN }))
}

const LIT = { isOn: true, belowSince: null, litAt: NOW - 2 * MINUTE, told: { at: NOW - MINUTE, value: 45 / HOUR } }
const CASE_1: SessionRateLimit = { kind: 'five_hour', percentUsed: 50, resetsAt: resetIn(2 * HOUR) }
const CASE_3: SessionRateLimit = { kind: 'five_hour', percentUsed: 20, resetsAt: resetIn(3 * HOUR) }
const YOUNG: SessionRateLimit = { kind: 'five_hour', percentUsed: 2, resetsAt: resetIn(4.8 * HOUR) }
const CASE_1_DERIVED = { atReset: 74.5, rate: 12.2, pace: -51, level: 'ok', outAt: null, burst: null }
const NO_DERIVED = { atReset: null, rate: null, pace: null, level: null, outAt: null, burst: null }

for (const row of [
  {
    name: '[Success] When: the first worked case measures with four 5h windows of final 17 in the file ; Should: write atReset 74.5, rate 12.2 and pace -51 ok',
    hasHistory: true,
    stored: {},
    limit: CASE_1,
    derived: CASE_1_DERIVED,
  },
  {
    name: '[Success] When: the third worked case measures with the 5h burst lit at 45% per hour ; Should: write pace +69 hot, the run-out and the burst since it lit',
    hasHistory: true,
    stored: {
      samples: { five_hour: { resetsAt: CASE_3.resetsAt, samples: [{ at: NOW - 20 * MINUTE, used: 5 }] } },
      burst: { latches: { five_hour: LIT }, held: {} },
    },
    limit: CASE_3,
    derived: { atReset: 155, rate: 45, pace: 69, level: 'hot', outAt: new Date(NOW + 6_400_000).toISOString(), burst: { rate: 45, since: new Date(NOW - 2 * MINUTE).toISOString() } },
  },
  {
    name: '[Success] When: the 5h burst is lit and its rate is not known yet ; Should: write a null burst',
    hasHistory: true,
    stored: { burst: { latches: { five_hour: LIT }, held: {} } },
    limit: CASE_1,
    derived: CASE_1_DERIVED,
  },
  {
    name: '[Success] When: a window inside its warm-up measures with history ; Should: write atReset and rate with a null pace and level',
    hasHistory: true,
    stored: {},
    limit: YOUNG,
    derived: { atReset: 22, rate: 4.2, pace: null, level: null, outAt: null, burst: null },
  },
  {
    name: '[Success] When: a window inside its warm-up measures without history ; Should: write every derived field null',
    hasHistory: false,
    stored: {},
    limit: YOUNG,
    derived: NO_DERIVED,
  },
  {
    name: '[Success] When: a window at 100% used inside its warm-up measures without history ; Should: write pace 100 over and the run-out now with no projection',
    hasHistory: false,
    stored: {},
    limit: { ...YOUNG, percentUsed: 100 },
    derived: { atReset: null, rate: null, pace: 100, level: 'over', outAt: new Date(NOW).toISOString(), burst: null },
  },
] satisfies { name: string; hasHistory: boolean; stored: Record<string, unknown>; limit: SessionRateLimit; derived: object }[]) {
  test(row.name, async ($, on) => {
    const files: Files = {}

    if (row.hasHistory) {
      seedHistory(files)
    }

    const { measure, logs } = await sharing($, on, files, { stored: row.stored })

    await measure(30, [row.limit])

    expect(stored(files)?.account.windows.five_hour).toEqual({
      updatedAt: new Date(NOW).toISOString(),
      used: row.limit.percentUsed,
      resetsAt: row.limit.resetsAt,
      ...row.derived,
    })
    expect(about(logs, SHARED)).toEqual([])
  })
}

test('[Success] When: the first measure finds four 5h windows of final 17 in the file ; Should: show pace -51% in /know-your-limits', async ($, on) => {
  const files: Files = {}

  seedHistory(files)
  const { measure, live, logs } = await sharing($, on, files, { over: { 'ui.open': UNPLACED } })

  live.limits = [CASE_1]
  await measure(30, [CASE_1])
  const { text } = await run($)

  expect(text).toContain('pace -51%')
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: one hour later the same used reads a lower pace level ; Should: write again with the derived fields replaced', async ($, on) => {
  const files: Files = {}
  const limit: SessionRateLimit = { kind: 'five_hour', percentUsed: 70, resetsAt: resetIn(2.5 * HOUR) }

  seedHistory(files)
  const { measure, clock, logs } = await sharing($, on, files)

  await measure(30, [limit])

  expect(stored(files)?.account.windows.five_hour).toMatchObject({ pace: 56, level: 'hot' })

  await clock.advance(HOUR)
  await measure(30, [limit])

  expect(stored(files)?.account.windows.five_hour).toEqual({
    updatedAt: new Date(NOW + HOUR).toISOString(),
    used: 70,
    resetsAt: limit.resetsAt,
    atReset: 92.5,
    rate: 15,
    pace: -25,
    level: 'ok',
    outAt: null,
    burst: null,
  })
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: a window leaves its warm-up at ok with the same whole point ; Should: write its pace and level', async ($, on) => {
  const files: Files = {}

  seedHistory(files)
  const { measure, clock, logs } = await sharing($, on, files)

  await measure(30, [YOUNG])
  await clock.advance(30 * MINUTE)
  await measure(30, [YOUNG])

  expect(stored(files)?.account.windows.five_hour).toEqual({
    updatedAt: new Date(NOW + 30 * MINUTE).toISOString(),
    used: 2,
    resetsAt: YOUNG.resetsAt,
    atReset: 15.9,
    rate: 3.2,
    pace: -86,
    level: 'ok',
    outAt: null,
    burst: null,
  })
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the heartbeat writes after a measure ; Should: leave the derived fields as the measure wrote them', async ($, on) => {
  const files: Files = {}

  seedHistory(files)
  const { measure, clock, logs } = await sharing($, on, files)

  await measure(30, [CASE_1])
  await clock.advance(MINUTE)

  expect(stored(files)?.sessions['sess-1']?.aliveAt).toBe(new Date(NOW + MINUTE).toISOString())
  expect(stored(files)?.account.windows.five_hour).toEqual({
    updatedAt: new Date(NOW).toISOString(),
    used: 50,
    resetsAt: CASE_1.resetsAt,
    ...CASE_1_DERIVED,
  })
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: the history read of state.json is refused ; Should: project from the window average, log one line, and take the history of the next write', async ($, on) => {
  const files: Files = {}

  seedHistory(files)
  const { measure, live, logs } = await sharing($, on, files, { over: { 'ui.open': UNPLACED } })

  live.limits = [CASE_1]
  live.refusedOnce = [STATE_FILE]
  await measure(30, [CASE_1])

  expect(stored(files)?.account.windows.five_hour).toMatchObject({ atReset: 83.3, rate: 16.7, pace: -33, level: 'ok', outAt: null })
  expect(about(logs, SHARED)).toEqual(['know-your-limits: the shared file could not be read for its history: HooksError: know-your-limits: $.fs.read: busy'])

  const { text } = await run($)

  expect(text).toContain('pace -51%')
})

test('[Success] When: a second measure follows a landed write ; Should: read state.json no more for its history', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs } = await sharing($, on, files)

  await measure(30, FIVE(30))
  await measure(30, FIVE(30.6))

  expect([counted.writes, counted.stateReads]).toEqual([1, 0])
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: a history read is refused while no write lands ; Should: read the history again at the next measure', async ($, on) => {
  const files: Files = {}

  seedHistory(files)
  const { measure, live, logs } = await sharing($, on, files, { refuseWrites: true, over: { 'ui.open': UNPLACED } })

  live.limits = [CASE_1]
  live.refusedOnce = [STATE_FILE]
  await measure(30, [CASE_1])
  await measure(30, [CASE_1])
  const { text } = await run($)

  expect(text).toContain('pace -51%')
  expect(about(logs, SHARED)).toEqual([
    'know-your-limits: the shared file could not be read for its history: HooksError: know-your-limits: $.fs.read: busy',
    'know-your-limits: the shared file could not be written: HooksError: know-your-limits: $.fs.write: disk full',
    'know-your-limits: the shared file could not be written: HooksError: know-your-limits: $.fs.write: disk full',
  ])
})

const SEVENTY: SessionRateLimit = { kind: 'five_hour', percentUsed: 70, resetsAt: resetIn(2.5 * HOUR) }
const SEVENTY_HOT = /^5h +70% +pace \+56% +hot /m
const SEVENTY_HOT_LATER = /^5h +70% +pace \+51% +hot /m

test('[Fail] When: a measure at 70% used with 2h30 left reads four 5h windows of final 17 and its write is refused ; Should: show pace +56% hot in /know-your-limits and log the one write failure', async ($, on) => {
  const files: Files = {}

  seedHistory(files)
  const { measure, live, logs } = await sharing($, on, files, { refuseWrites: true, over: { 'ui.open': UNPLACED } })

  live.limits = [SEVENTY]
  await measure(30, [SEVENTY])
  const { text } = await run($)

  expect(text).toMatch(SEVENTY_HOT)
  expect(about(logs, SHARED)).toEqual(['know-your-limits: the shared file could not be written: HooksError: know-your-limits: $.fs.write: disk full'])
})

test('[Success] When: a reload finds a history in $.state, another in state.json, and a measure whose write is refused ; Should: draw /know-your-limits from the kept history', async ($, on) => {
  const files: Files = {}

  putFile(files, STATE_FILE, JSON.stringify({ version: 1, writer: '1.2.0', account: { windows: {} }, sessions: {}, history: { five_hour: SEVENTEEN.five_hour.map(one => ({ ...one, final: 40 })) } }))
  on('state.get', async (_, e, next) => {
    const got = await next(e)

    if (e.key === 'history' && got.value?.value === undefined) {
      return { value: { value: { shape: 'history-1', value: SEVENTEEN }, version: got.value?.version ?? 0 } }
    }

    return got
  })
  const { live, measure, logs } = await sharing($, on, files, { refuseWrites: true, over: { 'ui.open': UNPLACED } })

  live.limits = [SEVENTY]
  await measure(30, [SEVENTY])
  const { text } = await run($)

  expect(text).toMatch(SEVENTY_HOT)
  expect(about(logs, SHARED)).toEqual(['know-your-limits: the shared file could not be written: HooksError: know-your-limits: $.fs.write: disk full'])
})

test('[Success] When: a reload finds a history in $.state, an unparsable state.json, and a measure whose write is refused ; Should: read no history from the file and log only the write path', async ($, on) => {
  const files: Files = {}

  putFile(files, STATE_FILE, 'not json {')
  on('state.get', async (_, e, next) => {
    const got = await next(e)

    if (e.key === 'history' && got.value?.value === undefined) {
      return { value: { value: { shape: 'history-1', value: SEVENTEEN }, version: got.value?.version ?? 0 } }
    }

    return got
  })
  const { live, measure, logs } = await sharing($, on, files, { refuseWrites: true, over: { 'ui.open': UNPLACED } })

  live.limits = [SEVENTY]
  await measure(30, [SEVENTY])
  const { text } = await run($)

  expect(text).toMatch(SEVENTY_HOT)
  expect(about(logs, SHARED)).toEqual([
    'know-your-limits: the shared file was set aside as /cfg/know-your-limits/state.json.bad: it was unparsable',
    'know-your-limits: the shared file could not be written: HooksError: know-your-limits: $.fs.write: disk full',
  ])
})

test('[Success] When: the heartbeat lands several times with an unchanged history in state.json ; Should: draw the band once for the first history and no more', async ($, on) => {
  const files: Files = {}
  const drawn = { count: 0 }

  seedHistory(files)
  on('ui.render', ($, e) => {
    drawn.count += 1
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
  const { measure, live, clock, counted, logs } = await sharing($, on, files, { over: { 'ui.open': UNPLACED } })
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

  live.limits = [SEVENTY]
  drawn.count = 0
  await measure(30, [SEVENTY])
  await clock.advance(1_000)
  const first = drawn.count
  const written = counted.writes

  drawn.count = 0
  await clock.advance(3 * MINUTE)

  expect(first).toBe(1)
  expect(counted.writes).toBeGreaterThan(written)
  expect(drawn.count).toBe(0)
  expect(about(logs, SHARED)).toEqual([])
  expect((await run($)).text).toMatch(SEVENTY_HOT_LATER)
  await band.unmount()
})

test('[Success] When: /know-your-limits is asked while the first measure of a process is queued ; Should: show the pace with the history that measure read', async ($, on) => {
  const files: Files = {}

  seedHistory(files)
  const { measure, live, logs } = await sharing($, on, files, { over: { 'ui.open': UNPLACED } })

  live.limits = [SEVENTY]
  const [, { text }] = await Promise.all([measure(30, [SEVENTY]), run($)])

  expect(text).toMatch(SEVENTY_HOT)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: a write is refused and the next measure has the same reading ; Should: write the window with its derived fields at the next measure and log the one failure', async ($, on) => {
  const files: Files = {}

  seedHistory(files)
  const { measure, live, logs } = await sharing($, on, files)

  live.writesRefused = 1
  await measure(30, [CASE_1])
  await measure(30, [CASE_1])

  expect(stored(files)?.account.windows.five_hour).toEqual({
    updatedAt: new Date(NOW).toISOString(),
    used: 50,
    resetsAt: CASE_1.resetsAt,
    ...CASE_1_DERIVED,
  })
  expect(about(logs, SHARED)).toEqual(['know-your-limits: the shared file could not be written: HooksError: know-your-limits: $.fs.write: disk full'])
})

test('[Success] When: the session ends after another session added history ; Should: take the history its last write read', async ($, on) => {
  const files: Files = {}
  const { measure, end, live, logs } = await sharing($, on, files, { over: { 'ui.open': UNPLACED } })

  live.limits = [CASE_1]
  await measure(30, [CASE_1])
  const doc = stored(files)

  putFile(files, STATE_FILE, JSON.stringify({ ...doc, history: SEVENTEEN }))
  await end('clear')
  const { text } = await run($)

  expect(text).toContain('pace -51%')
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: no folder variable is set and a tool raises the context to 67% ; Should: still hand the hot line to the model and log only the setup line', async ($, on) => {
  const files: Files = {}
  const { tool, logs } = await sharing($, on, files, { env: {} })

  const ran = await tool(67, 1)

  expect(ran.additionalContext).toEqual([HOT_67])
  expect(about(logs, SHARED)).toEqual(['know-your-limits: the shared file could not be set up: Error: no folder variable is set'])
})

const STATUS_SPEC: ToolSpec = {
  name: 'know_your_limits_status',
  description:
    "Returns know-your-limits's current reading of the main session: context level, pace and run-out of the 5h and 7d rate-limit windows, session cache, where a fresh session starts, and whether to resume each idle subagent that edited files. Read-only, no input. Call it before dispatching subagents, at each stop point while the context level is above ok, and before choosing between resuming a subagent and starting a fresh one.",
  inputSchema: { type: 'object' },
  isDeferred: false,
}

const askStatus = ($: Engine, agentId?: string) => $.tool.call({ tool: STATUS, tool_use_id: 'status', agentId })

describe('the status tool', () => {
  test('[Success] When: the session starts ; Should: register the tool with its description, always visible', async ($, on) => {
    const { tools } = await simulate($, on)

    expect(tools).toEqual([STATUS_SPEC])
  })

  test('[Fail] When: the registration is refused ; Should: log it and finish the session start', async ($, on) => {
    const commands: string[] = []
    const { logs } = await simulate($, on, {
      'tool.register': () => ({ deny: 'not allowed' }),
      'command.register': (_, e) => {
        commands.push(e.name)

        return { value: { command: 'know-your-limits' } }
      },
    })

    expect(about(logs, ['know-your-limits: the status tool'])).toEqual(['know-your-limits: the status tool could not be registered: HooksError: know-your-limits: $.tool.register: not allowed'])
    expect(commands).toEqual(['know-your-limits'])
  })

  test('[Success] When: the usage moved since the last measure ; Should: answer the live reading with the fresh figure and the auto-compact line', async ($, on) => {
    const { measure } = await harness($, on, {
      'session.usage': () => ({ value: { startedAt: NOW, context: { window: 1_000_000, percent: 67, breakdown: PROBE }, rateLimits: [] } }),
    })

    await measure(10)
    const { result } = await askStatus($)

    expect(result).toBe(
      [
        'context: 67% used, level hot, next level full at 75%',
        HINT,
        'rate-limit windows: none (no subscription)',
        'session cache: no reading yet',
        'fresh session: starts at 6% (63k)',
        'idle implementers: none',
      ].join('\n'),
    )
  })

  test('[Success] When: auto-compact is off ; Should: answer with no auto-compact line', async ($, on) => {
    await simulate($, on, {
      'session.usage': () => ({ value: { startedAt: NOW, context: { window: 1_000_000, percent: 10, breakdown: PROBE_OFF }, rateLimits: [] } }),
    })
    const { result } = await askStatus($)

    expect(String(result).split('\n').slice(0, 2)).toEqual(['context: 10% used, level ok, next level warm at 35%', 'rate-limit windows: none (no subscription)'])
  })

  const gated: { name: string; options: PluginOptions; answer: string; asked: number }[] = [
    { name: '[Success] When: the context level blocks ; Should: answer the status with no question and refuse another tool', options: { context_full_action: 'block' }, answer: 'Keep blocked', asked: 1 },
    { name: '[Success] When: the context level asks ; Should: answer the status with no question', options: {}, answer: 'Block', asked: 1 },
  ]

  for (const row of gated) {
    test(row.name, { options: row.options }, async ($, on) => {
      const { asked, measure, call } = await gate($, on, [row.answer])

      await measure(80)
      const status = await askStatus($)
      const before = asked.length
      const other = await call('a')

      expect(status.result).toContain('context: ')
      expect(before).toBe(0)
      expect(other.deny).toContain(LIMIT_80)
      expect(asked).toHaveLength(row.asked)
    })
  }

  test('[Success] When: one implementer is idle and another runs ; Should: list only the idle one', async ($, on) => {
    const world: { list: AgentInfo[] } = { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] }

    await simulate($, on, { 'agent.list': () => ({ value: world.list }) })
    for (const id of [A, B]) {
      await $.tool.call({ tool: 'Edit', file_path: '/work/a.ts', old_string: 'a', new_string: 'b', agentId: id })
      await $.agent.report(toMain(id))
    }
    world.list = [agent(A, 'impl-a'), agent(B, 'impl-b', { status: 'running' })]
    const { result } = await askStatus($)

    expect(String(result).split('\n').slice(-2)).toEqual(['idle implementers:', warmA('150k', '150k', NOW + 4 * MIN)])
  })

  const LIVE: SessionPromptCache = { isWarm: true, expiresAt: NOW + 2 * HOUR, ttl: '1h', recacheTokens: 187_000 }
  const liveUsage: Hook<'session.usage'> = () => ({ value: { startedAt: NOW, context: { window: 1_000_000, percent: 10 }, rateLimits: [], promptCache: LIVE } })

  test('[Success] When: the usage read has a cache no measure brought ; Should: answer that cache', async ($, on) => {
    await simulate($, on, { 'session.usage': liveUsage })
    const { result } = await askStatus($)

    expect(String(result).split('\n')).toContain(`session cache: warm until ${hhmm(NOW + 2 * HOUR)}, 1h lifetime, 187k to write again once cold`)
  })

  test('[Success] When: the main session is busy and the usage read has a cache ; Should: answer it active', async ($, on) => {
    await simulate($, on, { 'session.usage': liveUsage })
    await $.session.state({ status: 'busy' })
    const { result } = await askStatus($)

    expect(String(result).split('\n')).toContain('session cache: active, 1h lifetime, 187k to write again once cold')
  })

  test('[Success] When: the command reads a cache no measure brought ; Should: report that cache', async ($, on) => {
    await simulate($, on, { 'ui.open': UNPLACED, 'session.usage': liveUsage })
    const { text } = await run($)

    expect(text).toContain(`The session cache stays warm until ${hhmm(NOW + 2 * HOUR)}.`)
  })

  test('[Success] When: the wake reads a cache no measure brought ; Should: put that cache in the prompt', { options: { wake_at: 75 } }, async ($, on) => {
    const { prompts, clock } = await timer($, on, { armed: { seed: { resetsAt: ARMED, used: 80 } }, windows: HOT, promptCache: LIVE })

    await clock.advance(HOUR / 2 + 60_000)

    expect(prompts[0]).toContain(`The session cache stays warm until ${hhmm(NOW + 2 * HOUR)}.`)
  })

  test('[Success] When: the usage read has no cache and the last measure had one ; Should: say there is no reading of it', async ($, on) => {
    await simulate($, on, { 'session.usage': usage(10, []) })
    await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [], promptCache: LIVE, changed: ['promptCache'] })
    const { result } = await askStatus($)

    expect(String(result).split('\n')).toContain('session cache: no reading yet')
  })

  test('[Success] When: agents_note is off and the agent list is refused ; Should: answer with no implementer part', { options: { agents_note: false } }, async ($, on) => {
    await simulate($, on, { 'agent.list': () => ({ deny: 'list down' }) })
    const { result } = await askStatus($)

    expect(String(result).split('\n').at(-1)).toBe('fresh session: no reading')
  })

  test('[Success] When: four idle implementers reported in another order than they began ; Should: list all four, newest report first', async ($, on) => {
    const world: { list: AgentInfo[] } = { list: [agent(A, 'impl-a'), agent(B, 'impl-b'), agent('agentccc3333', 'impl-c'), agent('agentddd4444', 'impl-d')] }
    const ids = world.list.map(one => one.id)
    const { clock } = await simulate($, on, { 'agent.list': () => ({ value: world.list }) })

    for (const id of ids) {
      await $.tool.call({ tool: 'Edit', file_path: '/work/a.ts', old_string: 'a', new_string: 'b', agentId: id })
    }

    for (const id of [ids[2], ids[0], ids[3], ids[1]]) {
      await clock.advance(1000)
      await $.agent.report(toMain(String(id)))
    }

    const { result } = await askStatus($)

    expect(String(result).split('\n').slice(-5).map(line => line.split(' (')[0])).toEqual([
      'idle implementers:',
      'know-your-limits: resume impl-b',
      'know-your-limits: resume impl-d',
      'know-your-limits: resume impl-a',
      'know-your-limits: resume impl-c',
    ])
  })

  test('[Success] When: a subagent calls the tool while the main session blocks ; Should: answer the reading of the main session', { options: { context_full_action: 'block' } }, async ($, on) => {
    const { measure } = await harness($, on, { 'session.usage': usage(80, []) })

    await measure(80)
    const { result } = await askStatus($, A)

    expect(String(result).split('\n')[0]).toBe('context: 80% used, level full, the last level')
  })

  test('[Success] When: the tool runs while a measure is under way ; Should: wait for it and keep the level it held', { options: { context_margin: 5 } }, async ($, on) => {
    const { measure } = await harness($, on, { 'session.usage': usage(62, []) })
    const measured = measure(66)
    const { result } = await askStatus($)

    await measured

    expect(String(result).split('\n')[0]).toBe('context: 62% used, level hot, next level full at 75%')
  })

  test('[Fail] When: the breakdown read fails ; Should: log it and answer the rest with no fresh reading and no auto-compact line', async ($, on) => {
    const { logs } = await simulate($, on, {
      'session.usage': (_, e) =>
        e.breakdown === undefined ? { value: { startedAt: NOW, context: { window: 1_000_000, percent: 10 }, rateLimits: [] } } : { deny: 'breakdown down' },
    })
    const { result } = await askStatus($)

    expect(String(result).split('\n').slice(0, 2)).toEqual(['context: 10% used, level ok, next level warm at 35%', 'rate-limit windows: none (no subscription)'])
    expect(String(result).split('\n')).toContain('fresh session: no reading')
    expect(about(logs, ['know-your-limits: the context breakdown'])).toEqual(['know-your-limits: the context breakdown could not be read: HooksError: know-your-limits: $.session.usage: breakdown down'])
  })

  test('[Fail] When: the agent list cannot be read ; Should: refuse with the error in place of a reading with no implementers', async ($, on) => {
    await simulate($, on, { 'agent.list': () => ({ deny: 'list down' }) })
    const { deny } = await askStatus($)

    expect(deny).toBe('know-your-limits: the session could not be read: HooksError: know-your-limits: $.agent.list: list down')
  })

  test('[Fail] When: the usage read fails ; Should: refuse with the error and log it', async ($, on) => {
    const { logs } = await simulate($, on, { 'session.usage': () => ({ deny: 'usage down' }) })
    const { deny } = await askStatus($)

    expect(deny).toBe('know-your-limits: the session could not be read: HooksError: know-your-limits: $.session.usage: usage down')
    expect(about(logs, ['know-your-limits: the status tool'])).toEqual(['know-your-limits: the status tool could not read the session: HooksError: know-your-limits: $.session.usage: usage down'])
  })
})

type TalkStep = { do: 'prompt' | 'measure' | 'send' | 'typedOver' | 'tool' | 'subagent'; at: number | undefined; limits?: SessionRateLimit[] }

const talk = async ($: Engine, on: On, over: Overrides = {}) => {
  const live: { percent: number | undefined; limits: SessionRateLimit[] } = { percent: 10, limits: [] }
  const prompted: (string | undefined)[] = []
  const door: { answer: 'enter' | 'drop' | 'break' | 'hold'; held: ((answer: 'enter' | 'drop') => void)[] } = { answer: 'enter', held: [] }
  const { logs, clock } = await simulate($, on, {
    'session.usage': () => ({ value: { startedAt: NOW, context: { window: 1_000_000, percent: live.percent }, rateLimits: live.limits } }),
    'prompt.submit': async (_, e) => {
      prompted.push(e.context?.join('\n'))

      if (door.answer === 'break') {
        throw new Error('host gone')
      }

      const answer = door.answer === 'hold' ? await new Promise<'enter' | 'drop'>(resolve => door.held.push(resolve)) : door.answer

      return answer === 'drop' ? { drop: 'blocked' } : { text: e.text }
    },
    ...over,
  })

  const say = async (step: TalkStep): Promise<string | undefined> => {
    live.percent = step.at
    live.limits = step.limits ?? []

    if (step.do === 'prompt' || step.do === 'measure') {
      await $.session.measure({ context: { window: 1_000_000, percent: step.at }, rateLimits: live.limits, changed: ['context', 'rateLimits'] })
    }

    if (step.do === 'measure') {
      return undefined
    }

    if (step.do === 'prompt' || step.do === 'send' || step.do === 'typedOver') {
      await submit($, 'hi', step.do === 'typedOver' ? 'turn-1' : undefined)

      return prompted.at(-1)
    }

    const ran = await $.classic.PostToolUse({
      tool_name: 'Read',
      tool_input: {},
      tool_response: {},
      tool_use_id: 't',
      ...(step.do === 'subagent' ? { agent_id: A } : {}),
    })

    return ran.additionalContext?.join('\n')
  }

  return { say, prompted, logs, clock, live, door }
}

const seven = (percentUsed: number): SessionRateLimit[] => [{ kind: 'seven_day', percentUsed, resetsAt: resetIn(84 * HOUR) }]
const five = (percentUsed: number, left = 2.5 * HOUR): SessionRateLimit[] => [{ kind: 'five_hour', percentUsed, resetsAt: resetIn(left) }]

const SEVEN_WARM = 'know-your-limits: 7d pace warm +22%, out in 2d 20h: spending faster than the window allows, ease off'
const FIVE_HOT = 'know-your-limits: 5h pace hot +50%, out in 1h40: show the pace and ask before starting long work'
const FIVE_BURST = 'know-your-limits: 5h burst, 120% per hour over the last 20 minutes'
const WARM_45 = 'know-your-limits: context warm 45%: consider a fresh session at the next natural stop point'

describe('the readings between levels', () => {
  const talks: { name: string; options?: PluginOptions; steps: (TalkStep & { gets: string | undefined })[] }[] = [
    {
      name: '[Success] When: prompts come while the context and the pace stand above ok ; Should: give the reading with each one',
      steps: [
        { do: 'prompt', at: 53, limits: seven(55), gets: `know-your-limits: context warm 53%: consider a fresh session at the next natural stop point\n${SEVEN_WARM}` },
        { do: 'prompt', at: 53, limits: seven(55), gets: 'know-your-limits: now context 53% (warm, hot at 65%), 7d pace +22% (warm), out in 2d 20h' },
        { do: 'prompt', at: 20, limits: seven(55), gets: `${SEVEN_WARM}\nknow-your-limits: context back to ok, 20%` },
        { do: 'prompt', at: 20, limits: seven(55), gets: 'know-your-limits: now 7d pace +22% (warm), out in 2d 20h' },
      ],
    },
    {
      name: '[Success] When: the context stands at the last level ; Should: name the level alone',
      steps: [
        { do: 'prompt', at: 78, gets: 'know-your-limits: context full 78%: stop now and start a fresh session' },
        { do: 'prompt', at: 79, gets: 'know-your-limits: now context 79% (full)' },
      ],
    },
    {
      name: '[Success] When: a long turn fills the context ; Should: give a reading at each 5 points since the last value',
      steps: [
        { do: 'tool', at: 45, gets: WARM_45 },
        { do: 'tool', at: 49, gets: undefined },
        { do: 'tool', at: 50, gets: 'know-your-limits: now context 50% (warm, hot at 65%)' },
        { do: 'tool', at: 54, gets: undefined },
        { do: 'prompt', at: 54, gets: 'know-your-limits: now context 54% (warm, hot at 65%)' },
        { do: 'tool', at: 58, gets: 'know-your-limits: context burst, up 13% in the last 4 tool calls' },
        { do: 'tool', at: 59, gets: 'know-your-limits: now context 59% (warm, hot at 65%)' },
      ],
    },
    {
      name: '[Success] When: a compaction empties the context in a turn ; Should: say once that it is back to ok',
      steps: [
        { do: 'tool', at: 66, gets: 'know-your-limits: context hot 66%: finish the current piece only, then start a fresh session' },
        { do: 'tool', at: 20, gets: 'know-your-limits: context back to ok, 20%' },
        { do: 'tool', at: 21, gets: undefined },
        { do: 'prompt', at: 21, gets: undefined },
      ],
    },
    {
      name: '[Success] When: the context figure is missing after a level ; Should: say nothing until it returns',
      steps: [
        { do: 'prompt', at: 45, gets: WARM_45 },
        { do: 'prompt', at: undefined, gets: undefined },
        { do: 'prompt', at: 12, gets: 'know-your-limits: context back to ok, 12%' },
      ],
    },
    {
      name: '[Success] When: the pace falls back to ok ; Should: give its window and value once',
      steps: [
        { do: 'prompt', at: 10, limits: seven(55), gets: SEVEN_WARM },
        { do: 'prompt', at: 10, limits: seven(40), gets: 'know-your-limits: 7d pace back to ok, -33%' },
        { do: 'prompt', at: 10, limits: seven(40), gets: undefined },
      ],
    },
    {
      name: '[Success] When: the window of the pace resets ; Should: say that it has no pace yet, once',
      steps: [
        { do: 'prompt', at: 10, limits: five(60), gets: FIVE_HOT },
        { do: 'prompt', at: 10, limits: five(1, 4.9 * HOUR), gets: 'know-your-limits: 5h window reset, no pace yet' },
        { do: 'prompt', at: 10, limits: five(1, 4.9 * HOUR), gets: undefined },
      ],
    },
    {
      name: '[Success] When: the rate-limit windows disappear from the reading ; Should: say nothing about the pace',
      steps: [
        { do: 'prompt', at: 10, limits: five(60), gets: FIVE_HOT },
        { do: 'prompt', at: 10, gets: undefined },
      ],
    },
    {
      name: '[Success] When: the action of the level is none ; Should: give no reading and no return to ok',
      options: { context_warm_action: 'none' },
      steps: [
        { do: 'prompt', at: 50, gets: undefined },
        { do: 'tool', at: 60, gets: undefined },
        { do: 'prompt', at: 10, gets: undefined },
      ],
    },
    {
      name: '[Success] When: a tool result comes while the pace stands above ok ; Should: give no pace reading and still say its return to ok',
      steps: [
        { do: 'prompt', at: 10, limits: seven(55), gets: SEVEN_WARM },
        { do: 'tool', at: 10, limits: seven(55), gets: undefined },
        { do: 'prompt', at: 10, limits: seven(40), gets: 'know-your-limits: 7d pace back to ok, -33%' },
      ],
    },
    {
      name: '[Success] When: the context figure is missing while the pace stands above ok ; Should: still give the pace reading',
      steps: [
        { do: 'prompt', at: 45, gets: WARM_45 },
        { do: 'prompt', at: undefined, limits: seven(55), gets: SEVEN_WARM },
        { do: 'prompt', at: undefined, limits: seven(55), gets: 'know-your-limits: now 7d pace +22% (warm), out in 2d 20h' },
      ],
    },
    {
      name: '[Success] When: the window of the pace keeps no reset time ; Should: say nothing about the pace',
      steps: [
        { do: 'prompt', at: 10, limits: five(60), gets: FIVE_HOT },
        { do: 'prompt', at: 10, limits: [{ kind: 'five_hour', percentUsed: 60 }], gets: undefined },
      ],
    },
    {
      name: '[Success] When: the reset time of the pace window passes with no new reading ; Should: say that it has no pace yet',
      steps: [
        { do: 'prompt', at: 10, limits: five(60), gets: FIVE_HOT },
        { do: 'prompt', at: 10, limits: five(60, -HOUR), gets: 'know-your-limits: 5h window reset, no pace yet' },
      ],
    },
    {
      name: '[Success] When: the second window falls back to ok ; Should: name that window',
      steps: [
        { do: 'prompt', at: 10, limits: [...five(20), ...seven(55)], gets: SEVEN_WARM },
        { do: 'prompt', at: 10, limits: [...five(20), ...seven(40)], gets: 'know-your-limits: 7d pace back to ok, -33%' },
      ],
    },
    {
      name: '[Success] When: the context action is none beside a pace line ; Should: leave the context out of every line',
      options: { context_warm_action: 'none' },
      steps: [
        { do: 'prompt', at: 50, limits: seven(55), gets: SEVEN_WARM },
        { do: 'prompt', at: 10, limits: seven(55), gets: SEVEN_WARM },
      ],
    },
    {
      name: '[Success] When: the pace action is none beside a context line ; Should: leave the pace out of every line',
      options: { pace_warm_action: 'none' },
      steps: [
        { do: 'prompt', at: 45, limits: seven(55), gets: WARM_45 },
        { do: 'prompt', at: 45, limits: seven(55), gets: 'know-your-limits: now context 45% (warm, hot at 65%)' },
      ],
    },
    {
      name: '[Success] When: a tool of a subagent finishes first ; Should: keep the line for the main session',
      steps: [
        { do: 'subagent', at: 45, gets: undefined },
        { do: 'tool', at: 45, gets: WARM_45 },
        { do: 'subagent', at: 51, gets: undefined },
        { do: 'tool', at: 51, gets: 'know-your-limits: now context 51% (warm, hot at 65%)' },
      ],
    },
    {
      name: '[Success] When: a burst lights inside a level ; Should: give the reading, then the burst',
      steps: [
        { do: 'tool', at: 46, gets: 'know-your-limits: context warm 46%: consider a fresh session at the next natural stop point' },
        { do: 'tool', at: 57, gets: 'know-your-limits: now context 57% (warm, hot at 65%)\nknow-your-limits: context burst, up 11% in the last 1 tool call' },
      ],
    },
    {
      name: '[Success] When: a context line waits and the context is already back to ok ; Should: say the return once',
      steps: [
        { do: 'prompt', at: 46, gets: 'know-your-limits: context warm 46%: consider a fresh session at the next natural stop point' },
        { do: 'measure', at: 66, gets: undefined },
        { do: 'send', at: 10, gets: 'know-your-limits: context hot 66%: finish the current piece only, then start a fresh session\nknow-your-limits: context back to ok, 10%' },
        { do: 'send', at: 10, gets: undefined },
      ],
    },
    {
      name: '[Success] When: a pace line waits and its window has already reset ; Should: say the reset once',
      steps: [
        { do: 'prompt', at: 10, limits: five(60), gets: FIVE_HOT },
        { do: 'measure', at: 10, limits: five(90), gets: undefined },
        { do: 'send', at: 10, limits: five(1, 4.9 * HOUR), gets: 'know-your-limits: 5h pace over +800%, out in 16m: start nothing new, finish the current step, then pause\nknow-your-limits: 5h window reset, no pace yet' },
        { do: 'send', at: 10, limits: five(1, 4.9 * HOUR), gets: undefined },
      ],
    },
    {
      name: '[Success] When: a pace line waits for one window and the told window falls back to ok ; Should: say that the waiting window reset',
      steps: [
        { do: 'prompt', at: 10, limits: seven(55), gets: SEVEN_WARM },
        { do: 'measure', at: 10, limits: [...five(90), ...seven(55)], gets: undefined },
        { do: 'send', at: 10, limits: [...five(1, 4.9 * HOUR), ...seven(40)], gets: 'know-your-limits: 5h pace over +800%, out in 16m: start nothing new, finish the current step, then pause\nknow-your-limits: 5h window reset, no pace yet' },
        { do: 'send', at: 10, limits: [...five(1, 4.9 * HOUR), ...seven(40)], gets: undefined },
      ],
    },
    {
      name: '[Success] When: a context line waits and the context grew 5 points inside its level before a tool result ; Should: give the line alone, then a reading',
      steps: [
        { do: 'subagent', at: 45, gets: undefined },
        { do: 'tool', at: 51, gets: WARM_45 },
        { do: 'tool', at: 52, gets: 'know-your-limits: now context 52% (warm, hot at 65%)' },
      ],
    },
    {
      name: '[Success] When: a prompt is typed over a running turn while a level line waits ; Should: give it no line and give the line to the next tool result',
      steps: [
        { do: 'measure', at: 45, gets: undefined },
        { do: 'typedOver', at: 45, gets: undefined },
        { do: 'tool', at: 45, gets: WARM_45 },
      ],
    },
    {
      name: '[Success] When: a prompt is typed over a running turn that ends with no tool result ; Should: give the waiting line to the next prompt',
      steps: [
        { do: 'measure', at: 45, gets: undefined },
        { do: 'typedOver', at: 45, gets: undefined },
        { do: 'send', at: 45, gets: WARM_45 },
      ],
    },
    {
      name: '[Success] When: a prompt is typed over a running turn after the context fell to ok ; Should: give the return to the next tool result',
      steps: [
        { do: 'prompt', at: 45, gets: WARM_45 },
        { do: 'typedOver', at: 10, gets: undefined },
        { do: 'tool', at: 10, gets: 'know-your-limits: context back to ok, 10%' },
      ],
    },
    {
      name: '[Success] When: a prompt is typed over a running turn while the context stands above ok ; Should: count the 5 points from the last value that Claude read',
      steps: [
        { do: 'prompt', at: 45, gets: WARM_45 },
        { do: 'typedOver', at: 49, gets: undefined },
        { do: 'tool', at: 50, gets: 'know-your-limits: now context 50% (warm, hot at 65%)' },
      ],
    },
    {
      name: '[Success] When: a context line waits and the pace is above ok with no line of its own ; Should: give the context line, then a reading of the pace alone',
      steps: [
        { do: 'measure', at: 45, gets: undefined },
        { do: 'send', at: 45, limits: seven(55), gets: `${WARM_45}\nknow-your-limits: now 7d pace +22% (warm), out in 2d 20h` },
        { do: 'send', at: 45, limits: seven(40), gets: 'know-your-limits: 7d pace back to ok, -33%\nknow-your-limits: now context 45% (warm, hot at 65%)' },
      ],
    },
  ]

  for (const row of talks) {
    test(row.name, { options: row.options ?? {} }, async ($, on) => {
      const { say } = await talk($, on)
      const got: (string | undefined)[] = []

      for (const step of row.steps) {
        got.push(await say(step))
      }

      expect(got).toEqual(row.steps.map(step => step.gets))
    })
  }

  test('[Success] When: parallel tool results pass the 5 points together ; Should: give one reading', async ($, on) => {
    const { say } = await talk($, on)

    await say({ do: 'tool', at: 45 })
    const got = await Promise.all([say({ do: 'tool', at: 50 }), say({ do: 'tool', at: 50 }), say({ do: 'tool', at: 50 })])

    expect(got.filter(text => text !== undefined)).toEqual(['know-your-limits: now context 50% (warm, hot at 65%)'])
  })

  for (const row of [
    { name: '[Success] When: a burst waits and the context rises to a level ; Should: give the level line, then the burst', options: { context_warm_at: 45 }, from: 42, to: 46, gets: `know-your-limits: context warm 46%: consider a fresh session at the next natural stop point\n${FIVE_BURST}` },
    { name: '[Success] When: a burst waits and the context falls to ok ; Should: give the return to ok, then the burst', from: 50, to: 10, gets: `know-your-limits: context back to ok, 10%\n${FIVE_BURST}` },
  ] satisfies { name: string; options?: PluginOptions; from: number; to: number; gets: string }[]) {
    test(row.name, { options: row.options ?? {} }, async ($, on) => {
      const { say, clock } = await talk($, on)

      await say({ do: 'tool', at: row.from, limits: five(1, 4.8 * HOUR) })
      await clock.advance(12 * 60_000)
      await $.session.measure({ context: { window: 1_000_000, percent: row.from }, rateLimits: five(25, 4.8 * HOUR), changed: ['rateLimits'] })

      expect(await say({ do: 'tool', at: row.to, limits: five(25, 4.8 * HOUR) })).toBe(row.gets)
    })
  }

  test('[Success] When: a burst waits and a tool call lights another ; Should: give both after the level line', { options: { context_warm_at: 45 } }, async ($, on) => {
    const { say, clock } = await talk($, on)

    await say({ do: 'tool', at: 42, limits: five(1, 4.8 * HOUR) })
    await clock.advance(12 * 60_000)
    await $.session.measure({ context: { window: 1_000_000, percent: 42 }, rateLimits: five(25, 4.8 * HOUR), changed: ['rateLimits'] })

    expect(await say({ do: 'tool', at: 57, limits: five(25, 4.8 * HOUR) })).toBe(
      `know-your-limits: context warm 57%: consider a fresh session at the next natural stop point\n${FIVE_BURST}\nknow-your-limits: context burst, up 15% in the last 1 tool call`,
    )
  })

  test('[Fail] When: the report of the reset timer is dropped ; Should: say later that the window reset', { options: { wake_at: 75 } }, async ($, on) => {
    const prompted: (string | undefined)[] = []
    const { say, clock } = await talk($, on, {
      'prompt.submit': (_, e) => {
        if (e.origin.kind === 'plugin') {
          return { drop: 'busy' }
        }

        prompted.push(e.context?.join('\n'))

        return { text: e.text }
      },
    })

    await say({ do: 'prompt', at: 50, limits: five(90, HOUR) })
    await clock.advance(HOUR + 60_000)
    await say({ do: 'prompt', at: 50, limits: five(1, 5.9 * HOUR) })

    expect(prompted.at(-1)).toBe('know-your-limits: context warm 50%: consider a fresh session at the next natural stop point\nknow-your-limits: 5h window reset, no pace yet')
  })

  test('[Success] When: the reset timer wakes the session while the 7d pace is the worse ; Should: still say later that the 7d pace is back to ok', { options: { wake_at: 75 } }, async ($, on) => {
    const { say, clock } = await talk($, on)

    await say({ do: 'prompt', at: 10, limits: [...five(90, HOUR), ...seven(95)] })
    await clock.advance(HOUR + 60_000)

    expect(await say({ do: 'prompt', at: 10, limits: [...five(1, 5 * HOUR), ...seven(40)] })).toBe('know-your-limits: 7d pace back to ok, -35%')
  })

  test('[Success] When: a tool result follows a resume into the same level ; Should: give the reading', async ($, on) => {
    const { say } = await talk($, on)

    await say({ do: 'prompt', at: 50 })
    await $.session.end({ reason: 'resume', sessionId: 'one', resume: { id: 'two' } })

    expect(await say({ do: 'tool', at: 57 })).toBe('know-your-limits: now context 57% (warm, hot at 65%)')
  })

  test('[Success] When: the conversation is cleared ; Should: say nothing about the return to ok', async ($, on) => {
    const { say } = await talk($, on)

    await say({ do: 'prompt', at: 50 })
    await $.session.end({ reason: 'clear', sessionId: 'one', resume: { id: 'one' } })

    expect(await say({ do: 'prompt', at: 5 })).toBeUndefined()
  })

  test('[Success] When: the reset timer wakes the session ; Should: add no reading to its report and no reset line after it', { options: { wake_at: 75 } }, async ($, on) => {
    const { say, prompted, clock } = await talk($, on)

    await say({ do: 'prompt', at: 50, limits: five(90, HOUR) })
    await clock.advance(HOUR + 60_000)

    expect(prompted).toHaveLength(2)
    expect(prompted[1]).toBeUndefined()
    expect(await say({ do: 'prompt', at: 50, limits: five(1, 5 * HOUR) })).toBe('know-your-limits: context warm 50%: consider a fresh session at the next natural stop point')
  })

  type Seen = { at: number | undefined; limits: SessionRateLimit[] }

  const reports: { name: string; options?: PluginOptions; before: Seen; woken: Seen; then: (TalkStep & { gets: string | undefined })[] }[] = [
    {
      name: '[Success] When: the reset report gives a told context at ok ; Should: say no return to ok after it',
      before: { at: 50, limits: five(90, HOUR) },
      woken: { at: 10, limits: five(1, 5 * HOUR) },
      then: [{ do: 'prompt', at: 10, limits: five(1, 5 * HOUR), gets: undefined }],
    },
    {
      name: '[Success] When: the reset report gives a higher context ; Should: count the 5 points from the value in it',
      before: { at: 50, limits: five(76, HOUR / 4) },
      woken: { at: 57, limits: five(1, 5 * HOUR) },
      then: [
        { do: 'tool', at: 60, limits: five(1, 5 * HOUR), gets: undefined },
        { do: 'tool', at: 62, limits: five(1, 5 * HOUR), gets: 'know-your-limits: now context 62% (warm, hot at 65%)' },
      ],
    },
    {
      name: '[Success] When: the reset report is the first to give a context above ok ; Should: say later that it is back to ok',
      before: { at: 10, limits: five(90, HOUR) },
      woken: { at: 50, limits: five(1, 5 * HOUR) },
      then: [{ do: 'prompt', at: 10, limits: five(1, 5 * HOUR), gets: 'know-your-limits: context back to ok, 10%' }],
    },
    {
      name: '[Success] When: the reset report is the first to give a pace above ok ; Should: say later that it is back to ok',
      before: { at: 10, limits: five(90, HOUR) },
      woken: { at: 10, limits: [...five(1, 5 * HOUR), ...seven(70)] },
      then: [{ do: 'prompt', at: 10, limits: [...five(1, 5 * HOUR), ...seven(40)], gets: 'know-your-limits: 7d pace back to ok, -35%' }],
    },
    {
      name: '[Success] When: the reset report gives a told pace at ok ; Should: say no return to ok after it',
      before: { at: 10, limits: [...five(76, HOUR / 4), ...seven(55)] },
      woken: { at: 10, limits: [...five(1, 5 * HOUR), ...seven(40)] },
      then: [{ do: 'prompt', at: 10, limits: [...five(1, 5 * HOUR), ...seven(40)], gets: undefined }],
    },
    {
      name: '[Success] When: the reset report has no 7d window ; Should: still say later that the 7d pace is back to ok',
      before: { at: 10, limits: [...five(76, HOUR / 4), ...seven(55)] },
      woken: { at: 10, limits: five(1, 5 * HOUR) },
      then: [{ do: 'prompt', at: 10, limits: [...five(1, 5 * HOUR), ...seven(40)], gets: 'know-your-limits: 7d pace back to ok, -35%' }],
    },
    {
      name: '[Success] When: the reset report has no context figure ; Should: still say later that the context is back to ok',
      before: { at: 50, limits: five(90, HOUR) },
      woken: { at: undefined, limits: five(1, 5 * HOUR) },
      then: [{ do: 'prompt', at: 10, limits: five(1, 5 * HOUR), gets: 'know-your-limits: context back to ok, 10%' }],
    },
    {
      name: '[Success] When: the reset report has no 5h window ; Should: say no reset line after it',
      before: { at: 10, limits: five(90, HOUR) },
      woken: { at: 10, limits: [] },
      then: [{ do: 'prompt', at: 10, limits: five(1, 5 * HOUR), gets: undefined }],
    },
    {
      name: '[Success] When: the reset report gives a context whose action is none ; Should: say no return to ok after it',
      options: { context_warm_action: 'none' },
      before: { at: 10, limits: five(90, HOUR) },
      woken: { at: 50, limits: five(1, 5 * HOUR) },
      then: [{ do: 'prompt', at: 10, limits: five(1, 5 * HOUR), gets: undefined }],
    },
    {
      name: '[Success] When: the reset report gives a context that the margin keeps above ok ; Should: say later that it is back to ok',
      options: { context_warm_at: 45, context_margin: 5 },
      before: { at: 46, limits: five(90, HOUR) },
      woken: { at: 42, limits: five(1, 5 * HOUR) },
      then: [{ do: 'prompt', at: 10, limits: five(1, 5 * HOUR), gets: 'know-your-limits: context back to ok, 10%' }],
    },
  ]

  for (const row of reports) {
    test(row.name, { options: { wake_at: 75, ...row.options } }, async ($, on) => {
      const { say, prompted, clock, live } = await talk($, on)

      await say({ do: 'prompt', ...row.before })
      live.percent = row.woken.at
      live.limits = row.woken.limits
      await clock.advance(HOUR + 60_000)

      expect(prompted).toHaveLength(2)

      const got: (string | undefined)[] = []

      for (const step of row.then) {
        got.push(await say(step))
      }

      expect(got).toEqual(row.then.map(step => step.gets))
    })
  }

  for (const row of [
    { name: '[Success] When: the conversation is cleared while a reading is being made ; Should: say nothing about the return to ok', during: 'clear' },
    { name: '[Success] When: the reset report goes out while a reading is being made ; Should: keep what the report said', during: 'wake' },
  ] satisfies { name: string; during: 'clear' | 'wake' }[]) {
    test(row.name, { options: { wake_at: 75 } }, async ($, on) => {
      let isHeld = false
      let release = () => {}
      let seen = { at: 50, limits: five(90, HOUR) }
      const { say, clock } = await talk($, on, {
        'session.usage': async () => {
          const value = { startedAt: NOW, context: { window: 1_000_000, percent: seen.at }, rateLimits: seen.limits }

          if (isHeld) {
            isHeld = false
            await new Promise<void>(resolve => {
              release = resolve
            })
          }

          return { value }
        },
      })

      await say({ do: 'prompt', ...seen })
      isHeld = true
      const sent = say({ do: 'send', ...seen })

      await clock.advance(1)
      seen = { at: 10, limits: five(1, 5 * HOUR) }

      const ended = row.during === 'clear' ? $.session.end({ reason: 'clear', sessionId: 'one', resume: { id: 'one' } }) : clock.advance(HOUR + 60_000)

      await (row.during === 'wake' ? ended : clock.advance(1))
      release()
      await sent
      await ended

      expect(await say({ do: 'prompt', ...seen })).toBeUndefined()
    })
  }

  for (const row of [
    { name: '[Success] When: the conversation is cleared while a usage read is held ; Should: resolve the hook and say nothing about the return to ok', reason: 'clear', isQueued: false, isDown: false },
    { name: '[Success] When: another conversation is resumed while a usage read is held ; Should: resolve the hook and say nothing about the return to ok', reason: 'resume', isQueued: false, isDown: false },
    { name: '[Success] When: the conversation is cleared while a second reading waits in line ; Should: say nothing about the return to ok', reason: 'clear', isQueued: true, isDown: false },
    { name: '[Fail] When: the held usage read fails after the conversation is cleared ; Should: say nothing about the return to ok', reason: 'clear', isQueued: false, isDown: true },
  ] satisfies { name: string; reason: 'clear' | 'resume'; isQueued: boolean; isDown: boolean }[]) {
    test(row.name, async ($, on) => {
      let isHeld = false
      let release = () => {}
      let at = 10
      const { say, clock } = await talk($, on, {
        'session.usage': async () => {
          const value = { startedAt: NOW, context: { window: 1_000_000, percent: at }, rateLimits: [] }

          if (isHeld) {
            isHeld = false
            await new Promise<void>(resolve => {
              release = resolve
            })

            if (row.isDown) {
              return { deny: 'usage down' }
            }
          }

          return { value }
        },
      })

      await say({ do: 'prompt', at })
      at = 50
      await say({ do: 'measure', at })
      isHeld = true
      const sent = [say({ do: 'send', at })]

      await clock.advance(1)

      if (row.isQueued) {
        sent.push(say({ do: 'send', at }))
        await clock.advance(1)
      }

      let isEnded = false
      const ended = $.session.end({ reason: row.reason, sessionId: 'one', resume: { id: 'one' } }).then(() => {
        isEnded = true
      })

      await clock.advance(1)

      expect(isEnded).toBe(true)

      release()
      await Promise.all(sent)
      await ended
      at = 10

      expect(await say({ do: 'prompt', at })).toBeUndefined()
    })
  }

  test('[Success] When: the conversation is cleared while the reset report is being sent ; Should: say nothing about the return to ok', { options: { wake_at: 75 } }, async ($, on) => {
    let release = () => {}
    const { say, clock, live } = await talk($, on, {
      'prompt.submit': async (_, e) => {
        if (e.origin.kind === 'plugin') {
          await new Promise<void>(resolve => {
            release = resolve
          })
        }

        return { text: e.context?.join('\n') ?? e.text }
      },
    })

    await say({ do: 'prompt', at: 50, limits: five(90, HOUR) })
    await clock.advance(HOUR + 60_000)
    await $.session.end({ reason: 'clear', sessionId: 'one', resume: { id: 'one' } })
    release()
    await clock.advance(1)
    live.percent = 10
    live.limits = []

    expect((await submit($, 'hi')).text).toBe('hi')
  })

  for (const row of [
    { name: '[Fail] When: the usage read failed beside a context line ; Should: still say later that it is back to ok', from: { at: 45, limits: [] }, to: { at: 12, limits: [] }, gets: 'know-your-limits: context back to ok, 12%' },
    { name: '[Fail] When: the usage read failed beside a pace line ; Should: still say later that it is back to ok', from: { at: 10, limits: seven(55) }, to: { at: 10, limits: seven(40) }, gets: 'know-your-limits: 7d pace back to ok, -33%' },
  ] satisfies { name: string; from: { at: number; limits: SessionRateLimit[] }; to: { at: number; limits: SessionRateLimit[] }; gets: string }[]) {
    test(row.name, async ($, on) => {
      let isDown = true
      let now: { at: number; limits: SessionRateLimit[] } = row.from
      const { say } = await talk($, on, {
        'session.usage': () =>
          isDown ? { deny: 'usage down' } : { value: { startedAt: NOW, context: { window: 1_000_000, percent: now.at }, rateLimits: now.limits } },
      })

      await say({ do: 'prompt', ...row.from })
      isDown = false
      now = row.to

      expect(await say({ do: 'prompt', ...row.to })).toBe(row.gets)
    })
  }

  for (const row of [
    {
      name: '[Fail] When: the usage read fails beside a line with no context ; Should: still say later that the context is back to ok',
      before: { at: 45, limits: [] },
      during: { at: 12, limits: seven(55) },
      after: { at: 12, limits: seven(55) },
      gets: 'know-your-limits: context back to ok, 12%\nknow-your-limits: now 7d pace +22% (warm), out in 2d 20h',
    },
    {
      name: '[Fail] When: the usage read fails beside a line with no pace ; Should: still say later that the pace is back to ok',
      before: { at: 10, limits: seven(55) },
      during: { at: 45, limits: [] },
      after: { at: 45, limits: seven(40) },
      gets: 'know-your-limits: 7d pace back to ok, -33%\nknow-your-limits: now context 45% (warm, hot at 65%)',
    },
  ] satisfies { name: string; before: { at: number; limits: SessionRateLimit[] }; during: { at: number; limits: SessionRateLimit[] }; after: { at: number; limits: SessionRateLimit[] }; gets: string }[]) {
    test(row.name, async ($, on) => {
      let isDown = false
      let now: { at: number; limits: SessionRateLimit[] } = row.before
      const { say } = await talk($, on, {
        'session.usage': () =>
          isDown ? { deny: 'usage down' } : { value: { startedAt: NOW, context: { window: 1_000_000, percent: now.at }, rateLimits: now.limits } },
      })

      await say({ do: 'prompt', ...row.before })
      isDown = true
      now = row.during
      await say({ do: 'prompt', ...row.during })
      isDown = false
      now = row.after

      expect(await say({ do: 'prompt', ...row.after })).toBe(row.gets)
    })
  }

  test('[Fail] When: the usage read fails at a prompt ; Should: still give the level line and log the failure', async ($, on) => {
    const { say, logs } = await talk($, on, { 'session.usage': () => ({ deny: 'usage down' }) })

    expect(await say({ do: 'prompt', at: 45 })).toBe(WARM_45)
    expect(about(logs, ['know-your-limits: the reading for Claude'])).toEqual(['know-your-limits: the reading for Claude could not be made: HooksError: know-your-limits: $.session.usage: usage down'])
  })

  for (const row of [
    { name: '[Success] When: the conversation is cleared while lines wait ; Should: drop the context lines and keep the pace line and the usage burst', reason: 'clear' },
    { name: '[Success] When: another conversation is resumed while lines wait ; Should: drop the context lines and keep the pace line and the usage burst', reason: 'resume' },
  ] satisfies { name: string; reason: 'clear' | 'resume' }[]) {
    test(row.name, async ($, on) => {
      const { say, clock } = await talk($, on)
      const limits = [...five(25, 4.8 * HOUR), ...seven(55)]

      await say({ do: 'subagent', at: 42, limits: [...five(1, 4.8 * HOUR), ...seven(55)] })
      await clock.advance(12 * 60_000)
      await say({ do: 'subagent', at: 57, limits })
      await $.session.end({ reason: row.reason, sessionId: 'one', resume: { id: 'one' } })

      expect(await say({ do: 'send', at: 5, limits })).toBe(`${SEVEN_WARM}\n${FIVE_BURST}`)
      expect(await say({ do: 'tool', at: 5, limits })).toBe(SEVEN_WARM)
    })
  }

  for (const row of [
    {
      name: '[Success] When: a pace line waits across a resume and the context stands above ok ; Should: give the pace line and the context, then count the 5 points from it',
      reason: 'resume',
    },
    {
      name: '[Success] When: a pace line waits across a clear and the context stands above ok ; Should: give the pace line and the context, then count the 5 points from it',
      reason: 'clear',
    },
  ] satisfies { name: string; reason: 'clear' | 'resume' }[]) {
    test(row.name, async ($, on) => {
      const { say } = await talk($, on)
      const limits = seven(55)

      await say({ do: 'subagent', at: 57, limits })
      await $.session.end({ reason: row.reason, sessionId: 'one', resume: { id: 'one' } })

      const got = [
        await say({ do: 'prompt', at: 57, limits }),
        await say({ do: 'tool', at: 60, limits }),
        await say({ do: 'tool', at: 63, limits }),
      ]

      expect(got).toEqual([`${SEVEN_WARM}\nknow-your-limits: now context 57% (warm, hot at 65%)`, undefined, 'know-your-limits: now context 63% (warm, hot at 65%)'])
    })
  }

  const holdRead = () => {
    const read = { isHeld: false, release: () => {} }
    const wait = async (): Promise<void> => {
      if (read.isHeld) {
        read.isHeld = false
        await new Promise<void>(resolve => {
          read.release = resolve
        })
      }
    }

    return { read, wait }
  }

  for (const row of [
    { name: '[Success] When: a measure of the cleared conversation is still queued ; Should: keep its pace line and no context line', reason: 'clear', step: 'subagent' },
    { name: '[Success] When: a measure of the conversation left by a resume is still queued ; Should: keep its pace line and no context line', reason: 'resume', step: 'measure' },
  ] satisfies { name: string; reason: 'clear' | 'resume'; step: 'subagent' | 'measure' }[]) {
    test(row.name, async ($, on) => {
      const { read, wait } = holdRead()
      let seen: { percent: number; limits: SessionRateLimit[] } = { percent: 42, limits: [] }
      const { say, clock } = await talk($, on, {
        'session.usage': async () => {
          const value = { startedAt: NOW, context: { window: 1_000_000, percent: seen.percent }, rateLimits: seen.limits }

          await wait()

          return { value }
        },
      })

      await say({ do: 'subagent', at: 42 })
      read.isHeld = true
      const sent = say({ do: 'send', at: 42 })

      await clock.advance(1)
      seen = { percent: 57, limits: seven(55) }
      const queued = say({ do: row.step, at: 57, limits: seven(55) })

      await clock.advance(1)
      await $.session.end({ reason: row.reason, sessionId: 'one', resume: { id: 'one' } })
      read.release()
      await Promise.all([sent, queued])
      seen = { percent: 5, limits: seven(55) }

      expect(await say({ do: 'send', at: 5, limits: seven(55) })).toBe(SEVEN_WARM)
    })
  }

  for (const row of [
    { name: '[Success] When: the conversation is cleared twice with no reading between ; Should: still not repeat the context level line', reason: 'clear', ends: 2, between: [], gets: 'know-your-limits: now context 57% (warm, hot at 65%)' },
    { name: '[Success] When: another conversation is resumed twice with no reading between ; Should: still not repeat the context level line', reason: 'resume', ends: 2, between: [], gets: 'know-your-limits: now context 57% (warm, hot at 65%)' },
    { name: '[Success] When: the cleared conversation reads ok before it reaches the old level ; Should: give the level line', reason: 'clear', ends: 1, between: [10], gets: 'know-your-limits: context warm 57%: consider a fresh session at the next natural stop point' },
    { name: '[Success] When: the resumed conversation reads ok before it reaches the old level ; Should: give the level line', reason: 'resume', ends: 1, between: [10], gets: 'know-your-limits: context warm 57%: consider a fresh session at the next natural stop point' },
  ] satisfies { name: string; reason: 'clear' | 'resume'; ends: number; between: number[]; gets: string }[]) {
    test(row.name, async ($, on) => {
      const { say } = await talk($, on)

      await say({ do: 'prompt', at: 57 })

      for (let i = 0; i < row.ends; i += 1) {
        await $.session.end({ reason: row.reason, sessionId: 'one', resume: { id: 'one' } })
      }

      for (const at of row.between) {
        await say({ do: 'prompt', at })
      }

      expect(await say({ do: 'prompt', at: 57 })).toBe(row.gets)
    })
  }

  for (const row of [
    { name: '[Success] When: a measure of the cleared conversation runs after the clear ; Should: repeat no level line in the next reading', reason: 'clear' },
    { name: '[Success] When: a measure of the conversation left by a resume runs after the resume ; Should: repeat no level line in the next reading', reason: 'resume' },
  ] satisfies { name: string; reason: 'clear' | 'resume' }[]) {
    test(row.name, async ($, on) => {
      const { read, wait } = holdRead()
      let seen: { percent: number; limits: SessionRateLimit[] } = { percent: 57, limits: seven(55) }
      const { say, clock } = await talk($, on, {
        'session.usage': async () => {
          const value = { startedAt: NOW, context: { window: 1_000_000, percent: seen.percent }, rateLimits: seen.limits }

          await wait()

          return { value }
        },
      })

      await say({ do: 'prompt', at: 57, limits: seven(55) })
      read.isHeld = true
      seen = { percent: 58, limits: seven(55) }
      const sent = say({ do: 'subagent', at: 58, limits: seven(55) })

      await clock.advance(1)
      const queued = say({ do: 'subagent', at: 57, limits: seven(55) })

      await clock.advance(1)
      await $.session.end({ reason: row.reason, sessionId: 'one', resume: { id: 'one' } })
      read.release()
      await Promise.all([sent, queued])
      seen = { percent: 57, limits: seven(55) }

      expect(await say({ do: 'prompt', at: 57, limits: seven(55) })).toBe('know-your-limits: now context 57% (warm, hot at 65%), 7d pace +22% (warm), out in 2d 20h')
    })
  }

  test('[Success] When: a tool result of the cleared conversation reads its usage across the clear ; Should: put no context line back', async ($, on) => {
    const { read, wait } = holdRead()
    let percent = 57
    const { say, clock } = await talk($, on, {
      'session.usage': async () => {
        const value = { startedAt: NOW, context: { window: 1_000_000, percent }, rateLimits: [] }

        await wait()

        return { value }
      },
    })

    read.isHeld = true
    const ran = say({ do: 'subagent', at: 57 })

    await clock.advance(1)
    await $.session.end({ reason: 'clear', sessionId: 'one', resume: { id: 'one' } })
    read.release()
    await ran
    percent = 5

    expect(await say({ do: 'send', at: 5 })).toBeUndefined()
  })

  test('[Success] When: the conversation is cleared while a prompt is taking its lines ; Should: keep the pace line for the next prompt', async ($, on) => {
    const { read, wait } = holdRead()
    let percent = 57
    const { say, clock } = await talk($, on, {
      'session.usage': async () => {
        const value = { startedAt: NOW, context: { window: 1_000_000, percent }, rateLimits: seven(55) }

        await wait()

        return { value }
      },
    })

    await say({ do: 'measure', at: 57, limits: seven(55) })
    read.isHeld = true
    const sent = say({ do: 'send', at: 57 })

    await clock.advance(1)
    await $.session.end({ reason: 'clear', sessionId: 'one', resume: { id: 'one' } })
    read.release()

    expect(await sent).toBeUndefined()

    percent = 5

    expect(await say({ do: 'send', at: 5 })).toBe(SEVEN_WARM)
  })

  type DoorStep = (TalkStep & { gets: string | undefined; answer?: 'drop' | 'break' | 'hold' }) | { do: 'settle'; as: 'enter' | 'drop' } | { do: 'clear' } | { do: 'refuse'; calls: string[] }

  const WARM_50_NOW = 'know-your-limits: now context 50% (warm, hot at 65%)'
  const HOT_66 = 'know-your-limits: context hot 66%: finish the current piece only, then start a fresh session'
  const CONTEXT_BURST = 'know-your-limits: context burst, up 15% in the last 1 tool call'

  const drops: { name: string; options?: PluginOptions; steps: DoorStep[] }[] = [
    {
      name: '[Fail] When: a prompt with a level line and a burst is dropped ; Should: give both to the next prompt',
      options: { context_warm_at: 45 },
      steps: [
        { do: 'subagent', at: 42, gets: undefined },
        { do: 'subagent', at: 57, gets: undefined },
        { do: 'send', at: 57, answer: 'drop', gets: `know-your-limits: context warm 57%: consider a fresh session at the next natural stop point\n${CONTEXT_BURST}` },
        { do: 'send', at: 57, gets: `know-your-limits: context warm 57%: consider a fresh session at the next natural stop point\n${CONTEXT_BURST}` },
      ],
    },
    {
      name: '[Fail] When: a prompt with a level line is dropped ; Should: give the line to the next tool result',
      steps: [
        { do: 'prompt', at: 50, answer: 'drop', gets: WARM_50 },
        { do: 'tool', at: 50, gets: WARM_50 },
      ],
    },
    {
      name: '[Fail] When: the engine fails on a prompt with a level line ; Should: give the line to the next prompt',
      steps: [
        { do: 'prompt', at: 50, answer: 'break', gets: WARM_50 },
        { do: 'prompt', at: 50, gets: WARM_50 },
      ],
    },
    {
      name: '[Fail] When: the prompt with the first level line is dropped and the context falls to ok ; Should: say nothing about it',
      steps: [
        { do: 'prompt', at: 50, answer: 'drop', gets: WARM_50 },
        { do: 'prompt', at: 10, gets: undefined },
      ],
    },
    {
      name: '[Fail] When: a prompt with both returns to ok is dropped ; Should: give both to the next prompt',
      steps: [
        { do: 'prompt', at: 50, limits: seven(55), gets: `${WARM_50}\n${SEVEN_WARM}` },
        { do: 'prompt', at: 10, limits: seven(40), answer: 'drop', gets: 'know-your-limits: context back to ok, 10%\nknow-your-limits: 7d pace back to ok, -33%' },
        { do: 'prompt', at: 10, limits: seven(40), gets: 'know-your-limits: context back to ok, 10%\nknow-your-limits: 7d pace back to ok, -33%' },
        { do: 'prompt', at: 10, limits: seven(40), gets: undefined },
      ],
    },
    {
      name: '[Fail] When: a prompt with a reading is dropped ; Should: count the 5 points from the last value that Claude read',
      steps: [
        { do: 'prompt', at: 45, gets: WARM_45 },
        { do: 'prompt', at: 49, answer: 'drop', gets: 'know-your-limits: now context 49% (warm, hot at 65%)' },
        { do: 'tool', at: 50, gets: WARM_50_NOW },
      ],
    },
    {
      name: '[Fail] When: a newer level line and a burst queue before a prompt is dropped ; Should: give the newer line, then both bursts in order',
      steps: [
        { do: 'subagent', at: 30, gets: undefined },
        { do: 'subagent', at: 45, gets: undefined },
        { do: 'send', at: 45, answer: 'hold', gets: `${WARM_45}\n${CONTEXT_BURST}` },
        { do: 'subagent', at: 66, gets: undefined },
        { do: 'settle', as: 'drop' },
        { do: 'send', at: 66, gets: `${HOT_66}\n${CONTEXT_BURST}\nknow-your-limits: context burst, up 36% in the last 2 tool calls` },
      ],
    },
    {
      name: '[Fail] When: the context falls to ok before a prompt with its level line is dropped ; Should: not put the old line back',
      steps: [
        { do: 'prompt', at: 50, answer: 'hold', gets: WARM_50 },
        { do: 'measure', at: 10, gets: undefined },
        { do: 'settle', as: 'drop' },
        { do: 'send', at: 10, gets: undefined },
      ],
    },
    {
      name: '[Fail] When: the conversation is cleared before a prompt is dropped ; Should: put back the pace line alone',
      steps: [
        { do: 'prompt', at: 50, limits: seven(55), answer: 'hold', gets: `${WARM_50}\n${SEVEN_WARM}` },
        { do: 'clear' },
        { do: 'settle', as: 'drop' },
        { do: 'send', at: 5, limits: seven(55), gets: SEVEN_WARM },
      ],
    },
    {
      name: '[Fail] When: the conversation is cleared before a prompt with a return to ok is dropped ; Should: say nothing about the old number',
      steps: [
        { do: 'prompt', at: 50, gets: WARM_50 },
        { do: 'prompt', at: 10, answer: 'hold', gets: 'know-your-limits: context back to ok, 10%' },
        { do: 'clear' },
        { do: 'settle', as: 'drop' },
        { do: 'prompt', at: 5, gets: undefined },
      ],
    },
    {
      name: '[Fail] When: a prompt of the new conversation is told a level before a prompt of the old one is dropped ; Should: still say later that it is back to ok',
      steps: [
        { do: 'prompt', at: 45, answer: 'hold', gets: WARM_45 },
        { do: 'clear' },
        { do: 'prompt', at: 66, answer: 'hold', gets: HOT_66 },
        { do: 'settle', as: 'drop' },
        { do: 'settle', as: 'enter' },
        { do: 'prompt', at: 10, gets: 'know-your-limits: context back to ok, 10%' },
      ],
    },
    {
      name: '[Fail] When: a tool result gives a level before an older prompt is dropped ; Should: still say later that it is back to ok',
      steps: [
        { do: 'prompt', at: 50, answer: 'hold', gets: WARM_50 },
        { do: 'tool', at: 66, gets: HOT_66 },
        { do: 'settle', as: 'drop' },
        { do: 'prompt', at: 10, gets: 'know-your-limits: context back to ok, 10%' },
      ],
    },
    {
      name: '[Fail] When: two prompts in flight are both dropped ; Should: count neither as read',
      steps: [
        { do: 'prompt', at: 50, answer: 'hold', gets: WARM_50 },
        { do: 'prompt', at: 53, answer: 'hold', gets: 'know-your-limits: now context 53% (warm, hot at 65%)' },
        { do: 'settle', as: 'drop' },
        { do: 'settle', as: 'drop' },
        { do: 'prompt', at: 10, gets: undefined },
      ],
    },
    {
      name: '[Success] When: the first of two prompts in flight is dropped and the second enters ; Should: still say later that it is back to ok',
      steps: [
        { do: 'prompt', at: 50, answer: 'hold', gets: WARM_50 },
        { do: 'prompt', at: 50, answer: 'hold', gets: WARM_50_NOW },
        { do: 'settle', as: 'drop' },
        { do: 'settle', as: 'enter' },
        { do: 'prompt', at: 10, gets: 'know-your-limits: context back to ok, 10%' },
      ],
    },
    {
      name: '[Success] When: the context falls to ok while the prompt that gave its level is in flight ; Should: say the return only after the prompt enters',
      steps: [
        { do: 'prompt', at: 50, answer: 'hold', gets: WARM_50 },
        { do: 'tool', at: 10, gets: undefined },
        { do: 'settle', as: 'enter' },
        { do: 'tool', at: 10, gets: 'know-your-limits: context back to ok, 10%' },
      ],
    },
    {
      name: '[Success] When: the pace falls to ok while the prompt that gave its level is in flight ; Should: say the return only after the prompt enters',
      steps: [
        { do: 'prompt', at: 10, limits: seven(55), answer: 'hold', gets: SEVEN_WARM },
        { do: 'tool', at: 10, limits: seven(40), gets: undefined },
        { do: 'settle', as: 'enter' },
        { do: 'tool', at: 10, limits: seven(40), gets: 'know-your-limits: 7d pace back to ok, -33%' },
      ],
    },
    {
      name: '[Success] When: a tool result comes while a prompt with the return to ok is in flight ; Should: say the return once',
      steps: [
        { do: 'prompt', at: 50, gets: WARM_50 },
        { do: 'prompt', at: 10, answer: 'hold', gets: 'know-your-limits: context back to ok, 10%' },
        { do: 'tool', at: 10, gets: undefined },
        { do: 'settle', as: 'enter' },
        { do: 'tool', at: 10, gets: undefined },
      ],
    },
    {
      name: '[Success] When: a tool result comes while a prompt with the return of the pace is in flight ; Should: say the return once',
      steps: [
        { do: 'prompt', at: 10, limits: seven(55), gets: SEVEN_WARM },
        { do: 'prompt', at: 10, limits: seven(40), answer: 'hold', gets: 'know-your-limits: 7d pace back to ok, -33%' },
        { do: 'tool', at: 10, limits: seven(40), gets: undefined },
        { do: 'settle', as: 'enter' },
        { do: 'tool', at: 10, limits: seven(40), gets: undefined },
      ],
    },
    {
      name: '[Success] When: the context falls to ok while a second reading above ok is in flight ; Should: say the return at once and again after Claude reads the old value',
      steps: [
        { do: 'prompt', at: 45, gets: WARM_45 },
        { do: 'prompt', at: 50, answer: 'hold', gets: WARM_50_NOW },
        { do: 'tool', at: 10, gets: 'know-your-limits: context back to ok, 10%' },
        { do: 'settle', as: 'enter' },
        { do: 'tool', at: 10, gets: 'know-your-limits: context back to ok, 10%' },
        { do: 'tool', at: 10, gets: undefined },
      ],
    },
    {
      name: '[Success] When: both windows fall to ok while a prompt that names the other window is in flight ; Should: say at once, and once, the return of the window that Claude read about',
      steps: [
        { do: 'prompt', at: 10, limits: seven(55), gets: SEVEN_WARM },
        { do: 'prompt', at: 10, limits: [...five(60), ...seven(55)], answer: 'hold', gets: FIVE_HOT },
        { do: 'tool', at: 10, limits: [...five(20), ...seven(40)], gets: 'know-your-limits: 7d pace back to ok, -33%' },
        { do: 'settle', as: 'drop' },
        { do: 'tool', at: 10, limits: [...five(20), ...seven(40)], gets: undefined },
      ],
    },
    {
      name: '[Fail] When: two prompts in flight are both dropped and the level stands ; Should: give the level line to the next prompt',
      steps: [
        { do: 'prompt', at: 50, answer: 'hold', gets: WARM_50 },
        { do: 'send', at: 50, answer: 'hold', gets: WARM_50_NOW },
        { do: 'settle', as: 'drop' },
        { do: 'settle', as: 'drop' },
        { do: 'send', at: 50, gets: WARM_50 },
      ],
    },
    {
      name: '[Fail] When: three prompts in flight are all dropped and the level stands ; Should: give both level lines to the next tool result',
      steps: [
        { do: 'prompt', at: 50, limits: seven(55), answer: 'hold', gets: `${WARM_50}\n${SEVEN_WARM}` },
        { do: 'send', at: 50, limits: seven(55), answer: 'hold', gets: `${WARM_50_NOW}, 7d pace +22% (warm), out in 2d 20h` },
        { do: 'send', at: 50, limits: seven(55), answer: 'hold', gets: `${WARM_50_NOW}, 7d pace +22% (warm), out in 2d 20h` },
        { do: 'settle', as: 'drop' },
        { do: 'settle', as: 'drop' },
        { do: 'settle', as: 'drop' },
        { do: 'tool', at: 50, limits: seven(55), gets: `${WARM_50}\n${SEVEN_WARM}` },
      ],
    },
    {
      name: '[Success] When: a tool result gives a level while a prompt with the return to ok is in flight ; Should: say no return after Claude reads that prompt last',
      steps: [
        { do: 'prompt', at: 50, gets: WARM_50 },
        { do: 'prompt', at: 10, answer: 'hold', gets: 'know-your-limits: context back to ok, 10%' },
        { do: 'tool', at: 66, gets: HOT_66 },
        { do: 'settle', as: 'enter' },
        { do: 'prompt', at: 10, gets: undefined },
      ],
    },
    {
      name: '[Fail] When: a tool result gives a level before a prompt with the return to ok is dropped ; Should: count the 5 points from the level',
      steps: [
        { do: 'prompt', at: 50, gets: WARM_50 },
        { do: 'prompt', at: 10, answer: 'hold', gets: 'know-your-limits: context back to ok, 10%' },
        { do: 'tool', at: 66, gets: HOT_66 },
        { do: 'settle', as: 'drop' },
        { do: 'tool', at: 70, gets: undefined },
        { do: 'tool', at: 71, gets: 'know-your-limits: now context 71% (hot, full at 75%)' },
      ],
    },
    {
      name: '[Fail] When: a tool result names the other window before a prompt with the return of the first is dropped ; Should: say later the return of the window named last',
      steps: [
        { do: 'prompt', at: 10, limits: seven(55), gets: SEVEN_WARM },
        { do: 'prompt', at: 10, limits: seven(40), answer: 'hold', gets: 'know-your-limits: 7d pace back to ok, -33%' },
        { do: 'tool', at: 10, limits: [...five(60), ...seven(40)], gets: FIVE_HOT },
        { do: 'settle', as: 'drop' },
        { do: 'tool', at: 10, limits: [...five(40), ...seven(40)], gets: 'know-your-limits: 5h pace back to ok, -33%' },
      ],
    },
    {
      name: '[Fail] When: a dropped prompt puts back a pace line alone and the context grew 5 points in the turn ; Should: give no reading beside it',
      steps: [
        { do: 'prompt', at: 50, limits: seven(55), answer: 'hold', gets: `${WARM_50}\n${SEVEN_WARM}` },
        { do: 'clear' },
        { do: 'send', at: 50, limits: seven(55), gets: `${WARM_50_NOW}, 7d pace +22% (warm), out in 2d 20h` },
        { do: 'settle', as: 'drop' },
        { do: 'tool', at: 55, limits: seven(55), gets: SEVEN_WARM },
        { do: 'tool', at: 56, limits: seven(55), gets: 'know-your-limits: now context 56% (warm, hot at 65%)' },
      ],
    },
    {
      name: '[Fail] When: a tool result says the return to ok before a prompt with an older reading is dropped ; Should: say it once',
      steps: [
        { do: 'prompt', at: 45, gets: WARM_45 },
        { do: 'prompt', at: 50, answer: 'hold', gets: WARM_50_NOW },
        { do: 'tool', at: 10, gets: 'know-your-limits: context back to ok, 10%' },
        { do: 'settle', as: 'drop' },
        { do: 'tool', at: 10, gets: undefined },
      ],
    },
    {
      name: '[Fail] When: a prompt with a return to ok is dropped and the queue refuses the write ; Should: give the return to the next prompt',
      steps: [
        { do: 'prompt', at: 50, gets: WARM_50 },
        { do: 'prompt', at: 10, answer: 'hold', gets: 'know-your-limits: context back to ok, 10%' },
        { do: 'refuse', calls: ['set pending'] },
        { do: 'settle', as: 'drop' },
        { do: 'refuse', calls: [] },
        { do: 'prompt', at: 10, gets: 'know-your-limits: context back to ok, 10%' },
      ],
    },
    {
      name: '[Fail] When: a prompt with a return to ok is dropped and the queue refuses the read ; Should: give the return to the next prompt',
      steps: [
        { do: 'prompt', at: 50, gets: WARM_50 },
        { do: 'prompt', at: 10, answer: 'hold', gets: 'know-your-limits: context back to ok, 10%' },
        { do: 'refuse', calls: ['get pending'] },
        { do: 'settle', as: 'drop' },
        { do: 'refuse', calls: [] },
        { do: 'prompt', at: 10, gets: 'know-your-limits: context back to ok, 10%' },
      ],
    },
    {
      name: '[Fail] When: a prompt with a level line and a burst is dropped and the queue refuses the write ; Should: give both to the next prompt, once',
      options: { context_warm_at: 45 },
      steps: [
        { do: 'subagent', at: 42, gets: undefined },
        { do: 'subagent', at: 57, gets: undefined },
        { do: 'send', at: 57, answer: 'hold', gets: `know-your-limits: context warm 57%: consider a fresh session at the next natural stop point\n${CONTEXT_BURST}` },
        { do: 'refuse', calls: ['set pending'] },
        { do: 'settle', as: 'drop' },
        { do: 'refuse', calls: [] },
        { do: 'send', at: 57, gets: `know-your-limits: context warm 57%: consider a fresh session at the next natural stop point\n${CONTEXT_BURST}` },
        { do: 'send', at: 57, gets: 'know-your-limits: now context 57% (warm, hot at 65%)' },
      ],
    },
    {
      name: '[Fail] When: the queue still refuses every write after a drop ; Should: give the line to the next tool result, once',
      steps: [
        { do: 'prompt', at: 50, answer: 'hold', gets: WARM_50 },
        { do: 'refuse', calls: ['set pending'] },
        { do: 'settle', as: 'drop' },
        { do: 'tool', at: 50, gets: WARM_50 },
        { do: 'send', at: 50, gets: WARM_50_NOW },
        { do: 'refuse', calls: [] },
        { do: 'send', at: 50, gets: WARM_50_NOW },
      ],
    },
    {
      name: '[Fail] When: the queue and the record both refuse the write at a prompt ; Should: send no text and give the line to the next prompt',
      steps: [
        { do: 'measure', at: 50, gets: undefined },
        { do: 'refuse', calls: ['set pending', 'set told'] },
        { do: 'send', at: 50, gets: undefined },
        { do: 'refuse', calls: [] },
        { do: 'send', at: 50, gets: WARM_50 },
        { do: 'send', at: 50, gets: WARM_50_NOW },
      ],
    },
    {
      name: '[Fail] When: the queue refuses the write of a new level ; Should: give the line to the next prompt',
      steps: [
        { do: 'refuse', calls: ['set pending'] },
        { do: 'measure', at: 50, gets: undefined },
        { do: 'refuse', calls: [] },
        { do: 'send', at: 50, gets: WARM_50 },
      ],
    },
    {
      name: '[Fail] When: the conversation is cleared after the queue refused the lines of a dropped prompt ; Should: give the pace line alone',
      steps: [
        { do: 'prompt', at: 50, limits: seven(55), answer: 'hold', gets: `${WARM_50}\n${SEVEN_WARM}` },
        { do: 'refuse', calls: ['set pending'] },
        { do: 'settle', as: 'drop' },
        { do: 'clear' },
        { do: 'refuse', calls: [] },
        { do: 'send', at: 5, limits: seven(55), gets: SEVEN_WARM },
        { do: 'send', at: 5, gets: undefined },
      ],
    },
    {
      name: '[Fail] When: the conversation is cleared while the queue and the record refuse every write ; Should: give the pace line alone',
      steps: [
        { do: 'measure', at: 50, limits: seven(55), gets: undefined },
        { do: 'refuse', calls: ['set pending', 'set told'] },
        { do: 'clear' },
        { do: 'refuse', calls: [] },
        { do: 'send', at: 5, limits: seven(55), gets: SEVEN_WARM },
      ],
    },
    {
      name: '[Fail] When: the level rises after the queue refused the line of a dropped prompt ; Should: give the newer line alone',
      steps: [
        { do: 'prompt', at: 50, answer: 'hold', gets: WARM_50 },
        { do: 'refuse', calls: ['set pending'] },
        { do: 'settle', as: 'drop' },
        { do: 'measure', at: 66, gets: undefined },
        { do: 'refuse', calls: [] },
        { do: 'send', at: 66, gets: HOT_66 },
      ],
    },
    {
      name: '[Fail] When: the queue refuses the read after it refused the line of a dropped prompt ; Should: keep the line for the next prompt',
      steps: [
        { do: 'prompt', at: 50, answer: 'hold', gets: WARM_50 },
        { do: 'refuse', calls: ['set pending'] },
        { do: 'settle', as: 'drop' },
        { do: 'refuse', calls: ['get pending'] },
        { do: 'measure', at: 51, gets: undefined },
        { do: 'refuse', calls: [] },
        { do: 'send', at: 51, gets: WARM_50 },
      ],
    },
  ]

  for (const row of drops) {
    test(row.name, { options: row.options ?? {} }, async ($, on) => {
      let refused: string[] = []
      on('state.set', (_, e, next) => (refused.includes(`set ${e.key}`) ? { deny: 'state down' } : next(e)))
      on('state.get', (_, e, next) => (refused.includes(`get ${e.key}`) ? { deny: 'state down' } : next(e)))
      const { say, prompted, clock, door } = await talk($, on)
      const sent: Promise<unknown>[] = []
      const got: (string | undefined)[] = []

      for (const step of row.steps) {
        if (step.do === 'clear') {
          await $.session.end({ reason: 'clear', sessionId: 'one', resume: { id: 'one' } })
        } else if (step.do === 'refuse') {
          refused = step.calls
        } else if (step.do === 'settle') {
          door.held.shift()?.(step.as)
          await sent.shift()
        } else if (step.answer === undefined) {
          got.push(await say(step))
        } else {
          door.answer = step.answer
          const said = say(step).catch(() => undefined)

          await (step.answer === 'hold' ? clock.advance(1) : said)
          sent.push(...(step.answer === 'hold' ? [said] : []))
          got.push(prompted.at(-1))
          door.answer = 'enter'
        }
      }

      expect(got).toEqual(row.steps.flatMap(step => ('gets' in step ? [step.gets] : [])))
    })
  }

  test('[Success] When: many prompts enter ; Should: keep the stored record at one size', async ($, on) => {
    const sizes: number[] = []
    on('state.set', (_, e, next) => {
      if (e.key === 'told') {
        sizes.push(JSON.stringify(e.value).length)
      }

      return next(e)
    })
    const { say } = await talk($, on)

    await say({ do: 'prompt', at: 50 })
    const first = sizes.at(-1)

    for (let i = 0; i < 5; i += 1) {
      await say({ do: 'prompt', at: 50 })
    }

    expect(sizes.length).toBeGreaterThan(6)
    expect(sizes.at(-1)).toBe(first)
  })

  test('[Fail] When: the record of one prompt cannot be settled and more prompts enter ; Should: keep the stored record at one size', async ($, on) => {
    const sizes: number[] = []
    const store = { isDown: false }
    on('state.set', (_, e, next) => {
      if (e.key !== 'told') {
        return next(e)
      }

      sizes.push(JSON.stringify(e.value).length)

      return store.isDown ? { deny: 'told down' } : next(e)
    })
    const { say, clock, door } = await talk($, on)

    await say({ do: 'prompt', at: 50 })
    const first = sizes.at(-1)

    door.answer = 'hold'
    const sent = say({ do: 'send', at: 50 })

    await clock.advance(1)
    store.isDown = true
    door.held.shift()?.('enter')
    await sent
    store.isDown = false
    door.answer = 'enter'

    for (let i = 0; i < 5; i += 1) {
      await say({ do: 'send', at: 50 })
    }

    expect(sizes.at(-1)).toBe(first)
  })

  test('[Fail] When: the record of a prompt cannot be settled ; Should: log it and still let the prompt enter', async ($, on) => {
    let isDown = false
    on('state.set', (_, e, next) => (isDown && e.key === 'told' ? { deny: 'told down' } : next(e)))
    const { say, logs, clock, door } = await talk($, on)

    door.answer = 'hold'
    const sent = say({ do: 'prompt', at: 50 })

    await clock.advance(1)
    isDown = true
    door.held.shift()?.('enter')

    expect(await sent).toBe(WARM_50)
    expect(about(logs, ['know-your-limits: the record of what'])).toEqual([
      'know-your-limits: the record of what a prompt gave Claude could not be settled: HooksError: know-your-limits: $.state.set: told down',
    ])
  })

  for (const row of [
    {
      name: '[Fail] When: the record cannot be written as a prompt is dropped ; Should: give the line to the next prompt',
      moment: 'send',
      answer: 'drop',
      failsAt: 2,
      sent: WARM_50,
      logged: 'know-your-limits: the record of what a prompt gave Claude could not be settled: HooksError: know-your-limits: $.state.set: told down',
    },
    {
      name: '[Fail] When: the record cannot be written at a prompt ; Should: send no text, log it and give the line to the next prompt',
      moment: 'send',
      answer: 'enter',
      failsAt: 1,
      sent: undefined,
      logged: 'know-your-limits: the record of what Claude was told could not be written: HooksError: know-your-limits: $.state.set: told down',
    },
    {
      name: '[Fail] When: the record cannot be written at a tool result ; Should: send no text, log it and give the line to the next prompt',
      moment: 'tool',
      answer: 'enter',
      failsAt: 1,
      sent: undefined,
      logged: 'know-your-limits: the record of what Claude was told could not be written: HooksError: know-your-limits: $.state.set: told down',
    },
  ] satisfies { name: string; moment: 'send' | 'tool'; answer: 'enter' | 'drop'; failsAt: number; sent: string | undefined; logged: string }[]) {
    test(row.name, async ($, on) => {
      let writes: number | null = null
      on('state.set', (_, e, next) => {
        if (writes === null || e.key !== 'told') {
          return next(e)
        }

        writes += 1

        return writes === row.failsAt ? { deny: 'told down' } : next(e)
      })
      const { say, logs, door } = await talk($, on)

      await say({ do: 'measure', at: 50 })
      writes = 0
      door.answer = row.answer

      expect(await say({ do: row.moment, at: 50 })).toBe(row.sent)
      expect(about(logs, ['know-your-limits: the record of what'])).toEqual([row.logged])

      door.answer = 'enter'

      expect(await say({ do: 'send', at: 50 })).toBe(WARM_50)
    })
  }

  test('[Fail] When: the queue and the record both refuse the write as a prompt is dropped ; Should: log each failure', async ($, on) => {
    let isDown = false
    on('state.set', (_, e, next) => (isDown && (e.key === 'pending' || e.key === 'told') ? { deny: `${e.key} down` } : next(e)))
    const { say, logs, clock, door } = await talk($, on)

    door.answer = 'hold'
    const sent = say({ do: 'prompt', at: 50 })

    await clock.advance(1)
    isDown = true
    door.held.shift()?.('drop')
    await sent

    expect(about(logs, ['know-your-limits: the lines that wait', 'know-your-limits: the record of what'])).toEqual([
      'know-your-limits: the lines that wait for Claude could not be written: HooksError: know-your-limits: $.state.set: pending down',
      'know-your-limits: the record of what a prompt gave Claude could not be settled: HooksError: know-your-limits: $.state.set: told down',
    ])
  })

  test('[Fail] When: the level rises while the queue is refusing the line of a dropped prompt ; Should: give the newer line alone', async ($, on) => {
    let refuse = () => {}
    let isHeld = false
    on('state.set', async (_, e, next) => {
      if (!isHeld || e.key !== 'pending') {
        return next(e)
      }

      isHeld = false
      await new Promise<void>(resolve => {
        refuse = resolve
      })

      return { deny: 'pending down' }
    })
    const { say, clock, door } = await talk($, on)

    door.answer = 'hold'
    const dropped = say({ do: 'prompt', at: 50 })

    await clock.advance(1)
    isHeld = true
    door.held.shift()?.('drop')
    await clock.advance(1)
    door.answer = 'enter'
    const measured = say({ do: 'measure', at: 66 })

    await clock.advance(1)
    refuse()
    await Promise.all([dropped, measured])

    expect(await say({ do: 'send', at: 66 })).toBe(HOT_66)
  })

  test('[Success] When: the reset timer fires ; Should: submit a report that enters the running turn', async () => {
    const kept: Record<string, unknown> = { armedFor: { shape: 'armed-2', value: { resetsAt: resetIn(HOUR), used: 90 } } }
    const starts: ((engine: EngineInterface, e: object, next: () => Promise<object>) => Promise<unknown>)[] = []
    let ring = () => {}
    let sent = (_: { wait?: boolean }) => {}
    const submitted = new Promise<{ wait?: boolean }>(resolve => {
      sent = resolve
    })
    const engine = {
      state: {
        get: async ({ key }: { key: string }) => ({ value: kept[key], version: 0 }),
        set: async ({ key }: { key: string }, value: unknown) => {
          kept[key] = value

          return { isSet: true, version: 0 }
        },
      },
      clock: {
        now: async () => NOW,
        after: (_: number, fire: () => void) => {
          ring = fire

          return { cancel: () => {} }
        },
        every: () => ({ cancel: () => {} }),
      },
      store: { get: async () => undefined },
      session: { usage: async () => ({ startedAt: NOW, context: { window: 1_000_000, percent: 10 }, rateLimits: [] }) },
      ui: { panes: async () => [], log: () => {} },
      command: { register: async () => ({ command: 'know-your-limits' }) },
      tool: { register: async () => ({ tool: STATUS }) },
      prompt: {
        submit: async (input: { wait?: boolean }) => {
          sent(input)

          return { text: '' }
        },
      },
    } as unknown as EngineInterface
    const collect = ((event: string, ...rest: unknown[]) => {
      if (event === 'session.start') {
        starts.push(rest.at(-1) as (typeof starts)[number])
      }

      return { catch: () => undefined }
    }) as unknown as On

    register(collect, { wake_at: 75 })
    await starts[0]?.(engine, {}, async () => ({}))
    ring()

    expect((await submitted).wait).toBe(false)
  })
})

describe('an answered pace', () => {
  const at = (percentUsed: number, left = 2.5): SessionRateLimit[] => [{ kind: 'five_hour', percentUsed, resetsAt: resetIn(left * HOUR) }]
  const week = (percentUsed: number): SessionRateLimit[] => [{ kind: 'seven_day', percentUsed, resetsAt: resetIn(84 * HOUR) }]
  const rows: { name: string; answers: string[]; steps: [number, SessionRateLimit[]][]; asked: number; ran: string[] }[] = [
    { name: '[Success] When: hot was answered and the pace falls and comes back ; Should: ask once', answers: ['Continue'], steps: [[10, at(63)], [10, at(50)], [10, at(63)]], asked: 1, ran: ['0', '1', '2'] },
    { name: '[Success] When: the pace goes from hot to over and back to hot ; Should: ask once per level', answers: ['Continue', 'Continue'], steps: [[10, at(63)], [10, at(70)], [10, at(63)]], asked: 2, ran: ['0', '1', '2'] },
    { name: '[Success] When: hot was answered with the context full ; Should: not ask again when the pace comes back', answers: ['Continue', 'Continue'], steps: [[80, []], [80, at(63)], [80, at(50)], [80, at(63)]], asked: 2, ran: ['0', '1', '2', '3'] },
    { name: '[Success] When: the window resets and is hot again ; Should: ask again', answers: ['Continue', 'Continue'], steps: [[10, at(63)], [10, at(58, 2.8)]], asked: 2, ran: ['0', '1'] },
    { name: '[Success] When: the other window gets hot ; Should: ask for that window', answers: ['Continue', 'Continue'], steps: [[10, at(63)], [10, week(63)]], asked: 2, ran: ['0', '1'] },
    { name: '[Success] When: the context falls and is full again ; Should: ask again', answers: ['Continue', 'Continue'], steps: [[80, []], [20, []], [80, []]], asked: 2, ran: ['0', '1', '2'] },
    { name: '[Success] When: hot was blocked and the pace falls and comes back ; Should: ask again', answers: ['Block', 'Block'], steps: [[10, at(63)], [10, at(50)], [10, at(63)]], asked: 2, ran: ['1'] },
    { name: '[Success] When: hot was blocked and is read again ; Should: keep blocking with no second question', answers: ['Block'], steps: [[10, at(63)], [10, at(63)]], asked: 1, ran: [] },
    { name: '[Success] When: over was blocked and the pace falls back to the answered hot ; Should: run the tool with no question', answers: ['Continue', 'Block'], steps: [[10, at(63)], [10, at(70)], [10, at(63)]], asked: 2, ran: ['0', '2'] },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const { asked, ran, measure, call } = await gate($, on, [...row.answers])

      for (const [i, [percent, limits]] of row.steps.entries()) {
        await measure(percent, limits)
        await call(`${i}`)
      }

      expect(asked).toHaveLength(row.asked)
      expect(ran).toEqual(row.ran)
    })
  }
})

test('[Success] When: an answered window is the worst again with no tool call in between ; Should: not ask for it again', async ($, on) => {
  const windows = (five: number, seven: number) => [
    { kind: 'five_hour', percentUsed: five, resetsAt: resetIn(2.5 * HOUR) },
    { kind: 'seven_day', percentUsed: seven, resetsAt: resetIn(84 * HOUR) },
  ]
  const { asked, ran, measure, call } = await gate($, on)

  await measure(10, windows(63, 30))
  await call('a')
  await measure(10, windows(50, 63))
  await measure(10, windows(63, 30))
  await call('b')

  expect(asked).toHaveLength(1)
  expect(ran).toEqual(['a', 'b'])
})

const holdAnswerWrite = (on: On) => {
  const door = deferred()
  let isHeld = true

  on('state.set', async (_, e, next) => {
    if (e.key === 'answered' && isHeld) {
      isHeld = false
      await door.promise
    }

    return next(e)
  })

  return door
}

test('[Success] When: a call arrives while the answer is being written ; Should: run it with no second question', async ($, on) => {
  const door = holdAnswerWrite(on)
  const { asked, ran, measure, call, clock } = await gate($, on)

  await measure(10, [{ kind: 'five_hour', percentUsed: 63, resetsAt: resetIn(2.5 * HOUR) }])
  const waiting = call('a')
  await clock.advance(1)
  await call('b')
  door.resolve('written')
  await waiting

  expect(asked).toHaveLength(1)
  expect(ran).toEqual(['b', 'a'])
})

test('[Success] When: the pace rises while the answer is being written ; Should: ask for the higher level', async ($, on) => {
  const door = holdAnswerWrite(on)
  const { asked, ran, measure, call, clock } = await gate($, on)

  await measure(10, [{ kind: 'five_hour', percentUsed: 63, resetsAt: resetIn(2.5 * HOUR) }])
  const waiting = call('a')
  await clock.advance(1)
  await measure(10, [{ kind: 'five_hour', percentUsed: 70, resetsAt: resetIn(2.5 * HOUR) }])
  door.resolve('written')
  await waiting

  expect(asked).toHaveLength(2)
  expect(asked[1]).toContain('5h pace over')
  expect(ran).toEqual(['a'])
})

test('[Fail] When: the write of the answer is refused ; Should: keep the answer and not ask again for that level', async ($, on) => {
  on('state.set', (_, e, next) => (e.key === 'answered' ? { deny: 'disk full' } : next(e)))
  const hot = [{ kind: 'five_hour', percentUsed: 63, resetsAt: resetIn(2.5 * HOUR) }]
  const { asked, ran, logs, measure, call } = await gate($, on)

  await measure(10, hot)
  await call('a')
  await measure(10, hot)
  await call('b')

  expect(asked).toHaveLength(1)
  expect(ran).toEqual(['a', 'b'])
  expect(logs.filter(text => text.includes('its guard failed'))).toHaveLength(1)
})

describe('an answered pace and a new session', () => {
  const rows: { name: string; reason: 'clear' | 'resume'; isRead: boolean }[] = [
    { name: '[Success] When: the session is cleared and read again ; Should: ask again', reason: 'clear', isRead: true },
    { name: '[Success] When: the session is cleared and not yet read ; Should: ask again', reason: 'clear', isRead: false },
    { name: '[Success] When: another session is resumed and read ; Should: ask again', reason: 'resume', isRead: true },
    { name: '[Success] When: another session is resumed and not yet read ; Should: ask again', reason: 'resume', isRead: false },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const stored: Record<string, unknown> = {}
      on('state.set', (_, e, next) => {
        stored[e.key] = (e.value as { value: unknown }).value

        return next(e)
      })
      const hot = [{ kind: 'five_hour', percentUsed: 63, resetsAt: resetIn(2.5 * HOUR) }]
      const { asked, ran, measure, call } = await gate($, on)

      await measure(10, hot)
      await call('a')
      await $.session.end({ reason: row.reason, sessionId: 'sess-1', resume: { id: 'sess-1' } })

      expect([stored.answered, stored.grant]).toEqual([{ context: null, pace: {} }, 'pending'])

      if (row.isRead) {
        await measure(10, hot)
      }

      await call('b')

      expect(asked).toHaveLength(2)
      expect(ran).toEqual(['a', 'b'])
    })
  }
})

test('[Success] When: the session is cleared after a Block answer ; Should: keep blocking with no question', async ($, on) => {
  const { asked, ran, measure, call } = await gate($, on, ['Block'])

  await measure(10, [{ kind: 'five_hour', percentUsed: 63, resetsAt: resetIn(2.5 * HOUR) }])
  await call('a')
  await $.session.end({ reason: 'clear', sessionId: 'sess-1', resume: { id: 'sess-1' } })
  const got = await call('b')

  expect(got.deny).toContain('5h pace hot')
  expect(asked).toHaveLength(1)
  expect(ran).toEqual([])
})

test('[Fail] When: the stored levels cannot load as the session is cleared ; Should: end the session and log it', async ($, on) => {
  on('state.get', (_, e, next) => (e.key === 'levels' ? { deny: 'disk busy' } : next(e)))
  const { logs } = await gate($, on)

  const ended = await $.session.end({ reason: 'clear', sessionId: 'sess-1', resume: { id: 'sess-1' } })

  expect(ended).toEqual({ sessionId: 'sess-1' })
  expect(logs.filter(text => text.includes('the answer could not be forgotten') && text.includes('disk busy'))).toHaveLength(1)
})

test('[Success] When: the worst window moves while its question is open ; Should: record the answer for the window asked about and ask for the other before the call runs', async ($, on) => {
  const open = deferred()
  const { asked, ran, measure, call, clock } = await gate($, on, [open.promise, 'Continue'])

  const windows = (five: number, seven: number) => [
    { kind: 'five_hour', percentUsed: five, resetsAt: resetIn(2.5 * HOUR) },
    { kind: 'seven_day', percentUsed: seven, resetsAt: resetIn(84 * HOUR) },
  ]

  await measure(10, windows(63, 30))
  const waiting = call('a')
  await clock.advance(1)
  expect(asked).toHaveLength(1)
  await measure(10, windows(50, 63))
  open.resolve('Continue')
  await waiting

  expect(asked).toHaveLength(2)
  expect(asked[1]).toContain('know-your-limits: 7d pace hot +70%, out in 2d 1h')

  await measure(10, windows(50, 63))
  await call('b')

  expect(asked).toHaveLength(2)
  expect(ran).toEqual(['a', 'b'])
})

test('[Success] When: the other window became the worst and gets Block ; Should: deny the call that waited', async ($, on) => {
  const open = deferred()
  const other = deferred()
  const { asked, ran, measure, call, clock } = await gate($, on, [open.promise, other.promise])

  await measure(10, [...five(63), ...seven(30)])
  const waiting = [call('a'), call('b')]
  await clock.advance(1)
  await measure(10, [...five(50), ...seven(63)])
  open.resolve('Continue')
  await clock.advance(1)
  other.resolve('Block')
  const got = await Promise.all(waiting)

  expect(asked).toHaveLength(2)
  expect(got.map(one => one.deny?.includes('7d pace hot'))).toEqual([true, true])
  expect(ran).toEqual([])
})

test('[Success] When: the same window is read again while its question is open ; Should: run the call with no second question', async ($, on) => {
  const open = deferred()
  const { asked, ran, measure, call, clock } = await gate($, on, [open.promise])

  await measure(10, five(63))
  const waiting = call('a')
  await clock.advance(1)
  await measure(10, five(64))
  open.resolve('Continue')
  await waiting

  expect(asked).toHaveLength(1)
  expect(ran).toEqual(['a'])
})

test('[Success] When: the stored level has no reset time to answer for ; Should: ask once and run the call', async ($, on) => {
  on('state.get', (_, e, next) =>
    e.key === 'levels'
      ? { value: { value: { shape: 'levels-2', value: { context: null, pace: { ladder: 'pace', level: { name: 'hot', at: 50, action: 'ask' }, value: 70, window: '5h' } } }, version: 0 } }
      : next(e),
  )
  const { asked, ran, call } = await gate($, on, ['Continue', 'dismiss'])

  await call('a')

  expect(asked).toHaveLength(1)
  expect(ran).toEqual(['a'])
})

test('[Success] When: the stored answer covers the pace level at load ; Should: run the tool with no question', async ($, on) => {
  const resetAt = NOW + 2.5 * HOUR
  on('state.get', (_, e, next) =>
    e.key === 'answered' ? { value: { value: { shape: 'answered-1', value: { context: null, pace: { '5h': { level: 'hot', resetAt } } } }, version: 1 } } : next(e),
  )
  const { asked, ran, measure, call } = await gate($, on)

  await measure(10, [{ kind: 'five_hour', percentUsed: 63, resetsAt: resetIn(2.5 * HOUR) }])
  await call('a')

  expect(asked).toEqual([])
  expect(ran).toEqual(['a'])
})

test('[Success] When: a new window reaches the answered pace level ; Should: ask again', async ($, on) => {
  const { asked, measure, call } = await gate($, on)

  await measure(10, [{ kind: 'five_hour', percentUsed: 63, resetsAt: resetIn(2.5 * HOUR) }])
  await call('a')
  await measure(10, [{ kind: 'five_hour', percentUsed: 58, resetsAt: resetIn(2.8 * HOUR) }])
  await call('b')

  expect(asked).toHaveLength(2)
  expect(asked[1]).toContain('5h pace hot')
})

test('[Success] When: the pace level that replaced an open question is answered ; Should: not ask for it again', async ($, on) => {
  const open = deferred()
  const hot = [{ kind: 'five_hour', percentUsed: 63, resetsAt: resetIn(2.5 * HOUR) }]
  const { asked, ran, measure, call, clock } = await gate($, on, [open.promise, 'Continue'])

  await measure(80)
  const waiting = call('a')
  await clock.advance(1)
  expect(asked).toHaveLength(1)
  await measure(80, hot)
  open.resolve('Continue')
  await waiting
  await measure(80, hot)
  await call('b')

  expect(asked).toHaveLength(2)
  expect(ran).toEqual(['a', 'b'])
})

test('[Success] When: the answer comes after a reload with no new reading ; Should: not ask again at the next one', async ($, on) => {
  const hot = [{ kind: 'five_hour', percentUsed: 63, resetsAt: resetIn(2.5 * HOUR) }]
  let isLoaded = false
  on('state.get', (_, e, next) => {
    if (!isLoaded && e.key === 'levels') {
      return { value: { value: { shape: 'levels-2', value: { context: null, pace: { ladder: 'pace', level: { name: 'hot', at: 50, action: 'ask' }, value: 70, window: '5h' } } }, version: 0 } }
    }

    return !isLoaded && e.key === 'reading' ? { value: { value: { context: 10, rateLimits: hot }, version: 0 } } : next(e)
  })
  const { asked, ran, measure, call } = await gate($, on)

  await call('a')
  isLoaded = true
  await measure(10, hot)
  await call('b')

  expect(asked).toHaveLength(1)
  expect(ran).toEqual(['a', 'b'])
})

test('[Success] When: a new window arrives while the question is open ; Should: ask again for it', async ($, on) => {
  const open = deferred()
  const next = [{ kind: 'five_hour', percentUsed: 60, resetsAt: resetIn(2.8 * HOUR) }]
  const { asked, measure, call, clock } = await gate($, on, [open.promise, 'Continue'])

  await measure(10, [{ kind: 'five_hour', percentUsed: 63, resetsAt: resetIn(2.5 * HOUR) }])
  const waiting = call('a')
  await clock.advance(1)
  expect(asked).toHaveLength(1)
  await measure(10, next)
  open.resolve('Continue')
  await waiting
  await measure(10, next)
  await call('b')

  expect(asked).toHaveLength(2)
  expect(asked[1]).toContain('5h pace hot')
})

test('[Success] When: the person answers Continue and the context then falls ; Should: store each change of the answer and of the grant', async ($, on) => {
  const stored: Record<string, unknown[]> = { answered: [], grant: [] }
  on('state.set', (_, e, next) => {
    stored[e.key]?.push((e.value as { value: unknown }).value)

    return next(e)
  })
  const { measure, call } = await gate($, on)

  await measure(80)
  await call('a')
  await measure(80)
  await measure(20)

  expect(stored).toEqual({
    answered: [{ context: null, pace: {} }, { context: 'full', pace: {} }, { context: null, pace: {} }],
    grant: ['pending', 'granted', 'pending'],
  })
})

test('[Success] When: the answered pace level comes back ; Should: store the grant again', async ($, on) => {
  const grants: unknown[] = []
  on('state.set', (_, e, next) => {
    if (e.key === 'grant') {
      grants.push((e.value as { value: unknown }).value)
    }

    return next(e)
  })
  const { measure, call } = await gate($, on)
  const at = (percentUsed: number) => [{ kind: 'five_hour', percentUsed, resetsAt: resetIn(2.5 * HOUR) }]

  await measure(10, at(63))
  await call('a')
  await measure(10, at(50))
  await measure(10, at(63))

  expect(grants).toEqual(['pending', 'granted', 'pending', 'granted'])
})

test('[Success] When: a 7d burst is on with the defaults ; Should: measure it over 6 hours', async ($, on) => {
  const resetsAt = resetIn(84 * HOUR)
  const stored = {
    burst: { latches: { seven_day: { isOn: true, belowSince: null, litAt: NOW - 2 * 60_000, told: null } }, held: {} },
    samples: { seven_day: { resetsAt, samples: [{ at: NOW - 6 * HOUR, used: 10 }, { at: NOW, used: 30 }] } },
  }
  await simulate($, on, { 'session.usage': usage(20, [{ kind: 'seven_day', percentUsed: 30, resetsAt }]) }, { stored })

  const { result } = await askStatus($)

  expect(String(result)).toContain('over the last 6 hours')
})

const HOT_PACE = [{ kind: 'five_hour', percentUsed: 63, resetsAt: resetIn(2.5 * HOUR) }]
const ONLY_HOT_PACE = /^know-your-limits: 5h pace hot [^\n]*$/

describe('the old context level and a new session', () => {
  const rows: { name: string; reason: 'clear' | 'resume'; options: Record<string, string>; rates: SessionRateLimit[]; answer: string; isRead: boolean; pace: string | undefined; asked: number; ran: string[]; denial: RegExp }[] = [
    { name: '[Success] When: the session is cleared and a call comes before the first reading ; Should: ask nothing about the old context', reason: 'clear', options: {}, rates: [], answer: 'Continue', isRead: false, pace: undefined, asked: 1, ran: ['a', 'b'], denial: /^$/ },
    { name: '[Success] When: another session is resumed and a call comes before the first reading ; Should: ask nothing about the old context', reason: 'resume', options: {}, rates: [], answer: 'Continue', isRead: false, pace: undefined, asked: 1, ran: ['a', 'b'], denial: /^$/ },
    { name: '[Success] When: the session is cleared and read with a full context ; Should: ask again', reason: 'clear', options: {}, rates: [], answer: 'Continue', isRead: true, pace: undefined, asked: 2, ran: ['a', 'b'], denial: /^$/ },
    { name: '[Success] When: another session is resumed and read with a full context ; Should: ask again', reason: 'resume', options: {}, rates: [], answer: 'Continue', isRead: true, pace: undefined, asked: 2, ran: ['a', 'b'], denial: /^$/ },
    { name: '[Success] When: the session is cleared after a Block for the context alone ; Should: drop the Block', reason: 'clear', options: {}, rates: [], answer: 'Block', isRead: false, pace: undefined, asked: 1, ran: ['b'], denial: /^$/ },
    { name: '[Success] When: another session is resumed after a Block for the context alone ; Should: drop the Block', reason: 'resume', options: {}, rates: [], answer: 'Block', isRead: false, pace: undefined, asked: 1, ran: ['b'], denial: /^$/ },
    { name: '[Success] When: the session is cleared after a Block with a pace level that asks ; Should: keep blocking for the pace alone', reason: 'clear', options: {}, rates: HOT_PACE, answer: 'Block', isRead: false, pace: 'hot', asked: 1, ran: [], denial: ONLY_HOT_PACE },
    { name: '[Success] When: another session is resumed after a Block with a pace level that asks ; Should: keep blocking for the pace alone', reason: 'resume', options: {}, rates: HOT_PACE, answer: 'Block', isRead: false, pace: 'hot', asked: 1, ran: [], denial: ONLY_HOT_PACE },
    { name: '[Success] When: the session is cleared after the person keeps a pace level that blocks ; Should: refuse with no other question', reason: 'clear', options: { pace_hot_action: 'block' }, rates: HOT_PACE, answer: 'Keep blocked', isRead: false, pace: 'hot', asked: 1, ran: [], denial: ONLY_HOT_PACE },
    { name: '[Success] When: the session is cleared after the person keeps a context level that blocks beside a pace level that asks ; Should: ask about the pace', reason: 'clear', options: { context_full_action: 'block' }, rates: HOT_PACE, answer: 'Keep blocked', isRead: false, pace: 'hot', asked: 2, ran: ['b'], denial: /^$/ },
    { name: '[Success] When: another session is resumed after the question of a context level that blocks is closed ; Should: ask about the pace', reason: 'resume', options: { context_full_action: 'block' }, rates: HOT_PACE, answer: 'dismiss', isRead: false, pace: 'hot', asked: 2, ran: ['b'], denial: /^$/ },
    { name: '[Success] When: the session is cleared after a Block with a pace level that only alerts ; Should: drop the Block', reason: 'clear', options: { pace_hot_action: 'alert' }, rates: HOT_PACE, answer: 'Block', isRead: false, pace: 'hot', asked: 1, ran: ['b'], denial: /^$/ },
    { name: '[Success] When: another session is resumed after a Block with a pace level that only alerts ; Should: drop the Block', reason: 'resume', options: { pace_hot_action: 'alert' }, rates: HOT_PACE, answer: 'Block', isRead: false, pace: 'hot', asked: 1, ran: ['b'], denial: /^$/ },
  ]

  for (const row of rows) {
    test(row.name, { options: row.options }, async ($, on) => {
      const stored: Record<string, unknown> = {}
      on('state.set', (_, e, next) => {
        stored[e.key] = (e.value as { value: unknown }).value

        return next(e)
      })
      const { asked, ran, measure, call } = await gate($, on, [row.answer])

      await measure(80, row.rates)
      await call('a')
      await $.session.end({ reason: row.reason, sessionId: 'sess-1', resume: { id: 'sess-1' } })
      const kept = stored.levels as { context: unknown; pace: { level: { name: string } } | null }

      expect([kept.context, kept.pace?.level.name]).toEqual([null, row.pace])

      if (row.isRead) {
        await measure(80, row.rates)
      }

      const got = await call('b')

      expect(asked).toHaveLength(row.asked)
      expect(ran).toEqual(row.ran)
      expect(got.deny ?? '').toMatch(row.denial)
    })
  }
})

describe('a question open while the session changes', () => {
  const rows: { name: string; reason: 'clear' | 'resume'; percent: number; rates: SessionRateLimit[]; answer: string; isRead: boolean; asked: number }[] = [
    { name: '[Success] When: a pace question is answered after the session is cleared ; Should: ask the new session', reason: 'clear', percent: 10, rates: HOT_PACE, answer: 'Continue', isRead: true, asked: 2 },
    { name: '[Success] When: a pace question is answered after another session is resumed ; Should: ask the new session', reason: 'resume', percent: 10, rates: HOT_PACE, answer: 'Continue', isRead: true, asked: 2 },
    { name: '[Success] When: a context question is answered after the session is cleared and it reads full ; Should: ask the new session', reason: 'clear', percent: 80, rates: [], answer: 'Continue', isRead: true, asked: 2 },
    { name: '[Success] When: a context question is answered after another session is resumed and it reads full ; Should: ask the new session', reason: 'resume', percent: 80, rates: [], answer: 'Continue', isRead: true, asked: 2 },
    { name: '[Success] When: a context question gets Block after the session is cleared ; Should: not block the new session', reason: 'clear', percent: 80, rates: [], answer: 'Block', isRead: false, asked: 1 },
    { name: '[Success] When: a context question gets Block after another session is resumed ; Should: not block the new session', reason: 'resume', percent: 80, rates: [], answer: 'Block', isRead: false, asked: 1 },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const open = deferred()
      const { asked, ran, measure, call, clock } = await gate($, on, [open.promise])

      await measure(row.percent, row.rates)
      const waiting = call('a')
      await clock.advance(1)
      await $.session.end({ reason: row.reason, sessionId: 'sess-1', resume: { id: 'sess-1' } })
      open.resolve(row.answer)
      await waiting

      if (row.isRead) {
        await measure(row.percent, row.rates)
      }

      await call('b')

      expect(asked).toHaveLength(row.asked)
      expect(ran).toEqual(['a', 'b'])
    })
  }
})

describe('a typed text given after the session changed', () => {
  const rows: { name: string; reason: 'clear' | 'resume' }[] = [
    { name: '[Success] When: a text is typed after the session is cleared ; Should: hold the call that waited and ask the new session nothing', reason: 'clear' },
    { name: '[Success] When: a text is typed after another session is resumed ; Should: hold the call that waited and ask the new session nothing', reason: 'resume' },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const open = deferred()
      const { asked, ran, measure, call, clock } = await gate($, on, [open.promise])

      await measure(80)
      const waiting = call('a')
      await clock.advance(1)
      await $.session.end({ reason: row.reason, sessionId: 'sess-1', resume: { id: 'sess-1' } })
      open.resolve('stop')

      expect((await waiting).deny).toBe(heldBy('stop'))

      await call('b')

      expect(asked).toHaveLength(1)
      expect(ran).toEqual(['b'])
    })
  }
})

describe('a reading still being made while the session changes', () => {
  const rows: { name: string; reason: 'clear' | 'resume'; heldAt: string }[] = [
    { name: '[Success] When: the session is cleared before the old reading sets the levels ; Should: drop its context and keep its pace', reason: 'clear', heldAt: 'held' },
    { name: '[Success] When: another session is resumed before the old reading sets the levels ; Should: drop its context and keep its pace', reason: 'resume', heldAt: 'held' },
    { name: '[Success] When: the session is cleared before the old reading stores the levels ; Should: drop its context and keep its pace', reason: 'clear', heldAt: 'reading' },
    { name: '[Success] When: another session is resumed before the old reading stores the levels ; Should: drop its context and keep its pace', reason: 'resume', heldAt: 'reading' },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const door = deferred()
      const stored: Record<string, unknown> = {}
      let isArmed = false
      on('state.set', async (_, e, next) => {
        if (isArmed && e.key === row.heldAt) {
          isArmed = false
          await door.promise
        }

        stored[e.key] = (e.value as { value: unknown }).value

        return next(e)
      })
      const { asked, ran, measure, call, clock } = await gate($, on)

      await measure(80, HOT_PACE)
      await call('a')
      isArmed = true
      const reading = measure(80, HOT_PACE)
      await clock.advance(1)
      const ended = $.session.end({ reason: row.reason, sessionId: 'sess-1', resume: { id: 'sess-1' } })
      await clock.advance(1)
      door.resolve('written')
      await reading
      await ended
      await call('b')
      const kept = stored.levels as { context: unknown; pace: { level: { name: string } } | null }

      expect([kept.context, kept.pace?.level.name]).toEqual([null, 'hot'])
      expect(asked).toHaveLength(2)
      expect(asked[1]).not.toContain('context full')
      expect(ran).toEqual(['a', 'b'])
    })
  }
})

const heldWrite = (on: On) => {
  const door = deferred()
  const hold: { key: string } = { key: '' }

  on('state.set', async (_, e, next) => {
    if (e.key === hold.key) {
      hold.key = ''
      await door.promise
    }

    return next(e)
  })

  return { hold, release: () => door.resolve('written') }
}

describe('the margin of the old context and a new session', () => {
  const rows: { name: string; reason: 'clear' | 'resume'; heldAt: string }[] = [
    { name: '[Success] When: the session is cleared and reads under the old level but within its margin ; Should: ask nothing', reason: 'clear', heldAt: '' },
    { name: '[Success] When: another session is resumed and reads under the old level but within its margin ; Should: ask nothing', reason: 'resume', heldAt: '' },
    { name: '[Success] When: a reading still to set the margin lands after the clear ; Should: ask nothing', reason: 'clear', heldAt: 'samples' },
    { name: '[Success] When: a reading still to set the margin lands after the resume ; Should: ask nothing', reason: 'resume', heldAt: 'samples' },
    { name: '[Success] When: a reading is writing the margin as the session is cleared ; Should: ask nothing', reason: 'clear', heldAt: 'held' },
    { name: '[Success] When: a reading is writing the margin as another session is resumed ; Should: ask nothing', reason: 'resume', heldAt: 'held' },
  ]

  for (const row of rows) {
    test(row.name, { options: { context_margin: 10 } }, async ($, on) => {
      const { hold, release } = heldWrite(on)
      const { asked, ran, measure, call, clock } = await gate($, on)

      await measure(80)
      await call('a')
      hold.key = row.heldAt
      const reading = measure(80)
      await clock.advance(1)
      const ended = $.session.end({ reason: row.reason, sessionId: 'sess-1', resume: { id: 'sess-1' } })
      await clock.advance(1)
      release()
      await reading
      await ended
      await measure(70)
      await call('b')

      expect(asked).toHaveLength(1)
      expect(ran).toEqual(['a', 'b'])
    })
  }
})

describe('a stale reading while the session is still ending', () => {
  const rows: { name: string; reason: 'clear' | 'resume'; endHeldAt: string }[] = [
    { name: '[Success] When: a stale reading lands while the clear drops the waiting lines ; Should: repeat no level line', reason: 'clear', endHeldAt: 'pending' },
    { name: '[Success] When: a stale reading lands while the resume drops the waiting lines ; Should: repeat no level line', reason: 'resume', endHeldAt: 'pending' },
    { name: '[Success] When: a stale reading lands while the clear forgets what Claude was told ; Should: repeat no level line', reason: 'clear', endHeldAt: 'told' },
    { name: '[Success] When: a stale reading lands while the resume forgets what Claude was told ; Should: repeat no level line', reason: 'resume', endHeldAt: 'told' },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const doors = { reading: deferred(), ending: deferred() }
      const hold = { reading: '', ending: '' }

      on('state.set', async (_, e, next) => {
        const which = e.key === hold.reading ? 'reading' : e.key === hold.ending ? 'ending' : null

        if (which !== null) {
          hold[which] = ''
          await doors[which].promise
        }

        return next(e)
      })
      const { say, clock } = await talk($, on)

      await say({ do: 'prompt', at: 57 })
      hold.reading = 'samples'
      const stale = say({ do: 'measure', at: 57 })
      await clock.advance(1)
      hold.ending = row.endHeldAt
      const ended = $.session.end({ reason: row.reason, sessionId: 'one', resume: { id: 'one' } })
      await clock.advance(1)
      doors.reading.resolve('written')
      await clock.advance(1)
      doors.ending.resolve('written')
      await stale
      await ended

      expect(await say({ do: 'prompt', at: 57 })).toBe('know-your-limits: now context 57% (warm, hot at 65%)')
    })
  }
})

describe('the context burst of the old conversation', () => {
  const WARM_57 = 'know-your-limits: context warm 57%: consider a fresh session at the next natural stop point'
  const NEW_BURST = 'know-your-limits: context burst, up 15% in the last 1 tool call'
  const rows: { name: string; reason: 'clear' | 'resume'; before: number[]; heldAt: string; after: number[]; gets: (string | undefined)[] }[] = [
    { name: '[Success] When: a cleared session reads fuller than the old one ; Should: tell no burst', reason: 'clear', before: [10], heldAt: '', after: [57], gets: [WARM_57] },
    { name: '[Success] When: a resumed conversation reads fuller than the old one ; Should: tell no burst', reason: 'resume', before: [10], heldAt: '', after: [57], gets: [WARM_57] },
    { name: '[Success] When: the old burst was lit and the cleared session fills fast ; Should: tell its own burst', reason: 'clear', before: [10, 30], heldAt: '', after: [5, 20], gets: [undefined, NEW_BURST] },
    { name: '[Success] When: the old burst was lit and the resumed conversation fills fast ; Should: tell its own burst', reason: 'resume', before: [10, 30], heldAt: '', after: [5, 20], gets: [undefined, NEW_BURST] },
    { name: '[Success] When: an old tool reading is still to count its call as the session is cleared ; Should: not light the old burst again', reason: 'clear', before: [10, 30], heldAt: 'calls', after: [5, 20], gets: [undefined, NEW_BURST] },
    { name: '[Success] When: an old tool reading is still to count its call as another session is resumed ; Should: not light the old burst again', reason: 'resume', before: [10, 30], heldAt: 'calls', after: [5, 20], gets: [undefined, NEW_BURST] },
    { name: '[Success] When: an old tool reading is writing the burst as the session is cleared ; Should: not light the old burst again', reason: 'clear', before: [10, 30], heldAt: 'latches', after: [5, 20], gets: [undefined, NEW_BURST] },
    { name: '[Success] When: an old tool reading is writing the burst as another session is resumed ; Should: not light the old burst again', reason: 'resume', before: [10, 30], heldAt: 'latches', after: [5, 20], gets: [undefined, NEW_BURST] },
    { name: '[Success] When: an old tool reading has yet to start as the session is cleared ; Should: not count from the old fill', reason: 'clear', before: [10], heldAt: 'samples', after: [57], gets: [WARM_57] },
    { name: '[Success] When: an old tool reading has yet to start as another session is resumed ; Should: not count from the old fill', reason: 'resume', before: [10], heldAt: 'samples', after: [57], gets: [WARM_57] },
    { name: '[Success] When: an old tool reading is writing the trail as the session is cleared ; Should: not count from the old fill', reason: 'clear', before: [10], heldAt: 'trail', after: [57], gets: [WARM_57] },
    { name: '[Success] When: an old tool reading is writing the trail as another session is resumed ; Should: not count from the old fill', reason: 'resume', before: [10], heldAt: 'trail', after: [57], gets: [WARM_57] },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const { hold, release } = heldWrite(on)
      const { say, clock } = await talk($, on)
      const last = row.before.at(-1)

      for (const at of row.before) {
        await say({ do: 'subagent', at })
      }

      hold.key = row.heldAt
      const stale = say({ do: 'subagent', at: last })
      await clock.advance(1)
      const ended = $.session.end({ reason: row.reason, sessionId: 'one', resume: { id: 'one' } })
      await clock.advance(1)
      release()
      await stale
      await ended
      const got: (string | undefined)[] = []

      for (const at of row.after) {
        got.push(await say({ do: 'tool', at }))
      }

      expect(got).toEqual(row.gets)
    })
  }
})

describe('a clearing that fails for one piece', () => {
  const rows: { name: string; key: string; what: string }[] = [
    { name: '[Fail] When: the record of what Claude was told cannot be cleared ; Should: log it and clear the rest', key: 'told', what: 'record of what Claude was told' },
    { name: '[Fail] When: the margin of the context level cannot be cleared ; Should: log it and clear the rest', key: 'held', what: 'context level' },
    { name: '[Fail] When: the context burst cannot be cleared ; Should: log it and clear the rest', key: 'latches', what: 'context burst' },
    { name: '[Fail] When: the context trail cannot be cleared ; Should: log it and clear the rest', key: 'trail', what: 'context trail' },
    { name: '[Fail] When: the reset timer cannot be cleared ; Should: log it and clear the rest', key: 'armedFor', what: 'reset timer' },
    { name: '[Fail] When: the answer cannot be cleared ; Should: log it and clear the rest', key: 'answered', what: 'answer' },
    { name: '[Fail] When: the levels cannot be cleared ; Should: log it and clear the rest', key: 'levels', what: 'active context level' },
    { name: '[Fail] When: the grant cannot be cleared ; Should: log it and clear the rest', key: 'grant', what: 'grant' },
    { name: '[Fail] When: the last context figure cannot be cleared ; Should: log it and clear the rest', key: 'reading', what: 'context figure' },
    { name: '[Fail] When: the cache mark cannot be cleared ; Should: log it and clear the rest', key: 'main', what: 'prompt cache' },
    { name: '[Fail] When: the idle subagents cannot be cleared ; Should: log it and clear the rest', key: 'implementers', what: 'idle subagents' },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      let isDown = false
      const written: string[] = []

      on('state.set', (_, e, next) => {
        if (isDown && e.key === row.key) {
          return { deny: 'disk busy' }
        }

        written.push(e.key)

        return next(e)
      })
      const { logs, measure } = await gate($, on)

      await measure(80)
      written.length = 0
      isDown = true
      const ended = await $.session.end({ reason: 'clear', sessionId: 'sess-1', resume: { id: 'sess-1' } })

      expect(ended).toEqual({ sessionId: 'sess-1' })
      expect(about(logs, ['know-your-limits: the '])).toEqual([`know-your-limits: the ${row.what} could not be forgotten: HooksError: know-your-limits: $.state.set: disk busy`])
      expect(['told', 'held', 'latches', 'trail', 'armedFor', 'answered', 'levels', 'grant', 'reading', 'main', 'implementers'].filter(key => !written.includes(key))).toEqual([row.key])
    })
  }
})

describe('the margin of the pace and a new session', () => {
  const rows: { name: string; reason: 'clear' | 'resume' }[] = [
    { name: '[Success] When: the session is cleared and reads under the pace level but within its margin ; Should: keep the level', reason: 'clear' },
    { name: '[Success] When: another session is resumed and reads under the pace level but within its margin ; Should: keep the level', reason: 'resume' },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const { asked, measure, call } = await gate($, on)

      await measure(10, HOT_PACE)
      await call('a')
      await $.session.end({ reason: row.reason, sessionId: 'sess-1', resume: { id: 'sess-1' } })
      await measure(10, [{ kind: 'five_hour', percentUsed: 59, resetsAt: resetIn(2.5 * HOUR) }])
      await call('b')

      expect(asked).toHaveLength(2)
      expect(asked[1]).toContain('5h pace hot')
    })
  }
})

const endAs = ($: Engine, reason: 'clear' | 'resume') => $.session.end({ reason, sessionId: 'sess-1', resume: { id: 'sess-1' } })

const heldEnd = () => {
  const door = deferred()
  const hold = { isOn: false }
  const over: Overrides = {
    'session.end': async (_, e) => {
      if (hold.isOn) {
        await door.promise
      }

      return { sessionId: e.sessionId }
    },
  }

  return { hold, over, release: () => door.resolve('ended') }
}

describe('a reading that starts while the session is still ending', () => {
  const rows: { name: string; reason: 'clear' | 'resume'; heldAt: string; isEndHeld: boolean; by: 'measure' | 'tool' }[] = [
    { name: '[Success] When: a measure starts while the clear is forgetting ; Should: ask nothing until the new conversation is read', reason: 'clear', heldAt: 'trail', isEndHeld: false, by: 'measure' },
    { name: '[Success] When: a measure starts while the resume is forgetting ; Should: ask nothing until the new conversation is read', reason: 'resume', heldAt: 'trail', isEndHeld: false, by: 'measure' },
    { name: '[Success] When: a tool result is read while the clear is forgetting ; Should: ask nothing until the new conversation is read', reason: 'clear', heldAt: 'trail', isEndHeld: false, by: 'tool' },
    { name: '[Success] When: a tool result is read while the resume is forgetting ; Should: ask nothing until the new conversation is read', reason: 'resume', heldAt: 'trail', isEndHeld: false, by: 'tool' },
    { name: '[Success] When: a measure starts after the clear forgot and before the end settles ; Should: ask nothing until the new conversation is read', reason: 'clear', heldAt: '', isEndHeld: true, by: 'measure' },
    { name: '[Success] When: a measure starts after the resume forgot and before the end settles ; Should: ask nothing until the new conversation is read', reason: 'resume', heldAt: '', isEndHeld: true, by: 'measure' },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const { hold, release } = heldWrite(on)
      const end = heldEnd()
      const { asked, ran, measure, call, clock } = await gate($, on, [], ['terminal'], end.over)

      await measure(80)
      await call('a')
      hold.key = row.heldAt
      end.hold.isOn = row.isEndHeld
      const ended = endAs($, row.reason)
      await clock.advance(1)
      const stale = row.by === 'measure' ? measure(80) : $.classic.PostToolUse({ tool_name: 'Read', tool_input: {}, tool_response: {}, tool_use_id: 't', agent_id: A })
      await clock.advance(1)
      release()
      end.release()
      await stale
      await ended
      await call('b')

      expect(asked).toHaveLength(1)

      await measure(80)
      await call('c')

      expect(asked).toHaveLength(2)
      expect(ran).toEqual(['a', 'b', 'c'])
    })
  }

  test('[Fail] When: the end of the old session fails halfway ; Should: still count the next reading for the new conversation', async ($, on) => {
    let isDown = false
    on('state.get', (_, e, next) => (isDown && e.key === 'history' ? { deny: 'disk busy' } : next(e)))
    const { asked, measure, call } = await gate($, on)

    await measure(80)
    await call('a')
    isDown = true
    await endAs($, 'clear').catch(() => undefined)
    isDown = false
    await measure(80)
    await call('b')

    expect(asked).toHaveLength(2)
  })
})

describe('a pace Block and a stale reading while the session is still ending', () => {
  const rows: { name: string; reason: 'clear' | 'resume'; heldAt: string }[] = [
    { name: '[Success] When: a reading from before the clear lands while it forgets ; Should: keep blocking for the pace alone', reason: 'clear', heldAt: 'samples' },
    { name: '[Success] When: a reading from before the resume lands while it forgets ; Should: keep blocking for the pace alone', reason: 'resume', heldAt: 'samples' },
    { name: '[Success] When: a reading starts while the clear forgets ; Should: keep blocking for the pace alone', reason: 'clear', heldAt: '' },
    { name: '[Success] When: a reading starts while the resume forgets ; Should: keep blocking for the pace alone', reason: 'resume', heldAt: '' },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const doors: Record<string, ReturnType<typeof deferred>> = {}
      on('state.set', async (_, e, next) => {
        const door = doors[e.key]

        delete doors[e.key]
        await door?.promise

        return next(e)
      })
      const { asked, ran, measure, call, clock } = await gate($, on, ['Block'])

      await measure(80, HOT_PACE)
      await call('a')
      const reading = deferred()
      const ending = deferred()

      if (row.heldAt !== '') {
        doors[row.heldAt] = reading
      }

      const before = row.heldAt === '' ? undefined : measure(80, HOT_PACE)
      await clock.advance(1)
      doors.pending = ending
      const ended = endAs($, row.reason)
      await clock.advance(1)
      const during = row.heldAt === '' ? measure(80, HOT_PACE) : undefined
      reading.resolve('written')
      await clock.advance(1)
      ending.resolve('written')
      await before
      await during
      await ended
      const got = await call('b')

      expect(got.deny ?? '').toMatch(ONLY_HOT_PACE)
      expect(asked).toHaveLength(1)
      expect(ran).toEqual([])
    })
  }
})

test('[Fail] When: the reset timer cannot be cleared ; Should: still ask the new conversation about its own context', async ($, on) => {
  let isDown = false
  on('state.set', (_, e, next) => (isDown && e.key === 'armedFor' ? { deny: 'disk busy' } : next(e)))
  const { asked, measure, call } = await gate($, on)

  await measure(80)
  await call('a')
  isDown = true
  await endAs($, 'clear').catch(() => undefined)
  await measure(80)
  await call('b')

  expect(asked).toHaveLength(2)
})

const textOfBand = async (ui: Pick<Mounted, 'find'>): Promise<string> => (await ui.find({ type: 'Text', text: /^[●○]{4} +│/ }))?.text ?? ''

const cardOf = async (ui: Pick<Mounted, 'find'>): Promise<string[]> =>
  Promise.all(
    ['level', 'cache', 'if cold'].map(async name => {
      const found = await ui.find({ type: 'Text', text: new RegExp(`^${name} .*(n/a|full|warm <|rewrites)`) })

      return found?.text.replace(/\s+/g, ' ').trim() ?? ''
    }),
  )

describe('the context figure and the cache mark of the old conversation', () => {
  const rows: { name: string; reason: 'clear' | 'resume'; heldAt: string; endHeldAt: string }[] = [
    { name: '[Success] When: the session is cleared ; Should: draw no context and no cache mark until the first reading', reason: 'clear', heldAt: '', endHeldAt: '' },
    { name: '[Success] When: another session is resumed ; Should: draw no context and no cache mark until the first reading', reason: 'resume', heldAt: '', endHeldAt: '' },
    { name: '[Success] When: a reading has yet to write as the session is cleared ; Should: draw neither', reason: 'clear', heldAt: 'samples', endHeldAt: '' },
    { name: '[Success] When: a reading has yet to write as another session is resumed ; Should: draw neither', reason: 'resume', heldAt: 'samples', endHeldAt: '' },
    { name: '[Success] When: a reading is writing the figure as the session is cleared ; Should: draw neither', reason: 'clear', heldAt: 'reading', endHeldAt: '' },
    { name: '[Success] When: a reading is writing the figure as another session is resumed ; Should: draw neither', reason: 'resume', heldAt: 'reading', endHeldAt: '' },
    { name: '[Success] When: a reading is writing the cache as the session is cleared ; Should: draw neither', reason: 'clear', heldAt: 'main', endHeldAt: '' },
    { name: '[Success] When: a reading is writing the cache as another session is resumed ; Should: draw neither', reason: 'resume', heldAt: 'main', endHeldAt: '' },
    { name: '[Success] When: a reading starts while the clear forgets ; Should: draw neither', reason: 'clear', heldAt: '', endHeldAt: 'implementers' },
    { name: '[Success] When: a reading starts while the resume forgets ; Should: draw neither', reason: 'resume', heldAt: '', endHeldAt: 'implementers' },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const doors = { reading: deferred(), ending: deferred() }
      const hold = { reading: '', ending: '' }
      on('state.set', async (_, e, next) => {
        const which = e.key === hold.reading ? 'reading' : e.key === hold.ending ? 'ending' : null

        if (which !== null) {
          hold[which] = ''
          await doors[which].promise
        }

        return next(e)
      })
      const { logs, clock } = await harness($, on)
      const measure = (percent: number, ttl: number) =>
        $.session.measure({ context: { window: 1_000_000, percent }, rateLimits: HOT_PACE, promptCache: warmFor(ttl), changed: ['context', 'promptCache'] })

      await measure(80, 3.5 * MIN)
      const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
      const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })

      expect(await textOfBand(band)).toMatch(/^●●●● .*5h ▲70%!!.*↵ <4m/)
      expect(await cardOf(pane)).toEqual(['level full', 'cache warm <4m (5m)', 'if cold rewrites 150k'])

      hold.reading = row.heldAt
      const before = row.heldAt === '' ? undefined : measure(81, 2.5 * MIN)
      await clock.advance(1)
      hold.ending = row.endHeldAt
      const ended = endAs($, row.reason)
      await clock.advance(1)
      const during = row.endHeldAt === '' ? undefined : measure(81, 2.5 * MIN)
      await clock.advance(1)
      doors.reading.resolve('written')
      doors.ending.resolve('written')
      await before
      await during
      await ended

      expect(await textOfBand(band)).toMatch(/^○○○○ .*5h ▲70%!!/)
      expect(await textOfBand(band)).not.toContain('↵')
      expect(await cardOf(pane)).toEqual(['level n/a', 'cache n/a', 'if cold n/a'])

      await measure(40, 1.5 * MIN)

      expect(await textOfBand(band)).toMatch(/^●●○○ .*5h ▲70%!!.*↵ <2m/)
      expect(about(logs, ['know-your-limits: the '])).toEqual([])
      await band.unmount()
      await pane.unmount()
    })
  }
})

describe('a cache redraw that reads the usage across the end of the session', () => {
  const rows: { name: string; reason: 'clear' | 'resume' }[] = [
    { name: '[Success] When: the session is cleared before the usage arrives ; Should: draw no cache mark', reason: 'clear' },
    { name: '[Success] When: another session is resumed before the usage arrives ; Should: draw no cache mark', reason: 'resume' },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const door = deferred()
      let reads = 0
      const { clock } = await harness($, on, {
        'session.usage': async () => {
          reads += 1
          await door.promise

          return { value: { startedAt: NOW, context: { window: 1_000_000, percent: 80 }, rateLimits: HOT_PACE, promptCache: warmFor(4 * MIN) } }
        },
      }, { env: {} })
      await $.session.measure({ context: { window: 1_000_000, percent: 80 }, rateLimits: HOT_PACE, promptCache: warmFor(4 * MIN), changed: ['context', 'promptCache'] })
      const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

      expect(await textOfBand(band)).toContain('↵ <5m')

      reads = 0
      await clock.advance(1)

      expect(reads).toBe(1)

      await endAs($, row.reason)
      door.resolve('read')
      await clock.advance(1)

      expect(await textOfBand(band)).not.toContain('↵')
      await band.unmount()
    })
  }
})

test('[Success] When: another session is resumed while the reset report reads its usage ; Should: send no report and say nothing about the return to ok', { options: { wake_at: 75 } }, async ($, on) => {
  const door = deferred()
  let isHeld = false
  let now: { percent: number; limits: SessionRateLimit[] } = { percent: 50, limits: five(90, HOUR) }
  const { say, clock, prompted } = await talk($, on, {
    'process.hookEnv': () => ({ value: {} }),
    'session.usage': async () => {
      const value = { startedAt: NOW, context: { window: 1_000_000, percent: now.percent }, rateLimits: now.limits }

      if (isHeld) {
        await door.promise
      }

      return { value }
    },
  })

  await say({ do: 'prompt', at: 50, limits: five(90, HOUR) })
  now = { percent: 50, limits: [] }
  isHeld = true
  await clock.advance(HOUR + 60_000)
  await endAs($, 'resume')
  isHeld = false
  door.resolve('read')
  await clock.advance(1)

  expect(prompted).toHaveLength(1)

  now = { percent: 10, limits: [] }

  expect(await say({ do: 'prompt', at: 10 })).toBeUndefined()
})

describe('the idle subagents of the old conversation', () => {
  const rows: { name: string; reason: 'clear' | 'resume'; edits: 'before' | 'across' | 'during' }[] = [
    { name: '[Success] When: the session is cleared ; Should: drop them from the status, the row, the panel and the note', reason: 'clear', edits: 'before' },
    { name: '[Success] When: another session is resumed ; Should: drop them from the status, the row, the panel and the note', reason: 'resume', edits: 'before' },
    { name: '[Success] When: a first edit is being recorded as the session is cleared ; Should: record nothing', reason: 'clear', edits: 'across' },
    { name: '[Success] When: a first edit is being recorded as another session is resumed ; Should: record nothing', reason: 'resume', edits: 'across' },
    { name: '[Success] When: a first edit comes before the clear settles ; Should: record nothing', reason: 'clear', edits: 'during' },
    { name: '[Success] When: a first edit comes before the resume settles ; Should: record nothing', reason: 'resume', edits: 'during' },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const door = deferred()
      const end = heldEnd()
      const listed = [agent(A, 'impl-a'), agent(B, 'reviewer-b')]
      let isHeld = false
      const { clock } = await harness($, on, {
        ...end.over,
        'agent.list': async () => {
          if (isHeld) {
            isHeld = false
            await door.promise
          }

          return { value: listed }
        },
      })
      const edit = (agentId = A) => $.tool.call({ tool: 'Edit', file_path: '/a.ts', old_string: 'a', new_string: 'b', tool_use_id: 'edit', agentId })
      const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
      const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
      const seen = async () => [
        String((await askStatus($)).result).includes('impl-'),
        (await band.find({ type: 'Text', text: /⟲/ })) !== undefined,
        (await pane.find({ type: 'Text', text: /^subagents/ })) !== undefined,
        (await $.agent.report(toMain(B))).text !== 'done',
      ]

      if (row.edits === 'before') {
        await edit()
        await $.agent.report(toMain(A))

        expect(await seen()).toEqual([true, true, true, true])
      }

      isHeld = row.edits === 'across'
      end.hold.isOn = row.edits === 'during'
      const across = row.edits === 'across' ? edit() : undefined
      await clock.advance(1)
      const ended = endAs($, row.reason)
      await clock.advance(1)
      const during = row.edits === 'during' ? edit() : undefined
      await clock.advance(1)
      door.resolve('listed')
      end.release()
      await across
      await during
      await ended

      if (row.edits !== 'before') {
        await $.agent.report(toMain(A))
      }

      expect(await seen()).toEqual([false, false, false, false])

      listed.push(agent('agentccc3333', 'impl-c'))
      await edit('agentccc3333')
      await $.agent.report(toMain('agentccc3333'))

      expect(await seen()).toEqual([true, true, true, true])
      await band.unmount()
      await pane.unmount()
    })
  }
})

describe('the subagents the new conversation is handed to ignore', () => {
  const C = 'agentccc3333'
  const rows: { name: string; reason: 'clear' | 'resume'; edited: string[]; listed: string[] | null; ignored: string[] }[] = [
    { name: '[Success] When: the session is cleared ; Should: hand over the listed subagent', reason: 'clear', edited: [], listed: [A], ignored: [A] },
    { name: '[Success] When: another session is resumed ; Should: hand over the listed subagent', reason: 'resume', edited: [], listed: [A], ignored: [A] },
    { name: '[Success] When: a recorded subagent is no longer listed as the session is cleared ; Should: hand over it and the listed one', reason: 'clear', edited: [A], listed: [C], ignored: [A, C] },
    { name: '[Fail] When: the subagents cannot be listed as the session is cleared ; Should: hand over the recorded one', reason: 'clear', edited: [A], listed: null, ignored: [A] },
    { name: '[Fail] When: the subagents cannot be listed as another session is resumed ; Should: hand over the recorded one', reason: 'resume', edited: [A], listed: null, ignored: [A] },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const all = [A, C].map(id => agent(id, `impl-${id.slice(5, 6)}`))
      let listed: string[] | null = [A, C]
      const { to, at } = await swapWorld($, on, { 'agent.list': () => (listed === null ? { deny: 'list down' } : { value: all.filter(one => listed?.includes(one.id)) }) })
      const edit = (agentId: string) => $.tool.call({ tool: 'Edit', file_path: '/a.ts', old_string: 'a', new_string: 'b', tool_use_id: 'edit', agentId })

      for (const id of row.edited) {
        await edit(id)
      }

      listed = row.listed
      await to(row.reason)
      listed = [A, C]

      expect([...((at('ignored') as string[] | undefined) ?? [])].sort()).toEqual(row.ignored)

      await edit(A)

      expect((await $.agent.report(toMain(A))).text).toBe('done')
    })
  }
})

describe('a subagent the old conversation left running and a mod loaded again', () => {
  const rows: { name: string; ends: ('clear' | 'resume')[] }[] = [
    { name: '[Success] When: it edits after the reload ; Should: not record it', ends: [] },
    { name: '[Success] When: it edits after the reload and a clear ; Should: not record it', ends: ['clear'] },
    { name: '[Success] When: it edits after the reload and a resume ; Should: not record it', ends: ['resume'] },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      let isWritten = false
      on('state.set', (_, e, next) => {
        isWritten = isWritten || e.key === 'ignored'

        return next(e)
      })
      on('state.get', (_, e, next) => (e.key === 'ignored' && !isWritten ? { value: { value: [A], version: 0 } } : next(e)))
      let listed: string[] = []
      await harness($, on, { 'agent.list': () => ({ value: listed.map(id => agent(id, 'impl-a')) }) })

      for (const reason of row.ends) {
        await endAs($, reason)
        await $.session.load({})
      }

      listed = [A]
      await $.tool.call({ tool: 'Edit', file_path: '/a.ts', old_string: 'a', new_string: 'b', tool_use_id: 'edit', agentId: A })

      expect((await $.agent.report(toMain(A))).text).toBe('done')
    })
  }

  test('[Fail] When: the ignored subagents cannot be read as the session is cleared ; Should: log it and end the session', async ($, on) => {
    on('state.get', (_, e, next) => (e.key === 'ignored' ? { deny: 'disk busy' } : next(e)))
    const { logs } = await harness($, on)

    expect(await endAs($, 'clear')).toEqual({ sessionId: 'sess-1' })
    expect(logs.filter(text => text.includes('disk busy'))).toEqual(['know-your-limits: the old subagents could not be kept: HooksError: know-your-limits: $.state.get: disk busy'])
  })
})

describe('a prompt sent while the session is still ending', () => {
  const rows: { name: string; reason: 'clear' | 'resume' }[] = [
    { name: '[Success] When: the clear has yet to settle ; Should: say nothing about the old context, then or later', reason: 'clear' },
    { name: '[Success] When: the resume has yet to settle ; Should: say nothing about the old context, then or later', reason: 'resume' },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const end = heldEnd()
      const { say, clock } = await talk($, on, end.over)

      await say({ do: 'prompt', at: 50 })
      end.hold.isOn = true
      const ended = endAs($, row.reason)
      await clock.advance(1)
      const during = await say({ do: 'send', at: 50 })
      end.release()
      await ended

      expect([during, await say({ do: 'prompt', at: 10 })]).toEqual([undefined, undefined])
    })
  }
})

test('[Success] When: the session is cleared while it is busy ; Should: keep the busy state', async ($, on) => {
  await harness($, on)
  await $.session.measure({ context: { window: 1_000_000, percent: 80 }, rateLimits: [], promptCache: warmFor(3.5 * MIN), changed: ['context', 'promptCache'] })
  await $.session.state({ status: 'busy' })
  await endAs($, 'clear')
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect((await pane.find({ type: 'Text', text: /^cache / }))?.text).toMatch(/^cache +active *$/)
  await pane.unmount()
})

describe('a subagent the old conversation left running', () => {
  const C = 'agentccc3333'
  const rows: { name: string; ends: { reason: 'clear' | 'resume'; listed: string[] }[] }[] = [
    { name: '[Success] When: it edits after the clear ; Should: record only the subagent of the new conversation', ends: [{ reason: 'clear', listed: [A] }] },
    { name: '[Success] When: it edits after the resume ; Should: record only the subagent of the new conversation', ends: [{ reason: 'resume', listed: [A] }] },
    { name: '[Success] When: it edits after a second clear that no longer lists it ; Should: record only the subagent of the new conversation', ends: [{ reason: 'clear', listed: [A] }, { reason: 'clear', listed: [] }] },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const live = { listed: [] as string[] }
      await harness($, on, { 'agent.list': () => ({ value: live.listed.map(id => agent(id, `impl-${id.slice(5, 6)}`)) }) })
      const edit = (agentId: string) => $.tool.call({ tool: 'Edit', file_path: '/a.ts', old_string: 'a', new_string: 'b', tool_use_id: 'edit', agentId })

      for (const end of row.ends) {
        live.listed = end.listed
        await endAs($, end.reason)
      }

      live.listed = [A, C]
      await edit(A)

      expect((await $.agent.report(toMain(A))).text).toBe('done')

      await edit(C)
      const { text } = await $.agent.report(toMain(C))

      expect(text).toContain('resume impl-c')
      expect(text).not.toContain('impl-a')
    })
  }

  test('[Fail] When: the subagents cannot be listed as the session is cleared ; Should: log it, clear the rest and end the session', async ($, on) => {
    const written: string[] = []
    on('state.set', (_, e, next) => {
      written.push(e.key)

      return next(e)
    })
    const { logs } = await harness($, on, { 'agent.list': () => ({ deny: 'list down' }) })

    expect(await endAs($, 'clear')).toEqual({ sessionId: 'sess-1' })
    expect(about(logs, ['know-your-limits: the '])).toEqual(['know-your-limits: the subagents left behind could not be forgotten: HooksError: know-your-limits: $.agent.list: list down'])
    expect(written).toContain('implementers')
  })
})

describe('the shared file and a reading of a conversation that is gone', () => {
  const rows: { name: string; reason: 'clear' | 'resume'; by: 'measure' | 'state' | 'beat' | 'across' }[] = [
    { name: '[Success] When: a measure starts before the clear settles ; Should: write no entry until the new conversation is read', reason: 'clear', by: 'measure' },
    { name: '[Success] When: a measure starts before the resume settles ; Should: write no entry until the new conversation is read', reason: 'resume', by: 'measure' },
    { name: '[Success] When: the state changes before the clear settles ; Should: write no entry until the new conversation is read', reason: 'clear', by: 'state' },
    { name: '[Success] When: the state changes before the resume settles ; Should: write no entry until the new conversation is read', reason: 'resume', by: 'state' },
    { name: '[Success] When: the heartbeat fires before the clear settles ; Should: write no entry until the new conversation is read', reason: 'clear', by: 'beat' },
    { name: '[Success] When: the heartbeat fires before the resume settles ; Should: write no entry until the new conversation is read', reason: 'resume', by: 'beat' },
    { name: '[Success] When: the first reading ends after the clear ; Should: write no entry until the new conversation is read', reason: 'clear', by: 'across' },
    { name: '[Success] When: the first reading ends after the resume ; Should: write no entry until the new conversation is read', reason: 'resume', by: 'across' },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const files: Files = {}
      const { hold, release } = heldWrite(on)
      const end = heldEnd()
      const { measure, clock, who } = await sharing($, on, files, { over: end.over })
      const percents = () => Object.entries(stored(files)?.sessions ?? {}).map(([id, one]) => [id, one.context.percent])

      if (row.by !== 'across') {
        await measure(80)

        expect(percents()).toEqual([['sess-1', 80]])
      }

      hold.key = row.by === 'across' ? 'samples' : ''
      end.hold.isOn = row.by !== 'across'
      const across = row.by === 'across' ? measure(80) : undefined
      await clock.advance(1)
      const ended = endAs($, row.reason)
      await clock.advance(1)

      if (row.by === 'measure') {
        await measure(81)
      }

      if (row.by === 'state') {
        await $.session.state({ status: 'busy' })
      }

      await clock.advance(row.by === 'beat' ? MINUTE : 1)
      end.release()
      await ended
      who.id = 'sess-2'
      release()
      await across

      expect(percents()).toEqual([])

      await measure(40)

      expect(percents()).toEqual([['sess-2', 40]])
    })
  }
})

describe('a reset report the timer builds while the session changes', () => {
  const rows: { name: string; reason: 'clear' | 'resume'; heldAt: 'armedFor' | 'usage' | 'trail' }[] = [
    { name: '[Success] When: the session is cleared as the timer fires ; Should: send no report', reason: 'clear', heldAt: 'armedFor' },
    { name: '[Success] When: another session is resumed as the timer fires ; Should: send no report', reason: 'resume', heldAt: 'armedFor' },
    { name: '[Success] When: the session is cleared while the report reads the usage ; Should: send no report', reason: 'clear', heldAt: 'usage' },
    { name: '[Success] When: another session is resumed while the report reads the usage ; Should: send no report', reason: 'resume', heldAt: 'usage' },
    { name: '[Success] When: the session is cleared while the report reads the rest ; Should: send no report', reason: 'clear', heldAt: 'trail' },
    { name: '[Success] When: another session is resumed while the report reads the rest ; Should: send no report', reason: 'resume', heldAt: 'trail' },
  ]

  for (const row of rows) {
    test(row.name, { options: { wake_at: 75 } }, async ($, on) => {
      const door = deferred()
      const hold = { at: '' }
      const wait = async (at: string) => {
        if (hold.at === at) {
          hold.at = ''
          await door.promise
        }
      }
      on('state.set', async (_, e, next) => {
        await wait(e.key === 'armedFor' ? 'armedFor' : '-')

        return next(e)
      })
      on('state.get', async (_, e, next) => {
        await wait(e.key === 'trail' ? 'trail' : '-')

        return next(e)
      })
      const { say, clock, prompted, logs } = await talk($, on, {
        'process.hookEnv': () => ({ value: {} }),
        'session.usage': async () => {
          await wait('usage')

          return { value: { startedAt: NOW, context: { window: 1_000_000, percent: 50 }, rateLimits: [] } }
        },
      })

      await say({ do: 'measure', at: 50, limits: five(90, HOUR) })
      hold.at = row.heldAt
      await clock.advance(HOUR + 60_000)

      expect(hold.at).toBe('')

      const ended = endAs($, row.reason)
      await clock.advance(1)
      door.resolve('read')
      await ended
      await clock.advance(1)

      expect(prompted).toEqual([])
      expect(about(logs, ['know-your-limits: wake'])).toEqual(['know-your-limits: wake dropped: the conversation it reported on is gone'])
    })
  }

  test('[Success] When: another session is resumed while the report is being sent ; Should: say nothing about the return to ok', { options: { wake_at: 75 } }, async ($, on) => {
    const { say, clock, door, prompted } = await talk($, on)

    await say({ do: 'prompt', at: 50, limits: five(90, HOUR) })
    door.answer = 'hold'
    await clock.advance(HOUR + 60_000)

    expect(prompted).toHaveLength(2)

    await endAs($, 'resume')
    door.answer = 'enter'
    door.held[0]?.('enter')
    await clock.advance(1)

    expect(await say({ do: 'prompt', at: 10 })).toBeUndefined()
  })
})

describe('the level the old conversation held and a mod loaded again', () => {
  const warm = { ladder: 'context', level: { name: 'warm', at: 35, action: 'alert' }, value: 57 }
  const SHORT = 'know-your-limits: now context 57% (warm, hot at 65%)'

  test('[Success] When: the mod is loaded again before the first reading ; Should: repeat no level line', async ($, on) => {
    let isWritten = false
    on('state.set', (_, e, next) => {
      isWritten = isWritten || e.key === 'dropped'

      return next(e)
    })
    on('state.get', (_, e, next) => (e.key === 'dropped' && !isWritten ? { value: { value: { shape: 'dropped-1', value: warm }, version: 0 } } : next(e)))
    const { say } = await talk($, on)

    expect(await say({ do: 'prompt', at: 57 })).toBe(SHORT)
  })

  const rows: { name: string; reason: 'clear' | 'resume'; heldAt: string }[] = [
    { name: '[Success] When: the session is cleared ; Should: store the level in the new conversation until its first reading', reason: 'clear', heldAt: '' },
    { name: '[Success] When: another session is resumed ; Should: store the level in the new conversation until its first reading', reason: 'resume', heldAt: '' },
    { name: '[Success] When: an old reading brings the level as the session is cleared ; Should: store it in the new conversation until its first reading', reason: 'clear', heldAt: 'samples' },
    { name: '[Success] When: an old reading brings the level as another session is resumed ; Should: store it in the new conversation until its first reading', reason: 'resume', heldAt: 'samples' },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const kept: Record<string, unknown> = {}
      const door = deferred()
      let heldAt = ''
      on('state.set', async (_, e, next) => {
        if (e.key === heldAt) {
          heldAt = ''
          await door.promise
        }

        kept[e.key] = e.value

        return next(e)
      })
      const { say, clock } = await talk($, on, {
        'session.load': () => {
          delete kept.dropped

          return { skip: SWAPPED }
        },
      })

      await say({ do: 'prompt', at: 57 })

      expect(kept.dropped).toEqual({ shape: 'dropped-1', value: null })

      heldAt = row.heldAt
      const stale = row.heldAt === '' ? undefined : say({ do: 'measure', at: 57 })
      await clock.advance(1)
      const ended = endAs($, row.reason)
      await clock.advance(1)
      door.resolve('written')
      await stale
      await ended
      await $.session.load({})

      expect(kept.dropped).toEqual({ shape: 'dropped-1', value: warm })
      expect(await say({ do: 'prompt', at: 57 })).toBe(SHORT)
      expect(kept.dropped).toEqual({ shape: 'dropped-1', value: null })
    })
  }
})

test('[Success] When: the conversation is swapped before the levels are loaded ; Should: hand up the answer and write nothing', async ($, on) => {
  const written: string[] = []
  on('state.set', (_, e, next) => {
    written.push(e.key)

    return next(e)
  })
  const { logs } = await harness($, on)

  expect(await $.session.load({})).toEqual({ skip: SWAPPED })
  expect(['levels', 'dropped', 'grant', 'answered'].filter(key => written.includes(key))).toEqual([])
  expect(about(logs, ['know-your-limits: the '])).toEqual([])
})

describe('the answer the old conversation left and a mod loaded again', () => {
  const rows: { name: string; reason: 'clear' | 'resume'; options: PluginOptions; answer: string; grant: string }[] = [
    { name: '[Success] When: the session is cleared after a Block with a pace level that asks ; Should: store the Block in the new conversation', reason: 'clear', options: {}, answer: 'Block', grant: 'blocked' },
    { name: '[Success] When: another session is resumed after a Block with a pace level that asks ; Should: store the Block in the new conversation', reason: 'resume', options: {}, answer: 'Block', grant: 'blocked' },
    { name: '[Success] When: the session is cleared after a Continue ; Should: store the level with no grant in the new conversation', reason: 'clear', options: {}, answer: 'Continue', grant: 'pending' },
    { name: '[Success] When: another session is resumed after a Block with a pace level that only alerts ; Should: store no Block in the new conversation', reason: 'resume', options: { pace_hot_action: 'alert' }, answer: 'Block', grant: 'pending' },
  ]

  for (const row of rows) {
    test(row.name, { options: row.options }, async ($, on) => {
      const kept: Record<string, unknown> = {}
      on('state.set', (_, e, next) => {
        kept[e.key] = e.value

        return next(e)
      })
      const { measure, call } = await gate($, on, [row.answer], ['terminal'], {
        'session.load': () => {
          delete kept.levels
          delete kept.grant
          delete kept.answered

          return { skip: SWAPPED }
        },
      })

      await measure(10, HOT_PACE)
      await call('a')
      await endAs($, row.reason)

      expect(await $.session.load({})).toEqual({ skip: SWAPPED })
      expect(kept.levels).toMatchObject({ value: { context: null, pace: { level: { name: 'hot' } } } })
      expect([kept.grant, kept.answered]).toEqual([
        { shape: 'grant-2', value: row.grant },
        { shape: 'answered-1', value: { context: null, pace: {} } },
      ])
    })
  }
})

describe('a new conversation that cannot keep what it is handed', () => {
  const rows: { name: string; key: string; what: string }[] = [
    { name: '[Fail] When: the level Claude heard is refused ; Should: log it, keep the rest and finish the swap', key: 'dropped', what: 'level Claude last heard' },
    { name: '[Fail] When: the active level is refused ; Should: log it, keep the rest and finish the swap', key: 'levels', what: 'active level' },
    { name: '[Fail] When: the grant is refused ; Should: log it, keep the rest and finish the swap', key: 'grant', what: 'grant' },
    { name: '[Fail] When: the answer is refused ; Should: log it, keep the rest and finish the swap', key: 'answered', what: 'pace answer' },
    { name: '[Fail] When: the ignored subagents are refused ; Should: log it, keep the rest and finish the swap', key: 'ignored', what: 'old subagents' },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      let isDown = false
      const written: string[] = []
      on('state.set', (_, e, next) => {
        if (isDown && e.key === row.key) {
          return { deny: 'disk busy' }
        }

        written.push(e.key)

        return next(e)
      })
      const { logs, measure } = await harness($, on)

      await measure(57)
      await endAs($, 'clear')
      written.length = 0
      isDown = true

      expect(await $.session.load({})).toEqual({ skip: SWAPPED })
      expect(logs.filter(text => text.includes('disk busy'))).toEqual([`know-your-limits: the ${row.what} could not be kept: HooksError: know-your-limits: $.state.set: disk busy`])
      expect(['dropped', 'levels', 'grant', 'answered', 'ignored'].filter(key => !written.includes(key))).toEqual([row.key])
    })
  }
})

describe('a refused read of the stored levels as the session changes', () => {
  const full = { ladder: 'context', level: { name: 'full', at: 75, action: 'ask' }, value: 80 }
  const OLD: Record<string, unknown> = {
    levels: { shape: 'levels-2', value: { context: full, pace: null } },
    grant: { shape: 'grant-2', value: 'blocked' },
    answered: { shape: 'answered-1', value: { context: 'full', pace: { '5h': { level: 'over', resetAt: NOW } } } },
  }
  const rows: { name: string; reason: 'clear' | 'resume'; refused: string; heldAt: string }[] = [
    { name: '[Fail] When: the levels cannot be read at the clear ; Should: still forget what is stored', reason: 'clear', refused: 'levels', heldAt: '' },
    { name: '[Fail] When: the levels cannot be read at the resume ; Should: still forget what is stored', reason: 'resume', refused: 'levels', heldAt: '' },
    { name: '[Fail] When: the last reading cannot be read at the clear ; Should: still forget what is stored', reason: 'clear', refused: 'reading', heldAt: '' },
    { name: '[Fail] When: the answer cannot be read at the clear ; Should: still forget what is stored', reason: 'clear', refused: 'answered', heldAt: '' },
    { name: '[Fail] When: a call comes before the stored levels are forgotten ; Should: not bring them back', reason: 'clear', refused: 'reading', heldAt: 'answered' },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const door = deferred()
      const written: Record<string, unknown> = {}
      let isDown = true
      let isHeld = row.heldAt !== ''
      on('state.get', (_, e, next) => {
        if (isDown && e.key === row.refused) {
          return { deny: 'disk busy' }
        }

        return OLD[e.key] !== undefined && written[e.key] === undefined ? { value: { value: OLD[e.key], version: 0 } } : next(e)
      })
      on('state.set', async (_, e, next) => {
        if (isHeld && e.key === row.heldAt) {
          isHeld = false
          await door.promise
        }

        written[e.key] = e.value

        return next(e)
      })
      const { asked, ran, call, clock } = await gate($, on)

      const ended = endAs($, row.reason)
      await clock.advance(1)
      isDown = false
      await call('a')
      door.resolve('written')

      expect(await ended).toEqual({ sessionId: 'sess-1' })
      expect([written.levels, written.grant, written.answered]).toEqual([
        { shape: 'levels-2', value: { context: null, pace: null } },
        { shape: 'grant-2', value: 'pending' },
        { shape: 'answered-1', value: { context: null, pace: {} } },
      ])
      expect(asked).toEqual([])
      expect(ran).toEqual(['a'])
    })
  }
})

describe('a clear that can neither read the stored levels nor write one of them', () => {
  const rows: { name: string; key: string; what: string }[] = [
    { name: '[Fail] When: the answer is refused after the clear could not read ; Should: log it and forget the rest', key: 'answered', what: 'answer' },
    { name: '[Fail] When: the levels are refused after the clear could not read ; Should: log it and forget the rest', key: 'levels', what: 'active context level' },
    { name: '[Fail] When: the grant is refused after the clear could not read ; Should: log it and forget the rest', key: 'grant', what: 'grant' },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const written: string[] = []
      on('state.get', (_, e, next) => (e.key === 'levels' ? { deny: 'disk busy' } : next(e)))
      on('state.set', (_, e, next) => {
        if (e.key === row.key) {
          return { deny: 'disk full' }
        }

        written.push(e.key)

        return next(e)
      })
      const { logs } = await gate($, on)

      expect(await endAs($, 'clear')).toEqual({ sessionId: 'sess-1' })
      expect(logs.filter(text => text.includes('disk full'))).toEqual([`know-your-limits: the ${row.what} could not be forgotten: HooksError: know-your-limits: $.state.set: disk full`])
      expect(['answered', 'levels', 'grant', 'told'].filter(key => !written.includes(key))).toEqual([row.key])
    })
  }
})

test('[Fail] When: the history cannot be read as the session is cleared ; Should: log it and end the session', async ($, on) => {
  let isDown = false
  let ends = 0
  on('state.get', (_, e, next) => (isDown && e.key === 'history' ? { deny: 'disk busy' } : next(e)))
  const { logs, measure } = await gate($, on, [], ['terminal'], {
    'session.end': (_, e) => {
      ends += 1

      return { sessionId: e.sessionId }
    },
  })

  await measure(80)
  isDown = true

  expect(await endAs($, 'clear')).toEqual({ sessionId: 'sess-1' })
  expect(ends).toBe(1)
  expect(about(logs, ['know-your-limits: the shared file'])).toEqual(['know-your-limits: the shared file could not be updated: HooksError: know-your-limits: $.state.get: disk busy'])
})

test('[Success] When: a measure starts while the session ends for another reason ; Should: still count its context', async ($, on) => {
  const end = heldEnd()
  const { asked, measure, call, clock } = await gate($, on, [], ['terminal'], end.over)

  end.hold.isOn = true
  const ended = $.session.end({ reason: 'other', sessionId: 'sess-1', resume: { id: 'sess-1' } })
  await clock.advance(1)
  await measure(80)
  await call('a')
  end.release()
  await ended

  expect(asked).toHaveLength(1)
  expect(asked[0]).toContain('context full 80%')
})

test('[Fail] When: the guard fails under a block level after a clear that could not read the levels ; Should: keep the tools blocked', { options: { pace_over_action: 'block' } }, async ($, on) => {
  let refused = 'levels'
  on('state.get', (_, e, next) => (e.key === refused ? { deny: 'disk busy' } : next(e)))
  const { ran, measure, call } = await gate($, on)

  await endAs($, 'clear')
  refused = ''
  await measure(10, five(81))
  refused = 'reading'
  const got = await call('a')

  expect(got.deny).toContain('its guard failed while block was on')
  expect(ran).toEqual([])
})

const swapping = ($: Engine, on: On) => {
  const bank = new Map<string, { value: unknown; version: number }>()
  const refuse = { get: '', set: '' }
  const swap = { reason: 'clear' as 'clear' | 'resume', isEnding: true, isEmptied: true, onEnd: async () => {}, onEmpty: async () => {} }
  const versionOf = (key: string) => bank.get(key)?.version ?? 0

  on('state.get', (_, e) => (refuse.get === e.key || refuse.get === '*' ? { deny: 'disk busy' } : { value: bank.get(e.key) ?? { value: undefined, version: 0 } }))
  on('state.set', (_, e) => {
    if (refuse.set === e.key) {
      return { deny: 'disk busy' }
    }

    const isSet = e.ifVersion === undefined || e.ifVersion === versionOf(e.key)

    if (isSet) {
      bank.set(e.key, { value: e.value, version: versionOf(e.key) + 1 })
    }

    return { value: { isSet, version: versionOf(e.key) } }
  })
  const over: Overrides = {
    'session.end': async (_, e) => {
      await swap.onEnd()

      return { sessionId: e.sessionId }
    },
    'session.load': async () => {
      if (swap.isEnding) {
        await endAs($, swap.reason)
        refuse.get = ''

        if (swap.isEmptied) {
          bank.clear()
        }

        await swap.onEmpty()
      }

      return { skip: SWAPPED }
    },
  }
  const to = (reason: 'clear' | 'resume') => {
    swap.reason = reason

    return $.session.load({})
  }

  return { bank, refuse, swap, over, to, at: (key: string) => bank.get(key)?.value }
}

const LISTED: Hook<'ui.panes'> = () => ({ value: [{ id: 'know-your-limits', title: 'know-your-limits', isShown: true, isFocused: true, isPlaced: true }] })

const EIGHTY = five(80)
const EIGHTY_AT = resetIn(2.5 * HOUR)
const PACE_LINE = 'know-your-limits: 5h pace over +463%, out in 26m: start nothing new, finish the current step, then pause'
const LIT_LINE = 'know-your-limits: 5h burst, 45% per hour over the last 20 minutes'
const LIT_NOW = { isOn: true, belowSince: null, litAt: NOW, told: { at: NOW, value: 45 / HOUR } }

const swapWorld = async ($: Engine, on: On, over: Overrides = {}) => {
  const swapped = swapping($, on)
  const files: Files = {}

  seedHistory(files)
  const rest = await harness(
    $,
    on,
    { 'ui.panes': LISTED, ...swapped.over, ...over },
    { files, env: { CLAUDE_CONFIG_DIR: CFG }, stored: { help: true, samples: { five_hour: { resetsAt: EIGHTY_AT, samples: [{ at: NOW - 20 * MINUTE, used: 65 }] } } } },
  )

  await rest.measure(57, EIGHTY)

  return { ...swapped, ...rest }
}

describe('what a new conversation finds of the old one', () => {
  const rows: { name: string; reason: 'clear' | 'resume'; key: string; left: unknown }[] = [
    { name: '[Success] When: the session is cleared ; Should: keep the usage samples', reason: 'clear', key: 'samples', left: { five_hour: { resetsAt: EIGHTY_AT, samples: [{ at: NOW - 20 * MINUTE, used: 65 }, { at: NOW, used: 80 }] } } },
    { name: '[Success] When: another session is resumed ; Should: keep the usage samples', reason: 'resume', key: 'samples', left: { five_hour: { resetsAt: EIGHTY_AT, samples: [{ at: NOW - 20 * MINUTE, used: 65 }, { at: NOW, used: 80 }] } } },
    { name: '[Success] When: the session is cleared ; Should: keep the 5h burst and no context burst', reason: 'clear', key: 'latches', left: { five_hour: LIT_NOW } },
    { name: '[Success] When: another session is resumed ; Should: keep the 5h burst and no context burst', reason: 'resume', key: 'latches', left: { five_hour: LIT_NOW } },
    { name: '[Success] When: the session is cleared ; Should: keep the 5h margin and no context margin', reason: 'clear', key: 'held', left: { five_hour: 'over' } },
    { name: '[Success] When: another session is resumed ; Should: keep the 5h margin and no context margin', reason: 'resume', key: 'held', left: { five_hour: 'over' } },
    { name: '[Success] When: the session is cleared ; Should: keep the 5h figure and no context figure', reason: 'clear', key: 'reading', left: { rateLimits: EIGHTY } },
    { name: '[Success] When: another session is resumed ; Should: keep the 5h figure and no context figure', reason: 'resume', key: 'reading', left: { rateLimits: EIGHTY } },
    { name: '[Success] When: the session is cleared ; Should: keep the open sections', reason: 'clear', key: 'sections', left: { summary: false, help: true } },
    { name: '[Success] When: another session is resumed ; Should: keep the open sections', reason: 'resume', key: 'sections', left: { summary: false, help: true } },
    { name: '[Success] When: the session is cleared ; Should: keep the panel open', reason: 'clear', key: 'pane', left: true },
    { name: '[Success] When: another session is resumed ; Should: keep the panel open', reason: 'resume', key: 'pane', left: true },
    { name: '[Success] When: the session is cleared ; Should: keep no armed reset', reason: 'clear', key: 'armedFor', left: { shape: 'armed-2', value: null } },
    { name: '[Success] When: another session is resumed ; Should: keep the armed reset', reason: 'resume', key: 'armedFor', left: { shape: 'armed-2', value: { resetsAt: EIGHTY_AT, used: 80 } } },
    { name: '[Success] When: the session is cleared ; Should: keep the history of the windows', reason: 'clear', key: 'history', left: { shape: 'history-1', value: SEVENTEEN } },
    { name: '[Success] When: another session is resumed ; Should: keep the history of the windows', reason: 'resume', key: 'history', left: { shape: 'history-1', value: SEVENTEEN } },
    { name: '[Success] When: the session is cleared ; Should: leave what Claude was told', reason: 'clear', key: 'told', left: undefined },
    { name: '[Success] When: the session is cleared ; Should: leave the context trail', reason: 'clear', key: 'trail', left: undefined },
    { name: '[Success] When: the session is cleared ; Should: leave the count of tool calls', reason: 'clear', key: 'calls', left: undefined },
    { name: '[Success] When: the session is cleared ; Should: leave the prompt cache', reason: 'clear', key: 'main', left: undefined },
    { name: '[Success] When: the session is cleared ; Should: leave the idle subagents', reason: 'clear', key: 'implementers', left: undefined },
  ]

  for (const row of rows) {
    test(row.name, { options: { wake_at: 75 } }, async ($, on) => {
      const { to, at, bank } = await swapWorld($, on)

      await toolResult($, 't1')
      await submit($, 'hi')
      expect(bank.has('told')).toBe(true)
      expect(bank.has('trail')).toBe(true)

      expect(await to(row.reason)).toEqual({ skip: SWAPPED })
      expect(at(row.key)).toEqual(row.left)
    })
  }
})

describe('what a person and Claude see of the old conversation in the new one', () => {
  const rows: { name: string; reason: 'clear' | 'resume' }[] = [
    { name: '[Success] When: the session is cleared ; Should: show the 5h window, its burst and the open panel, and give the waiting usage lines', reason: 'clear' },
    { name: '[Success] When: another session is resumed ; Should: show the 5h window, its burst and the open panel, and give the waiting usage lines', reason: 'resume' },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const { to, contexts, measure, logs } = await swapWorld($, on)

      await to(row.reason)
      const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
      const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })

      expect(await textOfBand(band)).toMatch(/^○○○○ .*5h ▲463%!!! ⧗ 26m +󰈸/)
      expect([await labelOf(band, 'panel'), await labelOf(pane, 'help')]).toEqual(['[close]', '▾ help'])

      await measure(10, EIGHTY)
      await submit($, 'hi')
      await submit($, 'again')

      expect(contexts).toEqual([[`${PACE_LINE}\n${LIT_LINE}`], ['know-your-limits: now 5h pace +463% (over), out in 26m']])
      expect(logs.filter(text => text.includes('could not'))).toEqual([])
      await band.unmount()
      await pane.unmount()
    })
  }
})

test('[Success] When: the panel closes as the session is cleared ; Should: draw [details] in the new conversation', async ($, on) => {
  let isOpen = true
  const { to, swap } = await swapWorld($, on, { 'ui.panes': (_, e) => (isOpen ? LISTED(_, e, _ as never) : { value: [] }) })

  swap.onEmpty = async () => {
    isOpen = false
  }
  await to('clear')
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

  expect(await labelOf(band, 'panel')).toBe('[details]')
  await band.unmount()
})

test('[Fail] When: the open panes cannot be read as the session is cleared ; Should: keep the panel as it was', async ($, on) => {
  let isDown = false
  const { to, at, swap } = await swapWorld($, on, { 'ui.panes': ($, e, next) => (isDown ? { deny: 'no surface' } : LISTED($, e, next)) })

  swap.onEmpty = async () => {
    isDown = true
  }
  await to('clear')

  expect(at('pane')).toBe(true)
})

test('[Success] When: a reading lands before the old values reach the new conversation ; Should: keep what it wrote', { options: { wake_at: 75 } }, async ($, on) => {
  const both = [...five(10), ...seven(61)]
  const { to, at, swap, contexts, measure } = await swapWorld($, on)

  swap.onEmpty = () => measure(40, both).then(() => {})
  await to('resume')

  expect(at('reading')).toEqual({ context: 40, rateLimits: both })

  await submit($, 'hi')

  expect(contexts).toEqual([
    [`know-your-limits: context warm 40%: consider a fresh session at the next natural stop point\nknow-your-limits: 7d pace hot +56%, out in 2d 5h: show the pace and ask before starting long work\n${LIT_LINE}`],
  ])
})

test('[Success] When: the reset moves after another session is resumed ; Should: wait for the new reset', { options: { wake_at: 75 } }, async ($, on) => {
  const moved: SessionRateLimit[] = [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(2.5 * HOUR + 3 * MINUTE) }]
  const { to, contexts, clock } = await swapWorld($, on, { 'session.usage': usage(10, moved) })

  await to('resume')
  await clock.advance(2.5 * HOUR + MINUTE)
  const early = contexts.length
  await clock.advance(3 * MINUTE)

  expect([early, contexts.length]).toEqual([0, 1])
})

describe('a swap that loses a read or a write', () => {
  const kept = ['samples', 'latches', 'held', 'reading', 'history', 'sections', 'pane', 'asksOff', 'armedFor', 'pending', 'levels', 'dropped', 'grant', 'answered']

  test('[Fail] When: the time to end runs out before the last look ; Should: carry the first look', async ($, on) => {
    const { to, bank, refuse, swap } = await swapWorld($, on)

    swap.onEnd = async () => {
      refuse.get = '*'
    }
    await to('resume')

    expect(kept.filter(key => !bank.has(key))).toEqual([])
  })

  test('[Fail] When: the old margin and burst cannot be forgotten ; Should: carry no context part', async ($, on) => {
    const { to, at, refuse, swap } = await swapWorld($, on)

    await toolResult($, 't1')
    for (const key of ['held', 'latches', 'reading']) {
      refuse.set = key
      swap.onEmpty = async () => {
        refuse.set = ''
      }
      await to('clear')

      expect(JSON.stringify(at(key)), key).not.toContain('context')
      await toolResult($, `t-${key}`)
    }
  })

  test('[Fail] When: the armed reset cannot be forgotten at the clear ; Should: carry none', { options: { wake_at: 75 } }, async ($, on) => {
    const { to, at, refuse, swap } = await swapWorld($, on)

    refuse.set = 'armedFor'
    swap.onEmpty = async () => {
      refuse.set = ''
    }
    await to('clear')

    expect(at('armedFor')).toEqual({ shape: 'armed-2', value: null })
  })

  const rows: { name: string; key: string; what: string }[] = [
    { name: '[Fail] When: the samples are refused ; Should: log it and carry the rest', key: 'samples', what: 'burst samples' },
    { name: '[Fail] When: the bursts are refused ; Should: log it and carry the rest', key: 'latches', what: 'usage bursts' },
    { name: '[Fail] When: the margin is refused ; Should: log it and carry the rest', key: 'held', what: 'pace margin' },
    { name: '[Fail] When: the reading is refused ; Should: log it and carry the rest', key: 'reading', what: 'usage figures' },
    { name: '[Fail] When: the history is refused ; Should: log it and carry the rest', key: 'history', what: 'window history' },
    { name: '[Fail] When: the sections are refused ; Should: log it and carry the rest', key: 'sections', what: 'panel sections' },
    { name: '[Fail] When: the panel is refused ; Should: log it and carry the rest', key: 'pane', what: 'open panel' },
    { name: '[Fail] When: the asks button is refused ; Should: log it and carry the rest', key: 'asksOff', what: 'asks button' },
    { name: '[Fail] When: the armed reset is refused ; Should: log it and carry the rest', key: 'armedFor', what: 'reset timer' },
  ]

  for (const row of rows) {
    test(row.name, async ($, on) => {
      const { to, bank, refuse, swap, logs } = await swapWorld($, on)

      swap.onEmpty = async () => {
        refuse.set = row.key
      }

      expect(await to('resume')).toEqual({ skip: SWAPPED })
      expect(kept.filter(key => !bank.has(key))).toEqual([row.key])
      expect(logs.filter(text => text.includes('could not be kept'))).toEqual([`know-your-limits: the ${row.what} could not be kept: HooksError: know-your-limits: $.state.set: disk busy`])
    })
  }
})

test('[Success] When: a rewind loads the conversation with no end ; Should: write nothing', async ($, on) => {
  const { to, bank, swap } = await swapWorld($, on)

  await to('resume')
  const versions = () => [...bank].map(([key, held]) => [key, held.version])
  const before = versions()

  swap.isEnding = false
  await to('resume')

  expect(versions()).toEqual(before)
})

test('[Success] When: the lines still wait after the swap ; Should: give each once', async ($, on) => {
  const { to, swap, contexts, measure } = await swapWorld($, on)

  swap.isEmptied = false
  await to('clear')
  await measure(10, EIGHTY)
  await submit($, 'hi')

  expect(contexts).toEqual([[`${PACE_LINE}\n${LIT_LINE}`]])
})

test('[Success] When: a reading arms a later reset before the old one reaches the new conversation ; Should: keep the later one', { options: { wake_at: 75 } }, async ($, on) => {
  const { to, at, swap, measure } = await swapWorld($, on)

  swap.onEmpty = () => measure(40, five(90, 4 * HOUR)).then(() => {})
  await to('resume')

  expect(at('armedFor')).toEqual({ shape: 'armed-2', value: { resetsAt: resetIn(4 * HOUR), used: 90 } })
})

describe('the lines that wait for Claude across a swap', () => {
  const GIVEN = `${PACE_LINE}\nknow-your-limits: now context 57% (warm, hot at 65%)\n${LIT_LINE}`

  test('[Success] When: the new conversation reads the same levels ; Should: give the waiting usage lines', async ($, on) => {
    const { to, contexts, measure } = await swapWorld($, on)

    await to('clear')
    await measure(57, EIGHTY)
    await submit($, 'hi')

    expect(contexts).toEqual([[GIVEN]])
  })

  test('[Fail] When: the time to end runs out before the last look ; Should: give no context line', async ($, on) => {
    const { to, contexts, measure, refuse, swap } = await swapWorld($, on)

    swap.onEnd = async () => {
      refuse.get = '*'
    }
    await to('clear')
    await measure(57, EIGHTY)
    await submit($, 'hi')

    expect(contexts).toEqual([[GIVEN]])
  })

  test('[Success] When: a prompt has taken them as the session is cleared ; Should: give them to the next prompt', async ($, on) => {
    const door = deferred()
    const hold = { isOn: false }
    const { to, contexts, measure, clock } = await swapWorld($, on, {
      'process.hookEnv': () => ({ value: {} }),
      'session.usage': async () => {
        if (hold.isOn) {
          hold.isOn = false
          await door.promise
        }

        return { value: { startedAt: NOW, context: { window: 1_000_000, percent: 57 }, rateLimits: EIGHTY } }
      },
    })

    hold.isOn = true
    const first = submit($, 'hi')
    await clock.advance(1)
    await to('clear')
    door.resolve('read')
    await first
    await measure(57, EIGHTY)
    await submit($, 'again')

    expect(contexts).toEqual([undefined, [GIVEN]])
  })
})

test('[Success] When: a reading lands while the session is still ending ; Should: carry its 5h figure and no context figure', async ($, on) => {
  const { to, at, swap, measure } = await swapWorld($, on)

  swap.onEnd = () => measure(58, five(85)).then(() => {})
  await to('clear')

  expect(at('reading')).toEqual({ rateLimits: five(85) })
})

test('[Success] When: the session ends for another reason and a conversation loads ; Should: write nothing', async ($, on) => {
  const { to, bank, swap } = await swapWorld($, on)

  await $.session.end({ reason: 'other', sessionId: 'sess-1', resume: { id: 'sess-1' } })
  const versions = () => [...bank].map(([key, held]) => [key, held.version])
  const before = versions()

  swap.isEnding = false
  await to('resume')

  expect(versions()).toEqual(before)
})

test('[Success] When: the session ends for a clear and no load has run ; Should: already store the old agents as ignored', async ($, on) => {
  const stored: unknown[] = []

  on('state.set', (_, e, next) => {
    if (e.key === 'ignored') {
      stored.push(e.value)
    }

    return next(e)
  })
  await simulate($, on, { 'agent.list': () => ({ value: [agent(A, 'impl-a')] }) })
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })

  expect(stored).toEqual([[A]])
})
