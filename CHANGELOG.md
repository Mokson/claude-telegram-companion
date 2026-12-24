# Changelog

## v3.6.0

### Changed

- **Permission requests**: one rule now decides who gets a request, can open **See more**, and can answer it by button or text. `permissionApprovers` limits all of these to the listed users, who must also be paired. Without the list, every paired user can answer, as before. An ID in the list that isn't paired has no effect.
- A request takes one answer. A second answer, one after 24 hours, or one after its session restarted, gets a short explanation. Requests are answered in private chats only, and none are sent with the `disabled` policy.
- `yes <id>` and `no <id>` now get a 👍 or 👎 reaction. A message of that form that names no open request, such as "no sorry", gets a reply that says so.
- **See more** shows the ID for a text answer.
- A terminal command such as `/cost` stops if Claude asks for a permission while it runs.
- **Sessions without the channel**: the server now connects with no tools there, in place of failing. Claude Code skips a plugin's server for 15 minutes after a failed start, so one such session could keep the bot from starting in the next one.

### Fixed

- `/mcp` shows why the server didn't start: a missing or rejected bot token, or a failed dependency install. The README lists each message and what to do.

### Dependencies

- `zod` 4.6.7, `hono` 4.13.26 and `cross-spawn` 7.1.2.

## v3.5.5

### Fixed

- **Progress stalling after the first tool call**: claiming a turn ran `killDaemon()`, which leaves a stop file even when no daemon is running, and the daemon spawned right after found it and exited at once (`daemon-start` and `daemon-exit` in the same millisecond, `sent: 0`). The draft or progress message then waited for the next tool's hook to respawn one. `spawnDaemon()` now clears the stop file first.

### Removed

- **Draft placeholder on arrival** (v3.5.4): a draft shows as a message at the bottom of the chat, so the "Thinking…" placeholder appearing half a second after the user's message pushed that message up. The server sends the typing action again, and the draft appears at the first tool call, now without the stall above.

## v3.5.4

### Fixed

- **No progress in a fresh session**: the hooks claim a turn only when the inbound message is in the session's transcript, and they read only its last 256 KB. A fresh Claude Code session writes about 300 KB (prompt snapshots, skill and tool listings, request copies) between the message and its first visible tool, so the turn was never claimed: no progress, no draft, and no summary. The check now reads back in 256 KB chunks, up to 4 MB.
- **Draft re-typing every 9 seconds**: Telegram animates every change to a draft, and some apps re-type the whole draft, so the step timer added in v3.5.2 made the draft type itself out again at each refresh. The timer is now opt-in (`progress.draftTimer`, default `false`). Refreshes stay every 9 seconds with identical content, which doesn't animate. v3.5.3 stopped the typing action that competed with drafts, which was the more likely cause of the original drop after 30 seconds.
- **Slow re-typing of rich drafts**: `progress.richDrafts` now defaults to `false`. Telegram apps re-type a changed rich draft from the start, slowly, while a plain draft only animates the added characters. A new `draft_id` per frame would skip the animation, but the app then showed no draft at all.

### Added

- **Draft placeholder from the first second**: in draft mode the server shows Telegram's "Thinking…" placeholder (an empty draft) as soon as a message arrives, in place of the typing action. Before, the draft appeared at the first visible tool call, often 5–10 seconds later. The placeholder refreshes every 9 seconds until a hook claims the turn, after which the daemon's frames replace it. It stops when a message reaches the chat, the turn ends, or after 3 minutes. A message queued behind a running turn leaves that turn's draft alone.

## v3.5.3

### Changed

- **No typing indicator in draft mode**: a draft is itself a typing action in Telegram (`sendMessageTextDraftAction`), so the daemon no longer sends `typing` every 4 seconds alongside it. The two competed in the app, and both spend the same per-chat budget.
- **One draft/typing budget per chat**: Telegram allows 20 draft or typing calls per 5 seconds and 40 per 30 seconds for each chat, shared by all its topics. The daemons of every topic session and the server's inbound typing now claim a slot in `telegram-budget-<chat>.json` in the temp folder (local caps 16 and 32). A call over the budget is skipped, and the next refresh replaces it. A 429 on one of these calls, from a daemon or the server, records its `retry_after` there, and every process waits it out. Updates take a per-chat lock file, so a concurrent claim can't erase a recorded wait. A topic reused at startup is probed with a typing call only when the budget has a slot.
- **Draft stats in `debug.log`**: a draft daemon's `daemon-exit` line carries `sent`, `failed`, `skipped`, `maxGapSec` (the longest gap between two delivered frames) and `maxStepSec`.

