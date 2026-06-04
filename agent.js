// AI agent module — wraps the Anthropic Messages API.
// Exposes task-specific helpers (currently: summarizeJob) plus a generic callClaude()
// primitive for future tasks (e.g., draftMessage for contact outreach).

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const DEFAULT_MODEL = 'claude-haiku-4-5';

async function callClaude({ apiKey, model, system, messages, maxTokens = 1024 }) {
  if (!apiKey) {
    throw new Error('חסר API key — פתח "הגדרות AI" בפופאפ והדבק מפתח Anthropic.');
  }
  const res = await fetch(ANTHROPIC_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify({
      model: model || DEFAULT_MODEL,
      max_tokens: maxTokens,
      system,
      messages
    })
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const j = await res.json();
      detail = (j && j.error && j.error.message) || detail;
    } catch (_) {}
    throw new Error(`Claude API ${res.status}: ${detail}`);
  }
  const data = await res.json();
  return (data.content && data.content[0] && data.content[0].text) || '';
}

const SUMMARIZE_SYSTEM = `You are a career assistant helping a job seeker triage LinkedIn job postings.
The user is described in <profile>. Read each job description and return a JSON object with these exact keys:
- "yearsRequired": short Hebrew string (e.g. "0-1 שנים" / "3+ שנים" / "Junior" / "Entry level" / "ללא ניסיון") or null if not stated.
- "technologies": array of strings — required technologies/skills explicitly mentioned (deduplicated, max 12).
- "roleSummary": 2-3 short sentences in Hebrew describing what the role does.
- "personalNotes": 1-2 sentences in Hebrew assessing fit to the user's profile (mention specific overlaps or gaps). If profile is empty, return "אין פרופיל מוגדר — לא ניתן להעריך התאמה.".

Output ONLY raw JSON. No markdown fences, no preamble, no trailing commentary.`;

async function summarizeJob({ description, userProfile, apiKey, model, agentMemory }) {
  if (!description) throw new Error('אין תיאור משרה לסיכום.');
  const userMsg = `<profile>\n${userProfile || '(לא הוגדר פרופיל)'}\n</profile>\n\n<job_description>\n${description}\n</job_description>`;
  const text = await callClaude({
    apiKey,
    model,
    system: SUMMARIZE_SYSTEM + buildFeedbackBlock(agentMemory),
    messages: [{ role: 'user', content: userMsg }],
    maxTokens: 800
  });
  // Robust JSON parsing — strip stray markdown fences if Claude added them despite instructions.
  const cleaned = String(text).replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch (e) {
    throw new Error('לא הצלחתי לפענח את תגובת Claude כ-JSON. תחילת התגובה: ' + cleaned.slice(0, 200));
  }
}

const EVALUATE_SYSTEM = `You are a career assistant helping a job seeker triage LinkedIn job postings.
The user profile is in <profile>. Read each job description and decide if it matches the user's profile.

Return ONLY raw JSON with these exact keys:
- "verdict": one of "match" / "maybe" / "no-match".
  - "match" = clearly aligned with the user's experience and goals.
  - "maybe" = some alignment, but with gaps (e.g., requires slightly more experience, partial tech overlap).
  - "no-match" = too senior, unrelated domain, or required experience clearly far beyond profile.
- "score": integer 0-10 indicating fit strength (10 = perfect match).
- "reasoning": one short Hebrew sentence explaining the verdict. For "no-match", be SPECIFIC about the gap — quote the requirement from the job (e.g. "דורש 5+ שנים ב-Java, הפרופיל הוא ג'וניור Python") rather than generic statements.
- "yearsRequired": short Hebrew string (e.g. "0-1 שנים" / "3+ שנים" / "Junior" / "Entry level" / "ללא ניסיון") or null if not stated.
- "technologies": array of strings — required technologies/skills explicitly mentioned (deduplicated, max 12).
- "roleSummary": 2-3 short sentences in Hebrew describing what the role does.
- "personalNotes": 1-2 sentences in Hebrew assessing fit to the user's profile, mentioning specific overlaps or gaps. If profile is empty, return "אין פרופיל מוגדר — לא ניתן להעריך התאמה.".

No markdown, no preamble, just the raw JSON object.`;

