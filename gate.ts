#!/usr/bin/env bun
// Runs before `bun install` and server.ts. Sessions without the channel loaded
// (seats, `claude -p`, IDE and app sessions) never receive a message, so the
// server doesn't start there: a nonzero exit stops the start script and saves
// a bun process plus a Bot API client per session. If the ancestry can't be
// read, the server starts as before. TELEGRAM_CHANNEL_ONLY=0 starts it in
// every session (outbound tools only outside the channel session).
import { probeChannelSession } from './channel.ts'

if (process.env.TELEGRAM_CHANNEL_ONLY !== '0' && probeChannelSession() === false) {
  process.stderr.write('telegram channel: not loaded in this session (no --channels flag naming this plugin), not starting\n')
  process.exit(1)
}
