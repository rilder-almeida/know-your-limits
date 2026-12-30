# How it works

know-your-limits watches two numbers for the session: the context fill and the pace. It also watches the subagents that edit files, see [Subagents](#subagents).

Context fill is the part of the context window that the conversation uses. When it is high, the model has less room for new work, and a fresh session is cheaper.

## The row

```
●●○○  │  5h ▲12% ⧗ 1h44   7d ▲39%! ⧗ 2d19h       󰂚 [details]
↑        ↑  ↑      ↑                             ↑ ↑
1        2  3      4                             5 6
```

1. Context level: one dot per level (`ok`, `warm`, `hot`, `full`). The filled dots show the level that the context fill reached.
2. The rate-limit window: `5h` for 5 hours, `7d` for 7 days.
3. Pace: `▲` faster than an even spread until the reset, `▼` slower.
4. Run-out time: how long until this window runs out at the current speed. A window with a pace and no `⧗` lasts until its reset.
5. The asks button. `󰂚` in gray: know-your-limits may ask or block. `󰂛` in yellow: it asks and blocks nothing. A click changes it, see [Turn asks off](#turn-asks-off).
6. The button `[details]` that opens the [detail panel](#the-panel). While the panel is open, it reads `[close]` and closes it. The button takes the color of the worst level among the context and the windows.

While a burst is on (a sudden spike in spend or in context fill, see [Bursts](#bursts)), the row ends with the burst symbol `󰈸`:

```
●●○○  │  5h ▲12% ⧗ 1h44   7d ▲39%! ⧗ 2d19h   󰈸   󰂚 [details]
```

While a subagent that edited files waits with a warm cache, the row shows `⟲` and the time that its cache stays warm, before the burst symbol:

```
●●○○  │  5h ▲12% ⧗ 1h44   7d ▲39%! ⧗ 2d19h   ⟲ <4m   󰂚 [details]
```

`⟲ <4m` means that the cache of the newest idle subagent goes cold in less than 4 minutes. In gray, a resume of that subagent costs less than a fresh agent. In yellow, with a `!` (`⟲ <4m!`), the subagent grew past the context where it began to edit, so resume it before its cache goes cold or start a fresh agent. A `+2` after it counts the other idle subagents whose cache is still warm. See [Subagents](#subagents).

While the session waits for you, the row shows `↵` and the time that the prompt cache of the main conversation stays warm:

```
●●○○  │  5h ▲12% ⧗ 1h44   7d ▲39%! ⧗ 2d19h   ↵ <38m   󰂚 [details]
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

## The panel

Select `[details]` at the end of the row, or run `/know-your-limits`, to open the panel. In the fullscreen layout it opens beside the conversation, 40 columns wide, or as wide as you last dragged it. Otherwise it opens above the prompt. Escape or `[close]` closes it. know-your-limits never opens it on its own.

Beside the conversation, the cards stand one under the other. Above the prompt, when the panel is at least 65 columns wide, the cards sit in pairs, as in this example:

```
know-your-limits
5h window                          7d window
▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰◆▰▰▰▰▰▰▰  78%      ▰▰▰▰▰▰▰▰▰◆▰▰▰▰▰▰▰▰▰▱▱▱▱▱  31%
level     hot · +62% pace          level     ok · -32% pace
at reset  →114%                    at reset  →78%
runs out  15:34                    runs out  ·
gone      3h26 of 5h               gone      day 3 of 7
resets    16:10                    resets    Sat 17:00

this session                       subagents
▰▰▰▰▰▰▰▰▰▰▰▰▱▱▱▱▱▱▱▱▱▱▱▱  52%      ⟲ fix-r3   warm <4m
level     warm · hot at 65%          150k · began 120k · resume
fresh     starts at 6% (60k)       ⟲ impl-p2  cold
cache     warm <38m (1h)             260k · began 165k · fresh
if cold   rewrites 520k

s: ▸ summary   h: ▸ help   a: asks on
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
| `auto-compact on` | Auto-compact is on in Claude Code. know-your-limits works best with it off. The row shows only while it is on. |

The `subagents` card lists the three newest idle implementers, with their context, `began` and the cheaper choice. See [Subagents](#subagents).

Press `s` to show the [summary](#the-summary-line), `h` to show the help, `a` to [turn asks off](#turn-asks-off) or on, and Escape to close the panel. know-your-limits keeps both sections open or closed across sessions. When you open the panel with `[details]`, Claude Code does not give the panel the keyboard: click inside the panel to use `s`, `h`, `a` and Escape, or click `s: ▸ summary`, `h: ▸ help` and `a: asks on`.

### The summary line

The panel's summary section and `/know-your-limits` without a panel give one paragraph that says where your consumption stands. know-your-limits builds it from the same numbers as the row, with no model call:

```
Context is warm at 52%. The session cache stays warm until 15:13. After that, the next prompt writes 520k to the cache again. The 5h window is hot at +62% pace and runs out 35m before its reset, at 15:34. The 7d window is ok at -32% pace and lasts to its reset on Saturday at 17:00, ending near 78%.
```

- The context part gives its level and fill. The rise shows only while the context burst is on.
- Each window gives its level, its pace, and when it runs out compared with its reset. A window that lasts says when it resets.
- The run-out time comes from the [run-out forecast](#the-run-out-forecast), the same as `⧗`. The burst sentence shows only while that window's burst is on, and gives the burst's measured rate.
- When both windows run out before their reset, the last part names the window that runs out first.
- Times are in the local time of your machine.

## What Claude gets

Each number has three levels above `ok`. Each level has a threshold and an action. [Configuration](configuration.md) gives their defaults.

| Action | What you see | What Claude gets | Until when |
|---|---|---|---|
| `none` | The row only. | Nothing. | Always. |
| `alert` | The row only. | One line about the level, then short readings. | The level changes. |
| `ask` | A question before the next tool call. | The level line and short readings, then the tool result, or a refusal after a `Block` answer or a typed answer. | The level changes. After `Continue` at a pace level, see [`ask`](#ask). |
| `block` | One question when it starts to refuse. | The level line and short readings, then a refusal for every tool call but `know_your_limits_status`. | The level changes. |

While [asks are off](#turn-asks-off), `ask` and `block` act as `alert`. If two levels are active, the most severe action counts. No level uses `block` by default.

### `alert`

The context fill reaches 50%. Claude gets this line at the next prompt or the next tool result:

```
know-your-limits: context warm 50%: consider a fresh session at the next natural stop point
```

A pace line also gives the run-out time:

```
know-your-limits: 7d pace warm +39%, out in 2d 19h: spending faster than the window allows, ease off
```

While the context or the pace stays above `ok`, each prompt that you send carries a short reading for Claude. A prompt that you type while a turn runs carries none, and the next tool result or prompt does.

```
know-your-limits: now context 53% (warm, hot at 65%), 7d pace +34% (warm), out in 2d 8h
```

In a long turn, Claude also gets a reading each time the context grows 5 points. When a number falls back to `ok`, Claude gets one line, for example `know-your-limits: context back to ok, 20%`, and the line of any level that is still at `warm` or higher. You do not see these lines. A level with the action `none` sends none of them.

If several tool results arrive at the same time, Claude gets the line once.

### `ask`

The context fill reaches 76%. Claude tries to run a tool. Before the tool runs, know-your-limits asks you:

```
know-your-limits: context full 76%: stop now and start a fresh session
Block tools until this level changes?
[Continue]  [Block]  [Continue, and turn asks off]
```

- If you select `Continue`, the tool runs, and later tool calls run without a question.
- If you select `Block`, know-your-limits refuses this call and the next ones with no other question.
- If you select `Continue, and turn asks off`, the tool runs, and know-your-limits [asks and blocks nothing](#turn-asks-off) until you turn asks on.
- If you type another answer, the tool does not run, and Claude gets your text. The next tool call asks again.
- If you close the question with no answer, the tool runs, and the next tool call asks again.

For the context, your `Continue` holds until a context level with `ask` or `block` changes, for example after `/compact`. After that, the next tool call asks again if a level with `ask` is active. For the pace, after you select `Continue`, the same level or a lower level of that window asks nothing. A higher level, the other window, or a reset of the window asks again. The answer belongs to the conversation, so the question can come again after `/clear` or `/resume`.

A `Block` answer holds until a level with `ask` or `block` changes, or until you turn asks off. After that, the next tool call asks again if a level with `ask` is active, unless an earlier `Continue` already covers it. A `Block` on the pace also holds after `/clear` and `/resume`, because the pace belongs to your account.

If Claude runs several tools at the same time, you get one question for all of them. In a session with nobody to ask, such as `claude -p`, `ask` acts as `alert`.

### `block`

You set `pace_over_action` to `block`, and the 5-hour pace goes above +100%. Claude tries to run a tool. know-your-limits asks you once:

```
know-your-limits: 5h pace over +104%, out in 20m: start nothing new, finish the current step, then pause
Tools are blocked until this level changes.
[Keep blocked]  [Turn asks off]
```

- If you select `Keep blocked`, or close the question, know-your-limits refuses this call and the next ones. It asks again when this level ended and came back, when another level starts to block, or after you turned asks off and on.
- If you select `Turn asks off`, the tool runs, and know-your-limits [asks and blocks nothing](#turn-asks-off) until you turn asks on.
- If you type another answer, the tool does not run, and Claude gets your text. The next tool call asks again.

At each refusal, Claude gets the level line as the result:

```
know-your-limits: 5h pace over +104%, out in 20m: start nothing new, finish the current step, then pause
```

Claude can still answer in text and call [`know_your_limits_status`](#the-status-tool), but it cannot read, edit or run commands. When the level goes down, tools run again. In a session with nobody to ask, such as `claude -p`, `block` refuses with no question.

### Turn asks off

Click `󰂚` on the row, press `a` in the panel, or select the answer in a question. From then on, know-your-limits asks and blocks nothing, also at a level with `block`. The bell turns to `󰂛`, in yellow.

- It holds in all your sessions, the open ones and `claude -p` too, and after a restart. Only you turn asks on again, with the same button.
- The row, the colors, the lines to Claude and the status tool do not change. So Claude can still decide to stop.
- It ends a `Block` answer. In another open session, that happens at its next tool call while asks are off. If the level still asks when you turn asks on, the next tool call asks again. Your `Continue` answers stay.
- In another open session, the bell changes at its next reading. The rule holds at once.
- If know-your-limits cannot read your choice, it asks and blocks as usual.

### Limits of `ask` and `block`

- They act on tool calls in the main session. They do not stop a subagent that already runs.
- They never stop a question that Claude asks you, or the [status tool](#the-status-tool).
- If know-your-limits itself fails while tools are blocked, it keeps them blocked. Claude then gets this line:

  ```
  know-your-limits: its guard failed while block was on, so tools stay blocked. Try again, or run /plugin disable know-your-limits.
  ```

  If every tool call shows that line, run `/plugin disable know-your-limits` and report the problem.

### The status tool

Claude can read the current state with a tool, `know_your_limits_status`. The tool takes no input and changes nothing. Its description tells Claude to call it at three moments:

- before Claude dispatches subagents
- at each stop point while the context level is above `ok`
- before Claude chooses between a resumed subagent and a fresh one

The answer gives one line for each subject:

```
context: 67% used, level hot, next level full at 75%
5h window: 75% used, 109% projected at the reset, pace +37%, level warm, runs out in 1h08 (15:44), resets in 1h34 (16:10)
7d window: 31% used, 81% projected at the reset, pace -27%, level ok, lasts to its reset, resets in 4d 8h (Saturday at 22:36)
session cache: active, 1h lifetime, 670k to write again once cold
fresh session: starts at 6% (63k)
idle implementers: none
```

The reading is always the reading of the main session. A subagent that calls the tool gets the same reading. The answer lists every idle implementer, with the same line as [the note on each report](#the-note-on-each-report). Like the note, it skips an implementer that Claude Code lists as `running`, `waiting` or `pending`. With `agents_note` set to `false`, the answer leaves out the implementers. While auto-compact is on in Claude Code, the answer also suggests turning it off.

`ask` and `block` never stop this tool, and Claude Code asks for no permission before it runs. To remove the tool, add `mcp__know-your-limits__know_your_limits_status` to the `deny` list of your Claude Code permissions.

## Pace

Pace compares the projected spend until the reset with what is left of the window. A pace of 0% means that you finish the window exactly at its reset. A pace of +50% means that at this speed, the window runs out before its reset. know-your-limits reads the 5-hour window and the 7-day window. For the actions, the worse of the two counts.

Pace counts only after the first 10% of a window (`pace_warmup_percent`), because a young window has too few readings to tell a speed. With a history of past windows, the run-out time shows from the start of a window. A window at 100% is `over` from its start. Without a Claude subscription, there are no rate-limit windows, so only context fill applies.

## The run-out forecast

The `out` time answers one question: when does the window run out at the current speed? The pace, the level and the `out` time all come from one number, the projected use at the reset.

know-your-limits projects the use with a rate that blends two parts:

1. The window so far: the share used, over the time since the window started.
2. The history: the median rate of the last 4 completed windows of the same kind, from the [shared state file](shared-state-file.md). Without a history, know-your-limits uses the window's own average.

The history counts as much as 30% of a window of spend. Early in a window, the history weighs most. As the window goes on, its own spend takes over. In numbers, the rate is `(used + b × history rate) / (elapsed + b)`, with `b` equal to 30% of the window length. The projected use is `used + rate × time left`.

While a usage burst is lit, know-your-limits uses the burst's rate when it is higher than the blend. The `out` time is when the projection reaches 100%. know-your-limits shows it only when it comes before the reset.

## Margins

A pace that sits on a threshold moves a little at each reading: spend pushes it up, and time without spend pulls it down. Without a margin, a pace that moves between +19% and +21% changes level at each crossing, and Claude gets a line each time.

A margin stops this. A level starts at its threshold, but it ends only when the value falls the margin below that threshold. With the default 5-hour margin of 10 points, the 5-hour `warm` level starts at +20% and ends below +10%. While a level holds this way, the row can show `warm` next to a pace under +20%.

Each margin has its own key. [Configuration](configuration.md) gives the defaults and the limits.

| Key | Applies to |
|---|---|
| `pace_5h_margin` | The 5-hour pace. It moves fast, so it gets a wide margin. |
| `pace_7d_margin` | The 7-day pace. |
| `context_margin` | The context fill. It only goes down after `/compact` or `/clear`, so it needs no margin by default. |

## Bursts

A burst is a sudden spike: spend or context fill that grows fast right now, while the averages still look calm. The pace reacts slowly to it, because the projection blends the whole window with past windows. While a usage burst is lit, the projection uses the burst's rate when it is higher.

know-your-limits watches three bursts. The table uses the default configuration:

| Burst | It lights when | It goes out when |
|---|---|---|
| 5-hour usage | The spend of the last 20 minutes reaches 2 times the sustainable rate (the rate that empties the window exactly at its reset, 20% per hour). | The spend stays under 1.3 times the sustainable rate for 5 minutes. |
| 7-day usage | The spend of the last 6 hours reaches 3 times the sustainable rate. | The spend stays under 2 times the sustainable rate for 90 minutes. |
| Context | The context fill rises 10 points over the last 5 tool calls. | The rise stays under 5 points for 2 tool calls. |

A burst goes out after a short wait below its release bound, so a short dip inside a spike does not turn it off and on again. The wait is a quarter of the lookback.

When a burst lights, Claude gets one line:

```
know-your-limits: 5h burst, 60% per hour over the last 20 minutes
know-your-limits: context burst, up 12% in the last 1 tool call
```

If the same burst lights again inside its lookback (20 minutes, 6 hours, or 5 tool calls), Claude gets no new line. The exception is a burst that got worse than the last line said: 1.5 times the last spend rate, or 10 more points of context rise. Claude then gets a new line at once.

The usage bursts need samples over at least half of their lookback, so a burst cannot light at the first readings of a session. The 7-day lookback is in hours because one point of the 7-day window is about 1h40 of sustainable spend.

## Subagents

An implementer is a subagent that called `Edit`, `Write` or `NotebookEdit` at least once. know-your-limits records only implementers. A reviewer or a search agent gets no line.

For each implementer, know-your-limits records its context in tokens at its first file edit (`began`). This number is the agent's own, and know-your-limits never changes it, also when you resume the agent. At each report of the agent, know-your-limits also records its current context, the time of its last request, and the lifetime of its prompt cache. The prompt cache is the copy of the conversation that the API keeps for a short time, so that a resumed agent costs less. It stays warm for 5 minutes after the last request, or for 1 hour when the request asked for that lifetime. See [Claude Code settings that change the numbers](configuration.md#claude-code-settings-that-change-the-numbers).

know-your-limits compares the context of the agent with `began`. A fresh agent must read its brief and the code again before it edits, so `began` stands for the cost of a fresh agent on that task.

An implementer is idle when it reported and called no tool after that report. When the main session sends a message to an implementer with `SendMessage`, by its id or by its name, know-your-limits counts that message as a tool call of the agent. The id or the name can end with the ` [<ref>]` that `ListAgents` shows. know-your-limits counts the message only when the send runs with no error. So the agent is not idle from the moment you resume it.

### The note on each report

When a subagent report reaches the main conversation, know-your-limits adds a blank line and one line for each idle implementer. The note skips an idle implementer that Claude Code lists as `running`, `waiting` or `pending`, but never skips the agent that sends the report. The newest one always gets a line. An older one gets a line only while its cache is warm. The lines come newest first, three at most.

Each line gives one of four verdicts:

| Cache | Context | Verdict |
|---|---|---|
| warm | at or under `began` | Resume it. This is cheaper than a fresh agent. |
| warm | over `began` | Resume it before its cache goes cold. After that, a fresh agent is cheaper. |
| cold | at or under `began` | Resume it. This costs no more than a fresh agent. |
| cold | over `began` | Start a fresh agent. This is cheaper than a resume. |

For example:

```
know-your-limits: resume fix-r3 (a1b2c3d) before 21:14 only: after that a fresh agent is cheaper (150k context, past the 120k it began editing at).
```

The label is the name of the agent, or its description when it has no name. The code in parentheses is the first 7 characters of its id. The time is local. know-your-limits adds no note to a report that another mod consumed, or to a report that goes to a subagent.

### The countdown on the row

The row shows `⟲ <4m` for the newest idle implementer while its cache is warm. The time is an upper bound in whole minutes: with 3m12 or 3m00 left, the row shows `<4m`. With less than one minute left, it shows `<1m`. The segment goes when that cache goes cold, also when an older implementer is still warm. The segment is gray while the context of the agent is at or under `began`, and yellow when the context is over `began`. The time ends with `!` when the segment is yellow. `+2` after the time counts the other idle implementers whose cache is still warm.

The panel's `subagents` card shows the three newest idle implementers, warm or cold, with the cheaper choice for each. A label longer than 15 characters is cut.

To turn off the note, the segment, the `subagents` card and the implementers in the status tool, set `agents_note` to `false`. know-your-limits still records the implementers.

## The command

`/know-your-limits` opens the [detail panel](#the-panel). Where no panel can show, as in `claude -p "/know-your-limits"`, it prints the reading as text:

```
context  52%  warm <65%
5h       65%  pace +12%  ok <20%          out 1h44
7d       55%  pace +39%  warm <50%        out 2d 19h

Context is warm at 52%. The 5h window is ok at +12% pace and runs out 12m before its reset, at 13:44. The 7d window is warm at +39% pace and runs out 1d 2h before its reset, on Saturday at 07:41, so 5h is the tighter limit now.
```

While auto-compact is on in Claude Code, the text also suggests turning it off.

## The reset timer

The reset timer is off by default. When `wake_at` is above 0 and the 5-hour window passes it, know-your-limits sets a timer for the reset of that window. One minute after the reset (`wake_delay_seconds`), it sends a prompt with a fresh reading into the session, so that paused work can continue. Set `wake_at` to 0 to turn the timer off.
