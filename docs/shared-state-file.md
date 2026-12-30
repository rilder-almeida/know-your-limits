# The shared state file

Every open know-your-limits session keeps one file current: `$CLAUDE_CONFIG_DIR/know-your-limits/know-your-limits.json`, or else `~/.claude/know-your-limits/know-your-limits.json`. The home folder comes from `HOME`, or else `USERPROFILE`. The file holds the rate-limit windows, one entry per open session, and the last completed windows. A session writes in these cases:

- a window moves one whole point, or its reset time changes
- a level or a burst changes
- the session state changes
- the prompt cache changes its state or lifetime, or changes its expiry time while no turn runs
- one minute passes
- the session ends, and its entry goes

It never writes on every tool call.

- Times are ISO 8601 in UTC with `Z`. Percents run from 0 to 100 with at most one decimal. Tokens are whole numbers. Rates are percentage points per hour.
- A field with no value is `null`, never absent, so a reader needs no default.
- `version` changes only on a breaking change. A new field keeps the version, and a reader ignores the fields it does not know.
- Only the windows know-your-limits knows appear: `five_hour` and `seven_day`.
- During the first 10% of a window, each window holds `null` in `pace` and `level`. Without a history, it also holds `null` in `atReset`, `rate` and `outAt` then. A window at 100% is the exception: from the start of the window, it holds `pace` at the `pace_over_at` threshold, `level` `over` and `outAt` at the time of the reading.
- `atReset`, `rate`, `pace`, `level` and `outAt` hold at the time in `updatedAt`. A session writes them again only in the cases above, so they age between writes.
- `context.fresh` holds where a new session would start. know-your-limits reads it at each write, and a change of it alone starts no write. Before the first response of a session, every `cache` field is `null`.
- While a turn or a background agent runs, `cache.state` is `active` and `cache.expiresAt` is `null`, so a request alone starts no write.

## Top level

| Field | Type | Meaning |
|---|---|---|
| `version` | integer | the schema version, 1 |
| `writer` | string | the know-your-limits version that wrote last |
| `account` | object | the rate-limit windows, shared by every session of the account |
| `sessions` | object | one entry per open session, keyed by the full session id |
| `history` | object | the last completed windows of each kind |

## `account.windows.<kind>`

| Field | Type | Meaning |
|---|---|---|
| `updatedAt` | time | when a session last wrote this window |
| `used` | percent | the share used, as Claude Code reported it |
| `resetsAt` | time | when the window resets. A reader that sees it in the past treats the window as reset with no reading since |
| `atReset` | percent or null | the projected use at the reset, `P`; may pass 100 |
| `rate` | rate or null | the rate the projection uses |
| `pace` | integer or null | the pace in percent, from `P` |
| `level` | string or null | `ok`, `warm`, `hot` or `over` |
| `outAt` | time or null | when the projection reaches 100, if before the reset |
| `burst` | object or null | while lit and its rate is known: `{ "rate": <rate>, "since": <time> }` |

## `sessions.<id>`

| Field | Type | Meaning |
|---|---|---|
| `pid` | integer | the Claude Code process, from `CLAUDE_PID` |
| `procStart` | string or null | the process start time as Claude Code's own registry `~/.claude/sessions/<pid>.json` records it. On Linux, it is field 22 of `/proc/<pid>/stat` |
| `cwd` | string | the session's working folder |
| `startedAt` | time | when the session started |
| `aliveAt` | time | the last heartbeat, every minute while the session is open |
| `updatedAt` | time | the last change of any field below |
| `state` | string | `SessionState.status` as the API gives it: `busy` (a turn or a background agent runs), `waiting` (a permission prompt or dialog is open), `idle` (waiting for the next message) |
| `context.percent` | percent or null | the context fill |
| `context.tokens` | tokens or null | the input tokens of the last response |
| `context.window` | tokens | the model's context window |
| `context.level` | string | `ok`, `warm`, `hot` or `full` |
| `context.fresh` | object or null | where a new session would start: `{ "percent", "tokens" }`; `null` when Claude Code gives no context breakdown, or when know-your-limits cannot read it |
| `context.burst` | boolean | whether the context burst is lit |
| `cache.state` | string or null | `active` while the session is `busy`, else `warm` or `cold` |
| `cache.expiresAt` | time or null | when the cache goes cold; `null` while `active` |
| `cache.lifetime` | string or null | `5m` or `1h` |
| `cache.rewrites` | tokens or null | what the next prompt writes to the cache once it is cold, as Claude Code reports it |

## `history.<kind>`

A list of at most 4 entries, oldest first: `{ "resetsAt": <time>, "final": <percent> }`. `final` is the last reading of that window from any session. The rate is `final` over the window length; a reader computes it.

know-your-limits never leaves `know-your-limits.json` half written. If its internal file breaks, know-your-limits sets it aside and writes a fresh one. The history then rebuilds over the next resets.

## Read the file from another tool

Read only `know-your-limits.json`. The other files in its folder belong to know-your-limits and can
change in any version. know-your-limits replaces `know-your-limits.json` in one step, so a reader
never finds it half written.

Each open session writes its `aliveAt` every minute. know-your-limits removes the entry of a
session that ended or crashed within a few minutes. To check an entry yourself, treat
the session as gone if its `aliveAt` is more than 2 minutes 30 seconds old. Right
after the machine wakes from sleep, a live session can look gone for up to one
minute, until its next write.

On Linux, you can also check the process itself:
`[ "$(awk '{print $22}' /proc/$pid/stat)" = "$procStart" ]`
