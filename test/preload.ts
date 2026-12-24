// Loaded before server.ts in tests: every Bot API call goes to the fake at
// FAKE_TELEGRAM. grammy calls node-fetch, so both that and the global are
// replaced. The harness also points HTTPS_PROXY at a closed port, so a call
// that slips past this fails instead of reaching Telegram.
import { createRequire } from 'module'

const real = globalThis.fetch
const fake = process.env.FAKE_TELEGRAM
if (!fake?.startsWith('http://127.0.0.1:')) throw new Error('FAKE_TELEGRAM must be a loopback URL')
const toFake = (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input)
  if (!url.startsWith('https://api.telegram.org/')) return Promise.reject(new Error(`blocked in tests: ${url}`))
  return real(url.replace('https://api.telegram.org', fake), init)
}
globalThis.fetch = toFake as typeof fetch
createRequire(import.meta.url)('node-fetch').default = toFake
