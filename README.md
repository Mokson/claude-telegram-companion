# claude-telegram-companion

A self-hosted Telegram channel for [Claude Code](https://claude.com/code). You message a Telegram bot, and Claude Code replies in the chat while it shows its tool calls live. The plugin runs its own MCP server, with access control and recovery after restarts. It does not need `telegram@claude-plugins-official`.

<img src="assets/progress.gif" width="320" alt="Live progress tracking" />

## Install

Add the marketplace and install the plugin:

```bash
/plugin marketplace add Mokson/claude-telegram-companion
/plugin install claude-telegram-companion@claude-telegram-companion
```

If `telegram@claude-plugins-official` is enabled, disable it in `/config`. Two Telegram servers compete for the same bot, and inbound messages can drop.

## Set up the bot

1. Create a bot with [@BotFather](https://t.me/BotFather), and copy its token.
2. Store the token:

   ```bash
   mkdir -p ~/.claude/channels/telegram
   echo 'TELEGRAM_BOT_TOKEN=123456:AAH...' > ~/.claude/channels/telegram/.env
   chmod 600 ~/.claude/channels/telegram/.env
   ```

3. Start Claude Code with the plugin loaded as a channel. Run it inside tmux if you want the Stop button and the terminal commands:

   ```bash
   claude --dangerously-load-development-channels plugin:claude-telegram-companion@claude-telegram-companion
   ```

4. Send the bot a direct message. The bot answers with a 6-character pairing code.
5. In Claude Code, run `/claude-telegram-companion:access pair <code>`.

The setup is complete when you send the bot a message and Claude replies.

The server starts only in a session that loads the plugin with `--channels` or `--dangerously-load-development-channels`. In other sessions, such as `claude -p`, IDE, and app sessions, the bot is off: `/mcp` lists the server as connected, with no tools. To start it in every session, set `TELEGRAM_CHANNEL_ONLY=0`. Sessions outside the channel then get the outbound tools only.

### If the server doesn't start

Open `/mcp` and select the server:

| `/mcp` shows | Meaning |
| --- | --- |
| Connected, no tools | The bot is off in this session. Start Claude Code with the command in step 3. |
| `no bot token` | Do step 2, then select **Reconnect**. |
| `Telegram rejected the bot token` | Get the current token from @BotFather, do step 2 again, then select **Reconnect**. |
| `dependency install failed` | Run `bun install` in the folder that the message names, then select **Reconnect**. |
| `ENOENT` or `Executable not found` for `bun` | [Bun](https://bun.sh) isn't installed, or isn't on the `PATH` of Claude Code. |
| `Connection closed` | The server crashed, or Telegram rejected the token later than 3 seconds after the start. Run `claude --debug` with the same flags and read the log in `~/.claude/debug/`. |
| `Skipping connection (recent failure cached …)` | An earlier start failed, and Claude Code waits 15 minutes. Fix the cause, then select **Reconnect**. |

## Features

**Messages**

- Replies are rich messages built from markdown (Bot API 10.1+, up to 32K characters). They support headers, lists, compact tables, `<details>`, expandable quotes with `>!`, spoilers, and custom emoji. If a rich message fails, the reply falls back to MarkdownV2 with automatic escaping.
- Files go inside the rich message: photos and videos as a collage, documents and audio as media blocks. On the fallback path, each file is a separate message.
- Inbound formatting reaches Claude intact: spoilers, quotes, code, and links are rebuilt from Telegram entities.
- Inline keyboards (Bot API 9.4 styles and custom emoji) stay visible after a tap. The buttons turn inactive, and a ✓ marks the answer. Buttons inside the message text (`[Label](tg://button?data=..)`) behave the same way.
- Claude can ask for a typed answer with `force_reply`, and it sees the message you reply to, including the part you quote.
- Groups, forum supergroup topics, and channel posts are supported.
- Times in notices, such as a usage-limit reset or a login expiry, show in the reader's local time zone.

**Progress and control**

- The tool calls of a turn show live in one quiet message, edited in place. When the turn ends, the message collapses into an expandable summary, such as `Ran 6 steps · 42s`. To change this behaviour, see [Progress settings](#progress-settings).
- A `⏹ Stop` button under the progress message interrupts the running turn. Draft progress uses Telegram's own Stop button. Both need the session to run in tmux.
- Terminal commands typed in Telegram go straight to the session's tmux pane, without a Claude turn: `/stop`, `/clear`, `/compact [instructions]`, `/context`, `/cost`, `/usage`, `/model <name>`, `/effort <level>`. They work at a usage limit or with a full context, and their output comes back to the chat.
- The server refuses terminal commands while a turn runs or a terminal dialog is open. Only senders on the direct-message allowlist can use them.
- When a rate limit, an overload, or an auth error ends a turn before Claude replies, the chat gets a `⚠️ Can't reply` message. It quotes Claude Code's error line, which includes the reset time. The chat gets one notice per error type per 10 minutes. This needs a Claude Code version with the `StopFailure` hook.
- The bot shows typing while Claude works.

**Sessions and reliability**

- Each channel session gets its own topic in your private chat with the bot. The topic takes the name of the project directory: `app`, then `app (2)` for a second session. This needs topic mode on for the bot in @BotFather.
- A message in a topic reaches that session, and its progress, Stop button, and replies stay in the topic. Messages in the main chat go to the polling leader.
- If the session of a topic is gone, the topic gets a "session isn't running" notice. The message waits for the next session on that project.
- If you turn topic mode off in @BotFather, or delete a topic, replies meant for the topic go to the main chat. When the bot next starts with topic mode off, messages still queued for topics reach Claude in the main chat.
- One session polls Telegram at a time, with an atomic poll lock. Other sessions run as followers.
- Inbound messages are queued on disk, and the server replays them after a restart.
- The MCP instructions and tool schemas take about 1.1K tokens in a channel session and about 750 tokens elsewhere. `surface.test.ts` holds this budget.

**Access**

- New users pair with a code. Allowlists and policies cover direct messages, groups, and channels. See [Access](#access).

## Configuration

All state lives in `~/.claude/channels/telegram/`, unless `TELEGRAM_STATE_DIR` names another directory.

### Access

`access.json` holds the access state. Change it with the `access` skill:

| Command | Purpose |
| --- | --- |
| `/claude-telegram-companion:access pair <code>` | Approve a pending pairing |
| `/claude-telegram-companion:access allow <user-id>` | Add a user to the allowlist |
| `/claude-telegram-companion:access group add <chat-id>` | Enable a group |
| `/claude-telegram-companion:access set ackReaction 👀` | Set the emoji the bot reacts with when a message arrives |

[ACCESS.md](ACCESS.md) describes every policy and setting.

### Progress settings

Set these under `"progress"` in `command-config.json`. [config/command-config.example.json](config/command-config.example.json) shows the full file.

| Key | Default | Effect |
| --- | --- | --- |
| `statusUpdates` | `true` | `false` turns off the live tool-call display. |
| `streamMode` | `"message"` | `"message"` edits one progress message in place, and the summary stays in the chat. `"draft"` streams the progress as a Telegram draft, which disappears when the reply arrives. The draft appears at the first tool call. A draft refreshes every 9 seconds. Telegram apps type out each new part of a draft; the Bot API has no way to turn that off. Telegram doesn't store drafts, so after you reopen the app the draft comes back on the next refresh. A draft replaces the typing indicator. Drafts work in private chats only, and groups always use `"message"`. |
| `draftTimer` | `false` | Draft mode only. `true` shows how long the running step has taken (`· 42s`). Telegram animates each change to a draft, and some apps re-type the whole draft, so the timer makes the draft re-type every refresh. |
| `richDrafts` | `false` | Draft mode only. `true` sends rich drafts (markdown, an animated thinking block). Telegram apps re-type a changed rich draft from the start, slowly, while a plain draft animates only the added characters. |
| `draftSummary` | `true` | Draft mode only. The reply carries the tool history as a collapsed quote at its end. `false` drops the history. |

A new message always shows a notification. The progress message is sent with `disable_notification`, which only mutes the sound and vibration.

To get one notification per turn and keep the tool history, set `"streamMode": "draft"`. A draft never notifies, and the history rides inside the reply. A reply in MarkdownV2 format, or a reply that fails, gets the history as a separate silent message.

### Command menu

You set the bot's `/` command menu in BotFather with `/setcommands`, and the plugin leaves it unchanged. To replace it with your installed skills in allowlisted chats, set `"commands": { "sync": true }` in `command-config.json`. The menu then syncs at session start, and those chats no longer see the BotFather menu.

### Environment variables

All of these are optional.

| Variable | Purpose |
| --- | --- |
| `TELEGRAM_STATE_DIR` | State directory. Default: `$CLAUDE_CONFIG_DIR/channels/telegram/`, else `~/.claude/channels/telegram/`. |
| `TELEGRAM_CHANNEL_ONLY=0` | Start the server in every session, including sessions without the channel. |
| `TELEGRAM_PLUGIN_HEARTBEAT` | Path where the server writes a Unix-timestamp heartbeat, for an external watchdog. |
| `TELEGRAM_STUCK_AFTER_SEC` | Seconds before an unanswered message gets a notice with the tail of the tmux pane. Default: `180`. `0` turns it off. |
| `TELEGRAM_SESSION_TOPICS=0` | Turn off per-session topics, even when the bot has topic mode on. |
| `TELEGRAM_ACCESS_MODE=static` | Read the access state once at startup, and ignore changes after that. |
| `TELEGRAM_AUTH_EXPIRES_AT` | Claude Code login expiry, such as `2027-10-09`, for a `claude setup-token` token. Allowlisted users get a message from 3 days before it. Without this variable, the server reads the expiry of the OAuth refresh token in `.credentials.json`. |

## License

Apache-2.0. The MCP server is forked from [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official) under Apache-2.0. The companion skills, hooks, and scripts use the same license.