function buildFeedbackBlock(agentMemory) {
  if (!agentMemory || !Array.isArray(agentMemory.chatHistory) || agentMemory.chatHistory.length === 0) return '';
  const userMessages = agentMemory.chatHistory.filter(m => m.role === 'user').map(m => '- ' + m.content);
  if (userMessages.length === 0) return '';
  return `\n\nThe user has provided the following feedback in past chat sessions. Apply ALL of these as binding rules when evaluating future jobs:\n${userMessages.join('\n')}`;
}

async function evaluateAndSummarizeJob({ description, userProfile, apiKey, model, agentMemory }) {
  if (!description) throw new Error('אין תיאור משרה לבדיקה.');
  const userMsg = `<profile>\n${userProfile || '(לא הוגדר פרופיל)'}\n</profile>\n\n<job_description>\n${description}\n</job_description>`;
  const text = await callClaude({
    apiKey,
    model,
    system: EVALUATE_SYSTEM + buildFeedbackBlock(agentMemory),
    messages: [{ role: 'user', content: userMsg }],
    maxTokens: 1000
  });
  const cleaned = String(text).replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    const parsed = JSON.parse(cleaned);
    // Defensive defaults
    if (!['match', 'maybe', 'no-match'].includes(parsed.verdict)) parsed.verdict = 'maybe';
    if (typeof parsed.score !== 'number') parsed.score = 5;
    if (!Array.isArray(parsed.technologies)) parsed.technologies = [];
    return parsed;
  } catch (e) {
    throw new Error('לא הצלחתי לפענח את תגובת Claude כ-JSON. תחילת התגובה: ' + cleaned.slice(0, 200));
  }
}

const CHAT_SYSTEM = `You are a career assistant helping a job seeker refine their job-filter agent.
The user will give you feedback (in Hebrew or English) about jobs that you wrongly rejected or wrongly accepted.

Your role:
1. Acknowledge what the user said clearly and briefly.
2. Restate the rule you will follow from now on (1-2 sentences in Hebrew).
3. Do NOT ramble. Keep replies short.

The user's profile is in <profile>. Treat past user messages in this chat as binding rules that will be applied to ALL future job evaluations.`;

async function chatWithAgent({ history, userProfile, apiKey, model }) {
  const messages = (history || []).map(m => ({
    role: m.role === 'user' ? 'user' : 'assistant',
    content: String(m.content || '')
  }));
  if (messages.length === 0) throw new Error('אין הודעה לשלוח.');
  const system = CHAT_SYSTEM + `\n\n<profile>\n${userProfile || '(לא הוגדר פרופיל)'}\n</profile>`;
  const text = await callClaude({ apiKey, model, system, messages, maxTokens: 500 });
  return String(text || '').trim();
}

// Draft an outreach message in Hebrew, casual tone, addressed to a specific LinkedIn
// contact about a specific job at the same company. Uses Claude's vision capability
// when a profile photo is available so the addressee form ("אחי" / "אחותי" /
// neutral) matches the contact's apparent gender.
const DRAFT_MESSAGE_SYSTEM = `אתה עוזר לסטודנט/ית למדעי המחשב לכתוב הודעה אישית קצרה ולא רשמית באמצעות LinkedIn, לאדם שעובד בחברה שיש לה משרה פתוחה. המטרה: לבקש מהאדם להגיש את קורות החיים של המשתמש למשרה הספציפית.

סגנון:
- עברית מדוברת ולא רשמית (כמו לחבר)
- 3-4 משפטים קצרים בלבד
- פתיחה: "היי {שם פרטי} מה הולך אחי?" אם נראה זכר, "היי {שם פרטי} מה הולך אחותי?" אם נראית נקבה
- אם יש תמונה — תסתכל עליה כדי להחליט אם זכר/נקבה. אם אין תמונה או לא ברור — פנייה ניטרלית בלי כינוי משפחה ("היי {שם פרטי} מה קורה?")
- הזכר בקצרה את התפקיד והחברה ("שמתי לב שאתה מפתח ב-{חברה}")
- ציין שאתה סטודנט/ית למדמ"ח לקראת סיום התואר ושמחפש/ת עבודה
- בקש בעדינות שיגיש/תגיש את הקו"ח שלך למשרה הספציפית
- סיים עם אמוג'י 🙏

חשוב מאוד:
- החזר את ההודעה בלבד — בלי הקדמה ("הנה ההודעה:" / "הינה:" וכו'), בלי הסברים אחרי, בלי סוגריים
- שמור על השם הפרטי המקורי — אל תתרגם
- בלי emoji מעבר ל-🙏 בסוף`;

