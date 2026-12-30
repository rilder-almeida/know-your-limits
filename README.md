# know-your-limits

**Claude Code that knows its own limits.**

[![CI](https://github.com/rilder-almeida/know-your-limits/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/rilder-almeida/know-your-limits/actions/workflows/ci.yml)
[![Tests](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Frilder-almeida%2Fknow-your-limits%2Fbadges%2Ftests.json)](https://github.com/rilder-almeida/know-your-limits/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/rilder-almeida/know-your-limits)](https://github.com/rilder-almeida/know-your-limits/releases)
[![License: MIT](https://img.shields.io/github/license/rilder-almeida/know-your-limits)](LICENSE)
[![Claude Code mod](https://img.shields.io/badge/Claude_Code-mod-d97757)](https://code.claude.com/docs/en/plugins/mods/overview)

![The know-your-limits row above the Claude Code prompt: context at warm, 5h pace 23% too fast, 7d pace on the safe side.](assets/band.png)

Claude spends your rate limits without ever seeing them. know-your-limits puts the numbers in front of both of you, live, so nobody hits the wall by surprise.

- **See when you run out, not just how much you used.** `⧗ 1h44` means that at this pace, your 5-hour window is gone in 1h44.
- **Claude stops flying blind.** It gets your context and your pace while it works, and it can ask for a fresh reading at any time.
- **You set how hard it pushes.** A quiet warning, a question, or a full stop. Your call, level by level.
- **Stop paying twice for subagents.** Each time one that edits files reports back, Claude learns whether to resume it or start fresh, and why.
- **One line, nothing in your way.** The rest is one click away, and it never opens on its own.

**No extra process. No model calls. Every number comes straight from Claude Code.**

## Install

```
/plugin install know-your-limits --marketplace rilder-almeida/know-your-limits
```

Start a new session, and the row is there. Nothing to configure.

The row and the panel are drawn for the FiraCode Nerd Font. Install it ([FiraCode.zip](https://github.com/ryanoasis/nerd-fonts/releases/latest/download/FiraCode.zip), or `brew install --cask font-fira-code-nerd-font` on macOS and Linux) and select it in your terminal. Without a Nerd Font, the burst symbol `󰈸` and the bells show as empty boxes. [Fonts](docs/configuration.md#fonts) gives the steps for each system.

## Your limits in one line

![A calm row, all in gray: context at ok, both windows on the safe side, and 39 minutes of warm cache.](assets/row-calm.png)

- `●○○○` is your context: one dot per level, from `ok` to `full`.
- `5h ▼32%` is your pace, not how much you used. `▼` means you have room to spare. `▲` means you spend too fast to last until the reset.
- `↵ <39m` is how long your prompt cache stays warm while the session waits for you. Answer in time, and you do not pay to write the whole conversation again.
- `󰂚` is the off switch: one click, and nothing stops you until you turn it on again.
- `[details]` opens the panel, and takes the color of your worst level.

Gray means all good. When something changes, more signs join in: `⧗` for when a window runs out, `!` to `!!!` for the level, `󰈸` for a sudden spike, and `⟲` for a subagent that waits. [Every sign on the row](docs/how-it-works.md#the-row)

## Claude sees what you see

When a level changes, Claude gets the news too, in one line:

```
know-your-limits: 7d pace warm +39%, out in 2d 19h: spending faster than the window allows, ease off
```

While a number stays high, a short reading goes along with your prompts. And before a big move, Claude can call `know_your_limits_status` to check everything at once, with no permission prompt.

## Four moments, one look

**You are burning the 5-hour window.** At +62%, it is gone in 58 minutes, and the `󰈸` says that you just hit a spike. The context is fine, so a new session will not save you. Slow down, or keep the heavy work for after the reset.

![The 5h pace in orange at 62% too fast, out in 58 minutes, with the burst symbol in red.](assets/row-five.png)

**Today looks great. The week does not.** The 5-hour window has room to spare, but at this pace the week is over in 3 days and 4 hours, before its reset. This is the one you never see coming.

![The 7d pace in yellow at 41% too fast, out in 3 days and 4 hours, with a calm 5h window and the context at warm.](assets/row-week.png)

**Your limits are fine. The session is not.** Four dots: the context is full. Wrap up at a clean point and start fresh.

![The context dots all full in red, with both windows on the safe side.](assets/row-context.png)

**A subagent is on the clock.** `⟲ <4m!` says that its cache goes cold in less than 4 minutes, and that it grew too big to be worth resuming after that. `+1` is another one that still waits warm.

![An idle subagent in yellow with less than 4 minutes of warm cache, and one more behind it.](assets/row-agent.png)

## The whole picture, one click away

<img src="assets/panel.png" width="420" alt="The know-your-limits panel with four cards: the 5h window, the 7d window, this session and the subagents.">

Select `[details]` or run `/know-your-limits`. You get where each window will stand at its reset, what a cold cache would cost you, how much context a fresh session starts with, and what to do with each idle subagent. Press `s` for the same story in one paragraph. [Every row of the panel](docs/how-it-works.md#the-panel)

## You set how hard it pushes

| Level | What it says | Context | Pace |
|---|---|---|---|
| `warm` | Start to plan a stop. | 35%, `alert` | +20%, `alert` |
| `hot` | Finish what is in flight. | 65%, `alert` | +50%, `ask` |
| `full`, `over` | Stop. | 75%, `ask` | +100%, `ask` |

`alert` tells Claude and leaves you alone. `ask` stops before the next tool call and lets you decide:

![The know-your-limits question before a tool call: context full 76%, with the answers Continue, Block, and Continue, and turn asks off.](assets/ask.png)

Say `Continue`, and it does not nag: the pace question comes back only if things get worse, in a new rate-limit window, or in a new conversation. Want a hard stop? Set a level to `block`, and Claude cannot read, edit or run anything in the main session until the level drops. Want silence at one level? Set it to `none`.

In the middle of something that must not stop? Click `󰂚` on the row, or pick `Continue, and turn asks off` in the question. The bell turns to a yellow `󰂛`, and know-your-limits asks and blocks nothing, in all your sessions, until you click it again. The row and the lines to Claude go on as before.

Every level, threshold and action is yours to change in `/config`. [All the settings](docs/configuration.md)

## Resume that subagent, or start fresh?

Your subagent finished eight minutes ago, and its work needs one more fix. Resume it? Its cache lives five minutes by default, so it is cold by now, and the next message writes its whole conversation again. Start a new one? It has to read the brief and the code from zero.

Claude used to guess. Now it reads the answer right beside the report:

```
know-your-limits: start a fresh agent instead of resuming impl-p2 (a1b2c3d): cheaper (260k context, past the 165k it began editing at; cache cold).
```

The trick is one comparison: how big the subagent is now, against how big it was at its first edit. That first edit is about where a fresh one would have to get before it does any work.

| | No bigger than at its first edit | Bigger than that |
|---|---|---|
| **Cache warm** | Resume. It is cheaper. | Resume, but before the cache goes cold. |
| **Cache cold** | Resume. It costs no more. | Start fresh. It is cheaper. |

You see it too: `⟲ <4m` on the row counts down the cache of your newest idle subagent. [How it works](docs/how-it-works.md#subagents)

## Back to work after the reset

Out of 5-hour budget in the middle of something? Set `wake_at` to `95`, and when your window passes 95%, know-your-limits wakes the session one minute after the reset with a fresh reading. It is off by default, because that prompt spends usage.

## Good to know

- No Claude subscription? Then there are no rate-limit windows, and you get the context side only.
- It informs, and it can ask or block. What Claude does with a warning is still up to Claude.
- `ask` and `block` act on the main session. A subagent that already runs keeps going.
- Auto-compact can empty the context before you reach a level. know-your-limits works best with it off, and tells you while it is on.

## Go deeper

- [How it works](docs/how-it-works.md): pace, the forecast, bursts and subagents
- [Configuration](docs/configuration.md): every key, the Claude Code settings that change the numbers, and the fonts
- [The shared state file](docs/shared-state-file.md): feed your status bar, tmux or scripts

## Development

```
task lint   # validate the mod, types included
task test   # run the tests
task ci     # both
```

GitHub runs `task ci` with the latest Claude Code on each pull request and on each push to `main`. A pull request can merge only when this run passes and its branch is up to date with `main`.
