// The MCP handshake for a start that never reaches the real server. No
// imports: it runs before `bun install`.
//
// Claude Code shows the text of an `initialize` error in /mcp, while a
// process that just exits shows only "Connection closed". It also skips a
// plugin's server for 15 minutes after a failed connection, in every session,
// so a session that isn't meant to run the bot has to connect.

type Answer = { result: object } | { error: { code: number; message: string } }

// Answers requests on stdin until Claude closes it.
async function answer(initialize: (params: { protocolVersion?: string }) => Answer): Promise<void> {
  if (process.stdin.isTTY) return
  for await (const line of console) {
    let request: { id?: string | number; method?: string; params?: object }
    try { request = JSON.parse(line) } catch { continue }
    if (request.id === undefined || !request.method) continue
    const reply: Answer = request.method === 'initialize' ? initialize(request.params ?? {})
      : request.method === 'ping' ? { result: {} }
      : { error: { code: -32601, message: 'Method not found' } }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...reply }) + '\n')
  }
}

// Connected, with no tools and no instructions.
export async function idle(): Promise<never> {
  await answer(({ protocolVersion }) => ({
    result: { protocolVersion: protocolVersion ?? '2025-11-25', capabilities: {}, serverInfo: { name: 'telegram', version: '1.0.0' } },
  }))
  process.exit(1)
}

export async function failStart(message: string): Promise<never> {
  process.stderr.write(`telegram channel: ${message}\n`)
  await answer(() => ({ error: { code: -32000, message: `telegram channel: ${message}` } }))
  process.exit(1)
}