### Added

- **`progress.richDrafts`** (draft mode, default `true`): `false` sends plain drafts in place of rich ones, for Telegram Desktop or Mac if they leave rich draft frames on screen.

## v3.5.2

### Fixed

- **Draft progress vanishing during a long step**: Telegram lets a draft lapse after its 30-second preview when the re-sent content is unchanged, so a single long tool call (or long thinking) dropped the draft until the next tool call. The in-flight line now carries a step timer (`Bash: npm test… · 42s`), and the daemon re-sends it every 9 seconds, so each refresh differs. A Telegram app that was closed and reopened shows the draft again within about 9 seconds, in place of waiting for the next tool call. Drafts are never stored by Telegram, so a reopened app can't show one before the next refresh.
- **Draft fallback on a dropped request**: a network error, timeout, 429 or 5xx no longer switches the turn from rich drafts to plain drafts, or from drafts to a progress message. The daemon retries on a later tick, and only a Telegram rejection moves to the next fallback. A timed-out request no longer runs its callback twice. One draft request is in flight at a time, a 429 waits out its `retry_after`, and other failures back off from 3 to 30 seconds. A tool run again resets the step timer.

## v3.5.1

### Fixed

- An emptied topic inbox folder is now removed after its queued messages reach the main chat. `rmSync` without `recursive` fails on a folder, so the empty folder stayed and was scanned again on each start.

## v3.5.0

### Fixed

- **Topic mode turned off, or a topic deleted**: a send into a topic Telegram no longer knows (`message thread not found`, `TOPIC_CLOSED`, `TOPIC_DELETED`) is sent again to the main chat, for both `sendRichMessage` and every `bot.api` call. Replies stop going back to that topic. If `getMe` then reports topic mode off (checked at most once a minute), the session stops its topic routing. Before, every reply of a session whose topic was gone failed.
- **Messages stranded in topic inboxes**: when topic mode is off, the polling leader delivers the updates still queued in `topic-inbox/` to Claude as main-chat messages, at startup or when it detects the change. Stale draft Stop presses are dropped.

## v3.4.0

### Changed

- **Tool history inside the reply** (draft mode): the collapsed `Ran N steps · 42s` history is appended to the reply as an expandable quote, in place of a separate message before it. A turn now makes one message and one notification, and the history stays in the chat. The reply hook hands the history to the server through `telegram-summary<slot>.json` in the temp folder. If the reply doesn't take it (format `markdownv2`, or a failed reply), the hook posts it as a separate silent message, as before. `progress.draftSummary: false` still drops the history.

## v3.3.0

### Added

- **`progress.draftSummary`** (draft mode, default `true`): `false` skips the collapsed tool-history message posted before the reply. Drafts never notify, so the reply becomes the turn's only notification. Telegram's `disable_notification` only mutes sound: a silent progress message still shows a banner. A user Stop still posts its summary.

## v3.2.0

### Changed

- **Channel sessions only**: the MCP server starts only when the claude process loads this plugin with `--channels` or `--dangerously-load-development-channels`. Every other session (seats, `claude -p`, IDE and app sessions) used to start a follower server, about 55 MB and a Bot API client each; `gate.ts` now stops the start script there before `bun install`. Those sessions list the server as failed in `/mcp`. If the process ancestry can't be read, the server starts as before. `TELEGRAM_CHANNEL_ONLY=0` restores the old behaviour. The ancestry probe moved to `channel.ts`.

## v3.1.0

### Changed

- **Smaller context footprint**: the server's instructions and tool schemas went from about 2.7K tokens to about 1.1K in a channel session. Each fact now lives once: behaviour in the instructions, parameter mechanics in the schemas. Sessions without the channel loaded (they never receive a message) get a one-line instruction instead of the channel guide, about 750 tokens in all. The tool list and instructions live in `surface.ts`; `surface.test.ts` holds the size budget.
- `format` defaults to `markdown` on `reply` and `edit_message`, so calls no longer need to pass it. `text` keeps plain output.

