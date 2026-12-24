// Relay Claude Code built-in slash commands from Telegram into the session's
// tmux pane. A built-in arriving over the channel is plain text to Claude; it
// only runs when typed at the terminal prompt. The server types it there
// without spending a model turn, so it also works when a turn can't run
// (usage limit, full context).

// How a relayed command behaves in the terminal, checked against Claude Code:
//  - inline: prints its result above the prompt (/context, /model x, /effort x)
//  - dialog: opens a panel that waits for Esc (/cost)
//  - compact: runs for a while behind the spinner, then prints a result
//  - clear: wipes the conversation and prints nothing worth sending back
//  - stop: not typed; the server interrupts the running turn with Esc
export type RelayMode = 'inline' | 'dialog' | 'compact' | 'clear' | 'stop'
export type RelaySpec = { command: string; mode: RelayMode }

// Allowlist. Add a command only after checking in the terminal that it ends on
// one line, or in a dialog that a single Esc closes without changing anything.
// /fast is out: its dialog toggles fast mode on Enter. Pickers (/resume, /model
// with no argument) and access, permission and plugin commands stay out.
const SIMPLE: Record<string, RelayMode> = { clear: 'clear', context: 'inline', cost: 'dialog', usage: 'dialog' }
const WITH_ARG = new Set(['model', 'effort'])
const ARG_RE = /^[\w.:[\]-]{1,64}$/
const MAX_COMPACT_ARGS = 500

// Parse a message into a relay spec, or null when it is not an allowlisted
// built-in. `/cmd@bot` is accepted only for this bot.
export function parseRelayCommand(text: string, botUsername: string): RelaySpec | null {
  if (/[\x00-\x1f\x7f-\x9f\p{Zl}\p{Zp}]/u.test(text)) return null
  const m = /^\/([a-z]+)(?:@(\w+))?(?: +(.*))?$/i.exec(text.trim())
  if (!m) return null
  const [, rawName, at, rawArgs] = m
  if (at && at.toLowerCase() !== botUsername.toLowerCase()) return null
  const name = rawName!.toLowerCase()
  const args = rawArgs?.trim() ?? ''

  if (name === 'stop') return args ? null : { command: '/stop', mode: 'stop' }
  if (name in SIMPLE) return args ? null : { command: `/${name}`, mode: SIMPLE[name]! }
  if (name === 'compact') {
    if (args.length > MAX_COMPACT_ARGS) return null
    return { command: args ? `/compact ${args}` : '/compact', mode: 'compact' }
  }
  if (WITH_ARG.has(name)) return ARG_RE.test(args) ? { command: `/${name} ${args}`, mode: 'inline' } : null
  return null
}

const BORDER_RE = /^─{10,}/
const DIALOG_TOP_RE = /^▔{10,}/
const BUSY_RE = /esc to interrupt|Compacting conversation/i

function lines(screen: string): string[] {
  return screen.split('\n').map(l => l.trimEnd()).filter(l => l.trim())
}

// A spinner row, not an echoed prompt or a line of output that quotes the words.
function isSpinner(row: string): boolean {
  return !/^\s*[❯⎿]/.test(row) && BUSY_RE.test(row)
}

function dialogOpen(screen: string): boolean {
  return lines(screen).some(r => DIALOG_TOP_RE.test(r))
}

// Index of the empty-or-not input prompt line, framed by borders, near the
// bottom of the screen; notices and suggestion lists can sit under it. Absent
// while a dialog covers the prompt.
function promptIndex(rows: string[]): number {
  for (let i = rows.length - 1; i >= Math.max(1, rows.length - 16); i--) {
    if (rows[i]!.startsWith('❯') && BORDER_RE.test(rows[i - 1]!) && BORDER_RE.test(rows[i + 1] ?? '')) return i
  }
  return -1
}

// Whether the session can take a typed command right now.
export function paneState(screen: string): 'ready' | 'busy' | 'blocked' {
  const rows = lines(screen)
  if (rows.slice(-12).some(isSpinner)) return 'busy'
  return promptIndex(rows) >= 0 ? 'ready' : 'blocked'
}