// Build a message-style feedback block from the messageAgentMemory chat history.
// Separate from buildFeedbackBlock so job-evaluation rules don't pollute message tone
// and vice-versa.
function buildMessageFeedbackBlock(messageAgentMemory) {
  if (!messageAgentMemory || !Array.isArray(messageAgentMemory.chatHistory) ||
      messageAgentMemory.chatHistory.length === 0) return '';
  const userMessages = messageAgentMemory.chatHistory
    .filter(m => m.role === 'user').map(m => '- ' + m.content);
  if (!userMessages.length) return '';
  return `\n\nהמשתמש נתן את הפידבק הבא על הודעות שניסחת בעבר. החל את כל הכללים האלה כשאתה מנסח הודעה חדשה:\n${userMessages.join('\n')}`;
}

async function draftOutreachMessage({ contact, job, userProfile, apiKey, model, agentMemory, messageAgentMemory }) {
  if (!apiKey) throw new Error('חסר API key — פתח "הגדרות AI" בפופאפ והדבק מפתח Anthropic.');
  if (!contact || !contact.name) throw new Error('חסרים פרטי איש קשר');
  if (!job || !job.title) throw new Error('חסרים פרטי משרה');

  const userContent = [];
  // Vision: include the profile photo so Claude can pick "אחי" / "אחותי" by appearance.
  if (contact.photoUrl) {
    userContent.push({
      type: 'image',
      source: { type: 'url', url: contact.photoUrl }
    });
  }

  const lines = [
    `איש קשר: ${contact.name}`,
    contact.headline ? `התפקיד של איש הקשר: ${contact.headline}` : '',
    `שם החברה: ${job.company || '(לא צוין)'}`,
    `המשרה שאני מבקש שיגיש אליה את הקו"ח: ${job.title}`,
    job.description ? `תיאור משרה (לידיעה — אל תצטט):\n${String(job.description).slice(0, 800)}` : '',
    '',
    `הפרופיל שלי:`,
    userProfile || '(לא הוגדר פרופיל — כתוב בכל זאת בסגנון של סטודנט/ית למדמ"ח שמחפש/ת עבודה)'
  ].filter(Boolean);

  userContent.push({ type: 'text', text: lines.join('\n') });

  // System prompt = base instructions + chat-based feedback rules accumulated from the
  // dedicated message-style chat (separate from job-filter feedback).
  const system = DRAFT_MESSAGE_SYSTEM
    + buildMessageFeedbackBlock(messageAgentMemory)
    + buildFeedbackBlock(agentMemory);

  const text = await callClaude({
    apiKey,
    model: model || DEFAULT_MODEL,
    system,
    messages: [{ role: 'user', content: userContent }],
    maxTokens: 600
  });
  return String(text || '').trim();
}

const MESSAGE_CHAT_SYSTEM = `אתה עוזר לסטודנט/ית למדעי המחשב לחדד את סגנון הניסוח של הודעות הפנייה ב-LinkedIn.
המשתמש ייתן לך פידבק על הודעות שניסחת בעבר — מה עבד, מה לא, מילים שלא להשתמש בהן, סגנון פתיחה/סגירה שעדיף, וכו'.

תפקידך:
1. הבן את הפידבק בקצרה.
2. נסח מחדש בעברית (1-2 משפטים) את הכלל שאתה תאמץ מכאן והלאה.
3. אל תרצה — תשובה קצרה ויעילה.

הפידבק שתקבל יוזרק כחוקים מחייבים בכל הודעה עתידית שתנסח באמצעות draftOutreachMessage.`;