### Removed

- The `ack` tool. Progress and typing have started on their own since v2.6.0.

## v3.0.0

### Breaking

- With topic mode on for the bot, a private chat is split per session: each channel session gets its own topic, its messages, button taps and Stop presses go only to that session, and replies default to the topic the last message came from. Messages in the main chat still go to the polling leader. `TELEGRAM_SESSION_TOPICS=0` keeps the old single-conversation behaviour.
- Topic progress state files are named per chat and topic (`telegram-active-t<chat>_<thread>.json` and siblings). Main-chat files keep their names.

### Added

- **Per-session DM topics** (Bot API 9.3 private-chat topics): when the bot has topic mode on, every channel session claims a topic in each allowlisted private chat, keyed by its project directory and persisted in `topics.json`. A restarted session takes its topic back; a second live session on the same project gets `name (2)`. The polling leader hands topic updates (messages, button taps, draft stops) to the owning session through `topic-inbox/<chat>_<thread>/`; the owner deletes a file only after Claude has the notification. Replies default to the thread the last message came from. Progress state is per topic (`telegram-active-t<id>.json` and siblings), so sessions in different topics run turns at once with their own progress message and Stop button. A topic whose session is gone answers with a "session isn't running" notice once per 10 minutes. `TELEGRAM_SESSION_TOPICS=0` turns it off.
- **Buttons inside rich messages** (Bot API 10.x): `[Label](tg://button?data=..&style=..)` in a `format: "markdown"` reply becomes an inline button; a line of them becomes a row. A tap disables them all and marks the chosen one ✓, like keyboard buttons. On the MarkdownV2 fallback they move into the inline keyboard.
- `force_reply` on the reply tool opens the reply field on the user's side.
- Inbound replies carry `reply_to_text` (now also for rich messages) and `reply_to_quote` (the part the user quoted).
- Usage-limit reset and login-expiry times render as date_time entities, shown in the reader's local time zone.

### Fixed

- Hook gates match the per-topic active files, and each hook works only on the progress slot its own session claimed, matched on the inbound message id rather than the chat alone. A stale slot of the session no longer holds it back from a new one, and a Telegram tool call can't delete or take over a fresh context another session received.
- Topic inbox delivery is crash-safe: files are written aside and renamed, named by `update_id` (Telegram's order; a redelivered update doesn't queue twice), and deleted only after Claude has the notification. The leader's own topic uses the inbox too, so its messages can't replay into another project's session.
- The topic registry lock records its holder and is reclaimed when the holder dies; a failed topic claim is retried every minute; release on exit happens only under the lock. Topic owners are checked by pid and process start time, so a recycled pid doesn't keep a topic.
- Permission decisions and button taps count only once Claude has them: a failed delivery leaves the request answerable and the tap retryable.
- On the MarkdownV2 fallback, a reply or edit with only in-text buttons keeps a body, and `edit_message` moves its in-text buttons into the keyboard. `ack` types in the conversation's topic. Button syntax inside inline code stays literal.

## v2.11.3

### Changed

- The 🫡 reaction on a follow-up sent while a turn is running now lands after a random 1.5-3.5 s instead of instantly, so it reads less automated.

## v2.11.2

### Fixed

- **`/context` "no output captured" in a short pane**: Claude Code runs on tmux's alternate screen, where tmux keeps no scrollback, so output taller than the pane (the 24-row keepalive session versus a ~35-row `/context`) had its echo scrolled off before the capture. For inline and panel commands the relay now makes the window 150 rows tall, which makes Claude Code redraw the output in full, then restores the height and unsets `window-size` so the window follows attached clients again.
- **Repeated commands on a full screen**: v2.11.1 told a new run from an old one by counting echoes, which stays level when the oldest echo scrolls off as the new one appears. The relay now waits until the transcript above the prompt changes, then reads under the newest echo once two reads agree.
- Output only counts under an echo that appeared after the rows that ended the transcript before typing, so a row injected meanwhile (a Telegram turn starting) can't pass an earlier run off as this one.
- A pane caught mid-redraw (just resized, a panel just closed) is given two seconds before the relay refuses it as blocked.

