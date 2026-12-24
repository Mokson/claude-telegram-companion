// Who may see and answer a tool-permission request, and whether it can still
// be answered. Notices, "See more", the Allow/Deny buttons and "yes <id>"
// replies all go through here, so they can't disagree. server.ts does the I/O.

export type ApproverAccess = {
  dmPolicy: string
  allowFrom: string[]
  permissionApprovers?: unknown
}

// Paired users, narrowed to permissionApprovers when that list has entries.
// allowFrom holds strings, and the inbound gate ignores anything else.
// Only private chats take part, so ids that aren't users (groups) are dropped,
// and dmPolicy "disabled" turns the relay off like every other DM.
export function eligibleApprovers(access: ApproverAccess): string[] {
  if (access.dmPolicy === 'disabled') return []
  const role = [access.permissionApprovers ?? []].flat().map(String)
  return [...new Set(access.allowFrom)]
    .filter(id => typeof id === 'string' && /^\d+$/.test(id) && (role.length === 0 || role.includes(id)))
}

export type Responder = { user_id: string; chat_id: string; chat_type?: string }

// A Telegram DM's chat id is the user's id: the one place a notice is sent.
export function mayAnswer(access: ApproverAccess, who: Responder): boolean {
  return who.chat_type === 'private' && who.chat_id === who.user_id && eligibleApprovers(access).includes(who.user_id)
}

export type PermissionDetails = { tool_name: string; description: string; input_preview: string }
const MESSAGE_LIMIT = 4096
const CUT = '\n… (cut, the terminal shows all of it)'

// The "See more" text. Long input is cut to fit one Telegram message, with
// room for the outcome line added after the answer.
export function expandedText(id: string, { tool_name, description, input_preview }: PermissionDetails): string {
  let input = input_preview
  try { input = JSON.stringify(JSON.parse(input_preview), null, 2) } catch {}
  const body = `🔐 Permission: ${tool_name}\n\ntool_name: ${tool_name}\ndescription: ${description}\ninput_preview:\n${input}`
  const footer = `\n\nOr reply: yes ${id} / no ${id}`
  const room = MESSAGE_LIMIT - footer.length - 20
  return (body.length > room ? body.slice(0, room - CUT.length).replace(/[\uD800-\uDBFF]$/, '') + CUT : body) + footer
}

export type Behavior = 'allow' | 'deny'
export type Refusal = 'unauthorized' | 'unknown' | 'expired' | 'sending' | 'answered'

export const REFUSAL_TEXT: Record<Refusal, string> = {
  unauthorized: 'Not authorized.',
  unknown: 'This session has no such request. Answer it in the terminal it came from.',
  expired: 'This request has expired.',
  sending: 'Another answer is being sent.',
  answered: 'Already answered.',
}

// Claude doesn't tell the server when a request was settled in the terminal,
// so an unanswered one closes after a day.
export const PERMISSION_TTL_MS = 24 * 60 * 60 * 1000

type Entry = PermissionDetails & { expiresAt: number; state: 'open' | 'sending' | 'answered' }

export class PermissionRequests {
  private entries = new Map<string, Entry>()
  /** New requests so far, so a caller can tell whether one arrived meanwhile. */
  count = 0
  constructor(private access: () => ApproverAccess, private now: () => number = Date.now) {}

  // False for an id already known: a repeated request isn't asked twice, and
  // can't reopen one that was answered.
  open(id: string, details: PermissionDetails): boolean {
    // Closed requests stay known for another day, to be refused by reason.
    for (const [key, e] of this.entries) {
      if (e.expiresAt + PERMISSION_TTL_MS <= this.now()) this.entries.delete(key)
    }
    if (this.entries.has(id)) return false
    this.count++
    this.entries.set(id, { ...details, expiresAt: this.now() + PERMISSION_TTL_MS, state: 'open' })
    return true
  }

  anyOpen(): boolean {
    return [...this.entries.values()].some(e => e.state !== 'answered' && e.expiresAt > this.now())
  }

  // Access is read again on every call: a user removed after the notice went
  // out can't act on it.
  private find(id: string, who: Responder): Entry | Refusal {
    if (!mayAnswer(this.access(), who)) return 'unauthorized'
    const e = this.entries.get(id)
    if (!e) return 'unknown'
    if (e.state !== 'open') return e.state
    return e.expiresAt > this.now() ? e : 'expired'
  }

  details(id: string, who: Responder): PermissionDetails | Refusal {
    return this.find(id, who)
  }

  // Hands the decision to `send` at most once. The request is taken before
  // the send starts, so a second answer meanwhile is refused, and reopened if
  // the send fails. Returns a refusal, or the delivery to wait for.
  decide(id: string, who: Responder, send: () => Promise<unknown>): Refusal | Promise<void> {
    const e = this.find(id, who)
    if (typeof e === 'string') return e
    e.state = 'sending'
    return (async () => {
      try {
        await send()
        e.state = 'answered'
      } catch (err) {
        e.state = 'open'
        throw err
      }
    })()
  }
}
