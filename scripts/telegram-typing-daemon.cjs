#!/usr/bin/env node
// Background daemon: typing indicator + progress display.
//
// Two display modes:
//   - message (default): edits one persistent progress message in place
//     (quiet HTML blockquote via editMessageText).
//   - draft: streams progress via sendRichMessageDraft/sendMessageDraft
//     (private chats, ephemeral 30s preview, auto-clears on the real reply).
//     A draft lapses about 30s after the app receives it, and an app that
//     reconnects only sees the next draft sent. So the draft is re-sent every
//     DRAFT_REFRESH_MS, which keeps it alive and brings it back shortly after
//     the app is reopened. progress.draftTimer adds a "· 42s" step timer.
//
// Reads completed steps from /tmp/telegram-progress.jsonl
// Reads current in-progress tool from /tmp/telegram-current-tool.txt
//
// Usage: node telegram-typing-daemon.js <chat_id> <message_id|"draft"> [slot] [thread_id]
// Stop:  write /tmp/telegram-typing-stop<slot>, or delete telegram-active<slot>.json
// PID:   written to /tmp/telegram-typing-pid<slot>
// slot is "" for the main chat or "-t<chat>_<id>" for a topic, whose
// id (thread_id) every message-creating call must carry.

const https = require('https');
const fs = require('fs');
const {
  P, useSlot, SLOT_RE, STOP_MARKUP,
  readToken, readProgressLog, readCurrentTool, debugLog,
  formatProgress, formatProgressMarkdown,
  claimAiAction, noteFlood, readProgressConfig,
} = require('./telegram-shared.cjs');

// Native Stop button on drafts (Bot API 10.3). Pressing it sends the server a
// stopped_message_generation update, which interrupts the turn; keep_on_stop
// leaves the partial trace visible until the server posts the final one.
const DRAFT_STOP = { can_stop: true, keep_on_stop: true };

const chatId = process.argv[2];
const messageArg = process.argv[3] || null;
if (!chatId) process.exit(1);
const slotArg = process.argv[4] || '';
if (!SLOT_RE.test(slotArg)) process.exit(1);
useSlot(slotArg);
const threadNum = Number(process.argv[5]);
const THREAD = Number.isInteger(threadNum) && threadNum > 0 ? { message_thread_id: threadNum } : {};

// "draft" sentinel → stream via sendRichMessageDraft (preferred) or
// sendMessageDraft (fallback). Otherwise it's a real message_id to edit.
// A fresh draft_id per frame: Telegram animates a change to a draft with the
// same id (some apps re-type the whole draft, slowly), while a new id
// replaces the draft without animation. Ids start from the clock so a
// respawned daemon doesn't reuse its predecessor's.
let draftSeq = Date.now() % 1000000000;
function nextDraftId() { draftSeq += 1; return draftSeq; }
let draftMode = messageArg === 'draft';
// progress.richDrafts: false keeps drafts plain (Telegram Desktop can leave
// rich draft frames drawn over the chat).
const progressConfig = readProgressConfig();
let richDraftAvailable = progressConfig.richDrafts !== false;
// progress.draftTimer: show "· 42s" on the running step. Off by default:
// Telegram animates every change to a draft, and some apps re-type the whole
// draft on each change, so a timer updated every refresh keeps the draft
// re-typing. Identical refreshes don't animate.
const DRAFT_TIMER = progressConfig.draftTimer === true;
let messageId = draftMode ? null : messageArg;

const token = readToken();
if (!token) process.exit(1);

fs.writeFileSync(P.PID_FILE, String(process.pid));
debugLog('daemon-start', { mode: messageArg, slot: P.slot });
// Per-run draft stats for the exit line: sent/failed frames, frames skipped
// by the shared budget, the longest gap between two delivered frames (it
// should stay near DRAFT_REFRESH_MS) and the longest step.
const stats = { sent: 0, failed: 0, skipped: 0, maxGapSec: 0, maxStepSec: 0 };
let lastSentAt = 0;
process.on('exit', (code) => debugLog('daemon-exit', { code, slot: P.slot, draftMode, richDraftAvailable, ...(messageArg === 'draft' ? stats : {}) }));

// Long enough to cover extended autonomous tasks; turn teardown normally
// stops the daemon much earlier via STOP_FILE or active-file removal.
const MAX_DURATION_MS = 30 * 60 * 1000;
const TYPING_INTERVAL_MS = 4000;
const PROGRESS_INTERVAL_MS = 3000;
const DRAFT_REFRESH_MS = 9000;
const startedAt = Date.now();

