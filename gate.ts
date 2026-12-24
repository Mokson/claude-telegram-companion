#!/usr/bin/env bun
// Runs before server.ts, which starts only if this exits 0. Sessions without
// the channel loaded (seats, `claude -p`, IDE and app sessions) never receive
// a message, so they get an idle connection here in place of the server and
// its Bot API client. If the ancestry can't be read, the server starts.
// TELEGRAM_CHANNEL_ONLY=0 starts it in every session (outbound tools only
// outside the channel session).
import { spawnSync } from 'child_process'
import { probeChannelSession } from './channel.ts'
import { failStart, idle } from './handshake.ts'

if (process.env.TELEGRAM_CHANNEL_ONLY !== '0' && probeChannelSession() === false) {
  process.stderr.write('telegram channel: off in this session (no --channels flag naming this plugin)\n')
  await idle()
}

// stdout carries the MCP connection, so install output goes to stderr.
const install = spawnSync(process.execPath, ['install', '--no-summary'], { cwd: import.meta.dir, stdio: ['ignore', 2, 2], timeout: 5 * 60_000 })
if (install.status !== 0) {
  await failStart(`dependency install failed (${install.error?.message ?? `exit ${install.status}`}). Run \`bun install\` in ${import.meta.dir}, then reconnect in /mcp.`)
}
