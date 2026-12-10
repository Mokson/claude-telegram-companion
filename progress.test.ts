import { describe, expect, test } from 'bun:test'
import { createRequire } from 'module'

import { rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const { formatProgress, formatProgressMarkdown, claimAiAction, noteFlood } = createRequire(import.meta.url)('./scripts/telegram-shared.cjs')

// Telegram drops a draft whose re-sent content is unchanged after its 30s
// preview, so a long step must render differently on each refresh.
describe('draft step ticker', () => {
  const done = [{ label: 'Read a.ts' }]
  test('a long step renders differently on each refresh, a fresh one has no ticker', () => {
    expect(formatProgressMarkdown(done, 'Bash: npm test', 0)).not.toContain('·')
    expect(formatProgressMarkdown(done, 'Bash: npm test', 12)).toContain('<tg-thinking>Bash: npm test… · 12s</tg-thinking>')
    expect(formatProgressMarkdown(done, null, 95)).toContain('<tg-thinking>Thinking… · 1m 35s</tg-thinking>')
    expect(formatProgress(done, null, 20)).not.toBe(formatProgress(done, null, 29))
  })
  test('message mode (no step time) renders as before', () => {
    expect(formatProgress(done, null)).toBe('<blockquote>✓ Read a.ts</blockquote>')
  })
})

// Every topic session of a chat spends one Telegram draft/typing budget
// (20 calls / 5s); without the shared file N daemons hit FLOOD_WAIT.
describe('shared draft/typing budget', () => {
  const chat = -987654321
  const file = join(tmpdir(), `telegram-budget-${chat}.json`)
  test('caps a chat below Telegram\'s 5s window and honors a flood wait', () => {
    rmSync(file, { force: true })
    const now = 1_000_000
    const claimed = Array.from({ length: 20 }, (_, i) => claimAiAction(chat, now + i)).filter(Boolean).length
    expect(claimed).toBe(16)
    expect(claimAiAction(chat, now + 6000)).toBe(true)
    noteFlood(chat, 10, now + 6000)
    expect(claimAiAction(chat, now + 15000)).toBe(false)
    expect(claimAiAction(chat, now + 16500)).toBe(true)
    rmSync(file, { force: true })
  })
})