let lastProgressText = '';
let lastEditAt = 0;
// The step (text without the ticker + current-tool file mtime, which every
// PreToolUse rewrites) and when it last changed.
let lastStepKey = '';
let stepStartedAt = Date.now();
// One draft request at a time (across the rich→plain fallback), and no
// draft before blockedUntil (429 retry_after or transient-failure backoff).
let draftInFlight = false;
let blockedUntil = 0;
let backoffMs = 0;

function shouldStop() {
  if (Date.now() - startedAt > MAX_DURATION_MS) return true;
  if (!fs.existsSync(P.ACTIVE_FILE)) return true;
  return fs.existsSync(P.STOP_FILE);
}

function cleanup() {
  try { fs.unlinkSync(P.PID_FILE); } catch {}
  try { fs.unlinkSync(P.STOP_FILE); } catch {}
}

// --- Typing ---

// Draft mode sends none: a draft is itself a typing action in Telegram
// (sendMessageTextDraftAction), so a plain "typing" from the same bot would
// compete with it, and both spend the same per-chat budget.
function sendTyping() {
  if (shouldStop()) { cleanup(); process.exit(0); }
  if (draftMode || !claimAiAction(chatId)) return;
  telegramPostResult('sendChatAction', { chat_id: chatId, ...THREAD, action: 'typing' }, (ok, _id, _desc, _rej, retryAfter) => {
    if (!ok) noteFlood(chatId, retryAfter);
  });
}

// --- Progress ---

function updateProgress() {
  if (shouldStop()) { cleanup(); process.exit(0); }

  const entries = readProgressLog();
  const currentTool = readCurrentTool();
  if (entries.length === 0 && !currentTool) return;

  const stepText = formatProgress(entries, currentTool);
  if (!stepText) return;
  let toolMtime = 0;
  try { toolMtime = fs.statSync(P.CURRENT_TOOL_FILE).mtimeMs; } catch {}
  const stepKey = `${toolMtime}\n${stepText}`;
  if (stepKey !== lastStepKey) {
    lastStepKey = stepKey;
    stepStartedAt = Date.now();
  }

  const elapsed = Date.now() - lastEditAt;
  if (draftMode) {
    if (draftInFlight || Date.now() < blockedUntil) return;
    // A new step goes out at once (2s throttle); an unchanged step is
    // re-sent with its ticker every DRAFT_REFRESH_MS.
    const changed = lastProgressText === '' || stepText !== lastProgressText;
    if (elapsed < (changed ? 2000 : DRAFT_REFRESH_MS)) return;
    // Over the shared per-chat budget (or in its flood window): try next tick.
    if (!claimAiAction(chatId)) { stats.skipped++; return; }
  } else if (stepText === lastProgressText || elapsed < 2000) {
    // Message mode: an unchanged message needs no edit.
    return;
  }

  lastProgressText = stepText;
  lastEditAt = Date.now();
  const stepSec = draftMode && DRAFT_TIMER ? Math.floor((Date.now() - stepStartedAt) / 1000) : 0;
  const text = draftMode ? formatProgress(entries, currentTool, stepSec) : stepText;
  if (draftMode) stats.maxStepSec = Math.max(stats.maxStepSec, Math.floor((Date.now() - stepStartedAt) / 1000));

  if (draftMode) {
    // Try sendRichMessageDraft first (Bot API 10.1) — native markdown rendering.
    // Falls back to sendMessageDraft (HTML), then to message mode.
    if (richDraftAvailable) {
      const mdText = formatProgressMarkdown(entries, currentTool, stepSec);
      if (mdText) {
        draftInFlight = true;
        telegramPostResult('sendRichMessageDraft', {
          chat_id: Number(chatId),
          ...THREAD,
          draft_id: nextDraftId(),
          rich_message: { markdown: mdText },
          ...DRAFT_STOP,
        }, (ok, _id, _desc, rejected, retryAfter) => {
          if (ok) { draftSent(); return; }
          if (!rejected) { retryLater(retryAfter); return; }
          richDraftAvailable = false;
          // Retry with plain sendMessageDraft now if the budget allows
          if (claimAiAction(chatId)) sendPlainDraft(text);
          else { stats.skipped++; draftInFlight = false; lastProgressText = ''; }
        });
        return;
      }
    }
    // Fallback: plain sendMessageDraft with HTML
    draftInFlight = true;
    sendPlainDraft(text);
    return;
  }

  if (messageId) {
    telegramPost('editMessageText', {
      chat_id: chatId,
      message_id: Number(messageId),
      text,
      parse_mode: 'HTML',
      reply_markup: STOP_MARKUP,
    });
  } else {
    // Fell back from draft mode with no message yet — create one to edit.
    telegramPostResult('sendMessage', {
      chat_id: chatId,
      ...THREAD,
      text,
      parse_mode: 'HTML',
      disable_notification: true,
      reply_markup: STOP_MARKUP,
    }, (ok, msgId) => {
      if (msgId) messageId = String(msgId);
    });
  }
}

