import { writeFileSync } from 'fs'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { eligibleApprovers, expandedText, mayAnswer, PermissionRequests, PERMISSION_TTL_MS } from './permissions.ts'
import { FakeTelegram, Session, tempDir, until } from './test/harness.ts'

const APPROVER = 11, MEMBER = 22, UNPAIRED_APPROVER = 33, STRANGER = 44
const GROUP = { id: -100, type: 'supergroup', title: 'G' }
const dm = (id: number | string) => ({ user_id: String(id), chat_id: String(id), chat_type: 'private' })
const details = { tool_name: 'Bash', description: 'd', input_preview: '{}' }

describe('who may answer', () => {
  const paired = { dmPolicy: 'pairing', allowFrom: ['11', '22'] }
  test('an empty or absent list means every paired user', () => {
    expect(eligibleApprovers(paired)).toEqual(['11', '22'])
    expect(eligibleApprovers({ ...paired, permissionApprovers: [] })).toEqual(['11', '22'])
  })
  test('a list narrows paired users and never adds to them', () => {
    expect(eligibleApprovers({ ...paired, permissionApprovers: ['11', '33'] })).toEqual(['11'])
    expect(eligibleApprovers({ ...paired, permissionApprovers: ['33'] })).toEqual([])
    expect(eligibleApprovers({ ...paired, permissionApprovers: [11] })).toEqual(['11'])
  })
  test('a paired id must be a string, as at the inbound gate', () => {
    expect(eligibleApprovers({ dmPolicy: 'pairing', allowFrom: [11] as never, permissionApprovers: [11] })).toEqual([])
  })
  test('groups and a disabled bot have no approvers', () => {
    expect(eligibleApprovers({ ...paired, allowFrom: ['11', '-100'] })).toEqual(['11'])
    expect(eligibleApprovers({ ...paired, dmPolicy: 'disabled' })).toEqual([])
    expect(mayAnswer(paired, { user_id: '11', chat_id: '-100', chat_type: 'supergroup' })).toBe(false)
  })
})

describe('one request', () => {
  const setup = () => {
    let now = 0
    const access = { dmPolicy: 'allowlist', allowFrom: ['11', '22'] }
    const requests = new PermissionRequests(() => access, () => now)
    requests.open('abcde', details)
    return { access, requests, at: (t: number) => { now = t } }
  }
  test('is refused once expired', () => {
    const { requests, at } = setup()
    at(PERMISSION_TTL_MS - 1)
    expect(requests.details('abcde', dm(11))).toMatchObject(details)
    at(PERMISSION_TTL_MS)
    expect(requests.details('abcde', dm(11))).toBe('expired')
    expect(requests.decide('abcde', dm(11), async () => { throw new Error('sent') })).toBe('expired')
    expect(requests.anyOpen()).toBe(false)
  })
  test('takes one answer while the first is still being sent', async () => {
    const { requests } = setup()
    let sent = 0, release = () => {}
    const send = () => { sent++; return new Promise<void>(r => { release = r }) }
    const first = requests.decide('abcde', dm(11), send)
    expect(requests.decide('abcde', dm(22), send)).toBe('sending')
    release()
    await first
    expect(requests.decide('abcde', dm(22), send)).toBe('answered')
    expect(sent).toBe(1)
  })
  test('a repeated request does not reopen an answered one', async () => {
    const { requests } = setup()
    await requests.decide('abcde', dm(11), async () => {})
    const seen = requests.count
    expect(requests.open('abcde', details)).toBe(false)
    expect(requests.count).toBe(seen)
    expect(requests.details('abcde', dm(11))).toBe('answered')
  })
  test('stays answerable when sending fails', async () => {
    const { requests } = setup()
    await expect(requests.decide('abcde', dm(11), async () => { throw new Error('pipe') }) as Promise<void>).rejects.toThrow('pipe')
    await requests.decide('abcde', dm(11), async () => {})
    expect(requests.details('abcde', dm(11))).toBe('answered')
  })
})

