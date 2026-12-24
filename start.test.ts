import { afterEach, beforeEach, expect, test } from 'bun:test'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { FakeTelegram, until } from './test/harness.ts'

// The start command of .mcp.json, run in a copy of the plugin with `ps`
// reporting the given parent command line.
let dir: string, telegram: FakeTelegram, client: Client, stderr: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'telegram-start-'))
  telegram = new FakeTelegram()
  client = new Client({ name: 'fake-claude', version: '1.0.0' })
  stderr = ''
})
afterEach(async () => { await client.close(); telegram.stop(); rmSync(dir, { recursive: true, force: true }) })

const CHANNEL = 'claude --channels plugin:claude-telegram-companion@x'
const DEV_CHANNEL = 'claude --dangerously-load-development-channels plugin:claude-telegram-companion@x'

async function start(parent: string, { env = {}, packageJson }: { env?: Record<string, string>; packageJson?: (p: any) => void } = {}) {
  const root = join(dir, 'plugin'), bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'ps'), `#!/bin/sh\necho "${parent}"\n`)
  chmodSync(join(bin, 'ps'), 0o755)
  cpSync(import.meta.dir, root, { recursive: true, filter: src => !/node_modules|\.git$/.test(src) })
  symlinkSync(join(import.meta.dir, 'node_modules'), join(root, 'node_modules'))
  const pkg = await Bun.file(join(root, 'package.json')).json()
  packageJson?.(pkg)
  writeFileSync(join(root, 'package.json'), JSON.stringify(pkg))
  // Every bun of the start script loads the fake Bot API.
  writeFileSync(join(root, 'bunfig.toml'), 'preload = ["./test/preload.ts"]\n')
  const { command, args } = (await Bun.file(join(root, '.mcp.json')).json()).mcpServers.telegram
  const transport = new StdioClientTransport({
    command, args: args.map((a: string) => a.replace('${CLAUDE_PLUGIN_ROOT}', root)), stderr: 'pipe',
    env: {
      PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir, TMPDIR: dir, CLAUDE_CONFIG_DIR: dir,
      TELEGRAM_STATE_DIR: join(dir, 'state'), TELEGRAM_BOT_TOKEN: '1:TEST',
      FAKE_TELEGRAM: telegram.url, HTTPS_PROXY: 'http://127.0.0.1:9', ...env,
    },
  })
  transport.stderr?.on('data', d => { stderr += d })
  await client.connect(transport)
}

test('a session without the channel connects with nothing to offer and never starts the bot', async () => {
  await start('claude --output-format stream-json')
  expect(client.getServerCapabilities()).toEqual({})
  expect(client.getInstructions()).toBeUndefined()
  await client.ping()
  expect(stderr).toContain('off in this session')
  expect(stderr).not.toContain('polling')
})

for (const parent of [CHANNEL, DEV_CHANNEL]) {
  test(`the server starts for ${parent.split(' ')[1]}`, async () => {
    await start(parent)
    expect((await client.listTools()).tools.map(t => t.name)).toContain('reply')
  })
}

test('TELEGRAM_CHANNEL_ONLY=0 starts the server in any session', async () => {
  await start('claude --output-format stream-json', { env: { TELEGRAM_CHANNEL_ONLY: '0' } })
  expect((await client.listTools()).tools.map(t => t.name)).toContain('reply')
})

test('a missing token gives its reason', async () => {
  await expect(start(CHANNEL, { env: { TELEGRAM_BOT_TOKEN: '' } })).rejects.toThrow('no bot token')
})

test('a rejected token gives its reason', async () => {
  telegram.rejectToken = true
  await expect(start(CHANNEL)).rejects.toThrow('Telegram rejected the bot token')
})

test('a token rejected after the connection closes it, and leaves another poller\'s lock', async () => {
  telegram.rejectToken = true
  telegram.delay = 3500
  let closed = false
  client.onclose = () => { closed = true }
  await start(CHANNEL)
  const lock = join(dir, 'state', 'poll.lock')
  writeFileSync(lock, '999999')
  await until(() => closed, 'the connection to close')
  expect(readFileSync(lock, 'utf8')).toBe('999999')
}, 20_000)

test('a failed dependency install gives its reason', async () => {
  await expect(start(CHANNEL, { packageJson: p => { p.dependencies.missing = 'file:./does-not-exist' } })).rejects.toThrow('dependency install failed')
})