// A dropped request (network, timeout, 429, 5xx) is retried after a backoff
// (3s doubling to 30s, or Telegram's retry_after). Only Telegram rejecting
// the call moves to the next fallback.
function draftSent() {
  draftInFlight = false;
  backoffMs = 0;
  const now = Date.now();
  if (lastSentAt) stats.maxGapSec = Math.max(stats.maxGapSec, Math.round((now - lastSentAt) / 1000));
  lastSentAt = now;
  stats.sent++;
}

function retryLater(retryAfterSec) {
  draftInFlight = false;
  stats.failed++;
  noteFlood(chatId, retryAfterSec);
  backoffMs = Math.min(Math.max(backoffMs * 2, 3000), 30000);
  blockedUntil = Date.now() + (retryAfterSec > 0 ? retryAfterSec * 1000 : backoffMs);
  lastProgressText = '';
}

function sendPlainDraft(text) {
  telegramPostResult('sendMessageDraft', {
    chat_id: Number(chatId),
    ...THREAD,
    draft_id: nextDraftId(),
    text,
    parse_mode: 'HTML',
    ...DRAFT_STOP,
  }, (ok, _id, _desc, rejected, retryAfter) => {
    if (ok) { draftSent(); return; }
    if (!rejected) { retryLater(retryAfter); return; }
    draftInFlight = false;
    draftMode = false;
    lastProgressText = '';
    lastEditAt = 0;
  });
}

// --- Telegram API ---

function telegramPost(method, body) {
  const postData = JSON.stringify(body);
  const req = https.request({
    hostname: 'api.telegram.org',
    path: `/bot${token}/${method}`,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(postData),
    },
    timeout: 3000,
  }, (res) => {
    if (res.statusCode !== 200) debugLog('api-fail', { method, status: res.statusCode });
    res.resume();
  });
  req.on('error', (e) => debugLog('api-error', { method, error: e.code || e.message }));
  req.on('timeout', () => { debugLog('api-timeout', { method }); req.destroy(); });
  req.write(postData);
  req.end();
}

// Like telegramPost but parses the response so callers can detect failures
// (e.g. sendMessageDraft unsupported) and read a returned message_id.
// cb(ok, messageId, description, rejected, retryAfter) runs once; `rejected`
// is true when Telegram answered with a 4xx other than 429, i.e. retrying
// won't help; retryAfter is a 429's wait in seconds.
function telegramPostResult(method, body, done) {
  let called = false;
  const cb = (...args) => { if (!called) { called = true; done(...args); } };
  const postData = JSON.stringify(body);
  const req = https.request({
    hostname: 'api.telegram.org',
    path: `/bot${token}/${method}`,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(postData),
    },
    timeout: 3000,
  }, (res) => {
    let data = '';
    res.on('data', chunk => data += chunk);
    res.on('end', () => {
      try {
        const parsed = JSON.parse(data);
        if (parsed.ok !== true) debugLog('api-fail', { method, code: parsed.error_code, description: parsed.description });
        const code = parsed.error_code || res.statusCode;
        const rejected = parsed.ok !== true && code >= 400 && code < 500 && code !== 429;
        const retryAfter = (parsed.parameters && parsed.parameters.retry_after) || 0;
        cb(parsed.ok === true, (parsed.result && parsed.result.message_id) || null, parsed.description || '', rejected, retryAfter);
      } catch { debugLog('api-fail', { method, status: res.statusCode, unparsable: true }); cb(false, null, '', false); }
    });
  });
  req.on('error', (e) => { if (!called) debugLog('api-error', { method, error: e.code || e.message }); cb(false, null, '', false); });
  req.on('timeout', () => { debugLog('api-timeout', { method }); cb(false, null, '', false); req.destroy(); });
  req.write(postData);
  req.end();
}

// --- Main ---

sendTyping();
updateProgress(); // show something immediately rather than waiting a full tick
const typingInterval = setInterval(sendTyping, TYPING_INTERVAL_MS);
const progressInterval = setInterval(updateProgress, PROGRESS_INTERVAL_MS);

process.on('SIGTERM', () => {
  clearInterval(typingInterval);
  clearInterval(progressInterval);
  cleanup();
  process.exit(0);
});
