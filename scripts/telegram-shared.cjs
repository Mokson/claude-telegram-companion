// Shared constants and utilities for telegram-typing-keepalive.js
// and telegram-typing-daemon.js.

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = os.tmpdir();

// Progress state lives in a "slot" per conversation so sessions working in
// different private-chat topics can run turns at once: the main chat uses the
// original file names (slot ''), topic <id> of chat <c> appends "-t<c>_<id>"
// (thread ids are per chat). Keep in sync with slotSuffix() in topics.ts. P holds the current slot's paths; scripts
// pick a slot with useSlot() before touching any file.
const P = {};
function useSlot(slot) {
  const s = slot || '';
  P.slot = s;
  P.LOG_FILE = path.join(tmpDir, `telegram-progress${s}.jsonl`);
  P.PID_FILE = path.join(tmpDir, `telegram-typing-pid${s}`);
  P.STOP_FILE = path.join(tmpDir, `telegram-typing-stop${s}`);
  P.CURRENT_TOOL_FILE = path.join(tmpDir, `telegram-current-tool${s}.txt`);
  P.ACTIVE_FILE = path.join(tmpDir, `telegram-active${s}.json`);
  // Draft-mode history handed to server.ts, which appends it to the reply.
  // Keep in sync with summaryFile() in server.ts.
  P.SUMMARY_FILE = path.join(tmpDir, `telegram-summary${s}.json`);
  return P;
}
useSlot('');

const SLOT_RE = /^(-t-?\d+_\d+)?$/;
function slotFor(chatId, threadId) {
  const n = Number(threadId);
  const c = String(chatId == null ? '' : chatId);
  return /^-?\d+$/.test(c) && threadId != null && threadId !== '' && Number.isInteger(n) && n > 0 ? `-t${c}_${n}` : '';
}

// Slots that currently have an active-turn file.
function listActiveSlots() {
  try {
    return fs.readdirSync(tmpDir)
      .map(f => /^telegram-active(-t-?\d+_\d+)?\.json$/.exec(f))
      .filter(Boolean)
      .map(m => m[1] || '');
  } catch { return []; }
}
// Same resolution as server.ts: TELEGRAM_STATE_DIR, else the Claude config
// dir (CLAUDE_CONFIG_DIR or ~/.claude) + channels/telegram.
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const STATE_DIR = process.env.TELEGRAM_STATE_DIR || path.join(CLAUDE_DIR, 'channels', 'telegram');
const ENV_FILE = path.join(STATE_DIR, '.env');

const MAX_VISIBLE_STEPS = 15;
const MAX_FINAL_STEPS = 100;

// Stop button on the live progress message; server.ts handles `ctl:stop`.
// Every live edit must resend it (editMessageText without reply_markup drops
// the keyboard); the final collapse omits it on purpose.
const STOP_MARKUP = { inline_keyboard: [[{ text: '⏹ Stop', callback_data: 'ctl:stop' }]] };

function readToken() {
  try {
    for (const line of fs.readFileSync(ENV_FILE, 'utf8').split('\n')) {
      const m = line.match(/^TELEGRAM_BOT_TOKEN=(.+)$/);
      if (m) return m[1];
    }
  } catch {}
  return '';
}

