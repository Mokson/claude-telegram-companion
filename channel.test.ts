import { test, expect } from 'bun:test'
import { isChannelCommand, isClaudeCommand } from './channel.ts'

test('a claude command line loading this plugin as a channel is a channel session', () => {
  expect(isChannelCommand('claude --dangerously-load-development-channels plugin:claude-telegram-companion@claude-telegram-companion --model opus')).toBe(true)
  expect(isChannelCommand('claude --channels=plugin:claude-telegram-companion@claude-telegram-companion')).toBe(true)
})

test('other command lines are not', () => {
  expect(isChannelCommand('claude --output-format stream-json --verbose')).toBe(false)
  expect(isChannelCommand('claude --channels plugin:other@market')).toBe(false)
  expect(isChannelCommand('bun run --cwd /x/claude-telegram-companion/3.1.0 start')).toBe(false)
})

// The probe decides at the nearest claude, so a tmux server whose command
// line launched the channel session must not count as claude.
test('only claude processes are claude', () => {
  expect(isClaudeCommand('/opt/node/24/bin/claude --output-format stream-json')).toBe(true)
  expect(isClaudeCommand('node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js')).toBe(true)
  expect(isClaudeCommand('tmux new-session -d -s telegram claude --dangerously-load-development-channels plugin:claude-telegram-companion@x')).toBe(false)
  expect(isClaudeCommand('bun run --cwd /x/claude-telegram-companion start')).toBe(false)
})