// The transcript part of a capture: everything above the prompt box. Typing
// into the prompt leaves it unchanged; a submitted command changes it. A count
// of echoes can't tell a new run from an old one, because on a full screen the
// oldest echo scrolls off as the new one appears.
export function transcript(screen: string): string[] {
  const rows = lines(screen)
  const prompt = promptIndex(rows)
  return prompt > 0 ? rows.slice(0, prompt - 1) : rows
}

// Where the transcript captured before typing ends inside a later capture: the
// index just past the first place its last rows appear. Scrolling drops rows
// from the top, so those rows stay; a new echo must come after them. -1 when
// they're gone (a redraw changed the layout), so nothing is trusted.
function endOf(before: string[], rows: string[]): number {
  const anchor = before.slice(-3)
  if (anchor.length === 0) return 0
  for (let i = 0; i + anchor.length <= rows.length; i++) {
    if (anchor.every((r, k) => rows[i + k] === r)) return i + anchor.length
  }
  return -1
}

// The command's output from a pane capture (joined lines, with scrollback):
// for a dialog, the panel under its top edge; otherwise the lines under the
// newest echo of the command, up to the prompt box, a spinner or the next
// prompt, minus trailing right-aligned status rows. With `before` (the
// transcript before typing), only an echo that appeared after it counts.
export function extractOutput(screen: string, spec: RelaySpec, before?: string[]): string | undefined {
  const rows = lines(screen)
  let out: string[]
  if (spec.mode === 'dialog') {
    let top = -1
    for (let i = rows.length - 1; i >= 0; i--) if (DIALOG_TOP_RE.test(rows[i]!)) { top = i; break }
    if (top < 0) return undefined
    out = rows.slice(top + 1)
  } else {
    const echo = `❯ ${spec.command}`
    let at = -1
    for (let i = rows.length - 1; i >= 0; i--) if (rows[i] === echo || rows[i]!.startsWith(`${echo} `)) { at = i; break }
    if (at < 0) return undefined
    if (before) {
      const min = endOf(before, rows)
      if (min < 0 || at < min) return undefined
    }
    const start = at + 1
    let end = start
    while (end < rows.length && !BORDER_RE.test(rows[end]!) && !rows[end]!.startsWith('❯') && !isSpinner(rows[end]!)) end++
    while (end > start && /^ {20,}\S/.test(rows[end - 1]!)) end--
    out = rows.slice(start, end)
  }
  const text = out.map(r => r.replace(/^\s*⎿\s+/, '')).join('\n').trim()
  return text ? (text.length > 3000 ? text.slice(0, 3000) + '\n…' : text) : undefined
}

export type RelayIO = {
  sendKeys: (...keys: string[]) => void
  sendText: (text: string) => void
  capture: (withScrollback: boolean) => string
  sleep: (ms: number) => Promise<void>
  // Make the pane tall enough for long output and return a function that
  // restores it. Claude Code may run on the alternate screen, where tmux keeps
  // no scrollback: output taller than the pane is lost to a capture, but a
  // taller pane makes Claude Code redraw it in full.
  grow?: () => () => void
}

export type RelayResult =
  | { status: 'busy' | 'blocked' }
  | { status: 'done'; output?: string }
  | { status: 'timeout' }

export class PermissionDialogError extends Error {}

// Whether a permission dialog is what the terminal shows now: the options
// "1. Yes" and "2. …" in place of the input prompt. Under an open panel such
// as /cost, what is above its top edge is old transcript.
export function permissionDialog(screen: string): boolean {
  const all = lines(screen)
  const rows = all.slice(all.findLastIndex(r => DIALOG_TOP_RE.test(r)) + 1)
  if (promptIndex(rows) >= 0) return false
  const option = (row: string | undefined, text: RegExp) => text.test((row ?? '').replace(/^[\s│❯]+/, ''))
  return rows.slice(-16).some((r, i, shown) => option(r, /^1\.\s+Yes\b/) && option(shown[i + 1], /^2\.\s/))
}