async function chatWithMessageAgent({ history, userProfile, apiKey, model }) {
  const messages = (history || []).map(m => ({
    role: m.role === 'user' ? 'user' : 'assistant',
    content: String(m.content || '')
  }));
  if (!messages.length) throw new Error('אין הודעה לשלוח.');
  const system = MESSAGE_CHAT_SYSTEM + `\n\n<profile>\n${userProfile || '(לא הוגדר פרופיל)'}\n</profile>`;
  const text = await callClaude({ apiKey, model, system, messages, maxTokens: 400 });
  return String(text || '').trim();
}

// ============================================================
// Telegram Bot API wrappers — used by the connect-accepted push flow.
// All calls go straight from the browser (content script / popup) to
// https://api.telegram.org. No backend server, no relay.
//
// The bot token is treated as a credential just like the Anthropic API key:
// stored in chrome.storage.local, never synced, never exposed to a remote
// origin we don't control.
// ============================================================

const TELEGRAM_API_BASE = 'https://api.telegram.org';

async function telegramApiCall(method, botToken, payload) {
  if (!botToken) throw new Error('חסר Telegram bot token');
  const url = `${TELEGRAM_API_BASE}/bot${botToken}/${method}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {})
  });
  let data = null;
  try { data = await res.json(); } catch (_) {}
  if (!res.ok || !data || data.ok === false) {
    const detail = (data && data.description) || res.statusText || 'unknown error';
    throw new Error(`Telegram ${method} ${res.status}: ${detail}`);
  }
  return data.result;
}

// Send a text message to the user's Telegram chat. `inlineKeyboard` is an
// array of row arrays of { text, callback_data } button descriptors.
// Returns the Telegram message object (use .message_id to edit it later).
async function telegramSend({ botToken, chatId, text, inlineKeyboard, replyToMessageId, parseMode }) {
  if (!chatId) throw new Error('חסר Telegram chat_id');
  const payload = {
    chat_id: chatId,
    text: String(text || ''),
    disable_web_page_preview: true
  };
  if (parseMode) payload.parse_mode = parseMode;
  if (inlineKeyboard && inlineKeyboard.length) {
    payload.reply_markup = { inline_keyboard: inlineKeyboard };
  }
  if (replyToMessageId) payload.reply_to_message_id = replyToMessageId;
  return telegramApiCall('sendMessage', botToken, payload);
}

// Edit an existing Telegram message in-place. We use this to update the
// approve/dismiss bubble to "⏳ שולח…" → "✓ נשלח" / "✗ נדחה" / "⚠ נכשל".
async function telegramEditMessage({ botToken, chatId, messageId, text, inlineKeyboard, parseMode }) {
  if (!chatId) throw new Error('חסר Telegram chat_id');
  if (!messageId) throw new Error('חסר Telegram message_id');
  const payload = {
    chat_id: chatId,
    message_id: messageId,
    text: String(text || ''),
    disable_web_page_preview: true
  };
  if (parseMode) payload.parse_mode = parseMode;
  // editMessageText requires reply_markup explicitly; pass empty object to remove buttons.
  payload.reply_markup = inlineKeyboard && inlineKeyboard.length
    ? { inline_keyboard: inlineKeyboard }
    : { inline_keyboard: [] };
  return telegramApiCall('editMessageText', botToken, payload);
}

// Short-poll for new updates (callback_query taps, plain messages).
// Pass the highest update_id seen + 1 as `offset` to acknowledge / drop
// older updates from the server queue. Returns the array of updates.
async function telegramGetUpdates({ botToken, offset, timeout = 0, allowedUpdates }) {
  if (!botToken) throw new Error('חסר Telegram bot token');
  // We use GET with query params (Telegram supports both); keeps the request
  // light and avoids preflight on some networks.
  const params = new URLSearchParams();
  if (offset != null) params.set('offset', String(offset));
  params.set('timeout', String(timeout));
  if (allowedUpdates && allowedUpdates.length) {
    params.set('allowed_updates', JSON.stringify(allowedUpdates));
  }
  const url = `${TELEGRAM_API_BASE}/bot${botToken}/getUpdates?${params.toString()}`;
  const res = await fetch(url, { method: 'GET' });
  let data = null;
  try { data = await res.json(); } catch (_) {}
  if (!res.ok || !data || data.ok === false) {
    const detail = (data && data.description) || res.statusText || 'unknown error';
    throw new Error(`Telegram getUpdates ${res.status}: ${detail}`);
  }
  return Array.isArray(data.result) ? data.result : [];
}

// Acknowledge a callback_query tap so the phone's button stops showing its
// loading spinner. Optionally surfaces a small toast on the user's screen
// (e.g. "מאשר…" / "מבטל").
// Given the full list of role-options shown on theworker.co.il's company
// interviews page, plus the user's target job title + description, pick the
// roles whose interview questions are most likely to be relevant. Returns
// an array of role strings exactly as they appear in the input list (so we
// can match them back to <option> elements for the dropdown filter).
const SELECT_ROLES_SYSTEM = `You help a job-seeker find relevant interview questions.
Given:
- A list of role names (in Hebrew or English) that have interview questions available on a job-questions website
- The job title and description the user wants to apply to

Pick UP TO 5 role names from the list whose interview questions are MOST likely to be relevant to the user's target job. Include roles that:
- Match the target job's domain (e.g. "Backend Developer" for a backend role)
- Have transferable technical knowledge (e.g. "Software Engineer" / "Full Stack" for any developer role)
- Test similar tools/languages mentioned in the job description

Do NOT include unrelated roles (e.g. sales, HR, finance for a developer job).
If "כל התפקידים" or similar all-encompassing option appears, EXCLUDE it (the user wants targeted roles, not everything).

Output ONLY a JSON array of strings — the chosen role names copied EXACTLY (character-for-character, no edits) from the input list. No markdown, no commentary. Example: ["מהנדס תוכנה", "מפתח Backend"]`;

async function selectRelevantInterviewRoles({ allRoles, jobTitle, jobDescription, apiKey, model }) {
  if (!Array.isArray(allRoles) || allRoles.length === 0) return [];
  // Skip the AI call if the list is tiny — just use all of them (capped at 5).
  if (allRoles.length <= 3) return allRoles.slice(0, 5);
  const userMsg = `Target job:
Title: ${jobTitle || '(לא צוין)'}
Description:
${(jobDescription || '(אין תיאור)').slice(0, 4000)}

Available role options (one per line):
${allRoles.map((r, i) => `${i + 1}. ${r}`).join('\n')}

Pick up to 5 most relevant role names. Reply with only the JSON array.`;
  const text = await callClaude({
    apiKey,
    model,
    system: SELECT_ROLES_SYSTEM,
    messages: [{ role: 'user', content: userMsg }],
    maxTokens: 500
  });
  const cleaned = String(text).replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (e) {
    console.warn('[LJM agent] selectRelevantInterviewRoles parse failed; raw text:', cleaned.slice(0, 200));
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  // Filter — keep only entries that exactly match something in allRoles.
  // Claude may very occasionally normalise spacing; do a tolerant compare
  // (collapse whitespace, lowercase) as fallback.
  const allLower = allRoles.map(r => r.replace(/\s+/g, ' ').trim().toLowerCase());
  const picked = [];
  for (const p of parsed) {
    if (typeof p !== 'string') continue;
    const exactIdx = allRoles.indexOf(p);
    if (exactIdx >= 0) { picked.push(allRoles[exactIdx]); continue; }
    const normIdx = allLower.indexOf(p.replace(/\s+/g, ' ').trim().toLowerCase());
    if (normIdx >= 0) picked.push(allRoles[normIdx]);
  }
  return picked.slice(0, 5);
}

async function telegramAnswerCallback({ botToken, callbackQueryId, text, showAlert }) {
  if (!callbackQueryId) throw new Error('חסר callback_query_id');
  const payload = { callback_query_id: callbackQueryId };
  if (text) payload.text = String(text).slice(0, 200);
  if (showAlert) payload.show_alert = true;
  return telegramApiCall('answerCallbackQuery', botToken, payload);
}

window.LJM_agent = {
  callClaude,
  summarizeJob,
  evaluateAndSummarizeJob,
  chatWithAgent,
  chatWithMessageAgent,
  draftOutreachMessage,
  selectRelevantInterviewRoles,
  telegramSend,
  telegramEditMessage,
  telegramGetUpdates,
  telegramAnswerCallback
};