function escapeHtml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function readProgressLog() {
  try {
    const raw = fs.readFileSync(P.LOG_FILE, 'utf8').trim();
    if (!raw) return [];
    return raw.split('\n').map(line => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
  } catch { return []; }
}

function writeProgressLog(entries) {
  try {
    fs.writeFileSync(P.LOG_FILE, entries.map(e => JSON.stringify(e)).join('\n') + '\n');
  } catch {}
}

function readCurrentTool() {
  try {
    const label = fs.readFileSync(P.CURRENT_TOOL_FILE, 'utf8').trim();
    return label || null;
  } catch { return null; }
}

function countSuffix(entry) {
  return entry.count && entry.count > 1 ? ` ×${entry.count}` : '';
}

function stepCount(entries) {
  return entries.reduce((n, e) => n + (e.count || 1), 0);
}

function formatDuration(sec) {
  if (!(sec > 0)) return '';
  if (sec < 90) return `${sec}s`;
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

// Live progress as HTML — the primary rendering. HTML blockquotes preserve
// newlines reliably (rich-markdown paragraphs soft-wrap ✓ lines together)
// and read quieter than task-list checkboxes.
// stepSec (draft mode only): seconds the in-flight step has run. Shown as a
// "· 42s" ticker so each draft refresh differs from the last; Telegram lets
// an unchanged draft lapse after its 30s preview even when re-sent.
function stepTicker(stepSec) {
  const d = formatDuration(stepSec);
  return d ? ` · ${d}` : '';
}

function formatProgress(entries, currentTool, stepSec = 0) {
  if (entries.length === 0 && !currentTool) return null;
  const visible = entries.length > MAX_VISIBLE_STEPS
    ? entries.slice(-MAX_VISIBLE_STEPS) : entries;
  const truncated = entries.length > MAX_VISIBLE_STEPS
    ? entries.length - MAX_VISIBLE_STEPS : 0;
  const doneLabels = new Set(entries.map(e => e.label));
  const lines = [];
  if (truncated > 0) lines.push(`<i>... ${truncated} earlier steps</i>`);
  for (const entry of visible) {
    lines.push(`✓ ${escapeHtml((entry.label || 'Working').slice(0, 80))}${countSuffix(entry)}`);
  }
  if (currentTool && !doneLabels.has(currentTool)) {
    lines.push(`▸ ${escapeHtml(currentTool.slice(0, 80))}…${stepTicker(stepSec)}`);
  } else if (stepSec > 0) {
    lines.push(`▸ Thinking…${stepTicker(stepSec)}`);
  }
  return '<blockquote>' + lines.join('\n') + '</blockquote>';
}

// Live progress for rich drafts (draft streaming mode): completed steps as a
// blockquote, then the native animated "thinking" block (Bot API 10.2, drafts
// only) for the in-flight tool, or plain "Thinking…" between tools. Built
// from HTML blocks because markdown quote lines would soft-wrap into one line
// and markdown isn't parsed inside block tags anyway.
function formatProgressMarkdown(entries, currentTool, stepSec = 0) {
  if (entries.length === 0 && !currentTool) return null;
  const visible = entries.length > MAX_VISIBLE_STEPS
    ? entries.slice(-MAX_VISIBLE_STEPS) : entries;
  const truncated = entries.length > MAX_VISIBLE_STEPS
    ? entries.length - MAX_VISIBLE_STEPS : 0;
  const doneLabels = new Set(entries.map(e => e.label));
  const lines = [];
  if (truncated > 0) lines.push(`<i>... ${truncated} earlier steps</i>`);
  for (const entry of visible) {
    lines.push(`✓ ${escapeHtml((entry.label || 'Working').slice(0, 80))}${countSuffix(entry)}`);
  }
  const inFlight = currentTool && !doneLabels.has(currentTool)
    ? `${escapeHtml(currentTool.slice(0, 80))}…` : 'Thinking…';
  const inFlightLine = inFlight + stepTicker(stepSec);
  const quote = lines.length > 0 ? `<blockquote>${lines.join('<br>')}</blockquote>\n\n` : '';
  return `${quote}<tg-thinking>${inFlightLine}</tg-thinking>`;
}

// Final collapsed history: an expandable blockquote so the tool-call history
// persists in chat without dominating it. `stopped` marks a turn the user
// interrupted with the Stop button.
function finalHead(entries, elapsedSec, stopped) {
  const steps = stepCount(entries);
  const dur = formatDuration(elapsedSec);
  const verb = stopped ? '⏹ Stopped after' : 'Ran';
  return `${verb} ${steps} step${steps === 1 ? '' : 's'}${dur ? ` · ${dur}` : ''}`;
}
function finalLines(entries, label) {
  return entries.slice(-MAX_FINAL_STEPS)
    .map(e => `✓ ${label((e.label || 'Working').slice(0, 80))}${countSuffix(e)}`);
}

function formatProgressFinalHtml(entries, elapsedSec, stopped = false) {
  if (entries.length === 0) return null;
  const lines = finalLines(entries, escapeHtml);
  return `<blockquote expandable>${finalHead(entries, elapsedSec, stopped)}\n${lines.join('\n')}</blockquote>`;
}

// The same history as a `>!` expandable quote, for appending to a markdown
// reply (server.ts renders it on both the rich and the MarkdownV2 path).
// Characters that open emphasis, spoilers, code or links are swapped for
// look-alikes, so a tool label renders as written.
const MD_LOOKALIKE = { '*': '∗', '`': 'ˋ', '|': '│', '~': '∼', '=': '＝', '[': '［', ']': '］' };
function mdLabel(s) { return s.replace(/[*`|~=\[\]]/g, c => MD_LOOKALIKE[c]); }
function formatProgressFinalMarkdown(entries, elapsedSec) {
  if (entries.length === 0) return null;
  return [`>! ${finalHead(entries, elapsedSec, false)}`, ...finalLines(entries, mdLabel).map(l => `> ${l}`)].join('\n');
}

// Plain-text history, for a reply sent with format "text".
function formatProgressFinalText(entries, elapsedSec) {
  if (entries.length === 0) return null;
  return [finalHead(entries, elapsedSec, false), ...finalLines(entries, s => s)].join('\n');
}

// Telegram meters sendMessageDraft and sendChatAction together, per chat:
// 20 calls in 5s and 40 in 30s (https://core.telegram.org/api/bots/ai). All
// topic sessions of a chat share it, so every daemon and the server claim a
// slot in one budget file per chat before such a call. The local caps sit
// below Telegram's to leave room for races between processes. A 429 on one
// of these calls records Telegram's retry_after, and every process waits it
// out (Telegram lengthens a penalty that keeps getting hit).
const AI_WINDOWS = [[5000, 16], [30000, 32]];
function budgetFile(chatId) {
  return path.join(tmpDir, `telegram-budget-${String(chatId).replace(/[^0-9-]/g, '')}.json`);
}
function readBudget(file) {
  try {
    const b = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { calls: Array.isArray(b.calls) ? b.calls : [], floodUntil: Number(b.floodUntil) || 0 };
  } catch { return { calls: [], floodUntil: 0 }; }
}
function writeBudget(file, b) {
  const tmp = `${file}.${process.pid}`;
  try { fs.writeFileSync(tmp, JSON.stringify(b)); fs.renameSync(tmp, file); }
  catch { try { fs.unlinkSync(tmp); } catch {} }
}
// Read-modify-write of a budget file under an exclusive lock file, so one
// process's claim can't overwrite another's flood wait. A lock older than 1s
// is a crashed holder's and is broken. Returns fn()'s result, or `busy` when
// the lock stays taken past waitMs.
const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));
function withBudgetLock(file, waitMs, busy, fn) {
  const lock = `${file}.lock`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); break; } catch (e) {
      if (e.code !== 'EEXIST') return fn(); // can't lock here: best effort
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 1000) { fs.unlinkSync(lock); continue; }
      } catch { continue; }
      if (Date.now() > deadline) return busy;
      Atomics.wait(SLEEP_CELL, 0, 0, 2);
    }
  }
  try { return fn(); } finally { try { fs.unlinkSync(lock); } catch {} }
}

// True when a draft/typing call to chatId may go out now (the slot is taken).
// A contended lock counts as no slot: the caller retries on its next tick.
function claimAiAction(chatId, now = Date.now()) {
  const file = budgetFile(chatId);
  return withBudgetLock(file, 50, false, () => {
    const b = readBudget(file);
    if (now < b.floodUntil) return false;
    const calls = b.calls.filter(t => now - t < 30000);
    for (const [ms, max] of AI_WINDOWS) {
      if (calls.filter(t => now - t < ms).length >= max) return false;
    }
    calls.push(now);
    writeBudget(file, { calls, floodUntil: b.floodUntil });
    return true;
  });
}
function noteFlood(chatId, retryAfterSec, now = Date.now()) {
  if (!(retryAfterSec > 0)) return;
  const file = budgetFile(chatId);
  withBudgetLock(file, 500, undefined, () => {
    const b = readBudget(file);
    writeBudget(file, { calls: b.calls, floodUntil: Math.max(b.floodUntil, now + retryAfterSec * 1000) });
  });
}

// progress.* in command-config.json, read fresh (scripts are short-lived).
function readProgressConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'command-config.json'), 'utf8'));
    return (raw && raw.progress) || {};
  } catch { return {}; }
}

// Diagnostics: one JSON line per event in STATE_DIR/debug.log, so a dropped
// progress step or a refused draft leaves a trace (every other failure path
// here is silent). Rotates to debug.log.1 past 2 MB. TELEGRAM_DEBUG_LOG=0
// turns it off. Never pass the token or message text in fields.
const DEBUG_FILE = path.join(STATE_DIR, 'debug.log');
const DEBUG_MAX_BYTES = 2 * 1024 * 1024;
function debugLog(event, fields) {
  if (process.env.TELEGRAM_DEBUG_LOG === '0') return;
  try {
    try {
      if (fs.statSync(DEBUG_FILE).size > DEBUG_MAX_BYTES) fs.renameSync(DEBUG_FILE, DEBUG_FILE + '.1');
    } catch {}
    fs.appendFileSync(DEBUG_FILE, JSON.stringify({
      t: new Date().toISOString(), pid: process.pid, event, ...fields,
    }) + '\n');
  } catch {}
}

module.exports = {
  P, useSlot, slotFor, SLOT_RE, listActiveSlots, STATE_DIR, STOP_MARKUP,
  readToken, escapeHtml, debugLog, claimAiAction, noteFlood, readProgressConfig,
  readProgressLog, writeProgressLog, readCurrentTool,
  formatProgress, formatProgressMarkdown, formatProgressFinalHtml,
  formatProgressFinalMarkdown, formatProgressFinalText,
};