// A permission dialog can open at any point of a relay. Enter would approve it
// and Escape deny it, and a capture would show it to whoever sent the command,
// so from then on nothing is typed or read. `requested` reports a request the
// server heard of since the relay began; the screen covers the moment before.
export function guardIO(io: RelayIO, requested: () => boolean): RelayIO {
  const checked = (screen: string) => {
    if (requested() || permissionDialog(screen)) throw new PermissionDialogError('a permission dialog opened')
    return screen
  }
  return {
    ...io,
    sendText: text => { checked(io.capture(false)); io.sendText(text) },
    sendKeys: (...keys) => { checked(io.capture(false)); io.sendKeys(...keys) },
    capture: scrollback => checked(io.capture(scrollback)),
  }
}

// Type the command into the pane and wait for its result. `onStarted` fires
// once the keys are in, so a long /compact can be acknowledged right away.
export async function runRelay(
  spec: RelaySpec,
  io: RelayIO,
  onStarted?: () => void,
  compactTimeoutMs = 10 * 60_000,
): Promise<RelayResult> {
  if (spec.mode === 'stop') throw new Error('/stop is handled by the server, not typed')
  // A pane mid-redraw (just resized, just closed a panel) briefly shows no
  // prompt box, so give 'blocked' a moment before refusing.
  let state = paneState(io.capture(false))
  for (let tries = 0; state === 'blocked' && tries < 4; tries++) {
    await io.sleep(500)
    state = paneState(io.capture(false))
  }
  if (state !== 'ready') return { status: state }

  const restore = spec.mode === 'inline' || spec.mode === 'dialog' ? io.grow?.() : undefined
  try {
    if (restore) await io.sleep(600)
    return await typeAndRead(spec, io, onStarted, compactTimeoutMs)
  } finally {
    restore?.()
  }
}

async function typeAndRead(
  spec: RelaySpec,
  io: RelayIO,
  onStarted: (() => void) | undefined,
  compactTimeoutMs: number,
): Promise<RelayResult> {
  const before = transcript(io.capture(true))
  const beforeText = before.join('\n')
  // Output of this run, not an earlier one: only once the transcript changed,
  // and only under an echo that appeared after what was there before.
  // A successful /compact clears the screen, so the anchor is gone by design.
  const fresh = () => {
    const screen = io.capture(true)
    if (transcript(screen).join('\n') === beforeText) return undefined
    return extractOutput(screen, spec, spec.mode === 'compact' ? undefined : before)
  }

  // The first Enter closes the slash-command autocomplete, the second submits.
  // A second Enter on an empty prompt does nothing.
  io.sendText(spec.command)
  await io.sleep(400)
  io.sendKeys('Enter')
  await io.sleep(400)
  io.sendKeys('Enter')
  onStarted?.()

  switch (spec.mode) {
    case 'stop':
    case 'clear':
      await io.sleep(1500)
      return { status: 'done' }
    case 'inline': {
      // Output usually renders within a second; a busy redraw can take longer.
      // Take it once two reads agree, so a half-drawn block isn't sent.
      let last: string | undefined
      for (let waited = 0; waited < 8000; waited += 500) {
        await io.sleep(500)
        const output = fresh()
        if (output && output === last) return { status: 'done', output }
        last = output
      }
      return { status: 'done', output: last }
    }
    case 'dialog': {
      await io.sleep(2000)
      const output = extractOutput(io.capture(true), spec)
      // An Esc that lands while the panel is still loading is ignored, so
      // press it again only while the panel is still on screen. Anything else
      // (a ready prompt, a turn that started meanwhile) must not get an Esc:
      // it opens the rewind menu or interrupts the turn.
      for (let tries = 0; tries < 4; tries++) {
        io.sendKeys('Escape')
        await io.sleep(700)
        if (!dialogOpen(io.capture(false))) break
      }
      return { status: 'done', output }
    }
    case 'compact': {
      await io.sleep(3000)
      for (let waited = 3000; waited < compactTimeoutMs; waited += 3000) {
        if (paneState(io.capture(false)) === 'ready') {
          return { status: 'done', output: fresh() }
        }
        await io.sleep(3000)
      }
      return { status: 'timeout' }
    }
  }
}
