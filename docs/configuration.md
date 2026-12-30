# Configuration

Open `/config` and find the know-your-limits rows.

Each level has two fields:

- `<number>_<level>_at`: the threshold, for example `context_full_at`.
- `<number>_<level>_action`: one of `none`, `alert`, `ask` or `block`, for example `pace_hot_action`. [What Claude gets](how-it-works.md#what-claude-gets) says what each action does.

The thresholds of one number must go up from level to level. If they do not, know-your-limits does not load and names the fields.

The other fields tune the bursts, the margins, the reset timer, the signs on the row and the subagent note.

## The keys

| Key | Default | Range | What it sets |
|---|---|---|---|
| `context_warm_at` | 35 | 1 to 100 | The context fill, in percent, where `warm` starts. |
| `context_warm_action` | `alert` | `none`, `alert`, `ask`, `block` | The action at the context `warm` level. |
| `context_hot_at` | 65 | 1 to 100 | The context fill where `hot` starts. |
| `context_hot_action` | `alert` | `none`, `alert`, `ask`, `block` | The action at the context `hot` level. |
| `context_full_at` | 75 | 1 to 100 | The context fill where `full` starts. |
| `context_full_action` | `ask` | `none`, `alert`, `ask`, `block` | The action at the context `full` level. |
| `pace_warm_at` | 20 | At least 1 | The pace, in percent, where `warm` starts. |
| `pace_warm_action` | `alert` | `none`, `alert`, `ask`, `block` | The action at the pace `warm` level. |
| `pace_hot_at` | 50 | At least 1 | The pace where `hot` starts. |
| `pace_hot_action` | `ask` | `none`, `alert`, `ask`, `block` | The action at the pace `hot` level. |
| `pace_over_at` | 100 | At least 1 | The pace where `over` starts. |
| `pace_over_action` | `ask` | `none`, `alert`, `ask`, `block` | The action at the pace `over` level. |
| `context_margin` | 0 | At least 0 | The [margin](how-it-works.md#margins) of the context fill, in points. |
| `pace_5h_margin` | 10 | At least 0, below `pace_warm_at` | The margin of the 5-hour pace, in points. |
| `pace_7d_margin` | 5 | At least 0, below `pace_warm_at` | The margin of the 7-day pace, in points. |
| `burst_5h_factor` | 2 | At least 1 | How many times the sustainable rate lights the 5-hour usage burst. |
| `burst_7d_factor` | 3 | At least 1 | How many times the sustainable rate lights the 7-day usage burst. |
| `burst_5h_release_factor` | 1.3 | Above 0, not above `burst_5h_factor` | Below how many times the sustainable rate the 5-hour usage burst starts to go out. |
| `burst_7d_release_factor` | 2 | Above 0, not above `burst_7d_factor` | Below how many times the sustainable rate the 7-day usage burst starts to go out. |
| `burst_5h_minutes` | 20 | At least 1 | The lookback of the 5-hour burst, in minutes. |
| `burst_7d_hours` | 6 | At least 1 | The lookback of the 7-day burst, in hours. |
| `burst_context_calls` | 5 | A whole number, at least 1 | The tool calls the context burst looks back over. |
| `burst_context_points` | 10 | At least 1 | The rise that lights the context burst. |
| `burst_context_release_points` | 5 | At least 0, not above `burst_context_points` | Below which rise the context burst starts to go out. |
| `burst_symbol` | `󰈸` | Any text. A blank value gives the default. | The burst symbol. See [Fonts](#fonts). |
| `asks_on_symbol` | `󰂚` | Any text. A blank value gives the default. | The asks button while know-your-limits may ask or block. See [Fonts](#fonts). |
| `asks_off_symbol` | `󰂛` | Any text. A blank value gives the default. | The asks button while asks are off. See [Turn asks off](how-it-works.md#turn-asks-off). |
| `wake_at` | 0 | 0 to 100 | The percent of the 5-hour window that sets the [reset timer](how-it-works.md#the-reset-timer). 0 turns the timer off. |
| `wake_delay_seconds` | 60 | At least 0 | How long after the 5-hour reset the reset timer wakes the session. |
| `pace_warmup_percent` | 10 | At least 0, below 100 | The start of a window, in percent, with no pace. |
| `reset_jitter_minutes` | 5 | At least 0 | How far apart two reset times can be and still name the same window. |
| `agents_note` | `true` | `true` or `false` | Whether know-your-limits adds the resume note to subagent reports and shows idle implementers on the row, in the panel and in `know_your_limits_status`. See [Subagents](how-it-works.md#subagents). |

If a value is out of range, know-your-limits does not load and names the field.

## Claude Code settings that change the numbers

know-your-limits reads every number from Claude Code, so some Claude Code settings change what it shows.

| Setting | What changes in know-your-limits |
|---|---|
| The model, `CLAUDE_CODE_MAX_CONTEXT_TOKENS` | The context window that the context fill is a share of. At 35%, a 200K window holds 70K tokens, and a 1M window holds 350K. |
| `autoCompactEnabled`, `autoCompactWindow`, `CLAUDE_CODE_AUTO_COMPACT_WINDOW` | When Claude Code compacts the conversation. The context fill is a share of the whole window, so a compaction can come before the `warm`, `hot` or `full` level. To see the levels first, lower the context thresholds or turn auto-compact off. While auto-compact is on, `/know-your-limits` and `know_your_limits_status` suggest turning it off. The switch is in `/config`, and it also turns off idle compaction. |
| `promptCacheTtl`, `CLAUDE_CODE_PROMPT_CACHE_TTL`, `ENABLE_PROMPT_CACHING_1H`, `FORCE_PROMPT_CACHING_5M` | How long the cache of the main session stays warm. `↵`, the `cache` row and the shared file show the lifetime that Claude Code reports. |
| `DISABLE_PROMPT_CACHING` and its forms per model | No prompt cache. `↵` does not show, the `cache` row reads `n/a`, and the summary says nothing about the cache. |
| `subagentPromptCacheTtl`, `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` | How long the cache of a subagent stays warm: 5 minutes, or 1 hour with `1h`. The variable wins over the setting. `⟲`, the note and the `subagents` card follow the lifetime of each request. |
| An API key or a cloud provider in place of a Claude subscription | No rate-limit windows, so only the context level shows. |
| Usage past the included limit of the plan | Claude Code gives each cache 5 minutes, also where a setting asks for 1 hour. |
| `CLAUDE_CONFIG_DIR` | The folder of the [shared state file](shared-state-file.md). |
| `cleanupPeriodDays` | know-your-limits removes from the shared file a session whose last heartbeat is older than this number of days. |

The `fresh` row divides by the window that `/context` measures against. With auto-compact on, that is the compaction window, which is 400K by default on a 1M window. Until the first response of a session, Claude Code reports that default as 1M, so `fresh` starts lower. `CLAUDE_CODE_AUTO_COMPACT_WINDOW` sets that window also with auto-compact off. In these cases, `fresh` and the context bar stand on two different bases.

## Fonts

The row and the panel are drawn for the FiraCode Nerd Font. Three default signs are icons of the Nerd Fonts: the burst symbol `󰈸` (`nf-md-fire`, U+F0238), and the asks button, `󰂚` (`nf-md-bell`, U+F009A) or `󰂛` (`nf-md-bell_off`, U+F009B). Your terminal must use a Nerd Font to show them. With another font, each one shows as an empty box.

To install FiraCode Nerd Font:

- macOS: run `brew install --cask font-fira-code-nerd-font`.
- Linux: download `FiraCode.zip` from the [Nerd Fonts releases](https://github.com/ryanoasis/nerd-fonts/releases/latest), extract it into `~/.local/share/fonts`, then run `fc-cache -f`.
- Windows: download `FiraCode.zip` from the same page, extract it, and install the `.ttf` files.

Then set `FiraCode Nerd Font` as the font of your terminal.

To test the font, paste this line in the terminal. A sign that shows as a box needs another font.

```
●○ ▲▼ ⧗ ⟲ ↵ ▰▱ ◆ ▸▾ 󰈸 󰂚 󰂛
```

The FiraCode Nerd Font does not have the signs `▰▱`, `⧗`, `↵`, `▸` and `▾`. Most terminals take them from another installed font.

If you want no Nerd Font, set `burst_symbol` to `*`, `asks_on_symbol` to `+` and `asks_off_symbol` to `-`.