## v2.11.1

### Fixed

- **"sent; no output captured" for inline commands**: a relayed `/model`, `/effort` or `/context` read the pane once at 2.5 s and needed the prompt box within the last 8 rows, so a slow redraw or notice rows under the prompt lost output that had rendered. It now polls every 0.5 s for up to 8 s, reads the lines under the newest echo of the command (ignoring an earlier run's echo of the same command), and looks for the prompt box in the last 16 rows.

### Added

- `/usage` relays like `/cost` (same panel, closed with Esc) and joins the synced menu.

## v2.11.0

### Added

- **Terminal commands from Telegram**: `/clear`, `/compact [instructions]`, `/context`, `/cost`, `/model <name>`, `/effort <level>` and `/stop` sent by a DM-allowlisted user never reach Claude. The server types them into its session's tmux pane (literal text, then two Enters) and replies with the result: the `/context` breakdown, the `/cost` panel (then closes it with Esc), the model or effort confirmation, `✅ Compacted` once the spinner clears, `🧹 Context cleared`. No model turn is spent, so they work at a usage limit or with a full context. Refused while a turn runs or a dialog covers the prompt (the reply shows the pane tail). The allowlist lives in `relay.ts`; pickers, `/fast` (its dialog toggles on Enter), and access, permission and plugin commands stay out. Replaces the external `telegram-relay` skill.
- With `"commands": { "sync": true }`, the synced menu lists `/stop`, `/clear`, `/compact`, `/context`, `/cost` first, so a skill can't take those names.

## v2.10.0

### Added

- **Stuck-session watchdog**: when no session picks up a message within 3 minutes (no hook claims it, no tool call, no turn end), the chat gets one notice with the tail of the session's tmux pane, which usually shows what it is waiting on: a permission prompt, a "restart to apply" update, a login dialog. A pane showing the "esc to interrupt" spinner counts as working and is checked again later. `TELEGRAM_STUCK_AFTER_SEC` sets the delay; `0` disables it.
- **Queued-message reaction**: a message that arrives while a turn is running gets a 🫡 reaction, so it is visibly queued rather than lost (Telegram's reaction whitelist has no ⏳).
- **Usage limit notice on every message**: when the subscription's usage limit is hit, the `StopFailure` hook records it (Claude Code's error line plus the reset time from the failed turn) in `rate-limit.json` in the state dir. Until the reset, the server answers each inbound message or button tap with `⏳ Claude usage limit reached — can't reply until it resets. Resets in 2h 30m.` instead of showing typing and going silent. The message is still relayed, so it goes through if the limit lifts early. A normal turn end clears the state.

### Fixed

- **No progress after an inline-button answer**: a button tap started a turn without arming progress tracking, so its tool calls never showed. Button taps now share the text path's `markChatActive`.

## v2.9.0

### Added

- **Login expiry warning**: the polling leader DMs allowlisted users once a day from 3 days before the Claude Code login expires, so an expired login no longer leaves the bot silent without explanation. Expiry comes from `TELEGRAM_AUTH_EXPIRES_AT` (set it for a `claude setup-token` token, which carries no readable expiry), else from the OAuth refresh token in `.credentials.json`. Checked at startup and every 6 hours.

## v2.8.1

### Fixed

- **BotFather command menu is no longer overridden**: the server stopped setting `/start`, `/help`, `/status` at `all_private_chats` scope on bot start, and the `SessionStart` skill sync is now opt-in (`"commands": { "sync": true }` in `command-config.json`). Both wrote scopes that outrank BotFather's default scope. With sync off, the hook deletes the `all_private_chats` and per-chat menus earlier versions left behind, once (marker `.commands-cleared`).

## v2.8.0

### Added

- **API failure notice**: a `StopFailure` hook tells the Telegram chat when an API error (rate limit, overload, billing, auth, server error, output token limit) ends the turn before Claude can reply. The `⚠️ Can't reply: …` message quotes Claude Code's own error line, which carries the reset time for rate limits. One notice per error type per 10 minutes, so messages sent while limited don't spam the chat. Turns that fail before any tool call still count: the session that received the message claims the turn by its transcript.

### Fixed

- **Stuck progress after an API error**: Claude Code fires `StopFailure` instead of `Stop` on a failed turn, so the progress message kept its Stop button and the typing daemon kept running. The failure hook now collapses and cleans up like `Stop`.

## v2.7.0

Bot API 10.2/10.3 features (Stop button, embedded media, compact tables, disabled buttons, thinking drafts) and the upstream v0.0.7 reliability fixes.

### Added

- **Stop a running turn from Telegram**: the live progress message carries a `⏹ Stop` button; draft-mode progress uses the native draft Stop button (Bot API 10.3 `can_stop` + `stopped_message_generation`). Either sends Escape to the owning session's tmux pane (recorded by the hooks when they claim the turn) and collapses the trace as `⏹ Stopped after N steps`. Outside tmux the user gets "Can't stop".
- **Files embedded in rich replies** (Bot API 10.2/10.3): with `format: "markdown"`, `reply` files ride inside the same rich message as `f1…fN` via `InputRichMessageMedia` (multipart upload) — 2+ photos/videos become one `<tg-collage>`, other files follow as media blocks, and `![caption](tg://photo?id=f1)` places one inline (the scheme is corrected per file type). Falls back to separate messages if the embed is rejected. Replaces the `curl sendMediaGroup` workaround in the MCP instructions.
- **Compact tables** (Bot API 10.3): GFM tables on the rich path are rewritten to `<table compact>` with column alignment, so more fits on a phone.
- **Expandable quotes on the rich path**: `>!` quotes now render as `<blockquote expandable>` in rich messages and rich edits too (previously only the MarkdownV2 fallback understood them).
- **Answered keyboards stay visible** (Bot API 10.3 disabled buttons): tapping a `reply` button disables the whole keyboard and marks the chosen button `✓` instead of removing it; servers without disabled buttons still get the keyboard removed.
- **Thinking block in draft progress** (Bot API 10.2): rich drafts show completed steps as a blockquote and the in-flight tool in the native animated `<tg-thinking>` block (`Thinking…` between tools).

### Changed

- **State dir**: server, hooks and both skills resolve `TELEGRAM_STATE_DIR`, then `$CLAUDE_CONFIG_DIR/channels/telegram`, then `~/.claude/channels/telegram`. The skills previously hardcoded the default path, so a custom state dir silently ignored pairing and allowlist edits (upstream #1424).
- **Embedded prompts**: MCP instructions and tool descriptions cover Stop, embedded media, compact tables, `>!` on both paths and disabled keyboards; skills use the plugin's real `/claude-telegram-companion:*` command names and `access set` documents `permissionApprovers`; `/help` mentions Stop.

### Fixed

- **Self-termination ~5s after launch**: the orphan watchdog's `ppid` check misfired when the `bun run` wrapper exited during startup. Stdin closing is the only shutdown signal now (upstream #1424).
- **MCP handshake corrupted by `bun install` output**: the start script sends install output to stderr instead of the JSON-RPC stdout (upstream #1424).
- **PID reuse in the poll lock**: a recycled PID no longer passes as a live leader; the holder must still be a `server.ts` process (`ps -o args=`), else followers would wait forever and nothing would poll.
- **In-flight-only trace**: if the turn ends while the only step is still in flight, that step is folded into the final collapsed trace instead of deleting the progress message.
- **Trace ownership**: only the session whose transcript contains the inbound `<channel chat_id=…>` block claims a turn, and a follow-up message mid-turn no longer resets the running trace.
- **Draft progress layout**: completed steps render one per line (markdown quote lines used to soft-wrap into one).

## v2.6.0

Persistent tool-call checklist, automatic progress (no `ack` round trip), rich edits, and hook fast-path fixes.

### Added

- **Persistent progress tracking** (new default, `progress.streamMode: "message"`): the first tool call sends one silent message (`disable_notification`) that is edited in place as a quiet HTML blockquote — ✓ lines for completed tools, ▸ for the in-flight one, `×N` counters for repeats. When the turn ends it collapses into an expandable blockquote summary (`Ran N steps · 42s`) and stays in chat history as background tracking info. Works in groups, unlike drafts. `"draft"` remains available as opt-in; the legacy `"edit"` value maps to `"message"`.
- **Automatic progress start**: the server writes the hook coordination file on every inbound message, so progress tracking and typing begin without Claude calling `ack` first — saving a full model round trip per message. `ack` is now only an explicit typing signal.
- **`Stop` hook**: finalizes and cleans up progress when the turn ends even if no reply was sent (same-session guard), replacing reliance on short staleness windows.
- **Rich edits for `edit_message`**: `format: "markdown"` tries `editMessageText` + `rich_message` (32K, native markdown) before the MarkdownV2 fallback (4K).

### Changed

- **PostToolUse hook gating**: hooks now only spawn when a Telegram turn is actually active (`telegram-active.json` gate) instead of on every tool call in every session on the machine.
- **Draft finalization** moved to PreToolUse of `reply`/`send` and now posts the collapsed expandable-blockquote history (silent) instead of a quoted list.
- **Context staleness** window raised from 120s to 30 minutes and PreToolUse refreshes it, so single tool calls longer than 2 minutes (Agent, long Bash) no longer lose progress tracking; the daemon lifetime is 30 minutes and it also exits when the active context is torn down.
- **Command sync** (`SessionStart`) skips the Telegram round-trip when the command list is unchanged since the last successful sync, and one failing chat id no longer aborts syncing the remaining chats.

### Fixed

- **Empty-progress stub**: a progress message whose only entry was still in flight when the reply landed is deleted instead of left stale.
- **MCP instructions**: progress description, `edit_message` rich-edit capability, and removal of the stale "edit_message is MarkdownV2-only" note.

## v2.5.0

`sendRichMessage` support (Bot API 10.1) and Bot API 9.4 button field fixes.

### Added

- **`sendRichMessage` (Bot API 10.1)**: `format: "markdown"` now tries `sendRichMessage` first — sends raw markdown directly to Telegram with 32K char limit (8x MarkdownV2). Falls back to MarkdownV2 on older servers. Latches off permanently on capability errors to avoid repeated roundtrips. Inspired by [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent).
- **Rich progress drafts**: Typing daemon now streams progress via `sendRichMessageDraft` (Bot API 10.1) with native markdown formatting — bold in-progress tool, blockquote container. Falls back to `sendMessageDraft` (HTML) then edit mode.

### Removed

- **`telegram-markdownv2` skill**: Obsolete with `sendRichMessage`. sendMediaGroup instructions moved to MCP server instructions.

### Fixed

- **Button `style` field**: Corrected from hallucinated `background_color` (hex string) to the real Bot API 9.4 `style` field (`"primary"`, `"success"`, `"danger"`).
- **Button `icon_custom_emoji_id`**: Corrected from hallucinated `custom_emoji_id` to the real Bot API 9.4 field name.
- **MCP instructions**: Updated to reflect native table/header support, 32K char limit, and `sendRichMessage` as primary path. Removed stale "no tables" guidance.

## v2.4.0

Telegram Bot API 9.3–9.5 rich-text, streaming, and styling support. Bumps `grammy` to `^1.44.0` for typed access to the new methods.

### Added

- **Native streaming progress** via `sendMessageDraft` (Bot API 9.5+). In private chats the progress indicator now streams as a flicker-free draft that auto-clears when the real reply lands, replacing the edit-based approach. Configurable with `progress.streamMode` (`"draft"` default, `"edit"` to force the legacy behavior); groups and older servers fall back to editing automatically.
- **Richer `format: "markdown"`**: spoilers (`||text||`), native blockquotes (`> line`), expandable/collapsed blockquotes (start the first line with `>!`), and custom emoji (`![glyph](tg://emoji?id=<id>)`) — on top of the existing bold/italic/strike/code/link support.
- **Inbound formatting preserved**: incoming Telegram message entities (bold, italic, underline, strikethrough, spoiler, code, pre, links, quotes, custom-emoji glyphs) are reconstructed into markdown before relaying to Claude, instead of being flattened to plain text.
- **Inline button styling**: `reply` buttons accept optional `style` and `icon_custom_emoji_id` (Bot API 9.4).

### Changed

- MarkdownV2 helpers factored into `markdown.ts` with a `bun test` suite (`markdown.test.ts`).

## v2.3.1

### Fixed

- Startup queue replay race condition: `queueReplayPending()` fired immediately after `mcp.connect()`, before Claude Code's channel notification handler was ready. Notifications were written to the stdio pipe (promise resolved, files moved to `delivered/`), but Claude never surfaced them. Added a 5-second delay to the initial replay so the notification handler has time to initialize.

## v2.0.0

Decoupled fork. The plugin now hosts its own Telegram MCP server and no longer depends on `telegram@claude-plugins-official`.

### Breaking

- Skill namespace: `/telegram:access` → `/claude-telegram-companion:access`. Same for `/telegram:configure`.
- Voice transcription via `transcribe` skill removed. Voice messages now flow through the embedded server's `attachment_kind: voice` meta.
- Disable `telegram@claude-plugins-official` to avoid two pollers competing for the bot token.

### Added (cherry-picked PRs from anthropics/claude-plugins-official)

| PR | Summary |
| --- | --- |
| #976 | Retry polling on transient network errors; fail fast on permanent (e.g. invalid token) |
| #1515 | Optional poll-loop heartbeat file (`TELEGRAM_PLUGIN_HEARTBEAT`) |
| #1374 | Atomic poll lock with follower mode for multi-session setups |
| #980 | Photo download hardening: empty-array guard, HTTP status check, size limit |
| #1322 | Persist inbound messages before notifying Claude; replay on restart |
| #1560 | 15s retry tick for pending notifications between sessions |
| #978 | Allowlist enforcement on `/start`, `/help`, `/status` |
| #1217 | `permissionApprovers` config to scope permission relays |
| #1570 | Plain-text fallback when MarkdownV2/HTML parse fails |
| #1410 | `format: "markdown"` with GFM auto-escape |
| #1285 | Reply-to message context in inbound meta |
| #1504 | `.ogg`/`.opus`/`.oga` routed as voice notes |
| #1003 | `channel_post` support for bot-to-bot communication |
| #1325 | Forum-supergroup topic round-trip via `message_thread_id` |
| #1491 | Inline keyboard buttons on `reply` tool with callback round-trip |
| #1179 | Wildcard `'*'` group policy |
| #1239 | Default Claude Code skills in bot command menu |

### Stability patches

- `process.stdout` error listener (prevents broken-pipe crashes)
- `mcp.onerror` handler (catches transport-level errors)
- `.catch()` on fire-and-forget `mcp.notification()` calls

### Companion changes

- New `skills/access/` and `skills/configure/` ported from upstream and namespaced
- Hook scripts updated to recognize `mcp__plugin_claude-telegram-companion_telegram__*` tool names

## v1.x

See git log on `main` for v1.0.0 → v1.1.0 history.

[#976]: https://github.com/anthropics/claude-plugins-official/pull/976
[#978]: https://github.com/anthropics/claude-plugins-official/pull/978
[#980]: https://github.com/anthropics/claude-plugins-official/pull/980
[#1003]: https://github.com/anthropics/claude-plugins-official/pull/1003
[#1179]: https://github.com/anthropics/claude-plugins-official/pull/1179
[#1217]: https://github.com/anthropics/claude-plugins-official/pull/1217
[#1239]: https://github.com/anthropics/claude-plugins-official/pull/1239
[#1285]: https://github.com/anthropics/claude-plugins-official/pull/1285
[#1322]: https://github.com/anthropics/claude-plugins-official/pull/1322
[#1325]: https://github.com/anthropics/claude-plugins-official/pull/1325
[#1374]: https://github.com/anthropics/claude-plugins-official/pull/1374
[#1410]: https://github.com/anthropics/claude-plugins-official/pull/1410
[#1491]: https://github.com/anthropics/claude-plugins-official/pull/1491
[#1504]: https://github.com/anthropics/claude-plugins-official/pull/1504
[#1515]: https://github.com/anthropics/claude-plugins-official/pull/1515
[#1560]: https://github.com/anthropics/claude-plugins-official/pull/1560
[#1570]: https://github.com/anthropics/claude-plugins-official/pull/1570
