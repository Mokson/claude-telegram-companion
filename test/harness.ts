// Runs the real server.ts against a fake Bot API and a fake Claude (an MCP
// client on stdio). State, temp and home are throwaway folders.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'

const ROOT = join(import.meta.dir, '..')
export type Call = { method: string; [key: string]: any }
export type Decision = { request_id: string; behavior: string }

export async function until<T>(get: () => T | undefined | false, what: string, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(20)) {
    const value = get()
    if (value) return value
  }
  throw new Error(`timed out waiting for ${what}`)
}

export class FakeTelegram {
  calls: Call[] = []
  topics = false
  rejectToken = false
  delay = 0
  private updates: Record<string, unknown>[] = []
  private updateId = 1
  private messageId = 100
  private handled = 0
  private server = Bun.serve({ port: 0, hostname: '127.0.0.1', idleTimeout: 0, fetch: req => this.answer(req) })
  get url() { return `http://127.0.0.1:${this.server.port}` }
  stop() { this.server.stop(true) }

  private async answer(req: Request): Promise<Response> {
    const method = new URL(req.url).pathname.split('/').pop()!
    // grammy gzips its request bodies.
    const raw = new Uint8Array(await req.arrayBuffer())
    const body = (raw.length ? JSON.parse(new TextDecoder().decode(raw[0] === 0x1f ? Bun.gunzipSync(raw) : raw)) : {}) as Record<string, any>
    if (this.delay) await Bun.sleep(this.delay)
    if (this.rejectToken) return Response.json({ ok: false, error_code: 401, description: 'Unauthorized' }, { status: 401 })
    const ok = (result: unknown) => Response.json({ ok: true, result })
    if (method === 'getMe') return ok({ id: 1, is_bot: true, first_name: 'Test', username: 'test_bot', has_topics_enabled: this.topics })
    if (method === 'getUpdates') {
      if (body.offset > 0) this.handled = body.offset - 1
      const next = this.updates.filter(u => (u.update_id as number) >= (body.offset ?? 0))
      if (next.length === 0) await Bun.sleep(20)
      return ok(next)
    }
    this.calls.push({ method, ...body })
    if (method === 'createForumTopic') return ok({ message_thread_id: 700 + this.calls.filter(c => c.method === method).length, name: body.name })
    if (method === 'sendMessage') return ok({ message_id: this.messageId++, date: 1, chat: { id: Number(body.chat_id), type: 'private' }, text: body.text })
    return ok(true)
  }

  of(method: string) { return this.calls.filter(c => c.method === method) }

  // Resolves once the server has run its handlers and asked for the next one.
  async push(update: Record<string, unknown>): Promise<void> {
    const update_id = this.updateId++
    this.updates.push({ update_id, ...update })
    await until(() => this.handled >= update_id, `update ${update_id}`)
  }

  private chat(from: number, chat?: Record<string, unknown>) { return chat ?? { id: from, type: 'private' } }

  text(from: number, text: string, extra: Record<string, unknown> = {}, chat?: Record<string, unknown>) {
    return this.push({ message: { message_id: this.messageId++, date: 1, from: { id: from, is_bot: false, first_name: 'U' }, chat: this.chat(from, chat), text, ...extra } })
  }

  // Taps a button and returns the toast the user saw.
  async tap(from: number, data: string, extra: Record<string, unknown> = {}, chat?: Record<string, unknown>): Promise<string | undefined> {
    const id = `tap${this.updateId}`
    await this.push({ callback_query: {
      id, chat_instance: '1', data, from: { id: from, is_bot: false, first_name: 'U' },
      message: { message_id: 50, date: 1, chat: this.chat(from, chat), text: 'notice', ...extra },
    } })
    return this.of('answerCallbackQuery').find(c => c.callback_query_id === id)?.text
  }
}

export class Session {
  decisions: Decision[] = []
  chat: { content: string }[] = []
  stderr = ''
  private client = new Client({ name: 'fake-claude', version: '1.0.0' })

  static async start(telegram: FakeTelegram, dir: string, env: Record<string, string> = {}): Promise<Session> {
    const s = new Session()
    const bin = join(dir, 'bin')
    // Reports a channel session as the parent, so topic mode works in tests.
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'ps'), `#!/bin/sh
case "$*" in
  *lstart=*) echo start ;;
  "-o args="*) echo "claude --channels plugin:claude-telegram-companion@x" ;;
  *) echo "bun server.ts" ;;
esac
`)
    writeFileSync(join(bin, 'tmux'), '#!/bin/sh\necho terminal-output\n')
    for (const name of ['ps', 'tmux']) chmodSync(join(bin, name), 0o755)
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--preload', join(import.meta.dir, 'preload.ts'), join(ROOT, 'server.ts')],
      cwd: ROOT,
      stderr: 'pipe',
      env: {
        PATH: `${bin}:/usr/bin:/bin`, HOME: dir, TMPDIR: dir, CLAUDE_CONFIG_DIR: dir,
        TELEGRAM_STATE_DIR: join(dir, 'state'), TELEGRAM_BOT_TOKEN: '1:TEST', FAKE_TELEGRAM: telegram.url,
        HTTPS_PROXY: 'http://127.0.0.1:9', CLAUDE_PROJECT_DIR: join(dir, 'project'), ...env,
      },
    })
    transport.stderr?.on('data', d => { s.stderr += d })
    s.client.setNotificationHandler(z.object({
      method: z.literal('notifications/claude/channel/permission'),
      params: z.object({ request_id: z.string(), behavior: z.string() }),
    }), n => { s.decisions.push(n.params) })
    s.client.setNotificationHandler(z.object({
      method: z.literal('notifications/claude/channel'),
      params: z.object({ content: z.string() }).passthrough(),
    }), n => { s.chat.push({ content: n.params.content }) })
    try {
      await s.client.connect(transport)
      await until(() => /polling as|follower connected/.test(s.stderr), 'the server to connect')
    } catch (err) {
      throw new Error(`${err}\n${s.stderr}`)
    }
    return s
  }

  ask(request_id: string): Promise<void> {
    return this.client.notification({
      method: 'notifications/claude/channel/permission_request',
      params: { request_id, tool_name: 'Bash', description: 'Run it', input_preview: '{"command":"secret-command"}' },
    } as never)
  }

  stop() { return this.client.close() }
}

export function tempDir(): { dir: string; access: (a: Record<string, unknown>) => void; remove: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'telegram-test-'))
  mkdirSync(join(dir, 'state'), { recursive: true })
  return {
    dir,
    access: a => writeFileSync(join(dir, 'state', 'access.json'), JSON.stringify({ dmPolicy: 'allowlist', ...a })),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  }
}
