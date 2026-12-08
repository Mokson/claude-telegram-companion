#!/usr/bin/env node
// Background daemon: typing indicator + progress display.
//
// Two display modes:
//   - message (default): edits one persistent progress message in place
//     (quiet HTML blockquote via editMessageText).
//   - draft: streams progress via sendRichMessageDraft/sendMessageDraft
//     (private chats, ephemeral 30s preview, auto-clears on the real reply).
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
const DRAFT_ID = 1;
let draftMode = messageArg === 'draft';
let richDraftAvailable = true;
let messageId = draftMode ? null : messageArg;

const token = readToken();
if (!token) process.exit(1);

fs.writeFileSync(P.PID_FILE, String(process.pid));
debugLog('daemon-start', { mode: messageArg, slot: P.slot });
process.on('exit', (code) => debugLog('daemon-exit', { code, slot: P.slot, draftMode, richDraftAvailable }));

// Long enough to cover extended autonomous tasks; turn teardown normally
// stops the daemon much earlier via STOP_FILE or active-file removal.
const MAX_DURATION_MS = 30 * 60 * 1000;
const TYPING_INTERVAL_MS = 4000;
const PROGRESS_INTERVAL_MS = 3000;
const startedAt = Date.now();

let lastProgressText = '';
let lastEditAt = 0;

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

function sendTyping() {
  if (shouldStop()) { cleanup(); process.exit(0); }
  telegramPost('sendChatAction', { chat_id: chatId, ...THREAD, action: 'typing' });
}

// --- Progress ---

function updateProgress() {
  if (shouldStop()) { cleanup(); process.exit(0); }

  const entries = readProgressLog();
  const currentTool = readCurrentTool();
  if (entries.length === 0 && !currentTool) return;

  const text = formatProgress(entries, currentTool);
  if (!text) return;

  const elapsed = Date.now() - lastEditAt;
  if (text === lastProgressText) {
    // Message mode: an unchanged message needs no edit. Draft mode: re-send
    // before the ~30s draft TTL so a long single-tool step doesn't vanish.
    if (!draftMode || elapsed < 20000) return;
  } else if (elapsed < 2000) {
    return;
  }

  lastProgressText = text;
  lastEditAt = Date.now();

  if (draftMode) {
    // Try sendRichMessageDraft first (Bot API 10.1) — native markdown rendering.
    // Falls back to sendMessageDraft (HTML), then to message mode.
    if (richDraftAvailable) {
      const mdText = formatProgressMarkdown(entries, currentTool);
      if (mdText) {
        telegramPostResult('sendRichMessageDraft', {
          chat_id: Number(chatId),
          ...THREAD,
          draft_id: DRAFT_ID,
          rich_message: { markdown: mdText },
          ...DRAFT_STOP,
        }, (ok) => {
          if (!ok) {
            richDraftAvailable = false;
            // Immediately retry with plain sendMessageDraft
            telegramPostResult('sendMessageDraft', {
              chat_id: Number(chatId),
              ...THREAD,
              draft_id: DRAFT_ID,
              text,
              parse_mode: 'HTML',
              ...DRAFT_STOP,
            }, (ok2) => {
              if (!ok2) {
                draftMode = false;
                lastProgressText = '';
                lastEditAt = 0;
              }
            });
          }
        });
        return;
      }
    }
    // Fallback: plain sendMessageDraft with HTML
    telegramPostResult('sendMessageDraft', {
      chat_id: Number(chatId),
      ...THREAD,
      draft_id: DRAFT_ID,
      text,
      parse_mode: 'HTML',
      ...DRAFT_STOP,
    }, (ok) => {
      if (!ok) {
        draftMode = false;
        lastProgressText = '';
        lastEditAt = 0;
      }
    });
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
function telegramPostResult(method, body, cb) {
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
        cb(parsed.ok === true, (parsed.result && parsed.result.message_id) || null, parsed.description || '');
      } catch { debugLog('api-fail', { method, status: res.statusCode, unparsable: true }); cb(false, null, ''); }
    });
  });
  req.on('error', (e) => { debugLog('api-error', { method, error: e.code || e.message }); cb(false, null, ''); });
  req.on('timeout', () => { debugLog('api-timeout', { method }); req.destroy(); cb(false, null, ''); });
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
