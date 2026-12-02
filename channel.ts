import { execFileSync } from 'child_process'

const base = (path: string) => path.split('/').pop() ?? ''

// A claude process: the native or npm `claude` binary, or node running the
// claude-code CLI script.
export function isClaudeCommand(args: string): boolean {
  const [exe = '', script = ''] = args.trim().split(/\s+/)
  return base(exe) === 'claude' || (base(exe) === 'node' && script.includes('claude'))
}

// The channel is loaded with --channels or --dangerously-load-development-channels
// naming this plugin on the claude command line.
export function isChannelCommand(args: string): boolean {
  return /--(?:dangerously-load-development-)?channels\b/.test(args) && args.includes('claude-telegram-companion')
}

// Decide at the nearest claude ancestor: launchers above it (tmux, shells)
// can carry the channel flag in their own command line for a different
// session. undefined: couldn't tell (no `ps`, a broken or overlong chain).
// false once the nearest claude lacks the flag, or the walk reached init.
export function probeChannelSession(start = process.ppid): boolean | undefined {
  try {
    let pid = start
    for (let i = 0; i < 20; i++) {
      if (pid === 1) return false
      if (!(pid > 1)) return undefined
      const args = execFileSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8', timeout: 1000 })
      if (isClaudeCommand(args)) return isChannelCommand(args)
      pid = parseInt(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8', timeout: 1000 }).trim(), 10)
    }
  } catch {}
  return undefined
}
