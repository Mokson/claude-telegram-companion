import { describe, expect, test } from 'bun:test'
import { createRequire } from 'module'

const { formatProgress, formatProgressMarkdown } = createRequire(import.meta.url)('./scripts/telegram-shared.cjs')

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
