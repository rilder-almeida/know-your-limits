# headroom

A gauge for your Claude Code session. headroom shows how full the context window is and how fast you spend your rate limits, in one quiet line above the prompt. When a number gets high, it warns you, asks you, or stops tool calls, as you choose.

```
●●○○  │  5h ▲12% ⧗ 1h44   7d ▲39%! ⧗ 2d19h       [+]
```

headroom also tells Claude, at each subagent report, whether it costs less to resume an idle subagent or to start a fresh one. headroom reads every number from Claude Code itself. It starts no extra process and makes no model call.

## Contents

- [Install](#install)
- [Read the band in ten seconds](#read-the-band-in-ten-seconds)
- [The detail panel](#the-detail-panel)
- [What headroom watches](#what-headroom-watches)
- [A session, step by step](#a-session-step-by-step)
- [Levels](#levels)
- [Actions](#actions)
- [Margins](#margins)
- [Bursts](#bursts)
- [The summary line](#the-summary-line)
- [Subagents](#subagents)
- [The burst symbol and its font](#the-burst-symbol-and-its-font)
- [The run-out forecast](#the-run-out-forecast)
- [The `/headroom` command](#the-headroom-command)
- [The status tool](#the-status-tool)
- [Reset timer](#reset-timer)
- [The shared state file](#the-shared-state-file)
- [Claude Code settings that change the numbers](#claude-code-settings-that-change-the-numbers)
- [Configuration](#configuration)
- [Upgrade to 1.0.0](#upgrade-to-100)
- [Development](#development)

## Install

```
/plugin install headroom --marketplace rilder-almeida/headroom
```

The band appears above the prompt at the next session start. You do not need to configure anything.

## Read the band in ten seconds

```
●●○○  │  5h ▲12% ⧗ 1h44   7d ▲39%! ⧗ 2d19h       [+]
↑        ↑  ↑      ↑                             ↑
1        2  3      4                             5
```

1. Context level: one dot per level (`ok`, `warm`, `hot`, `full`). The filled dots show the level that the context fill reached.
2. The rate-limit window: `5h` for 5 hours, `7d` for 7 days.
3. Pace: `▲` faster than an even spread until the reset, `▼` slower.
4. Run-out time: how long until this window runs out at the current speed. A window with no `⧗` lasts until its reset.
5. The button `[+]` that opens the [detail panel](#the-detail-panel). While the panel is open, it reads `[-]` and closes it.

While a burst is on (a sudden spike in spend or in context fill, see [Bursts](#bursts)), the row ends with the burst symbol `󰈸`:

```
●●○○  │  5h ▲12% ⧗ 1h44   7d ▲39%! ⧗ 2d19h   󰈸   [+]
```

While a subagent that edited files waits with a warm cache, the row shows `⟲` and the time that its cache stays warm, before the burst symbol:

```
●●○○  │  5h ▲12% ⧗ 1h44   7d ▲39%! ⧗ 2d19h   ⟲ <4m   [+]
```

`⟲ <4m` means that the cache of the newest idle subagent goes cold in less than 4 minutes. In gray, a resume of that subagent costs less than a fresh agent. In yellow, with a `!` (`⟲ <4m!`), the subagent grew past the context where it began to edit, so resume it before its cache goes cold or start a fresh agent. A `+2` after it counts the other idle subagents whose cache is still warm. See [Subagents](#subagents).

While the session waits for you, the row shows `↵` and the time that the prompt cache of the main conversation stays warm:

```
●●○○  │  5h ▲12% ⧗ 1h44   7d ▲39%!   ↵ <38m   [+]
```

A message that you send after that time writes the whole context to the cache again, which costs more. `↵` is always gray. It hides while a turn or a background agent runs.

The color tells you the level at a glance:

| Color | Level | What it means |
|---|---|---|
| gray | `ok` | Nothing to do. |
| yellow | `warm` | Start to plan a stop. |
| orange | `hot` | Finish what is in flight. |
| red | `full` or `over` | Stop. |

A mark after the pace repeats the level, so you can read it without the color: `!` for `warm`, `!!` for `hot`, `!!!` for `over`. For example, `5h ▲32%!` is a warm 5-hour window.

When a window reset and no reading came after the reset, the row shows `5h --`. The card of that window in the panel then shows an empty bar and `reset at 16:10` in its `level` row. `n/a` means that no figure exists yet.

Select `[+]` at the end of the row, or run `/headroom`, to open the [detail panel](#the-detail-panel).

## The detail panel

Select `[+]` at the end of the row, or run `/headroom`, to open the panel. In the fullscreen layout it opens beside the conversation, at most 45% of the terminal's width. Otherwise it opens above the prompt. Escape or `[-]` closes it. headroom never opens it on its own.

Beside the conversation, the cards stand one under the other. Above the prompt, when the panel is at least 65 columns wide, the cards sit in pairs, as in this example:

```
headroom
5h window                          7d window
▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰◆▰▰▰▰▰▰▰  75%      ▰▰▰▰▰▰▰▰▰◆▰▰▰▰▰▰▰▰▰▱▱▱▱▱  31%
level     hot · +88% pace          level     ok · -32% pace
at reset  →122%                    at reset  →78%
runs out  15:26                    runs out  ·
gone      3h26 of 5h               gone      day 3 of 7
resets    16:10                    resets    Sat 17:00

this session                       subagents
▰▰▰▰▰▰▰▰▰▰▰▰▱▱▱▱▱▱▱▱▱▱▱▱  52%      ⟲ fix-r3   warm <4m
level     warm · hot at 65%          150k · began 165k · resume
fresh     starts at 6% (60k)       ⟲ impl-p2  cold
cache     warm <38m (1h)             260k · began 165k · fresh
if cold   rewrites 150k

s: ▸ summary   h: ▸ help
```

Each window bar shows the share used in the level color, then in gray how far the current pace goes by the reset (red past 100%), then the part left. `◆` marks the share of the window's time that is gone.

| Row | Meaning |
|---|---|
| `level` | The level and the pace that set it. |
| `at reset` | The projected use at the reset. |
| `runs out` | When the window runs out at the current speed. `·`: it lasts until its reset. |
| `gone` | How much of the window's time is gone. |
| `resets` | When the window resets. |
| `fresh` | Where a new session would start: the context that is not conversation. |
| `cache` | How long the main session's prompt cache stays warm, `cold`, or `active` while a turn runs. |
| `if cold` | The tokens the next prompt writes to the cache once it is cold. |
| `auto-compact on` | Auto-compact is on in Claude Code. headroom works best with it off. The row shows only while it is on. |

The `subagents` card lists the three newest idle implementers, with their context, `began` and the cheaper choice. See [Subagents](#subagents).

Press `s` to show the [summary](#the-summary-line), `h` to show the help, and Escape to close the panel. headroom keeps both sections open or closed across sessions. When you open the panel with `[+]`, Claude Code does not give the panel the keyboard: click inside the panel to use `s`, `h` and Escape, or click `s: ▸ summary` and `h: ▸ help`.

## What headroom watches

headroom watches two numbers for the session. It also watches the subagents that edit files, see [Subagents](#subagents).

Context fill is the part of the context window that the conversation uses. When it is high, the model has less room for new work, and a fresh session is cheaper.

Pace compares the projected spend until the reset with what is left of the window. A pace of 0% means that you finish the window exactly at its reset. A pace of +50% means that at this speed, the window runs out before its reset. headroom reads the 5-hour window and the 7-day window. For the actions, the worse of the two counts.

Pace counts only after the first 10% of a window (`pace_warmup_percent`), because a young window has too few readings to tell a speed. With a history of past windows, the run-out time shows from the start of a window. A window at 100% is `over` from its start. Without a Claude subscription, there are no rate-limit windows, so only context fill applies.

## A session, step by step

This example uses the default configuration.

| Moment | What you see | What Claude gets |
|---|---|---|
| The session starts. | `●○○○` in gray. | Nothing. |
| The context fill reaches 45%. | The dots turn yellow (`●●○○`). | `headroom: context warm 45%: consider a fresh session at the next natural stop point` |
| The 7-day pace passes +20%. | The `7d` block turns yellow. | The same kind of line, with the run-out time. |
| A large file read adds 12% of context in one tool call. | The row ends with `󰈸`. | `headroom: now context 57% (warm, hot at 65%)` and `headroom: context burst, up 12% in the last 1 tool call` |
| The context fill reaches 75%. | The dots turn red (`●●●●`). At the next tool call, headroom asks you whether to block tools. | The question waits for your answer. |
| You run `/compact`. | The dots go back to gray. | `headroom: context back to ok, 20%`, and a line for any level that is still at `warm` or higher. |

## Levels

Each number has three levels above `ok`. Each level has a threshold and an action.

| Number | Level | Starts at | Default action |
|---|---|---|---|
| Context fill | `warm` | 45% | `alert` |
| Context fill | `hot` | 65% | `alert` |
| Context fill | `full` | 75% | `ask` |
| Pace | `warm` | +20% | `alert` |
| Pace | `hot` | +50% | `ask` |
| Pace | `over` | +100% | `ask` |

## Actions

| Action | What you see | What Claude gets | Until when |
|---|---|---|---|
| `none` | The band only. | Nothing. | Always. |
| `alert` | The band only. | One line about the level, then short readings. | The level changes. |
| `ask` | A question before the next tool call. | The level line and short readings, then the tool result, or a refusal after a `Block` answer. | The level changes. |
| `block` | The band only. | The level line and short readings, then a refusal for every tool call but `headroom_status`. | The level changes. |

If two levels are active, the most severe action counts. No level uses `block` by default.

### `alert`

The context fill reaches 50%. Claude gets this line at the next prompt or the next tool result:

```
headroom: context warm 50%: consider a fresh session at the next natural stop point
```

A pace line also gives the run-out time:

```
headroom: 7d pace warm +39%, out in 2d 19h: spending faster than the window allows, ease off
```

While the context or the pace stays above `ok`, each prompt that you send carries a short reading for Claude. A prompt that you type while a turn runs carries none, and the next tool result or prompt does.

```
headroom: now context 53% (warm, hot at 65%), 7d pace +34% (warm), out in 2d 8h
```

In a long turn, Claude also gets a reading each time the context grows 5 points. When a number falls back to `ok`, Claude gets one line, for example `headroom: context back to ok, 20%`. You do not see these lines. A level with the action `none` sends none of them.

If several tool results arrive at the same time, Claude gets the line once.

### `ask`

The context fill reaches 76%. Claude tries to run a tool. Before the tool runs, headroom asks you:

```
headroom: context full 76%: stop now and start a fresh session
Block tools until this level changes?
[Continue]  [Block]
```

- If you select `Continue`, the tool runs, and later tool calls run without a question.
- If you select `Block`, headroom blocks tools as the `block` action does.
- If you close the question with no answer, the tool runs, and the next tool call asks again.

Your answer holds until a level with `ask` or `block` changes, for example after `/compact`. Then the next tool call asks again. If Claude runs several tools at the same time, you get one question for all of them. In a session with nobody to ask, such as `claude -p`, `ask` acts as `alert`.

### `block`

You set `pace_over_action` to `block`, and the 5-hour pace goes above +100%. Claude tries to run a tool. headroom refuses it with no question, and Claude gets the level line as the result:

```
headroom: 5h pace over +104%, out in 20m: start nothing new, finish the current step, then pause
```

Claude can still answer in text and call [`headroom_status`](#the-status-tool), but it cannot read, edit or run commands. When the level goes down, tools run again.

### Limits of `ask` and `block`

- They act on tool calls in the main session. They do not stop a subagent that already runs.
- They never stop a question that Claude asks you, or the [status tool](#the-status-tool).
- If headroom itself fails while tools are blocked, it keeps them blocked. Claude then gets this line:

  ```
  headroom: its guard failed while block was on, so tools stay blocked. Try again, or run /plugin disable headroom.
  ```

  If every tool call shows that line, run `/plugin disable headroom` and report the problem.

## Margins

A pace that sits on a threshold moves a little at each reading: spend pushes it up, and time without spend pulls it down. Without a margin, a pace that moves between +19% and +21% changes level at each crossing, and Claude gets a line each time.

A margin stops this. A level starts at its threshold, but it ends only when the value falls the margin below that threshold. With the default 5-hour margin of 10 points, the 5-hour `warm` level starts at +20% and ends below +10%. While a level holds this way, the band can show `warm` next to a pace under +20%.

Each pace margin must be below `pace_warm_at`. If it is not, headroom does not load and names the field.

| Key | Default | Applies to |
|---|---|---|
| `pace_5h_margin` | 10 points | The 5-hour pace. It moves fast, so it gets a wide margin. |
| `pace_7d_margin` | 5 points | The 7-day pace. |
| `context_margin` | 0 points | The context fill. It only goes down after `/compact` or `/clear`, so it needs no margin by default. |

## Bursts

A burst is a sudden spike: spend or context fill that grows fast right now, while the averages still look calm. The pace reacts slowly to it, because the projection blends the whole window with past windows. While a usage burst is lit, the projection uses the burst's rate when it is higher.

headroom watches three bursts:

| Burst | It lights when | It goes out when |
|---|---|---|
| 5-hour usage | The spend of the last 20 minutes reaches 2 times the sustainable rate (the rate that empties the window exactly at its reset, 20% per hour). | The spend stays under 1.3 times the sustainable rate for 5 minutes. |
| 7-day usage | The spend of the last 3 hours reaches 3 times the sustainable rate. | The spend stays under 2 times the sustainable rate for 45 minutes. |
| Context | The context fill rises 10 points over the last 5 tool calls. | The rise stays under 5 points for 2 tool calls. |

A burst goes out after a short wait below its release bound, so a short dip inside a spike does not turn it off and on again. The wait is a quarter of the lookback.

When a burst lights, Claude gets one line:

```
headroom: 5h burst, 60% per hour over the last 20 minutes
headroom: context burst, up 12% in the last 1 tool call
```

If the same burst lights again inside its lookback (20 minutes, 3 hours, or 5 tool calls), Claude gets no new line. The exception is a burst that got worse than the last line said: 1.5 times the last spend rate, or 10 more points of context rise. Claude then gets a new line at once.

The usage bursts need samples over at least half of their lookback, so a burst cannot light at the first readings of a session. The 7-day lookback is in hours because one point of the 7-day window is about 1h40 of sustainable spend.

## The summary line

The panel's summary section and `/headroom` without a panel give one paragraph that says where your consumption stands. headroom builds it from the same numbers as the band, with no model call:

```
Context is warm at 52%. The session cache stays warm until 15:13. After that, the next prompt writes 150k to the cache again. The 5h window is hot at +88% pace and runs out 44m before its reset, at 15:26. The 7d window is ok at -32% pace and lasts to its reset on Saturday at 17:00, ending near 78%.
```

- The context part gives its level and fill. The rise shows only while the context burst is on.
- Each window gives its level, its pace, and when it runs out compared with its reset. A window that lasts says when it resets.
- The run-out time comes from the [run-out forecast](#the-run-out-forecast), the same as `⧗`. The burst sentence shows only while that window's burst is on, and gives the burst's measured rate.
- When both windows run out before their reset, the last part names the window that runs out first.
- Times are in the local time of your machine.

## Subagents

An implementer is a subagent that called `Edit`, `Write` or `NotebookEdit` at least once. headroom records only implementers. A reviewer or a search agent gets no line.

For each implementer, headroom records its context in tokens at its first file edit (`began`). This number is the agent's own, and headroom never changes it, also when you resume the agent. At each report of the agent, headroom also records its current context, the time of its last request, and the lifetime of its prompt cache. The prompt cache is the copy of the conversation that the API keeps for a short time, so that a resumed agent costs less. It stays warm for 5 minutes after the last request, or for 1 hour when the request asked for that lifetime. See [Claude Code settings that change the numbers](#claude-code-settings-that-change-the-numbers).

headroom compares the context of the agent with `began`. A fresh agent must read its brief and the code again before it edits, so `began` stands for the cost of a fresh agent on that task.

An implementer is idle when it reported and called no tool after that report. When the main session sends a message to an implementer with `SendMessage`, by its id or by its name, headroom counts that message as a tool call of the agent. The id or the name can end with the ` [<ref>]` that `ListAgents` shows. headroom counts the message only when the send runs with no error. So the agent is not idle from the moment you resume it.

### The note on each report

When a subagent report reaches the main conversation, headroom adds a blank line and one line for each idle implementer. The note skips an idle implementer that Claude Code lists as `running`, `waiting` or `pending`, but never skips the agent that sends the report. The newest one always gets a line. An older one gets a line only while its cache is warm. The lines come newest first, three at most.

Each line gives one of four verdicts:

| Cache | Context | Verdict |
|---|---|---|
| warm | at or under `began` | Resume it. This is cheaper than a fresh agent. |
| warm | over `began` | Resume it before its cache goes cold. After that, a fresh agent is cheaper. |
| cold | at or under `began` | Resume it. This costs no more than a fresh agent. |
| cold | over `began` | Start a fresh agent. This is cheaper than a resume. |

For example:

```
headroom: resume fix-r3 (a1b2c3d): cheaper than a fresh agent (150k context, under the 165k it began editing at; cache warm until 21:14).
```

The label is the name of the agent, or its description when it has no name. The code in parentheses is the first 7 characters of its id. The time is local. headroom adds no note to a report that another mod consumed, or to a report that goes to a subagent.

### The band

The compact row shows `⟲ <4m` for the newest idle implementer while its cache is warm. The time is an upper bound in whole minutes: with 3m12 or 3m00 left, the row shows `<4m`. With less than one minute left, it shows `<1m`. The segment goes when that cache goes cold, also when an older implementer is still warm. The segment is gray while the context of the agent is at or under `began`, and yellow when the context is over `began`. The time ends with `!` when the segment is yellow. `+2` after the time counts the other idle implementers whose cache is still warm.

The panel's `subagents` card shows the three newest idle implementers, warm or cold, with the cheaper choice for each. A label longer than 15 characters is cut.

To turn off the note, the segment, the `subagents` card and the implementers in the status tool, set `agents_note` to `false`. headroom still records the implementers.

## The burst symbol and its font

The default burst symbol `󰈸` is the fire icon of the Nerd Fonts (`nf-md-fire`, U+F0238). Your terminal must use a Nerd Font to show it. With another font, it shows as an empty box.

To install a Nerd Font, for example FiraCode Nerd Font:

- macOS: run `brew install --cask font-fira-code-nerd-font`.
- Linux: download `FiraCode.zip` from the [Nerd Fonts releases](https://github.com/ryanoasis/nerd-fonts/releases/latest), extract it into `~/.local/share/fonts`, then run `fc-cache -f`.
- Windows: download `FiraCode.zip` from the same page, extract it, and install the `.ttf` files.

Then set `FiraCode Nerd Font` as the font of your terminal. If you cannot change the font, set `burst_symbol` to a plain character, for example `!`.

## The run-out forecast

The `out` time answers one question: when does the window run out at the current speed? The pace, the level and the `out` time all come from one number, the projected use at the reset.

headroom projects the use with a rate that blends two parts:

1. The window so far: the share used, over the time since the window started.
2. The history: the median rate of the last 4 completed windows of the same kind, from the [shared state file](#the-shared-state-file). Without a history, headroom uses the window's own average.

The history counts as much as 30% of a window of spend. Early in a window, the history weighs most. As the window goes on, its own spend takes over. In numbers, the rate is `(used + b × history rate) / (elapsed + b)`, with `b` equal to 30% of the window length. The projected use is `used + rate × time left`.

While a usage burst is lit, headroom uses the burst's rate when it is higher than the blend. The `out` time is when the projection reaches 100%. headroom shows it only when it comes before the reset.

## The `/headroom` command

`/headroom` opens the [detail panel](#the-detail-panel). Where no panel can show, as in `claude -p "/headroom"`, it prints the reading as text:

```
context  52%  warm <65%
5h       61%  pace +12%  ok <20%          out 1h44
7d       44%  pace +39%  warm <50%        out 2d 19h

Context is warm at 52%. The 5h window is ok at +12% pace and runs out 32m before its reset, at 13:44. The 7d window is warm at +39% pace and runs out 1d 23h before its reset, on Saturday at 07:41, so 5h is the tighter limit now.
```

While auto-compact is on in Claude Code, the text also suggests turning it off.

## The status tool

Claude can read the current state with a tool, `headroom_status`. The tool takes no input and changes nothing. Its description tells Claude to call it at three moments:

- before Claude dispatches subagents
- at each stop point while the context level is above `ok`
- before Claude chooses between a resumed subagent and a fresh one

The answer gives one line for each subject:

```
context: 67% used, level hot, next level full at 75%
5h window: 75% used, 109% projected at the reset, pace +37%, level warm, runs out in 1h08 (15:44), resets in 1h34 (16:10)
7d window: 31% used, 81% projected at the reset, pace -27%, level ok, lasts to its reset, resets in 4d 8h (Saturday at 22:36)
session cache: active, 1h lifetime, 187k to write again once cold
fresh session: starts at 6% (63k)
idle implementers: none
```

The reading is always the reading of the main session. A subagent that calls the tool gets the same reading. The answer lists every idle implementer, with the same line as [the note on each report](#the-note-on-each-report). Like the note, it skips an implementer that Claude Code lists as `running`, `waiting` or `pending`. With `agents_note` set to `false`, the answer leaves out the implementers. While auto-compact is on in Claude Code, the answer also suggests turning it off.

`ask` and `block` never stop this tool, and Claude Code asks for no permission before it runs. To remove the tool, add `mcp__headroom__headroom_status` to the `deny` list of your Claude Code permissions.

## Reset timer

When the 5-hour window passes `wake_at` (75% by default), headroom sets a timer for the reset of that window. One minute after the reset (`wake_delay_seconds`), it sends a prompt with a fresh reading into the session, so that paused work can continue. Set `wake_at` to 0 to turn the timer off.

## The shared state file

Every open headroom session keeps one file current: `$CLAUDE_CONFIG_DIR/headroom/headroom.json`, or else `~/.claude/headroom/headroom.json`. The home folder comes from `HOME`, or else `USERPROFILE`. The file holds the rate-limit windows, one entry per open session, and the last completed windows. A session writes in these cases:

- a window moves one whole point
- a level or a burst changes
- the session state changes
- the prompt cache changes its state or lifetime, or changes its expiry time while no turn runs
- one minute passes
- the session ends, and its entry goes

It never writes on every tool call.

- Times are ISO 8601 in UTC with `Z`. Percents run from 0 to 100 with at most one decimal. Tokens are whole numbers. Rates are percentage points per hour.
- A field with no value is `null`, never absent, so a reader needs no default.
- `version` changes only on a breaking change. A new field keeps the version, and a reader ignores the fields it does not know.
- Only the windows headroom knows appear: `five_hour` and `seven_day`.
- During the first 10% of a window, each window holds `null` in `pace` and `level`. Without a history, it also holds `null` in `atReset`, `rate` and `outAt` then. A window at 100% is the exception: from the start of the window, it holds `pace` at the `pace_over_at` threshold, `level` `over` and `outAt` at the time of the reading.
- `atReset`, `rate`, `pace`, `level` and `outAt` hold at the time in `updatedAt`. A session writes them again only in the cases above, so they age between writes.
- `context.fresh` holds where a new session would start. headroom reads it at each write, and a change of it alone starts no write. Before the first response of a session, every `cache` field is `null`.
- While a turn or a background agent runs, `cache.state` is `active` and `cache.expiresAt` is `null`, so a request alone starts no write.

### Top level

| Field | Type | Meaning |
|---|---|---|
| `version` | integer | the schema version, 1 |
| `writer` | string | the headroom version that wrote last |
| `account` | object | the rate-limit windows, shared by every session of the account |
| `sessions` | object | one entry per open session, keyed by the full session id |
| `history` | object | the last completed windows of each kind |

### `account.windows.<kind>`

| Field | Type | Meaning |
|---|---|---|
| `updatedAt` | time | when a session last wrote this window |
| `used` | percent | the share used, as Claude Code reported it |
| `resetsAt` | time | when the window resets. A reader that sees it in the past treats the window as reset with no reading since |
| `atReset` | percent | the projected use at the reset, `P`; may pass 100 |
| `rate` | rate | the rate the projection uses |
| `pace` | integer | the pace in percent, from `P` |
| `level` | string | `ok`, `warm`, `hot` or `over` |
| `outAt` | time or null | when the projection reaches 100, if before the reset |
| `burst` | object or null | while lit and its rate is known: `{ "rate": <rate>, "since": <time> }` |

### `sessions.<id>`

| Field | Type | Meaning |
|---|---|---|
| `pid` | integer | the Claude Code process, from `CLAUDE_PID` |
| `procStart` | string | the process start time as Claude Code's own registry `~/.claude/sessions/<pid>.json` records it. On Linux, it is field 22 of `/proc/<pid>/stat` |
| `cwd` | string | the session's working folder |
| `startedAt` | time | when the session started |
| `aliveAt` | time | the last heartbeat, every minute while the session is open |
| `updatedAt` | time | the last change of any field below |
| `state` | string | `SessionState.status` as the API gives it: `busy` (a turn or a background agent runs), `waiting` (a permission prompt or dialog is open), `idle` (waiting for the next message) |
| `context.percent` | percent | the context fill |
| `context.tokens` | tokens | the input tokens of the last response |
| `context.window` | tokens | the model's context window |
| `context.level` | string | `ok`, `warm`, `hot` or `full` |
| `context.fresh` | object or null | where a new session would start: `{ "percent", "tokens" }`; `null` when Claude Code gives no context breakdown, or when headroom cannot read it |
| `context.burst` | boolean | whether the context burst is lit |
| `cache.state` | string or null | `active` while the session is `busy`, else `warm` or `cold` |
| `cache.expiresAt` | time or null | when the cache goes cold; `null` while `active` |
| `cache.lifetime` | string or null | `5m` or `1h` |
| `cache.rewrites` | tokens or null | what the next prompt writes to the cache once it is cold, as Claude Code reports it |

### `history.<kind>`

A list of at most 4 entries, oldest first: `{ "resetsAt": <time>, "final": <percent> }`. `final` is the last reading of that window from any session. The rate is `final` over the window length; a reader computes it.

headroom never leaves `headroom.json` half written. If its internal file breaks, headroom sets it aside and writes a fresh one. The history then rebuilds over the next resets.

### Read the file from another tool

Read only `headroom.json`. The other files in its folder belong to headroom and can
change in any version. headroom replaces `headroom.json` in one step, so a reader
never finds it half written.

Each open session writes its `aliveAt` every minute. headroom removes the entry of a
session that ended or crashed within a few minutes. To check an entry yourself, treat
the session as gone if its `aliveAt` is more than 2 minutes 30 seconds old. Right
after the machine wakes from sleep, a live session can look gone for up to one
minute, until its next write.

On Linux, you can also check the process itself:
`[ "$(awk '{print $22}' /proc/$pid/stat)" = "$procStart" ]`

## Claude Code settings that change the numbers

headroom reads every number from Claude Code, so some Claude Code settings change what it shows.

| Setting | What changes in headroom |
|---|---|
| The model, `CLAUDE_CODE_MAX_CONTEXT_TOKENS` | The context window that the context fill is a share of. At 45%, a 200K window holds 90K tokens, and a 1M window holds 450K. |
| `autoCompactEnabled`, `autoCompactWindow`, `CLAUDE_CODE_AUTO_COMPACT_WINDOW` | When Claude Code compacts the conversation. The context fill is a share of the whole window, so a compaction can come before the `warm`, `hot` or `full` level. To see the levels first, lower the context thresholds or turn auto-compact off. While auto-compact is on, `/headroom` and `headroom_status` suggest turning it off. The switch is in `/config`, and it also turns off idle compaction. |
| `promptCacheTtl`, `CLAUDE_CODE_PROMPT_CACHE_TTL`, `ENABLE_PROMPT_CACHING_1H`, `FORCE_PROMPT_CACHING_5M` | How long the cache of the main session stays warm. `↵`, the `cache` row and the shared file show the lifetime that Claude Code reports. |
| `DISABLE_PROMPT_CACHING` and its forms per model | No prompt cache. `↵` does not show, the `cache` row reads `n/a`, and the summary says nothing about the cache. |
| `subagentPromptCacheTtl`, `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` | How long the cache of a subagent stays warm: 5 minutes, or 1 hour with `1h`. The variable wins over the setting. `⟲`, the note and the `subagents` card follow the lifetime of each request. |
| An API key or a cloud provider in place of a Claude subscription | No rate-limit windows, so only the context level shows. |
| Usage past the included limit of the plan | Claude Code gives each cache 5 minutes, also where a setting asks for 1 hour. |
| `CLAUDE_CONFIG_DIR` | The folder of the shared state file. |
| `cleanupPeriodDays` | headroom removes from the shared file a session whose last heartbeat is older than this number of days. |

The `fresh` row divides by the window that `/context` measures against. With auto-compact on, that is the compaction window, which is 400K by default on a 1M window. Until the first response of a session, Claude Code reports that default as 1M, so `fresh` starts lower. `CLAUDE_CODE_AUTO_COMPACT_WINDOW` sets that window also with auto-compact off. In these cases, `fresh` and the context bar stand on two different bases.

## Configuration

Open `/config` and find the headroom rows. Each level has two fields:

- `<number>_<level>_at`: the threshold, for example `context_full_at`. A context threshold is 1 to 100. A pace threshold is at least 1.
- `<number>_<level>_action`: one of `none`, `alert`, `ask` or `block`, for example `pace_hot_action`.

The thresholds of one number must go up from level to level. If they do not, headroom does not load and names the fields.

The other fields tune the bursts, the margins, the reset timer and the subagent note:

| Key | Default | What it sets |
|---|---|---|
| `burst_5h_factor` | 2 | How many times the sustainable rate lights the 5-hour usage burst. At least 1. |
| `burst_7d_factor` | 3 | How many times the sustainable rate lights the 7-day usage burst. At least 1. |
| `burst_5h_release_factor` | 1.3 | Below how many times the sustainable rate the 5-hour usage burst starts to go out. Above 0, and not above `burst_5h_factor`. |
| `burst_7d_release_factor` | 2 | Below how many times the sustainable rate the 7-day usage burst starts to go out. Above 0, and not above `burst_7d_factor`. |
| `burst_5h_minutes` | 20 | The lookback of the 5-hour burst. |
| `burst_7d_hours` | 3 | The lookback of the 7-day burst. |
| `burst_context_calls` | 5 | The tool calls the context burst looks back over. A whole number. |
| `burst_context_points` | 10 | The rise that lights the context burst. |
| `burst_context_release_points` | 5 | Below which rise the context burst starts to go out. Not above `burst_context_points`. |
| `burst_symbol` | `󰈸` | The burst symbol. See [its font](#the-burst-symbol-and-its-font). |
| `pace_5h_margin`, `pace_7d_margin`, `context_margin` | 10, 5, 0 | The [margins](#margins), in points. Each pace margin is below `pace_warm_at`. |
| `pace_warmup_percent` | 10 | The start of a window, in percent, with no pace. Below 100. |
| `reset_jitter_minutes` | 5 | How far apart two reset times can be and still name the same window. |
| `wake_delay_seconds` | 60 | How long after the 5-hour reset the reset timer wakes the session. |
| `wake_at` | 75 | 0 to 100. 0 turns the timer off. See [Reset timer](#reset-timer). |
| `agents_note` | `true` | Whether headroom adds the resume note to subagent reports and shows idle implementers on the band, in the panel and in `headroom_status`. See [Subagents](#subagents). |

If a value is out of range, headroom does not load and names the field.

## Upgrade to 1.0.0

Version 1.0.0 renames the levels. headroom does not read the old `/config` keys, so set your values again under the new keys:

| Old key part | New key part |
|---|---|
| `context_opportunity` | `context_warm` |
| `context_critical` | `context_hot` |
| `context_limit` | `context_full` |
| `pace_tight` | `pace_warm` |
| `pace_short` | `pace_hot` |
| `pace_overrun` | `pace_over` |

For example, `context_limit_action` is now `context_full_action`.

## Development

```
task lint   # validate the mod, types included
task test   # run the tests
task ci     # both
```

GitHub runs `task ci` with the latest Claude Code on each pull request and on each push to `main`. A pull request can merge only when this run passes and its branch is up to date with `main`.
