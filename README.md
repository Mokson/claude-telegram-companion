# claude-telegram-companion

Standalone Telegram channel for [Claude Code](https://claude.com/code). Self-hosted MCP server with built-in access control, live progress tracking, and reliability hardening.

<img src="assets/progress.gif" width="320" alt="Live progress tracking" />

## Features

- Self-hosted MCP server (no dependency on `telegram@claude-plugins-official`)
- Pairing-based access control with allowlists, group, and channel policies
- Starts only in sessions that load it as a channel (`--channels` or `--dangerously-load-development-channels` naming this plugin); seats, `claude -p`, IDE and app sessions spawn no server. `TELEGRAM_CHANNEL_ONLY=0` starts it everywhere, with outbound tools outside the channel session
- Atomic poll lock with follower mode for multi-session setups
- Persistent inbound queue with replay on restart
- Lean MCP surface: about 1.1K tokens of instructions and tool schemas in a channel session, about 750 in sessions without the channel (budget held by `surface.test.ts`)
- Rich messages from markdown, the default format (Bot API 10.1+, 32K): headers, lists, compact tables, `<details>`, expandable quotes via `>!`, spoilers, custom emoji; MarkdownV2 fallback with automatic escaping
- Files embedded in the reply's rich message (photos/videos as a collage, documents and audio as media blocks); separate messages on the fallback path
- Inbound formatting preserved: user spoilers, quotes, code, and links are reconstructed from Telegram entities before reaching Claude
- Inline keyboards (Bot API 9.4 styles / custom emoji) that stay visible, disabled, with the answer marked ✓ after a tap; buttons inside the rich message text (`[Label](tg://button?data=..)`), disabled the same way; `force_reply`; reply-to context (including rich messages and the quoted part), forum supergroup topics, channel posts
- Per-session DM topics: with topic mode enabled for the bot in @BotFather (getMe reports `has_topics_enabled`), each channel session gets its own topic in the private chat, named after its project directory (`app`, `app (2)` for a second session). A message in a topic reaches that session; progress, Stop and replies stay in it. A topic whose session is gone gets a "session isn't running" notice and the message waits in its inbox for the next session on that project. Main-chat messages still go to the polling leader
- Times in notices (usage-limit reset, login expiry) render in the reader's local time zone (Bot API date_time entities)
- Live progress UX: persistent tool-call tracker edited in place (quiet blockquote, silent send) that collapses into an expandable summary when the turn ends; optional draft streaming with a native thinking block; opt-in per-chat skill command menus; typing keepalive
- `⏹ Stop` button on the progress message (and native Stop on drafts) interrupts the running Claude turn — requires the session to run in tmux
- Terminal commands from Telegram: `/stop`, `/clear`, `/compact [instructions]`, `/context`, `/cost`, `/usage`, `/model <name>`, `/effort <level>` are typed into the session's tmux pane by the server, without a Claude turn, so they also work at a usage limit or with a full context. Output (`/context`, `/cost` and `/usage` panels, model and effort confirmations) comes back to the chat. Refused while a turn is running or a terminal dialog is open. DM-allowlisted senders only
- API failure notice: when a rate limit, overload, or auth error ends the turn before Claude can reply, the chat gets a `⚠️ Can't reply` message with Claude Code's error line (including the reset time); one notice per error type per 10 minutes. Needs Claude Code with the `StopFailure` hook

## Install

```bash
/plugin marketplace add Mokson/claude-telegram-companion
/plugin install claude-telegram-companion@claude-telegram-companion
```

Disable the official plugin if previously enabled:

```bash
/config
# set telegram@claude-plugins-official to disabled
```

## Setup

Create a bot via [@BotFather](https://t.me/BotFather) and store its token:

```bash
mkdir -p ~/.claude/channels/telegram
echo 'TELEGRAM_BOT_TOKEN=123456:AAH...' > ~/.claude/channels/telegram/.env
chmod 600 ~/.claude/channels/telegram/.env
```

Pair your Telegram account:

1. DM the bot — you receive a 6-character code.
2. In Claude Code, run `/claude-telegram-companion:access pair <code>`.
3. Send a message. Claude replies.

## Configuration

State lives in `~/.claude/channels/telegram/access.json`. Manage via the `access` skill:

| Command | Purpose |
| --- | --- |
| `/claude-telegram-companion:access pair <code>` | Approve a pending pairing |
| `/claude-telegram-companion:access allow <user-id>` | Add a user to the allowlist |
| `/claude-telegram-companion:access group add <chat-id>` | Enable a group |
| `/claude-telegram-companion:access set ackReaction 👀` | Set ack reaction emoji |

The bot's `/` command menu is yours to set in BotFather (`/setcommands`); the plugin leaves it alone. To replace it with your installed skills for allowlisted chats, set `"commands": { "sync": true }` in `~/.claude/channels/telegram/command-config.json` (see `config/command-config.example.json`); the menu syncs at session start and hides the BotFather menu for those chats.

Optional environment variables:

| Variable | Purpose |
| --- | --- |
| `TELEGRAM_STATE_DIR` | Override the state dir (default `$CLAUDE_CONFIG_DIR/channels/telegram/`, else `~/.claude/channels/telegram/`) |
| `TELEGRAM_PLUGIN_HEARTBEAT` | Path to write a unix-timestamp heartbeat for external watchdogs |
| `TELEGRAM_STUCK_AFTER_SEC` | Seconds before an unanswered message triggers the stuck-session notice with the tmux pane tail (default `180`, `0` disables) |
| `TELEGRAM_SESSION_TOPICS=0` | Turn off per-session DM topics even when the bot has topic mode on |
| `TELEGRAM_ACCESS_MODE=static` | Snapshot access at boot (no runtime mutation) |
| `TELEGRAM_AUTH_EXPIRES_AT` | Claude Code login expiry (e.g. `2027-10-09`), for a `claude setup-token` token. Allowlisted users get a DM from 3 days out. Without it, the OAuth refresh token's expiry in `.credentials.json` is used |

## License

Apache-2.0. The MCP server is forked from [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official) under Apache-2.0; companion skills, hooks, and scripts inherit the same license for consistency.