test('long details fit one Telegram message and keep the answer line', () => {
  const text = expandedText('abcde', { ...details, input_preview: 'x'.repeat(5000) })
  expect(`${text}\n\n✅ Allowed`.length).toBeLessThanOrEqual(4096)
  expect(text).toEndWith('Or reply: yes abcde / no abcde')
  for (const pad of ['', 'x']) expect(expandedText('abcde', { ...details, input_preview: pad + '😀'.repeat(3000) }).isWellFormed()).toBe(true)
  expect(expandedText('abcde', details)).not.toContain('cut')
})

describe('server', () => {
  let telegram: FakeTelegram, tmp: ReturnType<typeof tempDir>, sessions: Session[]
  beforeEach(() => { telegram = new FakeTelegram(); tmp = tempDir(); sessions = [] })
  afterEach(async () => { for (const s of sessions) await s.stop(); telegram.stop(); tmp.remove() })
  const start = async (env?: Record<string, string>) => {
    const s = await Session.start(telegram, tmp.dir, env)
    sessions.push(s)
    return s
  }
  const notices = () => telegram.of('sendMessage').filter(c => c.text.startsWith('🔐')).map(c => Number(c.chat_id)).sort()
  const limited = { allowFrom: ['11', '22'], permissionApprovers: ['11', '33'], groups: { '-100': { requireMention: false, allowFrom: [] } } }

  test('only a paired approver is notified, sees details and answers', async () => {
    tmp.access(limited)
    const s = await start()
    await s.ask('abcde')
    await until(() => notices().length > 0, 'the notice')
    for (const user of [MEMBER, UNPAIRED_APPROVER, STRANGER]) {
      expect(await telegram.tap(user, 'perm:more:abcde')).toBe('Not authorized.')
      expect(await telegram.tap(user, 'perm:allow:abcde')).toBe('Not authorized.')
      await telegram.text(user, 'yes abcde')
    }
    // The same answer for a request that exists and one that doesn't.
    await telegram.text(MEMBER, 'yes zzzzz')
    const [known, unknown] = telegram.of('sendMessage').filter(c => c.chat_id === String(MEMBER)).map(c => c.text)
    expect(known).toStartWith('Not authorized.')
    expect(unknown).toBe(known)
    expect(await telegram.tap(APPROVER, 'perm:allow:abcde', {}, GROUP)).toBe('Not authorized.')
    await telegram.text(APPROVER, 'yes abcde', {}, GROUP)
    await until(() => s.chat.length > 0, 'the group message as ordinary chat')
    expect(s.chat).toEqual([{ content: 'yes abcde' }])
    expect(s.decisions).toEqual([])
    expect(JSON.stringify(telegram.calls)).not.toContain('secret-command')

    await telegram.tap(APPROVER, 'perm:more:abcde')
    expect(telegram.of('editMessageText').map(c => [c.chat_id, c.text.includes('secret-command')])).toEqual([[APPROVER, true]])
    expect(await telegram.tap(APPROVER, 'perm:allow:abcde')).toBe('✅ Allowed')
    expect(notices()).toEqual([APPROVER])
    expect(s.decisions).toEqual([{ request_id: 'abcde', behavior: 'allow' }])
  }, 30_000)

  test('without a list every paired user can answer, and only the first answer counts', async () => {
    tmp.access({ allowFrom: ['11', '22'] })
    const s = await start()
    await s.ask('abcde')
    await until(() => notices().length === 2, 'both notices')
    await telegram.text(MEMBER, 'No ABCDE')
    await until(() => s.decisions.length > 0, 'the decision')
    expect(await telegram.tap(APPROVER, 'perm:allow:abcde')).toBe('Already answered.')
    expect(await telegram.tap(APPROVER, 'perm:more:abcde')).toBe('Already answered.')
    await telegram.text(APPROVER, 'yes abcde')
    expect(telegram.of('sendMessage').at(-1)).toMatchObject({ chat_id: '11', text: 'Already answered.' })
    expect(await telegram.tap(APPROVER, 'perm:allow:zzzzz')).toContain('no such request')
    // Names no request (as after a restart): explained, never a chat message.
    await telegram.text(APPROVER, 'no sorry')
    expect(telegram.of('sendMessage').at(-1)?.text).toContain('no such request')
    expect(s.chat).toEqual([])
    expect(s.decisions).toEqual([{ request_id: 'abcde', behavior: 'deny' }])
  }, 30_000)

  test('a user removed after the notice went out is refused', async () => {
    tmp.access({ allowFrom: ['11', '22'] })
    const s = await start()
    await s.ask('abcde')
    await until(() => notices().length === 2, 'both notices')
    tmp.access(limited)
    expect(await telegram.tap(MEMBER, 'perm:allow:abcde')).toBe('Not authorized.')
    tmp.access({ allowFrom: ['22'] })
    expect(await telegram.tap(APPROVER, 'perm:allow:abcde')).toBe('Not authorized.')
    expect(s.decisions).toEqual([])
  }, 30_000)

  test('the stuck-session notice shows the terminal only to those who may answer', async () => {
    tmp.access(limited)
    const s = await start({ TMUX_PANE: '%1', TELEGRAM_STUCK_AFTER_SEC: '0.3' })
    const stuck = async (user: number) => {
      await telegram.text(user, 'hello')
      const seen = await until(() => telegram.of('sendMessage').find(c => c.chat_id === String(user) && c.text?.includes('looks stuck')), 'the notice')
      telegram.calls = []
      return seen.text.includes('terminal-output')
    }
    expect(await stuck(MEMBER)).toBe(true)
    await s.ask('abcde')
    await until(() => notices().length > 0, 'the request')
    expect(await stuck(MEMBER)).toBe(false)
    expect(await stuck(APPROVER)).toBe(true)
  }, 30_000)

  test('a dialog on screen is hidden before its request arrives', async () => {
    tmp.access(limited)
    await start({ TMUX_PANE: '%1' })
// The relay's own captures (-J) come just before the dialog opens.
    writeFileSync(`${tmp.dir}/bin/tmux`, `#!/bin/sh
case "$*" in
  *-J*) echo loading ;;
  *) printf 'secret-command\\n❯ 1. Yes\\n  2. No\\n' ;;
esac
`)
    for (const user of [MEMBER, APPROVER]) {
      await telegram.text(user, '/cost')
      await until(() => telegram.of('sendMessage').some(c => c.chat_id === String(user)), 'the refusal')
    }
    const shown = (user: number) => telegram.of('sendMessage').find(c => c.chat_id === String(user))!.text.includes('secret-command')
    expect([shown(MEMBER), shown(APPROVER)]).toEqual([false, true])
  }, 30_000)

  test('an answer in a session topic reaches that session once', async () => {
    telegram.topics = true
    tmp.access({ allowFrom: ['11'] })
    const leader = await start()
    await until(() => telegram.of('createForumTopic').length === 1, 'the first topic')
    const other = await start({ CLAUDE_PROJECT_DIR: `${tmp.dir}/other` })
    await until(() => /session topic 11#702/.test(other.stderr), 'the second topic')
    await other.ask('abcde')
    const notice = await until(() => telegram.of('sendMessage').find(c => c.text.startsWith('🔐')), 'the notice')
    expect(notice.message_thread_id).toBe(702)
    const inTopic = { message_thread_id: 702, is_topic_message: true }
    await telegram.tap(APPROVER, 'perm:allow:abcde', inTopic)
    await telegram.tap(APPROVER, 'perm:deny:abcde', inTopic)
    await telegram.text(APPROVER, 'no abcde', inTopic)
    await until(() => telegram.of('sendMessage').some(c => c.text === 'Already answered.'), 'the last answer to be handled')
    expect(other.decisions).toEqual([{ request_id: 'abcde', behavior: 'allow' }])
    expect(leader.decisions).toEqual([])
  }, 40_000)
})
