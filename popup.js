const tbody = document.getElementById('jobs-tbody');
const emptyState = document.getElementById('empty-state');
const counter = document.getElementById('counter');
const exportBtn = document.getElementById('export-btn');
const clearBtn = document.getElementById('clear-btn');
const clearBlocksBtn = document.getElementById('clear-blocks-btn');

// Stores jobIds (not company names) of jobs whose contacts panel is currently
// expanded. Was once per-company but that collapsed/expanded ALL jobs at the
// same company in lock-step, which broke when two different roles existed at
// the same company. Kept the name for backwards-compat with the persisted
// state shape — stale company-name entries in saved state just won't match
// any job row's jobId, so they harmlessly disappear after first render.
const expandedCompanies = new Set();
const expandedSummaries = new Set();
const expandedInterviewPanels = new Set(); // jobIds whose interview-Q panel is open
const expandedMessageHistories = new Set(); // "<company>::<index>" keys whose message-history panel is open
// Same key shape — tracks which contact rows currently have a draft-message
// panel open. Without this, generating a draft triggers a companyContacts
// storage write → loadAll() re-renders → the dynamically-appended panel
// disappears mid-flow. We persist this across re-renders by re-injecting
// the panel after each render.
const expandedDraftPanels = new Set();
// Selected-companies tab (Iteration 26): keep track of which company cards
// have their "discovered jobs" rollup open. Keyed by slug.
const expandedSelectedCompanies = new Set();
// Per-job auto-connect count chosen by the user (in-memory only — survives
// re-renders inside the same popup session but resets to 1 when the popup
// is reopened). Without this, the `<select>` resets on every render because
// any storage change triggers loadAll() which rebuilds the whole table.
const autoConnectCounts = new Map();
let currentTab = 'matched';
let notificationsSubTab = 'connections'; // within the bell tab: 'connections' | 'messages'

// ── Persist popup UI state across opens ────────────────────────────────────
// Chrome closes the popup as soon as it loses focus and reopens it fresh, so
// any in-memory state (current tab, expanded rows, scroll position) is lost.
// We snapshot it to storage on every change and restore on load.
const POPUP_UI_STATE_KEY = 'popupUiState';
let _restoringPopupState = false;

// The popup's body has max-height: 600px, which means actual scrolling
// happens on <html> (document.documentElement) — not on window. Read & write
// scroll position from whichever element is non-zero so we work in either
// model.
function _getScrollY() {
  // Take the MAX of all three — when both <html> and <body> have non-zero
  // scrollTop (which happens here because <html> has 8px of nav scroll and
  // <body> is the actual content scroller with overflow-y:auto), `||` would
  // wrongly pick the small <html> value. Math.max gives us the real
  // user-facing scroll position regardless of which element is scrolling.
  const docElTop = (document.documentElement && document.documentElement.scrollTop) || 0;
  const bodyTop = (document.body && document.body.scrollTop) || 0;
  const winTop = window.scrollY || 0;
  return Math.max(docElTop, bodyTop, winTop);
}
function _setScrollY(y) {
  // Set on every plausible target — only the actively-scrolling one will
  // accept; the others no-op safely.
  if (document.documentElement) document.documentElement.scrollTop = y;
  if (document.body) document.body.scrollTop = y;
  try { window.scrollTo(0, y); } catch (_) {}
}

function savePopupUiState() {
  if (_restoringPopupState) return; // don't save while restoring
  const state = {
    currentTab,
    notificationsSubTab,
    expandedCompanies: [...expandedCompanies],
    expandedSummaries: [...expandedSummaries],
    expandedInterviewPanels: [...expandedInterviewPanels],
    expandedMessageHistories: [...expandedMessageHistories],
    expandedDraftPanels: [...expandedDraftPanels],
    scrollY: _getScrollY(),
    ts: Date.now()
  };
  console.log('[LJM popup-ui] save · scrollY=' + state.scrollY +
    ' (docEl=' + (document.documentElement && document.documentElement.scrollTop) +
    ' body=' + (document.body && document.body.scrollTop) +
    ' window=' + window.scrollY + ')');
  try { chrome.storage.local.set({ [POPUP_UI_STATE_KEY]: state }); } catch (_) {}
}
function restorePopupUiState() {
  return new Promise(resolve => {
    chrome.storage.local.get({ [POPUP_UI_STATE_KEY]: null }, ({ [POPUP_UI_STATE_KEY]: s }) => {
      if (!s) { resolve(0); return; }
      _restoringPopupState = true;
      try {
        if (typeof s.currentTab === 'string') currentTab = s.currentTab;
        if (typeof s.notificationsSubTab === 'string') notificationsSubTab = s.notificationsSubTab;
        if (Array.isArray(s.expandedCompanies)) {
          expandedCompanies.clear();
          s.expandedCompanies.forEach(c => expandedCompanies.add(c));
        }
        if (Array.isArray(s.expandedSummaries)) {
          expandedSummaries.clear();
          s.expandedSummaries.forEach(j => expandedSummaries.add(j));
        }
        if (Array.isArray(s.expandedInterviewPanels)) {
          expandedInterviewPanels.clear();
          s.expandedInterviewPanels.forEach(j => expandedInterviewPanels.add(j));
        }
        if (Array.isArray(s.expandedMessageHistories)) {
          expandedMessageHistories.clear();
          s.expandedMessageHistories.forEach(k => expandedMessageHistories.add(k));
        }
        if (Array.isArray(s.expandedDraftPanels)) {
          expandedDraftPanels.clear();
          s.expandedDraftPanels.forEach(k => expandedDraftPanels.add(k));
        }
        // Sync tab button highlight (loadAll renders TBODY but the tab btns
        // come from popup.html and need their .active class updated).
        document.querySelectorAll('#tabs .tab-btn').forEach(b =>
          b.classList.toggle('active', b.dataset.tab === currentTab));
      } finally {
        _restoringPopupState = false;
      }
      resolve(typeof s.scrollY === 'number' ? s.scrollY : 0);
    });
  });
}
// Debounce scroll-save so we don't spam storage during fast scrolls. But
// keep it SHORT (50ms) because the popup may close before the timer fires.
let _scrollSaveTimer = null;
function _onScroll() {
  clearTimeout(_scrollSaveTimer);
  _scrollSaveTimer = setTimeout(savePopupUiState, 50);
}
function _flushSave() {
  clearTimeout(_scrollSaveTimer);
  savePopupUiState();
}
// Scroll bubbles to document but not to window when the scroller is <html>.
// Listen on BOTH window and document — one of them will fire.
window.addEventListener('scroll', _onScroll, { passive: true });
document.addEventListener('scroll', _onScroll, { passive: true, capture: true });
// Chrome popups close immediately on losing focus — flush any pending save
// synchronously so the latest scroll position is in storage before exit.
window.addEventListener('blur', _flushSave);
window.addEventListener('pagehide', _flushSave);
window.addEventListener('beforeunload', _flushSave);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) _flushSave();
});

const TABLE_HEADERS = {
  // "קישור למשרה" column merged into the תפקיד cell — the job title is now
  // a hyperlink to the LinkedIn job posting.
  // "פורסם" is a narrow column showing the LinkedIn "X weeks ago" / Hebrew
  // equivalent so you can see at a glance how stale a posting is.
  matched: ['חברה', 'פורסם', 'תפקיד', 'אנשי קשר', ''],
  rejected: ['חברה', 'פורסם', 'תפקיד', 'סיבה לדחייה', ''],
  // Same layout as matched, plus a "הוגש ע"י" column that names the contact
  // (or contacts) whose "קו"ח הוגשו" pill was toggled while this job was
  // expanded — surfacing accountability for past submissions.
  submitted: ['חברה', 'פורסם', 'תפקיד', 'אנשי קשר', 'הוגש ע"י', ''],
  // Same layout as matched plus a "הועבר ב" column showing when the job was
  // parked. The job is hidden from "מתאימות" but kept in savedJobs so future
  // scans skip re-evaluation.
  parked: ['חברה', 'פורסם', 'תפקיד', 'אנשי קשר', 'הועבר ב', ''],
  notifications: [] // single-cell rich rows — no column headers
};

function renderTableHead(tab) {
  const thead = document.getElementById('jobs-thead');
  if (!thead) return;
  const headers = TABLE_HEADERS[tab] || [];
  thead.innerHTML = '<tr>' + headers.map((h, idx) => {
    // Last empty cell becomes the "collapse all" button (which sits leftmost
    // in our RTL layout, matching user expectation).
    if (idx === headers.length - 1 && !h) {
      return '<th><button class="collapse-all-btn" type="button" title="סגור את כל הכרטיסיות הפתוחות">⏮</button></th>';
    }
    return `<th>${escapeHtml(h)}</th>`;
  }).join('') + '</tr>';
}

// ============================================================
// AI Settings — Anthropic API key + model + user profile (iteration 7)
// ============================================================

function loadAiSettings() {
  return new Promise(resolve => {
    chrome.storage.local.get({
      aiSettings: { apiKey: '', model: 'claude-haiku-4-5', userSchool: '' },
      userProfile: ''
    }, d => resolve({
      apiKey: (d.aiSettings && d.aiSettings.apiKey) || '',
      model: (d.aiSettings && d.aiSettings.model) || 'claude-haiku-4-5',
      userSchool: (d.aiSettings && d.aiSettings.userSchool) || '',
      userProfile: d.userProfile || ''
    }));
  });
}

function saveAiSettings({ apiKey, model, userProfile, userSchool }) {
  return new Promise(resolve => {
    chrome.storage.local.set({
      aiSettings: { apiKey, model, userSchool: userSchool || '' },
      userProfile
    }, resolve);
  });
}

function initAiSettingsUI() {
  const keyInput = document.getElementById('ai-api-key');
  const modelSelect = document.getElementById('ai-model');
  const profileInput = document.getElementById('ai-user-profile');
  const schoolInput = document.getElementById('ai-user-school');
  const saveBtn = document.getElementById('ai-settings-save');
  const statusEl = document.getElementById('ai-settings-status');
  if (!keyInput || !saveBtn) return;

  loadAiSettings().then(({ apiKey, model, userProfile, userSchool }) => {
    keyInput.value = apiKey;
    if (modelSelect) modelSelect.value = model;
    if (profileInput) profileInput.value = userProfile;
    if (schoolInput) schoolInput.value = userSchool || '';
  });

  saveBtn.addEventListener('click', async () => {
    await saveAiSettings({
      apiKey: keyInput.value.trim(),
      model: modelSelect ? modelSelect.value : 'claude-haiku-4-5',
      userProfile: profileInput ? profileInput.value.trim() : '',
      userSchool: schoolInput ? schoolInput.value.trim() : ''
    });
    statusEl.textContent = '✓ נשמר';
    setTimeout(() => { statusEl.textContent = ''; }, 2000);
  });
}

// ============================================================
// Telegram settings — bot token + chat_id + enable flag.
// Stored under chrome.storage.local.telegramSettings = {botToken, chatId, enabled}.
// Used by content.js (enqueueTelegramApproval + pollTelegramApprovals) and
// by this popup (test message + faster poll while open).
// ============================================================
function loadTelegramSettings() {
  return new Promise(resolve => {
    chrome.storage.local.get({
      telegramSettings: { botToken: '', chatId: '', enabled: false }
    }, d => {
      const t = d.telegramSettings || {};
      resolve({
        botToken: t.botToken || '',
        chatId: t.chatId || '',
        enabled: !!t.enabled
      });
    });
  });
}

function saveTelegramSettings({ botToken, chatId, enabled }) {
  return new Promise(resolve => {
    chrome.storage.local.set({
      telegramSettings: { botToken, chatId, enabled: !!enabled }
    }, resolve);
  });
}

function initTelegramSettingsUI() {
  const tokenInput = document.getElementById('tg-bot-token');
  const chatInput = document.getElementById('tg-chat-id');
  const enabledCb = document.getElementById('tg-enabled');
  const debugKeepTabCb = document.getElementById('tg-debug-keep-tab');
  const saveBtn = document.getElementById('tg-settings-save');
  const discoverBtn = document.getElementById('tg-discover-chat');
  const testBtn = document.getElementById('tg-send-test');
  const statusEl = document.getElementById('tg-settings-status');
  const pill = document.getElementById('tg-status-pill');
  if (!tokenInput || !saveBtn) return;

  const setStatus = (text, isError) => {
    statusEl.textContent = text || '';
    statusEl.style.color = isError ? '#c0392b' : '';
    if (text) setTimeout(() => { statusEl.textContent = ''; statusEl.style.color = ''; }, 4000);
  };
  const updatePill = (enabled, configured) => {
    if (!pill) return;
    if (enabled && configured) {
      pill.hidden = false;
      pill.textContent = '● פעיל';
      pill.style.color = '#1f9d55';
    } else if (configured) {
      pill.hidden = false;
      pill.textContent = '● מוגדר (כבוי)';
      pill.style.color = '#888';
    } else {
      pill.hidden = true;
    }
  };

  loadTelegramSettings().then(({ botToken, chatId, enabled }) => {
    tokenInput.value = botToken;
    chatInput.value = chatId;
    enabledCb.checked = enabled;
    updatePill(enabled, !!(botToken && chatId));
  });
  // Debug-keep-tab is a separate, unrelated flag stored at the top level
  // of chrome.storage.local so background.js can read it without coupling
  // to the Telegram settings shape. Default off. A previous build briefly
  // auto-enabled it (controlled by `debugAutoEnabledOnce`); now that the
  // user wants tabs closing again, we explicitly auto-disable it once
  // (controlled by `debugAutoDisabledV2`).
  chrome.storage.local.get({
    debugKeepRefreshTabOpen: false,
    debugAutoEnabledForInterviewV1: false
  }, d => {
    // One-time auto-enable for the interview-questions debug session — so
    // the theworker tab stays open and the user can inspect the console.
    if (!d.debugAutoEnabledForInterviewV1) {
      chrome.storage.local.set({
        debugKeepRefreshTabOpen: true,
        debugAutoEnabledForInterviewV1: true
      });
      if (debugKeepTabCb) debugKeepTabCb.checked = true;
    } else {
      if (debugKeepTabCb) debugKeepTabCb.checked = !!d.debugKeepRefreshTabOpen;
    }
  });

  saveBtn.addEventListener('click', async () => {
    const botToken = tokenInput.value.trim();
    const chatId = chatInput.value.trim();
    const enabled = !!enabledCb.checked;
    if (enabled && (!botToken || !chatId)) {
      setStatus('צריך גם token וגם chat_id כדי להפעיל', true);
      return;
    }
    await saveTelegramSettings({ botToken, chatId, enabled });
    // Also persist the debug flag (separate storage key).
    await new Promise(r => chrome.storage.local.set({
      debugKeepRefreshTabOpen: !!(debugKeepTabCb && debugKeepTabCb.checked)
    }, r));
    setStatus('✓ נשמר');
    updatePill(enabled, !!(botToken && chatId));
  });

  // Live-toggle: persist the debug flag the moment the user clicks the
  // checkbox, so they don't have to also press "Save" to enable debugging.
  if (debugKeepTabCb) {
    debugKeepTabCb.addEventListener('change', () => {
      chrome.storage.local.set({ debugKeepRefreshTabOpen: !!debugKeepTabCb.checked });
    });
  }

  discoverBtn.addEventListener('click', async () => {
    const botToken = tokenInput.value.trim();
    if (!botToken) { setStatus('הדבק token תחילה', true); return; }
    if (!window.LJM_agent || !window.LJM_agent.telegramGetUpdates) {
      setStatus('agent.js לא נטען', true); return;
    }
    discoverBtn.disabled = true;
    discoverBtn.textContent = '⏳';
    try {
      // Explicitly request all update types — otherwise Telegram's "remember
      // last allowed_updates" behaviour would suppress plain messages if the
      // poller ran first with ['callback_query'].
      const updates = await window.LJM_agent.telegramGetUpdates({
        botToken,
        allowedUpdates: ['message', 'edited_message', 'callback_query']
      });
      // Find the most recent message-like update and extract its chat.id.
      // Either a plain message or a callback_query carries chat info.
      let foundId = null;
      for (let i = updates.length - 1; i >= 0; i--) {
        const u = updates[i];
        const chat = (u.message && u.message.chat)
          || (u.edited_message && u.edited_message.chat)
          || (u.callback_query && u.callback_query.message && u.callback_query.message.chat);
        if (chat && chat.id != null) { foundId = chat.id; break; }
      }
      if (foundId == null) {
        setStatus('לא נמצאו הודעות — שלח לבוט "היי" ונסה שוב', true);
        return;
      }
      chatInput.value = String(foundId);
      setStatus('✓ נמצא: ' + foundId);
    } catch (e) {
      setStatus('שגיאה: ' + e.message, true);
    } finally {
      discoverBtn.disabled = false;
      discoverBtn.textContent = '🔍 גלה chat_id';
    }
  });

  testBtn.addEventListener('click', async () => {
    const botToken = tokenInput.value.trim();
    const chatId = chatInput.value.trim();
    if (!botToken || !chatId) { setStatus('צריך token + chat_id', true); return; }
    testBtn.disabled = true;
    testBtn.textContent = '⏳';
    try {
      await window.LJM_agent.telegramSend({
        botToken, chatId,
        text: '👋 שלום מ-LinkedIn Junior Dev Job Matcher!\nאם אתה רואה את ההודעה הזאת, ההגדרה עובדת.'
      });
      setStatus('✓ נשלחה — בדוק טלגרם');
    } catch (e) {
      setStatus('שגיאה: ' + e.message, true);
    } finally {
      testBtn.disabled = false;
      testBtn.textContent = '✅ שלח הודעת בדיקה';
    }
  });

  // 🔄 Reset bot state — clears the volatile bot state so a fresh /refresh
  // starts clean. Does NOT touch the bot token, chat_id, saved drafts, or
  // contact data. Useful when stuck approvals / orphan bubbles are causing
  // unexpected behavior.
  const resetBtn = document.getElementById('tg-reset-bot');
  if (resetBtn) resetBtn.addEventListener('click', async () => {
    if (!confirm(
      '🔄 איפוס מצב הבוט\n\n' +
      'מה ינוקה:\n' +
      '• כל ההצעות הפתוחות (pendingTelegramApprovals)\n' +
      '• אינטנט פעיל של /refresh\n' +
      '• תור עדכונים של טלגרם (taps שעוד לא נקלטו ייזרקו)\n\n' +
      'מה לא יוזז:\n' +
      '• Bot token + chat ID\n' +
      '• טיוטות שמורות לאנשי קשר\n' +
      '• דחיות ידניות (📛 נדחה)\n' +
      '• נתוני אנשי קשר ומשרות\n\n' +
      'להמשיך?'
    )) return;
    resetBtn.disabled = true;
    const orig = resetBtn.textContent;
    resetBtn.textContent = '⏳ מאפס…';
    try {
      const botToken = tokenInput.value.trim();
      // Step 1: drain Telegram's queue by ACKing all current updates.
      // Telegram considers an update confirmed once getUpdates is called with
      // a higher offset, so we read what's pending and then advance past it.
      let drained = 0;
      if (botToken && window.LJM_agent && window.LJM_agent.telegramGetUpdates) {
        try {
          const updates = await window.LJM_agent.telegramGetUpdates({
            botToken,
            allowedUpdates: ['message', 'callback_query', 'edited_message']
          });
          let maxId = 0;
          for (const u of updates) {
            if (typeof u.update_id === 'number' && u.update_id > maxId) maxId = u.update_id;
          }
          if (maxId > 0) {
            // Calling with offset = maxId + 1 tells Telegram "I've seen all of these".
            await window.LJM_agent.telegramGetUpdates({
              botToken,
              offset: maxId + 1,
              allowedUpdates: ['message', 'callback_query', 'edited_message']
            });
            drained = updates.length;
          }
          // Persist the new offset so the pollers don't re-fetch the drained ones.
          await new Promise(r => chrome.storage.local.set({
            lastTelegramUpdateId: maxId
          }, r));
        } catch (e) {
          console.warn('[LJM popup] reset: telegram queue drain failed:', e);
        }
      }
      // Step 2: clear local bot state.
      await new Promise(r => chrome.storage.local.set({
        pendingTelegramApprovals: {},
        pendingConnectionRefresh: null,
        connectionRefreshResult: null
      }, r));
      setStatus(`✓ אופס. ${drained > 0 ? drained + ' עדכונים נוקו מהתור. ' : ''}אפשר לשלוח /refresh חדש.`);
    } catch (e) {
      setStatus('שגיאה: ' + e.message, true);
    } finally {
      resetBtn.disabled = false;
      resetBtn.textContent = orig;
    }
  });

  // 🧪 Fake connect-accepted — for E2E testing of the Telegram flow without
  // having to wait for a real person to accept an invite. Picks the first
  // contact that lives in a company with a saved job (the same eligibility
  // requirement as the real flow), confirms with the user, then sends a
  // FAKE_CONNECT_ACCEPTED runtime message to an active LinkedIn tab.
  const fakeBtn = document.getElementById('tg-fake-connect');
  if (fakeBtn) fakeBtn.addEventListener('click', async () => {
    const botToken = tokenInput.value.trim();
    const chatId = chatInput.value.trim();
    if (!botToken || !chatId) {
      setStatus('צריך token + chat_id לפני בדיקה', true); return;
    }
    if (!enabledCb.checked) {
      setStatus('הפעל את הפוש (✅) ושמור לפני בדיקה', true); return;
    }
    fakeBtn.disabled = true;
    fakeBtn.textContent = '⏳';
    try {
      const { companyContacts = {}, savedJobs = [] } = await new Promise(r =>
        chrome.storage.local.get({ companyContacts: {}, savedJobs: [] }, r));

      // Build set of companies that have at least one saved job.
      const eligibleCompanies = new Set();
      for (const j of savedJobs) {
        if (j && j.company) eligibleCompanies.add(j.company.trim());
      }
      if (!eligibleCompanies.size) {
        setStatus('אין משרות שמורות — שמור משרה אחת לפחות לפני בדיקה', true);
        return;
      }

      // Walk contacts; pick the first one whose company is eligible.
      let pickedContact = null;
      let pickedCompany = null;
      for (const [company, list] of Object.entries(companyContacts)) {
        if (!eligibleCompanies.has((company || '').trim())) continue;
        for (const c of (list || [])) {
          if (c && c.name) { pickedContact = c; pickedCompany = company; break; }
        }
        if (pickedContact) break;
      }
      if (!pickedContact) {
        setStatus('אין איש קשר בחברה עם משרה שמורה', true);
        return;
      }

      const proceed = confirm(
        `נריץ בדיקה על:\n\n` +
        `👤 ${pickedContact.name}\n` +
        `🏢 ${pickedCompany}\n\n` +
        `Claude ינסח הודעת פנייה, היא תישלח לטלגרם עם כפתורי אישור.\n\n` +
        `שים לב: אם תלחץ ✓ בטלגרם, ההודעה תישלח באמת לאיש הקשר הזה דרך לינקדאין!\n\n` +
        `להמשיך?`
      );
      if (!proceed) { setStatus('בוטל'); return; }

      // Find an active LinkedIn tab (the content script there has the
      // enqueueTelegramApproval function + AI settings).
      const tabs = await new Promise(r =>
        chrome.tabs.query({ url: ['https://*.linkedin.com/*'] }, r));
      if (!tabs || !tabs.length) {
        setStatus('פתח לשונית לינקדאין כלשהי ונסה שוב', true);
        return;
      }

      const response = await new Promise(r => chrome.tabs.sendMessage(
        tabs[0].id,
        { type: 'FAKE_CONNECT_ACCEPTED',
          contactName: pickedContact.name,
          companyName: pickedCompany },
        { frameId: 0 },
        r
      ));
      if (chrome.runtime.lastError) {
        setStatus('שגיאה ב-tab: ' + chrome.runtime.lastError.message, true);
        return;
      }
      if (response && response.ok) {
        setStatus('✓ נשלח — בדוק טלגרם תוך כמה שניות');
      } else {
        const err = (response && response.error) || 'unknown';
        setStatus('נכשל: ' + err, true);
      }
    } catch (e) {
      setStatus('שגיאה: ' + e.message, true);
    } finally {
      fakeBtn.disabled = false;
      fakeBtn.textContent = '🧪 זייף החזרת חיבור';
    }
  });
}

function loadAgentMemory() {
  return new Promise(resolve => {
    chrome.storage.local.get({ agentMemory: { chatHistory: [] } }, d => {
      const m = d.agentMemory || { chatHistory: [] };
      if (!Array.isArray(m.chatHistory)) m.chatHistory = [];
      resolve(m);
    });
  });
}

function saveAgentMemory(memory) {
  return new Promise(resolve => chrome.storage.local.set({ agentMemory: memory }, resolve));
}

// Separate memory for the message-style chat — keeps message-tone feedback
// distinct from job-filter feedback (so each agent role only sees its own rules).
function loadMessageAgentMemory() {
  return new Promise(resolve => {
    chrome.storage.local.get({ messageAgentMemory: { chatHistory: [] } }, d => {
      const m = d.messageAgentMemory || { chatHistory: [] };
      if (!Array.isArray(m.chatHistory)) m.chatHistory = [];
      resolve(m);
    });
  });
}

function saveMessageAgentMemory(memory) {
  return new Promise(resolve => chrome.storage.local.set({ messageAgentMemory: memory }, resolve));
}

async function onSummarizeClick(jobId) {
  const settings = await loadAiSettings();
  const detailsEl = document.getElementById('ai-settings');
  const statusEl = document.getElementById('ai-settings-status');
  if (!settings.apiKey) {
    if (detailsEl) detailsEl.open = true;
    if (statusEl) statusEl.textContent = 'הזן API key תחילה';
    return;
  }
  const btn = tbody.querySelector(`.row-summarize[data-id="${CSS.escape(jobId)}"]`);
  if (btn) { btn.disabled = true; btn.textContent = '⏳'; }
  try {
    const { savedJobs, rejectedJobsCache = [] } = await new Promise(r =>
      chrome.storage.local.get({ savedJobs: [], rejectedJobsCache: [] }, r));
    const job = savedJobs.find(j => j.id === jobId);
    if (!job || !job.description) throw new Error('אין תיאור משרה להערכה');
    const memory = await loadAgentMemory();
    // Full evaluation — returns verdict + score + reasoning + summary fields.
    // Lets us not only refresh the summary but also detect when the user's updated
    // profile/feedback now makes a previously-matching job a no-match (and vice versa).
    const result = await window.LJM_agent.evaluateAndSummarizeJob({
      description: job.description,
      userProfile: settings.userProfile,
      apiKey: settings.apiKey,
      model: settings.model,
      agentMemory: memory
    });
    const verdict = String(result.verdict || '').toLowerCase().trim();

    if (verdict !== 'match' && verdict !== 'maybe') {
      // Demote to rejected — remove from savedJobs and add to rejectedJobsCache.
      const filteredSaved = savedJobs.filter(j => j.id !== jobId);
      const aggKey = (typeof aggressiveKeyForReject === 'function')
        ? aggressiveKeyForReject(job.title, job.company)
        : ((job.title || '') + '|' + (job.company || '')).toLowerCase();
      const alreadyInCache = rejectedJobsCache.some(r =>
        (job.id && r.jobId === job.id) || (aggKey && r.aggKey === aggKey));
      if (!alreadyInCache) {
        rejectedJobsCache.unshift({
          jobId: job.id,
          title: job.title || '',
          company: job.company || '',
          reasoning: result.reasoning || '— ללא הסבר —',
          model: settings.model,
          description: job.description,
          link: job.link || '',
          companyLink: job.companyLink || '',
          generatedAt: new Date().toISOString(),
          aggKey
        });
        rejectedJobsCache.splice(300);
      }
      await new Promise(r => chrome.storage.local.set({
        savedJobs: filteredSaved,
        rejectedJobsCache
      }, r));
      alert(`✗ הערכה מחדש: המשרה כבר לא מתאימה לפרופיל. הועברה לטבלת הנדחים.\n\nסיבה: ${result.reasoning || '—'}`);
      return;
    }

    // Still match/maybe — update verdict, score, and aiSummary in place.
    job.verdict = verdict;
    job.score = typeof result.score === 'number' ? result.score : job.score;
    job.aiSummary = {
      yearsRequired: result.yearsRequired || null,
      technologies: Array.isArray(result.technologies) ? result.technologies : [],
      roleSummary: result.roleSummary || '',
      personalNotes: result.personalNotes || '',
      generatedAt: new Date().toISOString(),
      model: settings.model
    };
    expandedSummaries.add(jobId); // auto-open the summary panel
    await new Promise(r => chrome.storage.local.set({ savedJobs }, r));
  } catch (e) {
    alert('שגיאת AI: ' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🤖🔄'; }
  }
}

// Generate a personalized outreach message for a saved contact, addressed to a
// matching job at the same company. Shows the message in an inline panel under
// the contact row (editable textarea + copy/regenerate/close buttons).
// Render the draft-message panel HTML. Shared between the initial-open path
// (which may show a stored draft instantly) and the regenerate path.
function renderDraftMessagePanel(panel, draftText, companyName, contactIndex, job, opts) {
  if (!panel) return;
  const isStored = !!(opts && opts.fromStorage);
  const hint = isStored
    ? `טיוטה שמורה. ערוך → "💾 שמור" כדי לעדכן (גם הטלגרם יסונכרן). המשרה: ${escapeHtml(job.title || '')}`
    : `הסתכל על התמונה של איש הקשר ולפי זה בחר "אחי" / "אחותי" / ניטרלי · המשרה: ${escapeHtml(job.title || '')}`;
  panel.innerHTML = `
    <textarea class="draft-message-text" rows="5" dir="rtl"
              data-company="${escapeHtml(companyName)}"
              data-index="${contactIndex}">${escapeHtml(draftText)}</textarea>
    <div class="draft-message-actions">
      <button class="draft-msg-save" type="button" data-company="${escapeHtml(companyName)}" data-index="${contactIndex}" title="שמור את הטיוטה (תופיע גם בטלגרם בריענון הבא)">💾 שמור</button>
      <button class="draft-msg-copy" type="button">📋 העתק</button>
      <button class="draft-msg-regenerate" type="button" data-company="${escapeHtml(companyName)}" data-index="${contactIndex}" title="נסה גרסה נוספת מ-AI (דורסת את הטיוטה הקיימת)">🔄 חדש</button>
      <button class="draft-msg-close" type="button">סגור</button>
    </div>
    <div class="draft-message-hint">${hint}</div>
  `;
}

// Save the textarea content as the contact's draft message. Also keeps any
// in-flight Telegram bubble in sync (next /refresh tick the bubble reflects
// the saved draft).
async function saveContactDraft(companyName, contactIndex, opts) {
  const showFeedback = !opts || opts.showFeedback !== false;
  const item = tbody.querySelector(
    `.contact-item[data-company="${CSS.escape(companyName)}"][data-contact-index="${contactIndex}"]`
  );
  const ta = item && item.querySelector('.draft-message-text');
  if (!ta) return;
  const newText = (ta.value || '').trim();
  const { companyContacts = {} } = await new Promise(r =>
    chrome.storage.local.get({ companyContacts: {} }, r));
  const contact = (companyContacts[companyName] || [])[contactIndex];
  if (!contact) return;
  if (contact.draftMessage === newText) {
    if (showFeedback) {
      const saveBtn = item.querySelector('.draft-msg-save');
      if (saveBtn) {
        const orig = saveBtn.textContent;
        saveBtn.textContent = 'אין שינוי';
        setTimeout(() => { saveBtn.textContent = orig; }, 1200);
      }
    }
    return;
  }
  contact.draftMessage = newText;
  contact.draftMessageUpdatedAt = new Date().toISOString();
  await new Promise(r => chrome.storage.local.set({ companyContacts }, r));
  if (showFeedback) {
    const saveBtn = item.querySelector('.draft-msg-save');
    if (saveBtn) {
      const orig = saveBtn.textContent;
      saveBtn.textContent = '✓ נשמר';
      setTimeout(() => { saveBtn.textContent = orig; }, 1500);
    }
  }
}

// Toggle the message-history panel for a (company, contactIndex) pair.
// State lives in `expandedMessageHistories` and persists across popup opens via
// savePopupUiState. The panel HTML is always rendered (hidden via [hidden]
// when closed), so toggling just flips the attribute — no re-render needed.
function onMessageHistoryToggle(companyName, contactIndex) {
  if (!companyName || !(contactIndex >= 0)) return;
  const key = companyName + '::' + contactIndex;
  const opening = !expandedMessageHistories.has(key);
  if (opening) expandedMessageHistories.add(key);
  else expandedMessageHistories.delete(key);
  // Flip the [hidden] attribute on the panel wrap + the .open class on the btn.
  const panel = tbody.querySelector(
    `.message-history-panel-wrap[data-history-key="${CSS.escape(key)}"]`
  );
  if (panel) panel.toggleAttribute('hidden', !opening);
  const btn = tbody.querySelector(
    `.message-history-btn[data-company="${CSS.escape(companyName)}"][data-index="${contactIndex}"]`
  );
  if (btn) btn.classList.toggle('open', opening);
  savePopupUiState();
}

async function onDraftMessageClick(companyName, contactIndex) {
  console.log('[LJM popup] ✉️ click → onDraftMessageClick', companyName, contactIndex);
  const { companyContacts = {}, savedJobs = [] } = await new Promise(r =>
    chrome.storage.local.get({ companyContacts: {}, savedJobs: [] }, r));
  const contacts = companyContacts[companyName] || [];
  const contact = contacts[contactIndex];
  if (!contact) {
    console.warn('[LJM popup] ✉️ aborted — contact not found at', companyName, contactIndex);
    alert('איש הקשר לא נמצא');
    return;
  }

  // Pick the most relevant job for this company — prefer "match", then "maybe", then any.
  const companyJobs = savedJobs.filter(j => (j.company || '').trim() === (companyName || '').trim());
  const job = companyJobs.find(j => j.verdict === 'match')
    || companyJobs.find(j => j.verdict === 'maybe')
    || companyJobs[0];
  if (!job) {
    alert(`לא נמצאה משרה שמורה עבור ${companyName} — אי אפשר להכין הודעה ממוקדת.`);
    return;
  }

  const item = tbody.querySelector(
    `.contact-item[data-company="${CSS.escape(companyName)}"][data-contact-index="${contactIndex}"]`
  );
  const btn = item && item.querySelector('.contact-draft-msg');
  console.log('[LJM popup] ✉️ item lookup:', !!item, 'btn:', !!btn,
    'hasDraft:', !!(contact && contact.draftMessage));
  if (!item) {
    console.warn('[LJM popup] ✉️ aborted — contact-item not in DOM. Possible race with re-render.');
    return;
  }

  // Ensure a panel exists.
  let panel = item.querySelector('.draft-message-panel');
  if (!panel) {
    panel = document.createElement('div');
    panel.className = 'draft-message-panel';
    item.appendChild(panel);
  }

  // Remember that this contact's draft panel is open — without this, the
  // first storage write (AI persists the draft → companyContacts changes →
  // loadAll re-renders the tbody → panel disappears mid-flow). After
  // re-render we re-trigger this function from `restoreOpenDraftPanels`.
  expandedDraftPanels.add(companyName + '::' + contactIndex);
  savePopupUiState();

  // FAST PATH: contact already has a saved draft → render immediately, no AI.
  // This is the synced version (could have been authored in popup OR Telegram).
  if (contact.draftMessage) {
    renderDraftMessagePanel(panel, contact.draftMessage, companyName, contactIndex, job, { fromStorage: true });
    return;
  }

  // No stored draft → AI generates one + we persist it to the contact.
  const settings = await loadAiSettings();
  if (!settings.apiKey) {
    const d = document.getElementById('ai-settings');
    if (d) d.open = true;
    const s = document.getElementById('ai-settings-status');
    if (s) s.textContent = 'הזן API key תחילה';
    // Visible feedback inside the panel too — otherwise the click looks
    // like it did nothing (the panel was created but is empty until AI runs).
    if (panel) panel.innerHTML =
      '<div class="draft-message-error">⚠ אין API key — פתחתי את הגדרות AI למעלה כדי שתזין אותו.</div>';
    // Drop the open flag so the empty/error panel doesn't get auto-reinjected
    // on every subsequent re-render.
    expandedDraftPanels.delete(companyName + '::' + contactIndex);
    savePopupUiState();
    return;
  }
  if (btn) { btn.disabled = true; btn.textContent = '⏳'; }
  if (panel) panel.innerHTML = '<div class="draft-message-loading">⏳ Claude כותב הודעה אישית…</div>';

  try {
    const memory = await loadAgentMemory();
    const messageMemory = await loadMessageAgentMemory();
    const message = await window.LJM_agent.draftOutreachMessage({
      contact,
      job,
      userProfile: settings.userProfile,
      apiKey: settings.apiKey,
      model: settings.model,
      agentMemory: memory,
      messageAgentMemory: messageMemory
    });
    // Persist to storage so the Telegram flow picks it up on next /refresh.
    const fresh = await new Promise(r => chrome.storage.local.get({ companyContacts: {} }, r));
    const live = (fresh.companyContacts[companyName] || [])[contactIndex];
    if (live) {
      live.draftMessage = message;
      live.draftMessageUpdatedAt = new Date().toISOString();
      await new Promise(r => chrome.storage.local.set({ companyContacts: fresh.companyContacts }, r));
    }
    renderDraftMessagePanel(panel, message, companyName, contactIndex, job, { fromStorage: false });
  } catch (e) {
    if (panel) panel.innerHTML = `<div class="draft-message-error">⚠ שגיאה: ${escapeHtml(e.message)}</div>`;
    else alert('שגיאת AI: ' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '✉️'; }
  }
}

// Regenerate via AI — replaces stored draft with a fresh Claude-authored version.
async function onRegenerateDraftClick(companyName, contactIndex) {
  const settings = await loadAiSettings();
  if (!settings.apiKey) { alert('חסר API key'); return; }
  const { companyContacts = {}, savedJobs = [] } = await new Promise(r =>
    chrome.storage.local.get({ companyContacts: {}, savedJobs: [] }, r));
  const contact = (companyContacts[companyName] || [])[contactIndex];
  if (!contact) { alert('איש הקשר לא נמצא'); return; }
  const companyJobs = savedJobs.filter(j => (j.company || '').trim() === (companyName || '').trim());
  const job = companyJobs.find(j => j.verdict === 'match')
    || companyJobs.find(j => j.verdict === 'maybe')
    || companyJobs[0];
  if (!job) { alert('אין משרה שמורה לחברה זו'); return; }
  const item = tbody.querySelector(
    `.contact-item[data-company="${CSS.escape(companyName)}"][data-contact-index="${contactIndex}"]`
  );
  const regenBtn = item && item.querySelector('.draft-msg-regenerate');
  if (regenBtn) { regenBtn.disabled = true; regenBtn.textContent = '⏳'; }
  try {
    const memory = await loadAgentMemory();
    const messageMemory = await loadMessageAgentMemory();
    const newDraft = await window.LJM_agent.draftOutreachMessage({
      contact, job,
      userProfile: settings.userProfile,
      apiKey: settings.apiKey,
      model: settings.model,
      agentMemory: memory,
      messageAgentMemory: messageMemory
    });
    contact.draftMessage = newDraft;
    contact.draftMessageUpdatedAt = new Date().toISOString();
    await new Promise(r => chrome.storage.local.set({ companyContacts }, r));
    // Re-render with new draft.
    const panel = item && item.querySelector('.draft-message-panel');
    renderDraftMessagePanel(panel, newDraft, companyName, contactIndex, job, { fromStorage: true });
  } catch (e) {
    alert('שגיאה בניסוח: ' + e.message);
  } finally {
    if (regenBtn) { regenBtn.disabled = false; regenBtn.textContent = '🔄 חדש'; }
  }
}

// Mirror of the aggressive dedup key used in content.js so demoted jobs land in
// the rejected cache with a key that matches what new rejections from the
// content script would produce.
function aggressiveKeyForReject(title, company) {
  const norm = (s) => (s || '')
    .toLowerCase()
    .replace(/\s*\((verified job|promoted|sponsored|re[-\s]?posted|new)\)\s*/gi, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return norm(title) + '|' + norm(company);
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

// Auto-connect: helpers + click handler. Writes a one-shot intent to chrome.storage and
// opens the company's /people/ tab; content.js picks up the intent and runs the flow.
function isRealCompanyUrl(url) {
  if (!url) return false;
  try {
    const u = new URL(url);
    // Accept any linkedin subdomain (e.g. il.linkedin.com) and any path under /company/{slug}
    // — covers /company/foo, /company/foo/, /company/foo/life/, /company/foo/about etc.
    // Excludes /search/results/companies/ fallback URLs.
    return /(^|\.)linkedin\.com$/.test(u.hostname) && /^\/company\/[^/?#]+/.test(u.pathname);
  } catch (_) { return false; }
}

function extractCompanySlug(companyUrl) {
  try {
    const u = new URL(companyUrl);
    const m = u.pathname.match(/^\/company\/([^/]+)/);
    return m ? m[1] : null;
  } catch (_) { return null; }
}

async function onAutoConnectClick(jobId, slug, companyName, count) {
  if (!slug) return;
  const remainingCount = Math.max(1, parseInt(count, 10) || 1);
  await new Promise(r => chrome.storage.local.set({
    pendingAutoConnect: {
      companySlug: slug,
      companyName: companyName || '',
      savedJobId: jobId,
      remainingCount,
      requestedAt: new Date().toISOString()
    }
  }, r));
  // Open in a BACKGROUND tab (active:false) so the popup stays open and the
  // user isn't yanked away from whatever they were doing in the table. The
  // content-script flow on the company /people/ page reads pendingAutoConnect
  // from storage and runs the click sequence regardless of foreground/background.
  chrome.tabs.create({
    url: `https://www.linkedin.com/company/${slug}/people/`,
    active: false
  });
}

// Opens the company's main page and triggers content.js to click the
// "X & N other connections work here" link, then capture the mutual connections list.
async function onMutualConnectionsClick(jobId, slug, companyName) {
  if (!slug) return;
  await new Promise(r => chrome.storage.local.set({
    pendingMutualConnsCheck: {
      companySlug: slug,
      companyName: companyName || '',
      savedJobId: jobId,
      requestedAt: new Date().toISOString()
    },
    // Clear any previous result so the popup waits for this new one
    mutualConnsResult: null
  }, r));
  window.open(`https://www.linkedin.com/company/${slug}/`, '_blank');
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('he-IL');
}

// `messageSent` + `messageReplied` were removed as pill keys in Iteration 17 —
// they're now tracked as discrete entries in `contact.messageHistory` instead,
// so we can show per-job context and aggregate across companies (same person
// added under multiple companies via profileUrl).
const STATUS_KEYS = ['connectSent', 'connectAccepted', 'cvSubmitted'];
const STATUS_LABELS = {
  connectSent: 'חיבור נשלח',
  connectAccepted: 'חיבור אושר',
  cvSubmitted: 'קו"ח הוגשו'
};

function normalizeContact(c) {
  if (!c.status) {
    c.status = {
      connectSent: true,
      connectAccepted: !!c.responded,
      // Legacy keys — kept on the object so old data isn't destroyed even
      // though we no longer render them as pills.
      messageSent: false,
      messageReplied: false,
      cvSubmitted: false
    };
  } else {
    for (const k of STATUS_KEYS) {
      if (!(k in c.status)) c.status[k] = false;
    }
  }
  if (!c.statusDates) c.statusDates = {};
  // Backfill dates for legacy records:
  // connectSent — adding a contact implies the user sent the connect, so use addedAt.
  if (c.status.connectSent && !c.statusDates.connectSent) {
    c.statusDates.connectSent = c.addedAt || null;
  }
  // connectAccepted — if we previously saved a `connectionDate` (raw LinkedIn string),
  // promote it into statusDates so it shows above the pill.
  if (c.status.connectAccepted && !c.statusDates.connectAccepted) {
    c.statusDates.connectAccepted = c.connectionDate || c.addedAt || null;
  }
  // Iteration 17 — message-history list. Each entry:
  //   { type: 'sent' | 'received', jobId, jobTitle, jobCompany, date /* ISO */ }
  if (!Array.isArray(c.messageHistory)) c.messageHistory = [];
  return c;
}

// Format an absolute posting timestamp into a fresh relative "X ago" string.
// Used by the matched / submitted / rejected tables so the "פורסם" column
// re-computes on every render — a job that read "8 hours ago" when scanned
// will read "9 hours ago" an hour later, "1 day ago" once it crosses 24h,
// and so on. `reposted` preserves LinkedIn's "Reposted" prefix.
function _formatRelativeAgo(ts, reposted) {
  if (!ts || typeof ts !== 'number') return '';
  const diff = Date.now() - ts;
  if (diff < 0) return '';
  const prefix = reposted ? 'Reposted ' : '';
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return prefix + 'just now';
  if (minutes < 60) return prefix + `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.floor(diff / 3_600_000);
  if (hours < 24) return prefix + `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(diff / 86_400_000);
  if (days < 7) return prefix + `${days} day${days === 1 ? '' : 's'} ago`;
  const weeks = Math.floor(diff / 604_800_000);
  if (weeks < 5) return prefix + `${weeks} week${weeks === 1 ? '' : 's'} ago`;
  const months = Math.floor(diff / (30 * 86_400_000));
  if (months < 12) return prefix + `${months} month${months === 1 ? '' : 's'} ago`;
  const years = Math.floor(diff / (365 * 86_400_000));
  return prefix + `${years} year${years === 1 ? '' : 's'} ago`;
}

// Pick the freshest "posted X ago" label for a job — prefer the live-computed
// relative time from `postedAtTs`, fall back to the static `postedAt` string
// for legacy records (or when extraction couldn't parse the relative form).
function _postedLabel(j) {
  if (!j) return '';
  if (typeof j.postedAtTs === 'number') {
    const fresh = _formatRelativeAgo(j.postedAtTs, !!j.postedAtReposted);
    if (fresh) return fresh;
  }
  return j.postedAt || '';
}

// Mirror of `_normalizeProfileSlug` in content.js — needed in the popup so the
// cross-company message-history aggregator can match contacts by canonical
// profile-URL slug regardless of formatting variations (/in/foo vs /in/foo/).
function _normalizeProfileSlug(url) {
  if (!url) return '';
  const m = String(url).match(/\/in\/([^/?#]+)/i);
  return m ? m[1].toLowerCase().replace(/\/$/, '') : '';
}

// Collect a contact's message history across EVERY company entry that shares
// the same profileUrl (the same person added separately under different
// companies after a job change). When no profileUrl exists (legacy contact),
// returns just this contact's own list.
//
// Result is sorted by date desc (newest first).
function _collectMessageHistory(targetContact, companyContacts) {
  const own = Array.isArray(targetContact && targetContact.messageHistory)
    ? targetContact.messageHistory : [];
  const slug = _normalizeProfileSlug(targetContact && targetContact.profileUrl);
  if (!slug) return [...own].sort(_messageHistoryDateDesc);
  const collected = [];
  for (const [, list] of Object.entries(companyContacts || {})) {
    for (const c of (list || [])) {
      if (c === targetContact) {
        for (const e of (c.messageHistory || [])) collected.push(e);
        continue;
      }
      if (_normalizeProfileSlug(c.profileUrl) === slug) {
        for (const e of (c.messageHistory || [])) collected.push(e);
      }
    }
  }
  return collected.sort(_messageHistoryDateDesc);
}

function _messageHistoryDateDesc(a, b) {
  const da = new Date(a && a.date || 0).getTime();
  const db = new Date(b && b.date || 0).getTime();
  return db - da;
}

// Sort contacts within a company so the most engaged people surface first.
// Ranking tiers (higher = earlier in the list):
//   tier 1: contacts with messageHistory entries (sorted by count desc — uses
//           cross-company aggregation so the same person tracked under multiple
//           companies ranks by their total activity, not just this company's
//           local count)
//   tier 2: connectAccepted = true (no messages yet, but the connection landed)
//   tier 3: connectSent only — invitation sent, no acceptance yet
//   tier 4: anything else (no connection state — fallback at the bottom)
// Returns an array of ORIGINAL indices into `contacts` (so the caller can use
// these as `data-index` without breaking storage lookups that rely on the
// original position).
function _sortedContactIndices(contacts, contactsByCompany) {
  if (!Array.isArray(contacts) || contacts.length <= 1) {
    return contacts.map((_, i) => i);
  }
  // Pre-compute message counts once per contact (avoids O(N*M) blow-up where
  // M is total contacts in storage).
  const counts = contacts.map(c => _collectMessageHistory(c, contactsByCompany).length);
  const indices = contacts.map((_, i) => i);
  const rank = (i) => {
    const c = contacts[i];
    if (counts[i] > 0) return 1000 + counts[i];          // tier 1
    if (c && c.status && c.status.connectAccepted) return 500; // tier 2
    if (c && c.status && c.status.connectSent) return 100;     // tier 3
    return 0;                                                  // tier 4
  };
  return indices.sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return rb - ra;
    // Within the same tier — stable secondary sort by addedAt desc (newer first).
    const ta = Date.parse((contacts[a] && contacts[a].addedAt) || '') || 0;
    const tb = Date.parse((contacts[b] && contacts[b].addedAt) || '') || 0;
    return tb - ta;
  });
}

// Build a stable identifier for a contact used to track "do-not-auto-add"
// blocks per company. Prefers the LinkedIn profile slug (/in/<slug>); falls
// back to a normalized name for contacts without a URL. Empty string when
// there's nothing usable to key on.
function _contactBlockKey(c) {
  if (c && c.profileUrl) {
    const m = String(c.profileUrl).match(/\/in\/([^/?#]+)/i);
    if (m) return 'slug:' + m[1].toLowerCase().replace(/\/$/, '');
  }
  if (c && c.name) return 'name:' + String(c.name).toLowerCase().trim();
  return '';
}

// Used by the new "💬 הודעה" message-send path AND the message-history append
// helper. Mirrors the existing job-picker in onDraftMessageClick (lines
// 713-717) — first match-verdict, then maybe, then any.
function pickRelevantJob(company, savedJobs) {
  const target = (company || '').trim();
  const companyJobs = (savedJobs || []).filter(j => (j.company || '').trim() === target);
  return companyJobs.find(j => j.verdict === 'match')
      || companyJobs.find(j => j.verdict === 'maybe')
      || companyJobs[0]
      || null;
}

// Build a Map<jobId, [{contactName, contactCompany, date}, ...]> for every
// job whose CV has been submitted via at least one tracked contact. A job is
// "in the submitted tab" iff any contact's `cvSubmittedFor.jobId` points to
// it. Same-name contacts at the same company submitting for the same job
// would appear once per contact, surfaced via the "הוגש ע"י" column.
function _buildSubmittedByMap(jobs, companyContacts) {
  const map = new Map();
  if (!jobs || !companyContacts) return map;
  const jobIds = new Set(jobs.map(j => j && j.id).filter(Boolean));
  for (const [companyKey, list] of Object.entries(companyContacts)) {
    for (const c of (list || [])) {
      const ref = c && c.cvSubmittedFor;
      if (!ref || !ref.jobId) continue;
      if (!jobIds.has(ref.jobId)) continue;
      const arr = map.get(ref.jobId) || [];
      arr.push({ contactName: c.name, contactCompany: companyKey, date: ref.date || null });
      map.set(ref.jobId, arr);
    }
  }
  return map;
}

// Render the CV row HTML for a single saved job — either an "upload"
// placeholder (when there's no stored CV) or a "ready" view showing the
// file metadata + download/delete buttons (when one is stored).
function _renderJobCvRowHTML(jobId, cvRecord) {
  if (cvRecord && cvRecord.data) {
    const sizeKb = Math.round((cvRecord.size || 0) / 1024);
    const when = cvRecord.uploadedAt ? formatDate(cvRecord.uploadedAt) : '';
    return `
      <div class="job-cv-ready">
        <span class="job-cv-icon">📎</span>
        <span class="job-cv-label">קו"ח שמורים${cvRecord.fileName ? ' · ' + escapeHtml(cvRecord.fileName) : ''}${sizeKb ? ' · ' + sizeKb + ' KB' : ''}${when ? ' · הועלה ' + escapeHtml(when) : ''}</span>
        <button class="job-cv-download" data-job-id="${escapeHtml(jobId)}" type="button" title="הורד את הקובץ ל-Downloads/קורות חיים/<שם המשרה>/MoshikYifrah-CV.pdf">⬇️ הורד</button>
        <button class="job-cv-delete" data-job-id="${escapeHtml(jobId)}" type="button" title="מחק את הקובץ השמור">🗑️ מחק</button>
      </div>
    `;
  }
  return `
    <label class="job-cv-upload" title="העלה PDF של קורות חיים — יישמר עד שתבחר להוריד אותו">
      <span class="job-cv-upload-text">📎 העלה קו"ח (PDF)</span>
      <input class="job-cv-input" type="file" accept="application/pdf,.pdf" data-job-id="${escapeHtml(jobId)}" hidden>
    </label>
  `;
}

// Populate every `.job-cv-row` placeholder rendered by render() with the
// current upload/ready UI sourced from `jobCvs` in storage. Called after
// each render finishes so all matched/submitted rows pick up live state.
function _renderJobCvRows() {
  const wraps = tbody.querySelectorAll('.job-cv-row');
  if (!wraps.length) return;
  chrome.storage.local.get({ jobCvs: {} }, ({ jobCvs }) => {
    for (const wrap of wraps) {
      const jobId = wrap.dataset.jobId;
      if (!jobId) continue;
      wrap.innerHTML = _renderJobCvRowHTML(jobId, jobCvs[jobId] || null);
    }
  });
}

// Sanitize a string for use as a folder/file segment in the user's Downloads
// directory. Strips characters Chrome's downloads API rejects (`< > : " / \\ |
// ? *` plus control chars) and collapses whitespace. Keeps Hebrew + Latin
// letters intact.
function _sanitizeDownloadSegment(s) {
  return String(s || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^\.+|\.+$/g, '') // no leading / trailing dots (Windows reserved)
    .trim()
    .slice(0, 100); // chromium caps each segment; be safe
}

// Download a stored CV — saved into:
//   Downloads/קורות חיים/<sanitized job title>/MoshikYifrah-CV.pdf
// Chrome's `chrome.downloads.download` API accepts a relative `filename` with
// subdirectories; the user's default Downloads folder is the root. We pass
// the dataUrl (base64-encoded PDF stored in chrome.storage.local) directly.
function onJobCvDownload(jobId) {
  if (!jobId) return;
  chrome.storage.local.get({ jobCvs: {}, savedJobs: [] }, ({ jobCvs, savedJobs }) => {
    const rec = jobCvs[jobId];
    if (!rec || !rec.data) {
      alert('לא נמצא קובץ קו"ח שמור לכרטיסייה הזו.');
      return;
    }
    const job = (savedJobs || []).find(j => j.id === jobId);
    const titleRaw = (job && job.title) || 'משרה ללא שם';
    const companyRaw = (job && job.company) || '';
    // Folder name: "<company> - <title>" when both are known, otherwise
    // just whichever exists. Reads well in Explorer and groups visually
    // by company when sorted alphabetically.
    const folderRaw = companyRaw
      ? `${companyRaw} - ${titleRaw}`
      : titleRaw;
    const folderSeg = _sanitizeDownloadSegment(folderRaw);
    const filename = `קורות חיים/${folderSeg}/MoshikYifrah-CV.pdf`;
    chrome.downloads.download({
      url: rec.data,        // data: URL — Chrome accepts these directly
      filename,
      saveAs: false,        // download silently into the targeted folder
      conflictAction: 'overwrite' // replace existing file instead of creating " (1)" duplicates
    }, (downloadId) => {
      if (chrome.runtime.lastError) {
        console.warn('[LJM popup] CV download failed:', chrome.runtime.lastError.message);
        alert('שגיאת הורדה: ' + chrome.runtime.lastError.message);
        return;
      }
      console.log('[LJM popup] CV downloading as', filename, '· downloadId=', downloadId);
    });
  });
}

// Delete a stored CV after confirmation.
function onJobCvDelete(jobId) {
  if (!jobId) return;
  if (!confirm('למחוק את קובץ קורות החיים השמור לכרטיסייה הזו?')) return;
  chrome.storage.local.get({ jobCvs: {} }, ({ jobCvs }) => {
    delete jobCvs[jobId];
    chrome.storage.local.set({ jobCvs }, () => {
      console.log('[LJM popup] CV deleted for job', jobId);
      // loadAll fires on storage change → re-render shows the upload control again.
    });
  });
}

// Render the inline message-history panel HTML for a contact (already-sorted
// `history` array). Each entry: { type, jobId, jobTitle, jobCompany, date }.
function _renderMessageHistoryPanelHTML(history) {
  if (!history || !history.length) {
    return `
      <div class="message-history-panel">
        <div class="message-history-empty">אין עדיין היסטוריה — הודעות שתשלח דרך התוסף יישמרו כאן.</div>
      </div>
    `;
  }
  const rows = history.map(ev => {
    const icon = ev.type === 'received' ? '📥' : '📤';
    const verb = ev.type === 'received' ? 'התקבל מענה בנושא משרת' : 'נשלחה הודעה ראשונית בקשר למשרת';
    const jobLabel = ev.jobTitle || '(לא מקושר למשרה)';
    // Format: "נשלחה הודעה ראשונית בקשר למשרת <Title> בחברת <Company>"
    const companySuffix = ev.jobCompany
      ? ` בחברת <strong><bdi>${escapeHtml(ev.jobCompany)}</bdi></strong>`
      : '';
    const dateLabel = ev.date ? ' · ' + formatStatusDateTime(ev.date) : '';
    return `
      <div class="message-history-row message-history-${ev.type === 'received' ? 'recv' : 'sent'}">
        <span class="message-history-icon">${icon}</span>
        <span class="message-history-text">
          ${escapeHtml(verb)} <strong><bdi>${escapeHtml(jobLabel)}</bdi></strong>${companySuffix}<span class="message-history-date">${escapeHtml(dateLabel)}</span>
        </span>
      </div>
    `;
  }).join('');
  return `<div class="message-history-panel">${rows}</div>`;
}

function formatStatusDate(d) {
  if (!d) return '';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return d; // unparseable — show raw
  return dt.toLocaleDateString('he-IL');
}

function formatStatusDateTime(d) {
  if (!d) return '';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return d;
  return dt.toLocaleDateString('he-IL') + ' ' + dt.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
}

// Status keys that should display hour+minute (events that can happen multiple times per day).
// Empty now that messageSent/messageReplied are tracked via messageHistory (Iteration 17).
const STATUS_KEYS_WITH_TIME = new Set();

function formatStatusDateForKey(key, d) {
  return STATUS_KEYS_WITH_TIME.has(key) ? formatStatusDateTime(d) : formatStatusDate(d);
}

function activeStatusLabels(status) {
  return STATUS_KEYS.filter(k => status && status[k]).map(k => STATUS_LABELS[k]);
}

function loadAll() {
  chrome.storage.local.get({
    savedJobs: [], companyContacts: {}, blockedJobIds: [],
    rejectedJobsCache: [], notifications: [], selectedCompanies: []
  }, ({ savedJobs, companyContacts, blockedJobIds, rejectedJobsCache, notifications, selectedCompanies }) => {
    const deduped = dedupSavedJobs(savedJobs);
    const backfilledCompanies = backfillCompanies(deduped.jobs);
    const notifs = Array.isArray(notifications) ? notifications : [];
    const unseenCount = notifs.filter(n => !n.seen).length;
    // Split saved jobs across the four job-related tabs:
    //   - submitted: any contact at this job's company has cvSubmittedFor.jobId === job.id
    //   - parked: user marked the job as "לא רלוונטי כרגע" (notRelevantAt is set)
    //   - matched: everything else
    // Submitted takes priority over parked (so a parked-then-submitted job
    // moves to submitted). Notifications & rejected tabs use their own data.
    const submittedByMap = _buildSubmittedByMap(deduped.jobs, companyContacts);
    const submittedJobs = deduped.jobs.filter(j => submittedByMap.has(j.id));
    const parkedJobs = deduped.jobs.filter(j =>
      !submittedByMap.has(j.id) && j.notRelevantAt);
    const matchedJobs = deduped.jobs.filter(j =>
      !submittedByMap.has(j.id) && !j.notRelevantAt);
    const finalize = () => {
      // Update tab counts
      const matchCount = document.getElementById('tab-matched-count');
      const rejCount = document.getElementById('tab-rejected-count');
      const submitCount = document.getElementById('tab-submitted-count');
      const parkedCount = document.getElementById('tab-parked-count');
      const selCompCount = document.getElementById('tab-selected-companies-count');
      const notifCount = document.getElementById('tab-notifications-count');
      const selectedCompaniesArr = Array.isArray(selectedCompanies) ? selectedCompanies : [];
      if (matchCount) matchCount.textContent = String(matchedJobs.length);
      if (rejCount) rejCount.textContent = String((rejectedJobsCache || []).length);
      if (submitCount) submitCount.textContent = String(submittedJobs.length);
      if (parkedCount) parkedCount.textContent = String(parkedJobs.length);
      if (selCompCount) selCompCount.textContent = String(selectedCompaniesArr.length);
      if (notifCount) {
        notifCount.textContent = String(unseenCount);
        notifCount.classList.toggle('has-unseen', unseenCount > 0);
      }
      // Render the active tab
      renderTableHead(currentTab);
      if (currentTab === 'rejected') {
        renderRejected(rejectedJobsCache || []);
      } else if (currentTab === 'notifications') {
        renderNotifications(notifs);
      } else if (currentTab === 'submitted') {
        render(submittedJobs, companyContacts, blockedJobIds, { mode: 'submitted', submittedByMap });
      } else if (currentTab === 'parked') {
        render(parkedJobs, companyContacts, blockedJobIds, { mode: 'parked' });
      } else if (currentTab === 'selected-companies') {
        renderSelectedCompanies(selectedCompaniesArr, deduped.jobs, rejectedJobsCache || []);
      } else {
        render(matchedJobs, companyContacts, blockedJobIds, { mode: 'matched' });
      }
      // Restore any draft-message panels the user had open before this
      // re-render. Without this, an AI persisting a draft would visibly
      // close the panel mid-flow because the dynamically-appended
      // .draft-message-panel div is wiped when the contact row is rebuilt.
      // Multiple delays: catch sync render + any late DOM additions.
      setTimeout(_restoreOpenDraftPanels, 0);
      setTimeout(_restoreOpenDraftPanels, 150);
      setTimeout(_restoreOpenDraftPanels, 400);
      // Populate every `.job-cv-row` placeholder with the live CV state
      // (upload control if empty, download/delete view if a file is stored).
      setTimeout(_renderJobCvRows, 0);
    };
    if (deduped.changed || backfilledCompanies) {
      chrome.storage.local.set({ savedJobs: deduped.jobs }, finalize);
    } else {
      finalize();
    }
  });
}

function renderRejected(rejectedJobs) {
  tbody.innerHTML = '';
  counter.textContent = `סה"כ ${rejectedJobs.length} משרות נדחו ע"י AI`;
  emptyState.hidden = rejectedJobs.length > 0;
  if (emptyState && rejectedJobs.length === 0) {
    emptyState.textContent = 'אין משרות שנדחו עדיין.';
  }
  for (const r of rejectedJobs) {
    const tr = document.createElement('tr');
    const jobLink = r.link || (r.jobId && !String(r.jobId).startsWith('syn:') && /^\d+$/.test(String(r.jobId))
      ? `https://www.linkedin.com/jobs/view/${r.jobId}/`
      : '');
    const key = r.aggKey || r.jobId || '';
    const hasDescription = !!(r.description && r.description.length > 50);
    const rejTitleInner = jobLink
      ? `<a class="job-title-link" href="${escapeHtml(jobLink)}" target="_blank" title="פתח את המשרה בלינקדאין">${escapeHtml(r.title || '—')}</a>`
      : escapeHtml(r.title || '—');
    // Same live-recompute treatment for the rejected tab.
    const rejPostedLabel = _postedLabel(r);
    const rejPostedCell = rejPostedLabel
      ? `<td class="posted" title="${escapeHtml(rejPostedLabel)}${r.postedAt && r.postedAt !== rejPostedLabel ? ' (סריקה: ' + escapeHtml(r.postedAt) + ')' : ''}"><bdi>${escapeHtml(rejPostedLabel)}</bdi></td>`
      : `<td class="posted posted-empty" title="LinkedIn לא הציג מתי המשרה הועלתה ברגע הסריקה">—</td>`;
    // Company cell — if we captured a companyLink during scan, render the
    // company name as a hyperlink to the LinkedIn company page (matches the
    // matched-jobs tab so behavior is consistent).
    const rejCompanyText = r.company
      ? (r.companyLink
        ? `<a href="${escapeHtml(r.companyLink)}" target="_blank" title="עמוד החברה">${escapeHtml(r.company)}</a>`
        : escapeHtml(r.company))
      : '—';
    tr.innerHTML = `
      <td class="company">${rejCompanyText}</td>
      ${rejPostedCell}
      <td class="title">${rejTitleInner}</td>
      <td class="rejection-reason"><bdi>${escapeHtml(r.reasoning || '—')}</bdi></td>
      <td class="row-actions">
        <button class="reject-reeval"
                data-key="${escapeHtml(key)}"
                ${hasDescription ? '' : 'disabled'}
                title="${hasDescription ? 'הערך מחדש עם הפרופיל/הפידבק העדכניים' : 'אין תיאור שמור. היכנס למשרה בלינקדאין כדי שתישמר עם תיאור מלא.'}">🤖🔄</button>
        <button class="reject-retry" data-key="${escapeHtml(key)}" title="הסר מהרשימה (תוערך מחדש בלחיצה הבאה בלינקדאין)">↻</button>
        <button class="reject-delete" data-key="${escapeHtml(key)}" title="מחק לצמיתות">×</button>
      </td>
    `;
    tbody.appendChild(tr);
  }
}

async function reEvaluateRejectedJob(key) {
  const settings = await loadAiSettings();
  if (!settings.apiKey) {
    const d = document.getElementById('ai-settings');
    if (d) d.open = true;
    const s = document.getElementById('ai-settings-status');
    if (s) s.textContent = 'הזן API key תחילה';
    return;
  }
  const btn = tbody.querySelector(`.reject-reeval[data-key="${CSS.escape(key)}"]`);
  if (btn) { btn.disabled = true; btn.textContent = '⏳'; }
  try {
    const { rejectedJobsCache = [], savedJobs = [] } = await new Promise(r =>
      chrome.storage.local.get({ rejectedJobsCache: [], savedJobs: [] }, r));
    const entry = rejectedJobsCache.find(r => (r.aggKey || r.jobId || '') === key);
    if (!entry) throw new Error('הרשומה לא נמצאה במטמון');
    if (!entry.description) throw new Error('אין תיאור שמור — היכנס למשרה בלינקדאין כדי שתישמר עם תיאור מלא.');

    const memory = await loadAgentMemory();
    const result = await window.LJM_agent.evaluateAndSummarizeJob({
      description: entry.description,
      userProfile: settings.userProfile,
      apiKey: settings.apiKey,
      model: settings.model,
      agentMemory: memory
    });
    const verdict = String(result.verdict || '').toLowerCase().trim();

    if (verdict === 'match' || verdict === 'maybe') {
      // Promote to savedJobs and remove from rejected cache.
      const id = entry.jobId || ('syn:' + (entry.title || '').toLowerCase() + '|' + (entry.company || '').toLowerCase());
      const filteredRejected = rejectedJobsCache.filter(r => (r.aggKey || r.jobId || '') !== key);
      const existing = savedJobs.find(j => j.id === id);
      if (!existing) {
        savedJobs.unshift({
          id,
          title: entry.title || '',
          company: entry.company || '',
          companyLink: entry.companyLink || '',
          description: entry.description,
          link: entry.link || (entry.jobId && /^\d+$/.test(String(entry.jobId)) ? `https://www.linkedin.com/jobs/view/${entry.jobId}/` : ''),
          postedAt: entry.postedAt || '',
          score: result.score,
          verdict,
          savedAt: new Date().toISOString(),
          aiSummary: {
            yearsRequired: result.yearsRequired || null,
            technologies: Array.isArray(result.technologies) ? result.technologies : [],
            roleSummary: result.roleSummary || '',
            personalNotes: result.personalNotes || '',
            generatedAt: new Date().toISOString(),
            model: settings.model
          }
        });
      }
      await new Promise(r => chrome.storage.local.set({ rejectedJobsCache: filteredRejected, savedJobs }, r));
      alert(`✓ הערכה התעדכנה ל-${verdict === 'match' ? 'מתאים' : 'אולי'} — המשרה הועברה לטבלת המשרות השמורות.`);
    } else {
      // Still no-match — just update the reasoning.
      entry.reasoning = result.reasoning || entry.reasoning;
      entry.model = settings.model;
      entry.generatedAt = new Date().toISOString();
      await new Promise(r => chrome.storage.local.set({ rejectedJobsCache }, r));
    }
  } catch (e) {
    alert('שגיאת AI: ' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🤖🔄'; }
  }
}

// ============================================================
// ⭐ חברות נבחרות — Iteration 26
// Manual watchlist of LinkedIn companies. The user pastes a company URL,
// the slug is extracted, and a "🔄 סרוק עכשיו" button per card triggers a
// background-tab scan that walks /company/<slug>/jobs/ → iterates each
// /jobs/view/<id>/. The existing analyze() → handleJob() pipeline saves
// each job; this card just keeps a per-company list of discovered jobIds.
// ============================================================

// Extract a canonical lowercase slug from any LinkedIn company URL.
// Accepts: /company/wix, /company/wix/, /company/wix/jobs/, /company/wix/about?foo,
// querystrings, fragments. Returns '' if nothing matches.
function _extractCompanySlug(rawUrl) {
  if (!rawUrl) return '';
  const m = String(rawUrl).match(/\/company\/([^/?#]+)/i);
  if (!m) return '';
  return m[1].toLowerCase().replace(/\/$/, '');
}

function _canonicalCompanyUrl(slug) {
  return `https://www.linkedin.com/company/${slug}/`;
}

function _canonicalCompanyJobsUrl(slug) {
  return `https://www.linkedin.com/company/${slug}/jobs/`;
}

function _formatRelativeTime(iso) {
  if (!iso) return 'אף פעם';
  const t = new Date(iso).getTime();
  if (!t || isNaN(t)) return 'אף פעם';
  const diff = Date.now() - t;
  if (diff < 0) return 'עכשיו';
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'עכשיו';
  if (min < 60) return `לפני ${min} דק׳`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `לפני ${hr} שע׳`;
  const days = Math.floor(hr / 24);
  if (days < 30) return `לפני ${days} ימים`;
  const months = Math.floor(days / 30);
  return `לפני ${months} חודשים`;
}

function _statusPillHtml(status, count) {
  if (status === 'scanning') {
    return '<span class="sc-pill sc-pill-scanning">🔄 סורק...</span>';
  }
  if (status === 'error') {
    return '<span class="sc-pill sc-pill-error">⚠ שגיאה</span>';
  }
  if (status === 'success') {
    return `<span class="sc-pill sc-pill-success">✓ נסרק (${count != null ? count : '?'} חדשות)</span>`;
  }
  return '<span class="sc-pill sc-pill-idle">⏳ מוכן לסריקה</span>';
}

function renderSelectedCompanies(selectedCompanies, allSavedJobs, rejectedJobsCache) {
  tbody.innerHTML = '';
  counter.textContent = `סה"כ ${selectedCompanies.length} חברות במעקב`;

  // Top row: add-form
  const formTr = document.createElement('tr');
  formTr.className = 'sc-form-row';
  formTr.innerHTML = `
    <td>
      <div class="sc-form">
        <input id="sc-url-input" type="text" placeholder="הדבק קישור לעמוד חברה ב-LinkedIn (לדוגמה: https://www.linkedin.com/company/wix/)" autocomplete="off">
        <input id="sc-name-input" type="text" placeholder="שם תצוגה (אופציונלי)" autocomplete="off">
        <button id="sc-add-btn" type="button">➕ הוסף חברה</button>
        <span id="sc-add-status" class="sc-add-status"></span>
      </div>
    </td>
  `;
  tbody.appendChild(formTr);

  emptyState.hidden = selectedCompanies.length > 0;
  if (emptyState && selectedCompanies.length === 0) {
    emptyState.textContent = 'אין חברות במעקב עדיין. הדבק קישור לעמוד חברה ב-LinkedIn והוסף אותה לרשימה.';
  }

  // Build a fast lookup by jobId across savedJobs + rejectedJobsCache so each
  // company card can render its discoveredJobIds as titled rows with verdicts.
  const savedById = new Map();
  for (const j of allSavedJobs || []) savedById.set(String(j.id), { kind: 'saved', job: j });
  for (const r of rejectedJobsCache || []) {
    const rid = String(r.jobId || '');
    if (rid && !savedById.has(rid)) savedById.set(rid, { kind: 'rejected', job: r });
  }

  // Sort companies: scanning first, then most-recently-scanned, then alpha.
  const sorted = [...selectedCompanies].sort((a, b) => {
    if (a.lastScanStatus === 'scanning' && b.lastScanStatus !== 'scanning') return -1;
    if (b.lastScanStatus === 'scanning' && a.lastScanStatus !== 'scanning') return 1;
    const at = a.lastScannedAt ? new Date(a.lastScannedAt).getTime() : 0;
    const bt = b.lastScannedAt ? new Date(b.lastScannedAt).getTime() : 0;
    if (at !== bt) return bt - at;
    return (a.name || a.slug).localeCompare(b.name || b.slug, 'he');
  });

  for (const c of sorted) {
    const tr = document.createElement('tr');
    tr.className = 'sc-card-row';
    const slug = escapeHtml(c.slug || '');
    const name = escapeHtml(c.name || c.slug || '');
    const url = escapeHtml(c.url || _canonicalCompanyUrl(c.slug));
    const jobsUrl = escapeHtml(c.jobsUrl || _canonicalCompanyJobsUrl(c.slug));
    const added = _formatRelativeTime(c.addedAt);
    const scanned = _formatRelativeTime(c.lastScannedAt);
    const pill = _statusPillHtml(c.lastScanStatus || 'idle', c.lastScanCount);
    const errMsg = (c.lastScanStatus === 'error' && c.lastScanError)
      ? `<div class="sc-error">${escapeHtml(c.lastScanError)}</div>` : '';
    const discoveredCount = Array.isArray(c.discoveredJobIds) ? c.discoveredJobIds.length : 0;
    const isExpanded = expandedSelectedCompanies.has(c.slug);

    let jobsListHtml = '';
    if (isExpanded && discoveredCount > 0) {
      const rows = c.discoveredJobIds.map(id => {
        const entry = savedById.get(String(id));
        if (!entry) {
          return `<li class="sc-job-row sc-job-missing">⊘ <span class="sc-job-title">משרה ${escapeHtml(String(id))} (נמחקה)</span></li>`;
        }
        const job = entry.job;
        const verdict = entry.kind === 'rejected' ? 'rejected' : (job.verdict || 'maybe');
        const icon = verdict === 'match' ? '✓' : verdict === 'maybe' ? '⚠' : '✗';
        const cls = verdict === 'match' ? 'match' : verdict === 'maybe' ? 'maybe' : 'reject';
        const title = escapeHtml(job.title || '—');
        const jobLink = job.link || (id && /^\d+$/.test(String(id))
          ? `https://www.linkedin.com/jobs/view/${escapeHtml(String(id))}/`
          : '');
        const titleHtml = jobLink
          ? `<a class="sc-job-title" href="${escapeHtml(jobLink)}" target="_blank">${title}</a>`
          : `<span class="sc-job-title">${title}</span>`;
        return `<li class="sc-job-row sc-job-${cls}">${icon} ${titleHtml}</li>`;
      }).join('');
      jobsListHtml = `<ul class="sc-jobs-list">${rows}</ul>`;
    } else if (isExpanded && discoveredCount === 0) {
      jobsListHtml = '<div class="sc-jobs-empty">עדיין לא נסרקו משרות מהחברה הזו. לחץ "🔄 סרוק עכשיו".</div>';
    }

    const scanDisabled = (c.lastScanStatus === 'scanning') ? 'disabled' : '';
    const expandToggleLabel = isExpanded
      ? `▴ הסתר משרות (${discoveredCount})`
      : `▾ הצג משרות שנמצאו (${discoveredCount})`;

    tr.innerHTML = `
      <td class="sc-card-cell">
        <div class="sc-card">
          <div class="sc-card-header">
            <div class="sc-card-title">
              <a href="${url}" target="_blank" class="sc-company-link">🏢 ${name}</a>
              <a href="${jobsUrl}" target="_blank" class="sc-company-jobs-link" title="פתח את עמוד המשרות של החברה">↗ משרות</a>
            </div>
            <div class="sc-card-actions">
              <button class="sc-scan-btn" data-slug="${slug}" ${scanDisabled}>🔄 סרוק עכשיו</button>
              <button class="sc-remove-btn" data-slug="${slug}" title="הסר את החברה מהרשימה">🗑</button>
            </div>
          </div>
          <div class="sc-card-meta">
            <span>נוסף: ${added}</span>
            <span>·</span>
            <span>נסרק לאחרונה: ${scanned}</span>
            <span>·</span>
            ${pill}
          </div>
          ${errMsg}
          <button class="sc-expand-btn" data-slug="${slug}" type="button">${expandToggleLabel}</button>
          ${jobsListHtml}
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  }
}

// Normalize a pasted URL and append a new entry to selectedCompanies in
// chrome.storage.local. Refuses bad URLs (no /company/<slug>/) and dedupes
// by slug — re-adding an existing company is a no-op (just resets the
// "lastScanStatus" if it's still stuck on "scanning").
function addSelectedCompany(rawUrl, displayName) {
  const slug = _extractCompanySlug(rawUrl);
  const statusEl = document.getElementById('sc-add-status');
  const setStatus = (msg, isError) => {
    if (!statusEl) return;
    statusEl.textContent = msg || '';
    statusEl.style.color = isError ? '#c0392b' : '#1f9d55';
    if (msg) setTimeout(() => { statusEl.textContent = ''; }, 4000);
  };
  if (!slug) {
    setStatus('⚠ לא ניתן לזהות חברה ב-LinkedIn מהקישור', true);
    return;
  }
  chrome.storage.local.get({ selectedCompanies: [] }, ({ selectedCompanies }) => {
    const arr = Array.isArray(selectedCompanies) ? selectedCompanies : [];
    const existing = arr.find(c => c.slug === slug);
    if (existing) {
      // Re-pasted an existing one: clear any stuck "scanning" state, update
      // name if user provided one. Don't reset discoveredJobIds.
      if (displayName) existing.name = displayName.trim();
      if (existing.lastScanStatus === 'scanning') {
        existing.lastScanStatus = 'idle';
        existing.lastScanError = null;
      }
      chrome.storage.local.set({ selectedCompanies: arr }, () => {
        setStatus(`✓ ${existing.name || existing.slug} כבר ברשימה — עודכן.`);
        loadAll();
      });
      return;
    }
    const now = new Date().toISOString();
    arr.push({
      slug,
      name: (displayName || '').trim() || slug,
      url: _canonicalCompanyUrl(slug),
      jobsUrl: _canonicalCompanyJobsUrl(slug),
      addedAt: now,
      lastScannedAt: null,
      lastScanStatus: 'idle',
      lastScanError: null,
      lastScanCount: 0,
      discoveredJobIds: []
    });
    chrome.storage.local.set({ selectedCompanies: arr }, () => {
      setStatus(`✓ ${displayName || slug} נוספה.`);
      const urlInput = document.getElementById('sc-url-input');
      const nameInput = document.getElementById('sc-name-input');
      if (urlInput) urlInput.value = '';
      if (nameInput) nameInput.value = '';
      loadAll();
    });
  });
}

function removeSelectedCompany(slug) {
  if (!slug) return;
  chrome.storage.local.get({ selectedCompanies: [] }, ({ selectedCompanies }) => {
    const arr = Array.isArray(selectedCompanies) ? selectedCompanies : [];
    const target = arr.find(c => c.slug === slug);
    if (!target) return;
    if (!confirm(`להסיר את "${target.name || target.slug}" מהרשימה? המשרות שכבר נסרקו יישארו שמורות.`)) return;
    const filtered = arr.filter(c => c.slug !== slug);
    chrome.storage.local.set({ selectedCompanies: filtered }, () => {
      expandedSelectedCompanies.delete(slug);
      loadAll();
    });
  });
}

function scanSelectedCompany(slug, btn) {
  if (!slug) return;
  // Optimistic UI: flip the pill to "scanning" immediately. The background
  // worker will overwrite it on completion (success or error).
  chrome.storage.local.get({ selectedCompanies: [] }, ({ selectedCompanies }) => {
    const arr = Array.isArray(selectedCompanies) ? selectedCompanies : [];
    const idx = arr.findIndex(c => c.slug === slug);
    if (idx < 0) return;
    arr[idx].lastScanStatus = 'scanning';
    arr[idx].lastScanError = null;
    chrome.storage.local.set({ selectedCompanies: arr }, () => {
      loadAll();
      chrome.runtime.sendMessage({ type: 'SCAN_SELECTED_COMPANY', slug }, (resp) => {
        // Background side will have updated storage with the final state.
        // We just trigger one more re-render in case the popup was open
        // when the result landed (storage onChanged covers most cases but
        // this is belt-and-braces).
        loadAll();
        if (chrome.runtime.lastError) {
          console.warn('[LJM popup] SCAN_SELECTED_COMPANY failed', chrome.runtime.lastError.message);
        } else if (resp && !resp.ok) {
          console.warn('[LJM popup] scan returned error', resp.error);
        }
      });
    });
  });
}

function toggleSelectedCompanyExpand(slug) {
  if (!slug) return;
  if (expandedSelectedCompanies.has(slug)) {
    expandedSelectedCompanies.delete(slug);
  } else {
    expandedSelectedCompanies.add(slug);
  }
  loadAll();
}

function renderNotifications(notifications) {
  tbody.innerHTML = '';
  // DESCENDING by ts (push time). This achieves the user's expectation:
  //
  // - ACROSS batches: a newer refresh batch (higher ts) appears at the TOP
  //   of the panel, older batches below.
  // - WITHIN a single batch: the scan walks LinkedIn's connections page
  //   TOP-DOWN, so the NEWEST LinkedIn acceptance is pushed FIRST (lowest ts
  //   in the batch) and the OLDEST LinkedIn acceptance is pushed LAST
  //   (highest ts in the batch). Sorting DESC therefore puts the OLDER
  //   LinkedIn connection above the NEWER one within the batch — which
  //   matches "the person who connected first on LinkedIn appears first".
  //
  // Example: scan picks up Nicole (June 10), Omri (June 9), Doron (June 8)
  // in that order. ts: Nicole < Omri < Doron. Display top-down: Doron,
  // Omri, Nicole. So Omri appears before Nicole, as expected.
  const sorted = [...notifications].sort((a, b) => (b.ts || 0) - (a.ts || 0));
  // Split by type: connections vs. messages. Anything else goes into the
  // connections bucket as a fallback (legacy entries without a type).
  const conns = sorted.filter(n => n.type === 'connect_accepted' || !n.type);
  const msgs = sorted.filter(n => n.type === 'message_received');
  const unseenConn = conns.filter(n => !n.seen).length;
  const unseenMsg = msgs.filter(n => !n.seen).length;
  const active = notificationsSubTab === 'messages' ? msgs : conns;
  const unseenActive = active.filter(n => !n.seen).length;

  counter.textContent = unseenActive > 0
    ? `סה"כ ${active.length} · ${unseenActive} לא נראו`
    : `סה"כ ${active.length}`;

  // Sub-tab bar — separate "🤝 חיבורים" and "💬 הודעות" inside the bell tab.
  const subTabsTr = document.createElement('tr');
  subTabsTr.className = 'notif-sub-tabs-row';
  const badge = (n) => n > 0 ? `<span class="notif-sub-badge">${n}</span>` : '';
  subTabsTr.innerHTML = `
    <td colspan="5">
      <div class="notif-sub-tabs">
        <button class="notif-sub-tab ${notificationsSubTab === 'connections' ? 'active' : ''}"
                data-sub="connections" type="button">
          🤝 חיבורים <span class="notif-sub-count">(${conns.length})</span>
          ${badge(unseenConn)}
        </button>
        <button class="notif-sub-tab ${notificationsSubTab === 'messages' ? 'active' : ''}"
                data-sub="messages" type="button">
          💬 הודעות <span class="notif-sub-count">(${msgs.length})</span>
          ${badge(unseenMsg)}
        </button>
      </div>
    </td>
  `;
  tbody.appendChild(subTabsTr);

  emptyState.hidden = active.length > 0;
  if (emptyState && active.length === 0) {
    emptyState.textContent = notificationsSubTab === 'messages'
      ? 'אין עדיין הודעות חדשות. כשמישהו ישלח לך הודעה ב-LinkedIn — זה יופיע פה.'
      : 'אין עדיין חיבורים חדשים. כשמישהו יחזיר לך חיבור — זה יופיע פה.';
  }
  for (const n of active) {
    const tr = document.createElement('tr');
    const photoHtml = n.photoUrl
      ? `<img class="notif-photo" src="${escapeHtml(n.photoUrl)}" alt="" referrerpolicy="no-referrer" onerror="this.style.display='none'">`
      : `<span class="notif-photo notif-photo-placeholder">👤</span>`;
    const text = buildNotificationText(n);
    const profileLink = n.profileUrl
      ? (n.profileUrl.startsWith('http') ? n.profileUrl : 'https://www.linkedin.com' + n.profileUrl)
      : '';
    tr.innerHTML = `
      <td colspan="5" class="notif-cell ${n.seen ? '' : 'notif-unseen'}">
        <div class="notif-item" data-id="${escapeHtml(n.id)}">
          ${photoHtml}
          <div class="notif-content">
            <div class="notif-text">${text}</div>
            ${n.msg ? `<div class="notif-msg"><bdi>${escapeHtml(n.msg)}</bdi></div>` : ''}
            <div class="notif-meta">
              ${profileLink ? `<a class="notif-link" href="${escapeHtml(profileLink)}" target="_blank">פתח פרופיל</a> · ` : ''}
              <span class="notif-when">${escapeHtml(formatRelativeTime(n.ts))}</span>
            </div>
          </div>
          <button class="notif-delete" data-id="${escapeHtml(n.id)}" title="מחק התראה">×</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  }
  // Mark only the currently-visible (active sub-tab) notifications as seen.
  // Notifications in the other sub-tab stay unseen so their badge persists.
  if (unseenActive > 0) {
    const visibleIds = active.filter(n => !n.seen).map(n => n.id);
    setTimeout(() => markNotificationsSeenByIds(visibleIds), 800);
  }
}

function buildNotificationText(n) {
  const name = `<strong>${escapeHtml(n.contactName || '')}</strong>`;
  const company = n.companyName ? ` מ-<strong>${escapeHtml(n.companyName)}</strong>` : '';
  if (n.type === 'connect_accepted') return `🤝 ${name}${company} החזיר/ה לך חיבור!`;
  if (n.type === 'message_received') {
    // Classify by the contact's relationship history captured at push time.
    if (n.replyKind === 'first-reply') {
      return `💬 ${name}${company} ענה/תה לך לראשונה על ההודעה שלך`;
    }
    if (n.replyKind === 'follow-up') {
      return `💬 ${name}${company} שלח/ה לך הודעה נוספת`;
    }
    if (n.replyKind === 'unprompted') {
      return `💬 ${name}${company} שלח/ה לך הודעה ביוזמתו/ה`;
    }
    return `💬 ${name}${company} שלח/ה לך הודעה חדשה`;
  }
  return `${name}${company}`;
}

function formatRelativeTime(ts) {
  if (!ts) return '';
  const diffMs = Date.now() - ts;
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'עכשיו';
  if (mins < 60) return `לפני ${mins} ד'`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `לפני ${hours} שע'`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `לפני ${days} ימים`;
  return new Date(ts).toLocaleDateString('he-IL', { day: '2-digit', month: '2-digit' });
}

function markAllNotificationsSeen() {
  chrome.storage.local.get({ notifications: [] }, ({ notifications }) => {
    const list = Array.isArray(notifications) ? notifications : [];
    let changed = false;
    for (const n of list) {
      if (!n.seen) { n.seen = true; changed = true; }
    }
    if (changed) chrome.storage.local.set({ notifications: list });
  });
}

// Mark only the specified notification IDs as seen. Used by the sub-tab
// renderer so opening "🤝 חיבורים" doesn't auto-clear the "💬 הודעות" badge.
function markNotificationsSeenByIds(ids) {
  if (!Array.isArray(ids) || !ids.length) return;
  const idSet = new Set(ids);
  chrome.storage.local.get({ notifications: [] }, ({ notifications }) => {
    const list = Array.isArray(notifications) ? notifications : [];
    let changed = false;
    for (const n of list) {
      if (idSet.has(n.id) && !n.seen) { n.seen = true; changed = true; }
    }
    if (changed) chrome.storage.local.set({ notifications: list });
  });
}

function deleteNotification(id) {
  chrome.storage.local.get({ notifications: [] }, ({ notifications }) => {
    const filtered = (notifications || []).filter(n => n.id !== id);
    chrome.storage.local.set({ notifications: filtered });
  });
}

function removeFromRejectedCache(key) {
  chrome.storage.local.get({ rejectedJobsCache: [] }, ({ rejectedJobsCache }) => {
    const filtered = (rejectedJobsCache || []).filter(r => (r.aggKey || r.jobId || '') !== key);
    chrome.storage.local.set({ rejectedJobsCache: filtered });
  });
}

// Strings that look like our injected verdict-badge text rather than a real company name.
const BAD_COMPANY_TEXT = /^(✓\s*מתאים|✗\s*לא\s*מתאים|\?\s*אולי|מתאים|לא\s*מתאים|אולי)$/i;

function cleanCompanyString(c) {
  if (!c) return c;
  const trimmed = String(c).trim();
  // If the saved "company" is actually our verdict-badge text, treat it as missing.
  if (BAD_COMPANY_TEXT.test(trimmed)) return '';
  return trimmed
    .split(/\s*[•·]\s*/)[0]
    .replace(/\s*\(\s*(hybrid|remote|on[-\s]?site)\s*\)\s*$/i, '')
    .replace(/\s*\((on[-\s]?site|hybrid|remote)\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Merge duplicates that share the same (title, company) — cleans up rows saved twice,
// once with a real LinkedIn jobId and once with a synthetic "syn:title|company" id.
// Also normalises company strings (strips trailing "• Tel Aviv..." / "(Hybrid)" / leaked
// verdict-badge text) so the same company saved differently is treated as identical.
function dedupSavedJobs(savedJobs) {
  let changed = false;

  // Pass 1: normalise stored company strings (covers legacy data with bad/dirty values).
  for (const j of savedJobs) {
    const cleanedCompany = cleanCompanyString(j.company);
    if (cleanedCompany !== j.company) {
      j.company = cleanedCompany;
      changed = true;
    }
  }

  // Pass 2: dedup by an aggressive (title, company) key. Strips LinkedIn UI markers
  // ("(Verified job)", "(Promoted)", etc.) and punctuation, but KEEPS informative parens
  // like "(Mobile Fraud Engine)" — otherwise two different jobs at the same company
  // (e.g., "Software Engineer" and "Software Engineer (Mobile Fraud Engine)" @ Appdome)
  // would be wrongly merged.
  const aggressiveKey = (title, company) => {
    const norm = (s) => (s || '')
      .toLowerCase()
      .replace(/\s*\((verified job|promoted|sponsored|re[-\s]?posted|new)\)\s*/gi, ' ')
      .replace(/[^\p{L}\p{N}\s]/gu, '')
      .replace(/\s+/g, ' ')
      .trim();
    return norm(title) + '|' + norm(company);
  };
  const byKey = new Map();
  const out = [];
  for (const j of savedJobs) {
    const title = (j.title || '').trim();
    const company = (j.company || '').trim();
    if (!title || !company) {
      out.push(j);
      continue;
    }
    const key = aggressiveKey(title, company);
    const prior = byKey.get(key);
    if (!prior) {
      byKey.set(key, j);
      out.push(j);
      continue;
    }
    const priorIsSynth = String(prior.id || '').startsWith('syn:');
    const jIsSynth = String(j.id || '').startsWith('syn:');
    if (priorIsSynth && !jIsSynth) prior.id = j.id;
    for (const k of ['companyLink', 'description', 'link']) {
      if (!prior[k] && j[k]) prior[k] = j[k];
    }
    if (j.description && !prior.description) {
      prior.verdict = j.verdict;
      prior.score = j.score;
    }
    changed = true;
  }

  // Pass 3: drop orphan records — same title as another record but with no company,
  // when a sibling with the same title DOES have a company (the orphan was the legacy bad row).
  const titleGroups = new Map();
  for (const j of out) {
    const t = (j.title || '').toLowerCase().trim();
    if (!t) continue;
    if (!titleGroups.has(t)) titleGroups.set(t, []);
    titleGroups.get(t).push(j);
  }
  const finalOut = [];
  for (const j of out) {
    const t = (j.title || '').toLowerCase().trim();
    if (!t) { finalOut.push(j); continue; }
    const group = titleGroups.get(t) || [];
    if (group.length > 1
        && !(j.company || '').trim()
        && group.some(g => g !== j && (g.company || '').trim())) {
      // This is the empty-company orphan; a sibling with company exists. Drop.
      changed = true;
      continue;
    }
    finalOut.push(j);
  }

  return { jobs: finalOut, changed };
}

function backfillCompanies(savedJobs) {
  let changed = false;
  for (const job of savedJobs) {
    if (!job.company && job.description) {
      const guess = guessCompanyFromText(job.description, job.title);
      if (guess) {
        job.company = guess;
        changed = true;
      }
    }
  }
  return changed;
}

function guessCompanyFromText(description, title) {
  if (!description) return '';
  const lines = description.split('\n').map(l => l.trim()).filter(Boolean);
  const titleNorm = (title || '').toLowerCase().trim();
  const skip = /\b(israel|district|on[-\s]?site|hybrid|remote|posted|days?\s+ago|weeks?\s+ago|months?\s+ago|hours?\s+ago|minutes?\s+ago|easy apply|viewed|verified|company alumni|actively reviewing|applicants?|skip to|jump menu|how promoted|results|be an early applicant|early applicant|share|save\b|apply\b|promoted)\b/i;
  for (const raw of lines) {
    const line = raw.replace(/^Selected,\s*/i, '').trim();
    if (!line) continue;
    if (line.toLowerCase() === titleNorm) continue;
    if (/^\d/.test(line)) continue;
    if (line.length > 80 || line.length < 2) continue;
    if (skip.test(line)) continue;
    return line;
  }
  return '';
}

function render(jobs, contactsByCompany, blockedJobIds, opts) {
  tbody.innerHTML = '';
  const mode = (opts && opts.mode) || 'matched';
  const submittedByMap = (opts && opts.submittedByMap) || null;
  const blockedCount = (blockedJobIds || []).length;
  if (mode === 'submitted') {
    counter.textContent = `סה"כ ${jobs.length} משרות שהוגשו אליהן קו"ח`;
    if (emptyState) emptyState.textContent = 'עוד לא הוגשו קורות חיים. לחץ "קו"ח הוגשו" באיש קשר כדי להעביר משרה לכאן.';
  } else if (mode === 'parked') {
    counter.textContent = `סה"כ ${jobs.length} משרות לא רלוונטיות כרגע`;
    if (emptyState) emptyState.textContent = 'אין משרות פה. לחץ ⏸ במשרה ב"מתאימות" כדי לפרק אותה לכאן — תישמר בשקט (וגם תדלג על AI אם תופיע שוב ב-LinkedIn) עד שתחזיר אותה.';
  } else {
    counter.textContent = `סה"כ ${jobs.length} משרות שמורות` + (blockedCount ? ` · ${blockedCount} חסומות` : '');
    if (emptyState) emptyState.textContent = 'אין משרות שמורות עדיין. כשהתוסף יזהה משרה מתאימה היא תיווסף לכאן אוטומטית.';
  }
  emptyState.hidden = jobs.length > 0;

  for (const job of jobs) {
    const company = job.company || '';
    const contacts = (company && contactsByCompany[company]) || [];

    const tr = document.createElement('tr');
    const companyText = company
      ? (job.companyLink
        ? `<a href="${escapeHtml(job.companyLink)}" target="_blank" title="עמוד החברה">${escapeHtml(company)}</a>`
        : escapeHtml(company))
      : `<span class="company-empty">— הוסף שם —</span>`;

    const companyCell = `
      <span class="company-display">${companyText}</span>
      <button class="edit-company" data-id="${escapeHtml(job.id)}" title="ערוך שם חברה">✎</button>
    `;

    const contactsBtn = company
      ? `<button class="contacts-toggle" data-job-id="${escapeHtml(job.id)}" data-company="${escapeHtml(company)}">${contacts.length ? `👥 ${contacts.length}` : '+ הוספה'}</button>`
      : '<span class="contacts-disabled" title="הוסף שם חברה תחילה">—</span>';

    tr.dataset.jobId = job.id;
    const ai = job.aiSummary;
    const hasAi = !!(ai && (ai.yearsRequired || (ai.technologies && ai.technologies.length) || ai.roleSummary || ai.personalNotes));
    const canSummarize = !!(job.description && job.description.length > 50);
    const slug = isRealCompanyUrl(job.companyLink) ? extractCompanySlug(job.companyLink) : null;
    const currentAutoCount = autoConnectCounts.get(job.id) || 1;
    const autoCountOptions = [1,2,3,4,5,6,7,8,9,10].map(n =>
      `<option value="${n}" ${n === currentAutoCount ? 'selected' : ''}>${n}</option>`
    ).join('');
    const autoBtn = slug
      ? `<select class="row-autoconnect-count" data-job-id="${escapeHtml(job.id)}" title="כמה חיבורים לשלוח ברצף">${autoCountOptions}</select>
         <button class="row-autoconnect" data-id="${escapeHtml(job.id)}" data-slug="${escapeHtml(slug)}" data-company="${escapeHtml(job.company || '')}" title="פתח את עמוד העובדים ושלח חיבורים לפי המספר שמשמאל">🤝</button>`
      : `<button class="row-autoconnect" disabled title="אין URL ישיר לעמוד החברה — אי אפשר לחבר אוטומטית">🤝</button>`;
    const mutualBtn = slug
      ? `<button class="row-mutual-conns" data-id="${escapeHtml(job.id)}" data-slug="${escapeHtml(slug)}" data-company="${escapeHtml(job.company || '')}" title="בדוק אם יש לי חיבורים קיימים עם אנשים מהחברה הזו">👥</button>`
      : `<button class="row-mutual-conns" disabled title="אין URL ישיר לעמוד החברה">👥</button>`;
    // Title cell: the job title is itself the link to the LinkedIn posting.
    // If we have an AI summary, render a small chevron after it as a
    // separate clickable element so opening the summary doesn't conflict
    // with the link click.
    const titleText = escapeHtml(job.title || '—');
    const titleInner = job.link
      ? `<a class="job-title-link" href="${escapeHtml(job.link)}" target="_blank" title="פתח את המשרה בלינקדאין">${titleText}</a>`
      : titleText;
    const summaryChevron = hasAi
      ? ` <button class="title-summary-toggle clickable-summary" data-job-id="${escapeHtml(job.id)}" title="הצג סיכום AI" type="button">▼</button>`
      : '';
    // Posted-time label is re-computed on every render via postedAtTs so it
    // stays fresh ("8 hours ago" → "9 hours ago" after an hour without a re-scan).
    const postedLabel = _postedLabel(job);
    const postedCell = postedLabel
      ? `<td class="posted" title="${escapeHtml(postedLabel)}${job.postedAt && job.postedAt !== postedLabel ? ' (סריקה: ' + escapeHtml(job.postedAt) + ')' : ''}"><bdi>${escapeHtml(postedLabel)}</bdi></td>`
      : `<td class="posted posted-empty" title="LinkedIn לא הציג מתי המשרה הועלתה ברגע הסריקה">—</td>`;
    // Submitted-tab extra column: list of contact names whose "קו"ח הוגשו"
    // pill was toggled for THIS job (job.id matches contact.cvSubmittedFor.jobId).
    let submittedByCell = '';
    if (mode === 'submitted' && submittedByMap) {
      const list = submittedByMap.get(job.id) || [];
      const names = list.map(s => escapeHtml(s.contactName || '?')).join(', ');
      const latestDate = list
        .map(s => s.date && new Date(s.date).getTime() || 0)
        .sort((a, b) => b - a)[0] || 0;
      const dateLabel = latestDate ? `<div class="submitted-by-date">${escapeHtml(formatStatusDate(new Date(latestDate).toISOString()))}</div>` : '';
      submittedByCell = `<td class="submitted-by"><bdi>${names || '—'}</bdi>${dateLabel}</td>`;
    }
    // Parked-tab extra column: when the job was moved aside.
    let parkedAtCell = '';
    if (mode === 'parked') {
      const parkedLabel = job.notRelevantAt
        ? escapeHtml(formatStatusDate(job.notRelevantAt))
        : '—';
      parkedAtCell = `<td class="parked-at">${parkedLabel}</td>`;
    }
    // Per-mode action button: park (matched) / unpark (parked).
    const parkActionBtn = (mode === 'parked')
      ? `<button class="row-unpark" data-id="${escapeHtml(job.id)}" title="החזר למשרות המתאימות">↩</button>`
      : `<button class="row-park" data-id="${escapeHtml(job.id)}" title="לא רלוונטי כרגע — הסתר מ-מתאימות (נשמר בשקט, לא ייסרק שוב)">⏸</button>`;
    tr.innerHTML = `
      <td class="company">${companyCell}</td>
      ${postedCell}
      <td class="title">${titleInner}${summaryChevron}</td>
      <td class="contacts-cell">${contactsBtn}</td>
      ${submittedByCell}
      ${parkedAtCell}
      <td class="row-actions">
        <!-- "🤖🔄 הערך מחדש" is rejected-tab only — for matched jobs the AI
             summary already reflects the latest profile, no need to re-run. -->

        ${parkActionBtn}
        <button class="row-block" data-id="${escapeHtml(job.id)}" title="סמן כלא מתאימה (לא תישמר שוב)">🚫</button>
        <button class="row-delete" data-id="${escapeHtml(job.id)}" title="מחק משרה">×</button>
      </td>
    `;
    tbody.appendChild(tr);

    if (hasAi) {
      const summaryTr = document.createElement('tr');
      summaryTr.className = 'summary-row';
      summaryTr.dataset.jobId = job.id;
      const techs = (ai.technologies && ai.technologies.length)
        ? ai.technologies.map(t => `<span class="tech-chip" dir="ltr">${escapeHtml(t)}</span>`).join(' ')
        : '<span class="summary-empty">— לא זוהו —</span>';
      summaryTr.innerHTML = `
        <td colspan="${(mode === 'submitted' || mode === 'parked') ? 6 : 5}">
          <div class="summary-panel">
            <div class="summary-field"><strong>שנות ניסיון:</strong> ${escapeHtml(ai.yearsRequired || '— לא צוין —')}</div>
            <div class="summary-field"><strong>טכנולוגיות:</strong> ${techs}</div>
            <div class="summary-field"><strong>תקציר תפקיד:</strong> <bdi>${escapeHtml(ai.roleSummary || '—')}</bdi></div>
            <div class="summary-field ai-personal"><strong>התאמה לפרופיל:</strong> <bdi>${escapeHtml(ai.personalNotes || '—')}</bdi></div>
            <div class="ai-meta">סוכם ע"י ${escapeHtml(ai.model || 'Claude')} · ${formatDate(ai.generatedAt)}</div>
            <div class="job-interview-row">
              <button type="button" class="job-interview-questions"
                      data-job-id="${escapeHtml(job.id)}"
                      title="סורק את ${escapeHtml(company || job.company || '')} ב-theworker.co.il ומציג שאלות מראיונות שאחרים נשאלו בחברה (מתאים את עצמו לתפקיד שלך). דורש חשבון מחובר באתר.">❓ שאלות ראיון</button>
              <div class="interview-questions-panel" data-job-id="${escapeHtml(job.id)}"></div>
            </div>
            <div class="job-cv-row" data-job-id="${escapeHtml(job.id)}" data-job-title="${escapeHtml(job.title || '')}">
              <!-- The CV upload/download/delete UI is injected by _renderJobCvRow
                   from storage state on every render. Placeholder until then. -->
            </div>
          </div>
        </td>
      `;
      tbody.appendChild(summaryTr);
    }

    if (company) {
      const expandedTr = document.createElement('tr');
      expandedTr.className = 'expanded-row';
      expandedTr.dataset.jobId = job.id;
      expandedTr.dataset.company = company;
      // Sort contacts so the most-engaged surface first:
      //   1. by message-history count desc (cross-company aggregated)
      //   2. then connectAccepted contacts
      //   3. then connectSent-only (pending invitations)
      // _sortedContactIndices returns ORIGINAL indices so click handlers /
      // storage lookups (which key by index) keep working.
      const orderedIdx = _sortedContactIndices(contacts, contactsByCompany);
      const contactsHtml = contacts.length
        ? orderedIdx.map(i => {
          const c = contacts[i];
          normalizeContact(c);
          const renderPill = (key) => {
            const dateStr = c.statusDates && c.statusDates[key] ? formatStatusDateForKey(key, c.statusDates[key]) : '';
            // cvSubmitted is per-(contact,job): visually "active" only under
            // the specific job whose ID matches cvSubmittedFor.jobId. The
            // other pills are per-contact booleans (active everywhere when
            // set).
            const active = (key === 'cvSubmitted')
              ? (c.status.cvSubmitted && c.cvSubmittedFor && c.cvSubmittedFor.jobId === job.id)
              : !!c.status[key];
            return `
              <div class="status-cell">
                <div class="status-date">${escapeHtml(dateStr)}</div>
                <button class="status-pill ${key} ${active ? 'active' : ''}"
                        data-company="${escapeHtml(company)}"
                        data-index="${i}"
                        data-status="${key}"
                        data-job-id="${escapeHtml(job.id)}"
                        data-job-title="${escapeHtml(job.title || '')}"
                        title="${STATUS_LABELS[key]}">
                  ${active ? '✓ ' : ''}${STATUS_LABELS[key]}
                </button>
              </div>
            `;
          };
          // Pills order intentionally splits around the history button so the
          // RTL row reads: connectSent → connectAccepted → היסטוריית הודעות → cvSubmitted.
          const pillsBeforeHistory = ['connectSent', 'connectAccepted']
            .filter(k => STATUS_KEYS.includes(k))
            .map(renderPill).join('');
          const pillsAfterHistory = STATUS_KEYS
            .filter(k => k !== 'connectSent' && k !== 'connectAccepted')
            .map(renderPill).join('');
          const photoHtml = c.photoUrl
            ? `<img class="contact-photo" src="${escapeHtml(c.photoUrl)}" alt="" referrerpolicy="no-referrer" onerror="this.style.display='none'">`
            : `<span class="contact-photo contact-photo-placeholder">👤</span>`;
          const canMessage = !!(c.status.connectAccepted && c.profileUrl);
          const sendMsgBtn = canMessage
            ? `<button class="contact-send-msg" data-profile="${escapeHtml(c.profileUrl)}" data-name="${escapeHtml(c.name)}" data-company="${escapeHtml(company)}" data-index="${i}" title="פתח את תיבת ההודעה של ${escapeHtml(c.name)} ב-LinkedIn${c.draftMessage ? ' עם הטיוטה השמורה' : ''} — לחיצה על Send לבחירתך">💬 הודעה${c.draftMessage ? ' ✏️' : ''}</button>`
            : `<button class="contact-send-msg" disabled title="${c.status.connectAccepted ? 'אין URL פרופיל לאיש קשר זה' : 'אפשרי רק כשאיש הקשר אישר את החיבור'}">💬 הודעה</button>`;
          // Name → clickable link to LinkedIn profile (if URL exists). Falls
          // back to plain span when there's no profileUrl (rare manual entries).
          const profileHref = c.profileUrl
            ? (c.profileUrl.startsWith('http') ? c.profileUrl : 'https://www.linkedin.com' + c.profileUrl)
            : '';
          const nameHtml = profileHref
            ? `<a class="contact-name" href="${escapeHtml(profileHref)}" target="_blank" rel="noopener noreferrer" title="פתח את הפרופיל של ${escapeHtml(c.name)} בלשונית חדשה">${escapeHtml(c.name)}</a>`
            : `<span class="contact-name">${escapeHtml(c.name)}</span>`;
          const headlineHtml = c.headline
            ? `<div class="contact-headline" title="${escapeHtml(c.headline)}">${escapeHtml(c.headline)}</div>`
            : '';
          // Rejected contacts get a strikethrough/grey treatment + a restore button.
          const rejectedClass = c.draftRejected ? 'contact-rejected' : '';
          const rejectedBadge = c.draftRejected
            ? `<span class="contact-reject-badge" title="נדחה ב-Telegram — לא יוצע שוב ב-/refresh">📛 נדחה</span>
               <button class="contact-restore" data-company="${escapeHtml(company)}" data-index="${i}" title="בטל את הדחייה — יוצע שוב ב-/refresh">↶ שחזר</button>`
            : '';
          const skipBadge = ''; // skip flow removed; legacy fields stay in storage but aren't surfaced
          // Iteration 17 — message-history button + panel.
          // Aggregates across ALL companies (matched by profileUrl), so when
          // the same person was added under multiple companies, the user sees
          // every past interaction in one place.
          const history = _collectMessageHistory(c, contactsByCompany);
          const historyKey = company + '::' + i;
          const historyOpen = expandedMessageHistories.has(historyKey);
          const historyBtn = `
            <button class="message-history-btn ${history.length ? 'has-history' : ''} ${historyOpen ? 'open' : ''}"
                    data-company="${escapeHtml(company)}"
                    data-index="${i}"
                    title="היסטוריית הודעות (sent + received) — כולל היסטוריה מהפרופיל הזה בחברות אחרות">
              💬 היסטוריית הודעות${history.length ? ' (' + history.length + ')' : ''}
            </button>
          `;
          // Always render the panel, but hide via inline style when closed —
          // this keeps the toggle cheap (no full re-render needed).
          const historyPanelHtml = _renderMessageHistoryPanelHTML(history);
          return `
            <div class="contact-item ${c.status.connectSent ? 'connect-sent' : ''} ${rejectedClass}" data-company="${escapeHtml(company)}" data-contact-index="${i}">
              <div class="contact-row1">
                ${photoHtml}
                <div class="contact-name-block">
                  ${nameHtml}
                  ${headlineHtml}
                  ${rejectedBadge || skipBadge ? `<div class="contact-badges-row">${rejectedBadge}${skipBadge}</div>` : ''}
                </div>
                <span class="contact-date">${formatDate(c.addedAt)}</span>
                ${sendMsgBtn}
                <button class="contact-draft-msg" data-company="${escapeHtml(company)}" data-index="${i}" title="הכן הודעה אישית למשרה זו (משתמש ב-AI)">✉️</button>
                <button class="contact-edit-url" data-company="${escapeHtml(company)}" data-index="${i}" title="${c.profileUrl ? 'ערוך URL פרופיל (קיים)' : 'הוסף URL פרופיל'}">${c.profileUrl ? '🔗' : '🔗⃠'}</button>
                <button class="contact-block-company" data-company="${escapeHtml(company)}" data-index="${i}" title="כבר לא ב-${escapeHtml(company)}: הסר מהחברה הזו וגם תמנע מהוספה אוטומטית למשרות עתידיות באותה חברה">🚷</button>
                <button class="contact-delete" data-company="${escapeHtml(company)}" data-index="${i}" title="מחק איש קשר">×</button>
              </div>
              <div class="contact-row2 status-row">${pillsBeforeHistory}${historyBtn}${pillsAfterHistory}</div>
              <div class="message-history-panel-wrap" data-history-key="${escapeHtml(historyKey)}" ${historyOpen ? '' : 'hidden'}>${historyPanelHtml}</div>
            </div>
          `;
        }).join('')
        : '<div class="contacts-empty">לא הוספת עדיין אנשי קשר לחברה זו</div>';

      expandedTr.innerHTML = `
        <td colspan="${(mode === 'submitted' || mode === 'parked') ? 6 : 5}">
          <div class="contacts-panel">
            <div class="contacts-top-actions">
              ${autoBtn}
              ${mutualBtn}
            </div>
            <div class="contacts-list">${contactsHtml}</div>
            <div class="contacts-actions-row">
              <button type="button" class="company-refresh-contacts"
                      data-company="${escapeHtml(company)}"
                      title="פתח את עמוד החיבורים של LinkedIn ברקע ובדוק אילו אנשי קשר אישרו את החיבור (לא צריך להישאר בלשונית — היא נסגרת לבד)">🔄 רענן חיבורים</button>
              <button type="button" class="company-reset-state"
                      data-company="${escapeHtml(company)}"
                      title="מנקה לכל אנשי הקשר בחברה זו את: טיוטות שמורות (draftMessage), דחיות (📛 נדחה), דילוגים (⏭ דולג). השמות, התמונות, וסטטוסי החיבור נשמרים.">🧹 אפס מצב</button>
              <span class="contacts-refresh-status" data-company="${escapeHtml(company)}"></span>
            </div>
            <form class="add-contact-form" data-job-id="${escapeHtml(job.id)}" data-company="${escapeHtml(company)}">
              <input type="text" placeholder="שם איש קשר או קישור פרופיל LinkedIn" required maxlength="500" title="הקלד שם וצור איש קשר חדש — או הדבק קישור פרופיל (linkedin.com/in/...) ונחלץ אוטומטית שם, תמונה, ותפקיד">
              <button type="submit">הוסף</button>
            </form>
          </div>
        </td>
      `;
      tbody.appendChild(expandedTr);
    }
  }

  applyExpanded();
}

function applyExpanded() {
  // expandedCompanies stores JOB IDs (despite the legacy name) — see the Set
  // declaration. This makes the contacts panel per-job, not per-company.
  tbody.querySelectorAll('.expanded-row').forEach(row => {
    row.style.display = expandedCompanies.has(row.dataset.jobId) ? '' : 'none';
  });
  tbody.querySelectorAll('.summary-row').forEach(row => {
    row.style.display = expandedSummaries.has(row.dataset.jobId) ? '' : 'none';
  });
}

function deleteJob(id) {
  chrome.storage.local.get({ savedJobs: [] }, ({ savedJobs }) => {
    const updated = savedJobs.filter(j => j.id !== id);
    chrome.storage.local.set({ savedJobs: updated });
  });
}

function blockJob(id) {
  chrome.storage.local.get({ savedJobs: [], blockedJobIds: [] }, ({ savedJobs, blockedJobIds }) => {
    const updatedJobs = savedJobs.filter(j => j.id !== id);
    const updatedBlocks = blockedJobIds.includes(id) ? blockedJobIds : [...blockedJobIds, id];
    chrome.storage.local.set({ savedJobs: updatedJobs, blockedJobIds: updatedBlocks });
  });
}

// Park a saved job: hide it from "מתאימות" but keep it in storage so the
// cached-AI path in content.js skips re-evaluation if it shows up on
// LinkedIn again. Sets `notRelevantAt` (ISO timestamp) on the job record.
function parkJob(id) {
  if (!id) return;
  chrome.storage.local.get({ savedJobs: [] }, ({ savedJobs }) => {
    const idx = savedJobs.findIndex(j => j.id === id);
    if (idx < 0) return;
    savedJobs[idx].notRelevantAt = new Date().toISOString();
    chrome.storage.local.set({ savedJobs }, () => {
      console.log('[LJM popup] parked job', id, savedJobs[idx].title);
    });
  });
}

// Unpark a job — drop `notRelevantAt` so it shows up in "מתאימות" again.
function unparkJob(id) {
  if (!id) return;
  chrome.storage.local.get({ savedJobs: [] }, ({ savedJobs }) => {
    const idx = savedJobs.findIndex(j => j.id === id);
    if (idx < 0) return;
    delete savedJobs[idx].notRelevantAt;
    chrome.storage.local.set({ savedJobs }, () => {
      console.log('[LJM popup] unparked job', id, savedJobs[idx].title);
    });
  });
}

function clearBlocks() {
  chrome.storage.local.get({ blockedJobIds: [] }, ({ blockedJobIds }) => {
    if (blockedJobIds.length === 0) {
      alert('אין חסימות לנקות');
      return;
    }
    if (!confirm(`להסיר את כל ${blockedJobIds.length} החסימות?`)) return;
    chrome.storage.local.set({ blockedJobIds: [] });
  });
}

function startCompanyEdit(jobId, cell) {
  chrome.storage.local.get({ savedJobs: [] }, ({ savedJobs }) => {
    const job = savedJobs.find(j => j.id === jobId);
    const current = job?.company || '';
    const display = cell.querySelector('.company-display');
    if (!display) return;
    display.innerHTML = `<input type="text" class="company-edit-input" value="${escapeHtml(current)}" placeholder="שם החברה" maxlength="80">`;
    const input = display.querySelector('input');
    input.focus();
    input.select();
    let committed = false;
    const commit = () => {
      if (committed) return;
      committed = true;
      saveCompanyName(jobId, input.value);
    };
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      if (e.key === 'Escape') { committed = true; loadAll(); }
    });
  });
}

function saveCompanyName(jobId, value) {
  const name = (value || '').trim();
  chrome.storage.local.get({ savedJobs: [] }, ({ savedJobs }) => {
    const job = savedJobs.find(j => j.id === jobId);
    if (!job) return;
    if (job.company === name) { loadAll(); return; }
    job.company = name;
    chrome.storage.local.set({ savedJobs });
  });
}

function addContact(company, name) {
  chrome.storage.local.get({ companyContacts: {} }, ({ companyContacts }) => {
    if (!companyContacts[company]) companyContacts[company] = [];
    const now = new Date().toISOString();
    companyContacts[company].push({
      name,
      addedAt: now,
      photoUrl: '',
      status: {
        connectSent: true,
        connectAccepted: false,
        messageSent: false,
        messageReplied: false,
        cvSubmitted: false
      },
      statusDates: {
        connectSent: now,
        connectAccepted: null,
        messageSent: null,
        messageReplied: null,
        cvSubmitted: null
      }
    });
    chrome.storage.local.set({ companyContacts });
  });
}

function toggleStatus(company, index, statusKey, ctx) {
  chrome.storage.local.get({ companyContacts: {} }, ({ companyContacts }) => {
    const list = companyContacts[company];
    if (!list || !list[index]) return;
    normalizeContact(list[index]);
    const contact = list[index];

    // SPECIAL cvSubmitted handling — the pill is per-job (active iff
    // cvSubmittedFor.jobId === this job). Clicking the pill from a DIFFERENT
    // job's view should redirect the submission to THIS job, not toggle off.
    if (statusKey === 'cvSubmitted' && ctx && ctx.jobId) {
      const wasActiveForThisJob = !!(contact.status.cvSubmitted
        && contact.cvSubmittedFor
        && contact.cvSubmittedFor.jobId === ctx.jobId);
      if (wasActiveForThisJob) {
        // Toggle OFF — clear submission entirely.
        contact.status.cvSubmitted = false;
        if (!contact.statusDates) contact.statusDates = {};
        contact.statusDates.cvSubmitted = null;
        delete contact.cvSubmittedFor;
      } else {
        // Toggle ON for this job (overwrites a prior submission, if any).
        contact.status.cvSubmitted = true;
        if (!contact.statusDates) contact.statusDates = {};
        contact.statusDates.cvSubmitted = new Date().toISOString();
        contact.cvSubmittedFor = {
          jobId: ctx.jobId,
          jobTitle: (ctx.jobTitle || ''),
          date: new Date().toISOString()
        };
      }
      chrome.storage.local.set({ companyContacts });
      return;
    }

    // Generic toggle for other status keys (connectSent, connectAccepted).
    const newVal = !contact.status[statusKey];
    contact.status[statusKey] = newVal;
    if (!contact.statusDates) contact.statusDates = {};
    if (newVal) {
      // Only set the date the first time it activates — don't overwrite an existing detection
      if (!contact.statusDates[statusKey]) {
        contact.statusDates[statusKey] = new Date().toISOString();
      }
    } else {
      // Turning off — clear the date too so it disappears from the UI
      contact.statusDates[statusKey] = null;
    }
    chrome.storage.local.set({ companyContacts });
  });
}

function deleteContact(company, index) {
  chrome.storage.local.get({ companyContacts: {} }, ({ companyContacts }) => {
    const list = companyContacts[company];
    if (list) {
      list.splice(index, 1);
      if (list.length === 0) delete companyContacts[company];
      chrome.storage.local.set({ companyContacts });
    }
  });
}

// Remove a contact from a company AND remember the block so future auto-add
// flows (mutual-connections scan, /refresh's auto-attach) skip this person
// at this company. Used when you learn the contact no longer works there.
function blockContactFromCompany(company, index) {
  chrome.storage.local.get({
    companyContacts: {}, blockedContactsByCompany: {}
  }, ({ companyContacts, blockedContactsByCompany }) => {
    const list = companyContacts[company];
    if (!list || !list[index]) return;
    const contact = list[index];
    const blockKey = _contactBlockKey(contact);
    if (!blockKey) {
      alert(`אין URL פרופיל או שם שמורים לאיש הקשר הזה — אי אפשר ליצור חסימה יציבה.`);
      return;
    }
    const confirmMsg = `להסיר את "${contact.name}" מהחברה "${company}" ולמנוע ממנו/ה להתווסף אוטומטית בעתיד?\n\n` +
      `(לא יחסום אותו/ה ב-LinkedIn — רק יסיר מהרשימה כאן וימנע הוספה אוטומטית במידה ויופיע בסריקת חיבורים עתידית.)`;
    if (!confirm(confirmMsg)) return;

    // Add to per-company block list.
    if (!blockedContactsByCompany[company]) blockedContactsByCompany[company] = [];
    if (!blockedContactsByCompany[company].includes(blockKey)) {
      blockedContactsByCompany[company].push(blockKey);
    }
    // Remove from active contacts list.
    list.splice(index, 1);
    if (list.length === 0) delete companyContacts[company];

    chrome.storage.local.set({ companyContacts, blockedContactsByCompany }, () => {
      console.log('[LJM popup] blocked', blockKey, 'from', company);
    });
  });
}

// Per-company "reset state" — clears the per-contact volatile fields we
// accumulated for the Telegram approval/skip/reject flow: draftMessage,
// draftRejected, lastSkippedAt, skipCount, draftMessageUpdatedAt,
// draftRejectedAt. Identity fields (name, profileUrl, photoUrl, headline)
// and the connect-status flags (status.*, statusDates.*) are kept intact.
function resetCompanyContactsState(company) {
  chrome.storage.local.get({ companyContacts: {} }, ({ companyContacts }) => {
    const list = companyContacts[company];
    if (!Array.isArray(list) || !list.length) {
      alert(`אין אנשי קשר ב-${company} לאפס.`);
      return;
    }
    const counts = { drafts: 0, rejected: 0 };
    for (const c of list) {
      if (c.draftMessage) counts.drafts++;
      if (c.draftRejected) counts.rejected++;
    }
    const summary =
      `לאפס מצב הצעות של ${list.length} אנשי קשר ב-${company}?\n\n` +
      `יימחק:\n` +
      `• ${counts.drafts} טיוטות שמורות (draftMessage)\n` +
      `• ${counts.rejected} דחיות (📛 נדחה)\n\n` +
      `יישמר:\n` +
      `• השם, התמונה, ה-URL\n` +
      `• כל סטטוסי החיבור (אישר/לא אישר, שלחת הודעה/לא, וכו')`;
    if (!confirm(summary)) return;

    for (const c of list) {
      delete c.draftMessage;
      delete c.draftMessageUpdatedAt;
      delete c.draftRejected;
      delete c.draftRejectedAt;
      delete c.lastSkippedAt;
      delete c.skipCount;
      delete c.editedAt;
    }
    chrome.storage.local.set({ companyContacts });
  });
}

// Interview-questions feature — open theworker.co.il in a background tab,
// scrape questions for the job's company filtered by role, display inline
// under the job's expanded panel. Cache for 7 days (forceRefresh bypasses).
const INTERVIEW_QUESTIONS_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

async function onInterviewQuestionsClick(jobId, opts) {
  const forceRefresh = !!(opts && opts.forceRefresh);
  const panel = document.querySelector(
    `.interview-questions-panel[data-job-id="${CSS.escape(jobId)}"]`
  );
  if (!panel) { console.warn('[LJM popup] interview panel not found for job', jobId); return; }

  const btn = document.querySelector(
    `.job-interview-questions[data-job-id="${CSS.escape(jobId)}"]`
  );

  const { savedJobs = [] } = await new Promise(r =>
    chrome.storage.local.get({ savedJobs: [] }, r));
  const job = savedJobs.find(j => j.id === jobId);
  if (!job) { alert('המשרה לא נמצאה'); return; }
  if (!job.company) { alert('אין שם חברה למשרה זו — הוסף שם חברה ונסה שוב.'); return; }

  // Cache hit: render immediately.
  if (!forceRefresh && job.interviewQuestions &&
      Array.isArray(job.interviewQuestions.questions) &&
      (Date.now() - (job.interviewQuestions.scrapedAt || 0)) < INTERVIEW_QUESTIONS_CACHE_TTL_MS) {
    renderInterviewQuestionsPanel(panel, job.interviewQuestions, job);
    expandedInterviewPanels.add(jobId);
    savePopupUiState();
    return;
  }

  // Need to scrape.
  if (btn) { btn.disabled = true; btn.textContent = '⏳ סורק…'; }
  panel.innerHTML = `
    <div class="interview-questions-loading">
      ⏳ פותח את theworker.co.il ברקע ומחפש שאלות ל-${escapeHtml(job.company)}…
      <br><small>זה עשוי לקחת 10-20 שניות. דורש חשבון מחובר ב-theworker.</small>
    </div>
  `;

  let result;
  try {
    result = await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({
        type: 'SCRAPE_INTERVIEW_QUESTIONS',
        jobId, company: job.company, roleHint: job.title || ''
      }, resp => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve(resp);
      });
    });
  } catch (e) {
    panel.innerHTML = `<div class="interview-questions-error">⚠ שגיאה: ${escapeHtml(e.message)}</div>`;
    if (btn) { btn.disabled = false; btn.textContent = '❓ שאלות ראיון'; }
    return;
  }

  if (!result || !result.ok) {
    const errMap = {
      'company-not-found': `⚠ לא נמצאה החברה "${escapeHtml(job.company)}" ב-theworker.co.il.`,
      'search-input-not-found': '⚠ לא הצלחתי למצוא את תיבת החיפוש ב-theworker.co.il — אולי הם שינו את העיצוב.',
      'company-has-no-questions': `ℹ אין עדיין שאלות מראיונות עבודה ב-${escapeHtml(job.company)} באתר theworker.co.il.<br>
        <small>אנשים עדיין לא הוסיפו שאלות מראיונות לחברה הזו.</small>`,
      'no-questions-or-login-required': `⚠ אין שאלות זמינות, או שאתה לא מחובר לחשבון ב-theworker.co.il.<br>
        <a href="https://www.theworker.co.il/login" target="_blank">פתח את האתר ובדוק</a>`,
      'submit-caused-reload-loop': '⚠ הלחיצה על "חפש" גרמה לטעינה מחדש של העמוד במקום ניווט לעמוד החברה. נסה שוב — או פתח את האתר ידנית.',
      'scrape-timeout': '⚠ הסריקה לקחה יותר מדי זמן. נסה שוב.'
    };
    const msg = (result && errMap[result.error]) || `⚠ ${(result && result.error) || 'שגיאה לא ידועה'}`;
    panel.innerHTML = `<div class="interview-questions-error">${msg}</div>
      <div class="interview-questions-actions">
        <button class="interview-q-refresh" data-job-id="${escapeHtml(jobId)}">🔄 נסה שוב</button>
        <button class="interview-q-close">סגור</button>
      </div>`;
    if (btn) { btn.disabled = false; btn.textContent = '❓ שאלות ראיון'; }
    return;
  }

  // Re-read savedJobs (background just updated it) and render.
  const { savedJobs: updated = [] } = await new Promise(r =>
    chrome.storage.local.get({ savedJobs: [] }, r));
  const updatedJob = updated.find(j => j.id === jobId) || job;
  if (updatedJob.interviewQuestions) {
    renderInterviewQuestionsPanel(panel, updatedJob.interviewQuestions, updatedJob);
    expandedInterviewPanels.add(jobId);
    savePopupUiState();
  } else {
    panel.innerHTML = `<div class="interview-questions-error">⚠ לא נשמרו שאלות — נסה שוב.</div>`;
  }
  if (btn) { btn.disabled = false; btn.textContent = '❓ שאלות ראיון'; }
}

// Render the cached/fresh questions inside the panel. Each question is a
// collapsible card — meta line is always visible, click to expand for full text.
function renderInterviewQuestionsPanel(panel, store, job) {
  if (!panel || !store) return;
  const questions = Array.isArray(store.questions) ? store.questions : [];
  const scrapedAt = store.scrapedAt ? new Date(store.scrapedAt) : null;
  const scrapedAtStr = scrapedAt
    ? `${scrapedAt.getDate()}.${scrapedAt.getMonth() + 1}.${scrapedAt.getFullYear()}`
    : '';

  if (!questions.length) {
    panel.innerHTML = `
      <div class="interview-questions-header">
        <span>❓ אין שאלות זמינות ל-${escapeHtml(job.company)} ב-theworker.co.il</span>
      </div>
      <div class="interview-questions-actions">
        ${store.companyPageUrl ? `<a class="interview-q-link" href="${escapeHtml(store.companyPageUrl)}" target="_blank">פתח באתר</a>` : ''}
        <button class="interview-q-refresh" data-job-id="${escapeHtml(job.id)}">🔄 חדש</button>
        <button class="interview-q-reset" data-job-id="${escapeHtml(job.id)}" title="מחק את השאלות השמורות לחלוטין">🗑️ איפוס</button>
        <button class="interview-q-close">סגור</button>
      </div>`;
    return;
  }

  // Group questions by role (sourceRoleFilter takes precedence over the role
  // parsed from the heading). Within each group, sort by posted date desc.
  const groups = new Map();
  questions.forEach((q, i) => {
    const role = q.sourceRoleFilter || q.role || 'לא ידוע';
    if (!groups.has(role)) groups.set(role, []);
    groups.get(role).push({ q, i });
  });
  // Sort within each group: newest postedDate first. Dates are DD.MM.YYYY
  // strings; convert to comparable tuples for sorting.
  const _toSortKey = (s) => {
    const m = (s || '').match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
    return m ? `${m[3]}${m[2].padStart(2,'0')}${m[1].padStart(2,'0')}` : '00000000';
  };
  for (const [, list] of groups) {
    list.sort((a, b) => _toSortKey(b.q.postedDate).localeCompare(_toSortKey(a.q.postedDate)));
  }

  // Render: outer collapsible per-role group; inner collapsibles per-date card.
  const itemsHtml = [...groups.entries()].map(([role, list]) => {
    const cardsHtml = list.map(({ q, i }) => `
      <div class="interview-question-item" data-idx="${i}">
        <button class="interview-q-toggle" type="button">
          ${q.postedDate ? `<span class="iq-posted">פורסם ${escapeHtml(q.postedDate)}</span>` : ''}
          <span class="iq-month">${escapeHtml(q.interviewMonth || '')}</span>
          <span class="iq-chevron">▼</span>
        </button>
        <div class="interview-question-content">
          ${q.processNotes ? `<div class="iq-process"><strong>תהליך:</strong> ${escapeHtml(q.processNotes)}</div>` : ''}
          <div class="iq-question"><strong>שאלות:</strong> ${escapeHtml(q.questionText)}</div>
          ${q.sourceUrl ? `<a class="iq-source-link" href="${escapeHtml(q.sourceUrl)}" target="_blank">פתח באתר</a>` : ''}
        </div>
      </div>
    `).join('');
    return `
      <div class="iq-role-group" data-role="${escapeHtml(role)}">
        <button class="iq-role-toggle" type="button">
          <span class="iq-role-name" title="${escapeHtml(role)}">${escapeHtml(role)}</span>
          <span class="iq-role-count">${list.length} ${list.length === 1 ? 'שאלה' : 'שאלות'}</span>
          <span class="iq-chevron">▼</span>
        </button>
        <div class="iq-role-content">${cardsHtml}</div>
      </div>
    `;
  }).join('');

  const meta = [
    store.scrapedRoleFilter ? `סינון: ${escapeHtml(store.scrapedRoleFilter)}` : '',
    `${questions.length} שאלות`,
    typeof store.totalAvailable === 'number' && store.totalAvailable > questions.length
      ? `(מתוך ${store.totalAvailable})` : '',
    scrapedAtStr ? `נסרק ${scrapedAtStr}` : ''
  ].filter(Boolean).join(' · ');

  panel.innerHTML = `
    <div class="interview-questions-header">
      <span>❓ שאלות ראיון ל-${escapeHtml(job.company)}</span>
      <span class="iq-meta">${meta}</span>
    </div>
    <div class="interview-questions-list">${itemsHtml}</div>
    <div class="interview-questions-actions">
      ${store.companyPageUrl ? `<a class="interview-q-link" href="${escapeHtml(store.companyPageUrl)}" target="_blank">פתח את כל השאלות באתר</a>` : ''}
      <button class="interview-q-refresh" data-job-id="${escapeHtml(job.id)}" title="סורק שוב ב-theworker.co.il">🔄 חדש</button>
      <button class="interview-q-reset" data-job-id="${escapeHtml(job.id)}" title="מחק את השאלות השמורות לחלוטין">🗑️ איפוס</button>
      <button class="interview-q-close">סגור</button>
    </div>`;
}

// Per-company "refresh contacts" — delegates to the background service worker
// (same flow as the global refresh + Telegram /refresh). The single-shot scan
// picks the FIRST new acceptance across ALL companies, awaits the Telegram
// push, and reports back. If the picked contact happens to be in THIS company,
// we show a cheerful confirmation; otherwise we still surface the result so
// the user knows what happened.
async function refreshCompanyContacts(company, triggerBtn) {
  const statusEl = document.querySelector(
    `.contacts-refresh-status[data-company="${CSS.escape(company)}"]`
  );
  const setStatus = (text, isError) => {
    if (!statusEl) return;
    statusEl.textContent = text || '';
    statusEl.style.color = isError ? '#c0392b' : '#1f9d55';
  };

  triggerBtn.disabled = true;
  const originalText = triggerBtn.textContent;
  triggerBtn.textContent = '⏳ סורק…';
  setStatus('פותח את עמוד החיבורים ברקע…');

  try {
    const result = await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: 'REFRESH_ALL_CONTACTS' }, resp => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve(resp);
      });
    });
    if (!result || !result.ok) {
      setStatus('שגיאה: ' + ((result && result.error) || 'unknown'), true);
    } else {
      // Compact phase-1 summary inline: "🔍 7→3" = checked 7, 3 newly accepted.
      const v = result.verifyStats;
      const vStr = (v && v.checked > 0)
        ? `🔍 ${v.checked}${v.newlyAccepted && v.newlyAccepted.length ? '→' + v.newlyAccepted.length : ''} · `
        : '';
      if (!result.picked) {
        setStatus(vStr + '✓ אין מועמדים חדשים');
      } else {
        const tag = result.pickType === 'followup' ? '📨' : '✓';
        const samePart = result.picked.company === company ? '' : ` מ-${result.picked.company}`;
        setStatus(`${vStr}${tag} ${result.picked.name}${samePart} — בדוק טלגרם`);
      }
    }
  } catch (e) {
    setStatus('שגיאה: ' + e.message, true);
  } finally {
    setTimeout(() => setStatus(''), 10_000);
    const liveBtn = document.querySelector(
      `.company-refresh-contacts[data-company="${CSS.escape(company)}"]`
    );
    if (liveBtn) {
      liveBtn.disabled = false;
      liveBtn.textContent = '🔄 רענן חיבורים';
    }
  }
}

// Restore a contact that was rejected via Telegram ✗ דחה — clears the
// draftRejected flag and also resets the skip-tracking fields so they
// re-enter the /refresh queue at FULL priority (skipCount=0 means they
// sort to the front again).
function restoreContactFromReject(company, index) {
  chrome.storage.local.get({ companyContacts: {} }, ({ companyContacts }) => {
    const list = companyContacts[company];
    if (!list || !list[index]) return;
    const c = list[index];
    if (!c.draftRejected) return;
    c.draftRejected = false;
    c.draftRejectedAt = null;
    c.lastSkippedAt = 0;
    c.skipCount = 0;
    chrome.storage.local.set({ companyContacts });
  });
}

// Manually update a contact's profileUrl. Useful when LinkedIn's name-only
// auto-extraction missed the URL, or when the URL needs correction (wrong
// person matched). Accepts:
//  - full URL: https://www.linkedin.com/in/<slug>/
//  - relative: /in/<slug>/
//  - bare slug: <slug>  (we wrap it as /in/<slug>/)
//  - empty input → clears the URL
function editContactProfileUrl(company, index) {
  chrome.storage.local.get({ companyContacts: {} }, ({ companyContacts }) => {
    const list = companyContacts[company];
    if (!list || !list[index]) return;
    const c = list[index];
    const current = c.profileUrl || '';
    const input = prompt(
      `URL פרופיל ל-${c.name} (${company}):\n\n` +
      `הדבק כתובת מלאה של פרופיל לינקדאין, או השאר ריק כדי למחוק.\n\n` +
      `דוגמה: https://www.linkedin.com/in/shani-eini/`,
      current
    );
    if (input === null) return; // user cancelled

    const trimmed = input.trim();
    if (!trimmed) {
      c.profileUrl = '';
      chrome.storage.local.set({ companyContacts });
      return;
    }

    // Normalize → store as full https URL so all downstream callers (send-msg,
    // mutual-connections, telegram links) work uniformly.
    let normalized = trimmed;
    if (normalized.startsWith('http://')) normalized = 'https://' + normalized.slice(7);
    if (!normalized.startsWith('https://')) {
      // Could be "/in/foo" or "in/foo" or just "foo".
      if (normalized.startsWith('/in/')) {
        normalized = 'https://www.linkedin.com' + normalized;
      } else if (normalized.startsWith('in/')) {
        normalized = 'https://www.linkedin.com/' + normalized;
      } else if (/^[a-z0-9\-_%]+$/i.test(normalized)) {
        // Looks like a bare slug.
        normalized = 'https://www.linkedin.com/in/' + normalized + '/';
      } else {
        alert('זה לא נראה כמו URL תקין של לינקדאין. נסה שוב.');
        return;
      }
    }
    // Strip query string / hash so we store a clean canonical URL.
    normalized = normalized.split('?')[0].split('#')[0];
    // Ensure /in/ is present somewhere — sanity check.
    if (!/linkedin\.com\/in\//i.test(normalized)) {
      if (!confirm(`הכתובת לא נראית כמו פרופיל לינקדאין סטנדרטי (/in/...).\n\nלשמור בכל זאת?\n\n${normalized}`)) {
        return;
      }
    }
    c.profileUrl = normalized;
    chrome.storage.local.set({ companyContacts });
  });
}

function clearAll() {
  if (!confirm('למחוק את כל המשרות (שמורות + נדחות)? אנשי קשר יישמרו.')) return;
  chrome.storage.local.set({ savedJobs: [], rejectedJobsCache: [] });
}

function exportCSV() {
  chrome.storage.local.get({ savedJobs: [], companyContacts: {} }, ({ savedJobs, companyContacts }) => {
    if (savedJobs.length === 0) {
      alert('אין משרות לייצוא');
      return;
    }
    const headers = ['Company', 'CompanyLink', 'Title', 'JobLink', 'PostedAgo', 'Score', 'Verdict', 'SavedAt', 'Contacts'];
    const rows = savedJobs.map(j => {
      const contacts = (j.company && companyContacts[j.company]) || [];
      const contactsStr = contacts.map(c => {
        normalizeContact(c);
        const statuses = activeStatusLabels(c.status);
        const extras = [formatDate(c.addedAt), ...statuses].filter(Boolean).join(', ');
        return `${c.name} (${extras})`;
      }).join('; ');
      return [
        j.company || '',
        j.companyLink || '',
        j.title || '',
        j.link || '',
        _postedLabel(j),
        j.score,
        j.verdict,
        j.savedAt,
        contactsStr
      ];
    });
    const csv = [headers, ...rows].map(row =>
      row.map(cell => {
        const s = String(cell == null ? '' : cell);
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      }).join(',')
    ).join('\n');

    const bom = '﻿';
    const blob = new Blob([bom + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `linkedin-jobs-${new Date().toISOString().slice(0,10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  });
}

// Tab switching
document.getElementById('tabs')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.tab-btn');
  if (!btn) return;
  const tab = btn.dataset.tab;
  if (!tab || tab === currentTab) return;
  currentTab = tab;
  document.querySelectorAll('#tabs .tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === currentTab));
  savePopupUiState();
  loadAll();
});

// "Collapse all" button in the table header — clears all expanded state in
// one click (contacts panels, job summaries, interview-Q panels). Lives on
// document because the thead re-renders whenever the tab changes.
document.addEventListener('click', (e) => {
  if (!e.target.matches('.collapse-all-btn')) return;
  expandedCompanies.clear();
  expandedSummaries.clear();
  // Also blank out any visible interview-question panels before clearing the
  // set, so they aren't auto-restored on re-render.
  document.querySelectorAll('.interview-questions-panel').forEach(p => { p.innerHTML = ''; });
  expandedInterviewPanels.clear();
  applyExpanded();
  savePopupUiState();
});

tbody.addEventListener('click', (e) => {
  const t = e.target;
  if (t.matches('.reject-reeval')) {
    reEvaluateRejectedJob(t.dataset.key);
    return;
  }
  if (t.matches('.notif-sub-tab') || t.closest('.notif-sub-tab')) {
    const btn = t.matches('.notif-sub-tab') ? t : t.closest('.notif-sub-tab');
    const sub = btn && btn.dataset.sub;
    if (sub && sub !== notificationsSubTab) {
      notificationsSubTab = sub;
      savePopupUiState();
      loadAll();
    }
    return;
  }
  if (t.matches('.notif-delete')) {
    deleteNotification(t.dataset.id);
    return;
  }
  if (t.matches('.reject-retry') || t.matches('.reject-delete')) {
    removeFromRejectedCache(t.dataset.key);
    return;
  }
  if (t.matches('.title-summary-toggle')) {
    const jobId = t.dataset.jobId;
    if (jobId) {
      if (expandedSummaries.has(jobId)) expandedSummaries.delete(jobId);
      else expandedSummaries.add(jobId);
      t.classList.toggle('expanded', expandedSummaries.has(jobId));
      applyExpanded();
      savePopupUiState();
    }
    return;
  }
  if (t.matches('.contacts-toggle')) {
    // Per-job (not per-company) since two jobs at the same company would
    // otherwise share one expanded state and toggle together.
    const jobId = t.dataset.jobId;
    if (!jobId) return;
    if (expandedCompanies.has(jobId)) expandedCompanies.delete(jobId);
    else expandedCompanies.add(jobId);
    applyExpanded();
    savePopupUiState();
    return;
  }
  if (t.matches('.contact-delete')) {
    deleteContact(t.dataset.company, parseInt(t.dataset.index));
    return;
  }
  if (t.matches('.contact-block-company')) {
    blockContactFromCompany(t.dataset.company, parseInt(t.dataset.index));
    return;
  }
  if (t.matches('.job-cv-download')) {
    onJobCvDownload(t.dataset.jobId);
    return;
  }
  if (t.matches('.job-cv-delete')) {
    onJobCvDelete(t.dataset.jobId);
    return;
  }
  if (t.matches('.contact-edit-url')) {
    editContactProfileUrl(t.dataset.company, parseInt(t.dataset.index));
    return;
  }
  if (t.matches('.contact-restore')) {
    restoreContactFromReject(t.dataset.company, parseInt(t.dataset.index));
    return;
  }
  if (t.matches('.company-refresh-contacts')) {
    refreshCompanyContacts(t.dataset.company, t);
    return;
  }
  if (t.matches('.company-reset-state')) {
    resetCompanyContactsState(t.dataset.company);
    return;
  }
  if (t.matches('.job-interview-questions')) {
    onInterviewQuestionsClick(t.dataset.jobId);
    return;
  }
  if (t.matches('.interview-q-refresh')) {
    onInterviewQuestionsClick(t.dataset.jobId, { forceRefresh: true });
    return;
  }
  if (t.matches('.interview-q-close')) {
    const panel = t.closest('.interview-questions-panel');
    if (panel) {
      const jobId = panel.dataset.jobId;
      if (jobId) expandedInterviewPanels.delete(jobId);
      panel.innerHTML = '';
      savePopupUiState();
    }
    return;
  }
  if (t.matches('.interview-q-reset')) {
    const jobId = t.dataset.jobId;
    if (!jobId) return;
    if (!confirm('למחוק את כל השאלות השמורות למשרה זו? תוכל לסרוק שוב כדי לקבל אותן מחדש.')) return;
    chrome.storage.local.get({ savedJobs: [] }, ({ savedJobs }) => {
      const idx = savedJobs.findIndex(j => j.id === jobId);
      if (idx >= 0 && savedJobs[idx].interviewQuestions) {
        delete savedJobs[idx].interviewQuestions;
        chrome.storage.local.set({ savedJobs }, () => {
          // Clear the panel UI + drop from open-set so it doesn't auto-reopen.
          const panel = document.querySelector(
            `.interview-questions-panel[data-job-id="${CSS.escape(jobId)}"]`
          );
          if (panel) panel.innerHTML = '';
          expandedInterviewPanels.delete(jobId);
          savePopupUiState();
        });
      }
    });
    return;
  }
  if (t.matches('.interview-q-toggle')) {
    const item = t.closest('.interview-question-item');
    if (item) item.classList.toggle('expanded');
    return;
  }
  if (t.matches('.iq-role-toggle') || t.closest('.iq-role-toggle')) {
    const btn = t.matches('.iq-role-toggle') ? t : t.closest('.iq-role-toggle');
    const group = btn && btn.closest('.iq-role-group');
    if (group) group.classList.toggle('expanded');
    return;
  }
  if (t.matches('.contact-send-msg') && !t.disabled) {
    // Try to open LinkedIn's floating messaging widget IN-PLACE on the active
    // LinkedIn tab, so the user doesn't navigate anywhere. Falls back to
    // navigating that tab to the profile (which auto-clicks Message) if the
    // in-place path fails — and to a new tab if the user isn't on LinkedIn.
    const profileUrl = t.dataset.profile;
    if (!profileUrl) return;
    const fullUrl = profileUrl.startsWith('http') ? profileUrl : 'https://www.linkedin.com' + profileUrl;
    const contactName = t.dataset.name || '';
    const companyKey = t.dataset.company || '';
    const contactIndex = t.dataset.index != null ? parseInt(t.dataset.index, 10) : -1;

    // Load the saved draft for this contact + the most-relevant saved job at
    // this company (so we can tag the future messageHistory entry with the
    // job context). The user only needs to click Send in LinkedIn.
    chrome.storage.local.get({ companyContacts: {}, savedJobs: [] }, ({ companyContacts, savedJobs }) => {
      const list = companyContacts[companyKey] || [];
      const contact = contactIndex >= 0 ? list[contactIndex] : null;
      const messageBody = (contact && typeof contact.draftMessage === 'string')
        ? contact.draftMessage.trim() : '';
      const relevantJob = pickRelevantJob(companyKey, savedJobs);
      const markOnSend = {
        company: companyKey,
        contactIndex,
        jobId: relevantJob ? relevantJob.id : null,
        jobTitle: relevantJob ? relevantJob.title : null
      };

      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        const tab = tabs && tabs[0];
        const isOnLinkedIn = tab && tab.id != null && tab.url && /linkedin\.com/i.test(tab.url);

        const fallbackNavigate = () => {
          // Always open a NEW tab on fallback (never navigate the current LinkedIn tab),
          // so the user's console logs on the original tab are preserved for debugging.
          chrome.storage.local.set({
            pendingMessageOpen: { profileUrl: fullUrl, contactName, messageBody, skipSendClick: true, markOnSend, ts: Date.now() }
          }, () => {
            window.open(fullUrl, '_blank');
          });
        };

        if (!isOnLinkedIn) {
          // Not on LinkedIn — open new tab; intent picks up there.
          fallbackNavigate();
          return;
        }
        // On a LinkedIn tab — ask the content script to open the widget in-place
        // AND pre-fill the message body (without clicking Send — that's the
        // user's call). Pass markOnSend so content.js can append a
        // messageHistory entry the moment the user actually clicks Send.
        chrome.tabs.sendMessage(tab.id, {
          type: 'OPEN_MESSAGING_WIDGET',
          contactName,
          profileUrl: fullUrl,
          messageBody,
          skipSendClick: true,
          markOnSend
        }, { frameId: 0 }, (response) => {
          if (chrome.runtime.lastError || !response || !response.ok) {
            console.warn('[LJM popup] in-place message-open failed, falling back:',
              chrome.runtime.lastError && chrome.runtime.lastError.message, response);
            fallbackNavigate();
          } else {
            console.log('[LJM popup] in-place message-open succeeded',
              messageBody ? '(body pre-filled, ' + messageBody.length + ' chars)' : '(no draft)');
          }
        });
      });
    });
    return;
  }
  if (t.matches('.contact-draft-msg')) {
    onDraftMessageClick(t.dataset.company, parseInt(t.dataset.index));
    return;
  }
  if (t.matches('.message-history-btn')) {
    onMessageHistoryToggle(t.dataset.company, parseInt(t.dataset.index));
    return;
  }
  if (t.matches('.draft-msg-copy')) {
    const panel = t.closest('.draft-message-panel');
    const textarea = panel && panel.querySelector('.draft-message-text');
    if (textarea) {
      navigator.clipboard.writeText(textarea.value).then(() => {
        t.textContent = '✓ הועתק';
        setTimeout(() => { t.textContent = '📋 העתק'; }, 1500);
      }).catch(() => {
        textarea.select();
        document.execCommand('copy');
        t.textContent = '✓ הועתק';
        setTimeout(() => { t.textContent = '📋 העתק'; }, 1500);
      });
    }
    return;
  }
  if (t.matches('.draft-msg-close')) {
    // Auto-save on close so the user doesn't lose unsaved edits.
    const panel = t.closest('.draft-message-panel');
    const item = panel && panel.closest('.contact-item');
    if (item) {
      // Drop the open-state flag so the re-injection logic doesn't re-create
      // the panel on the next loadAll() (which would visibly "snap back").
      const key = item.dataset.company + '::' + item.dataset.contactIndex;
      expandedDraftPanels.delete(key);
      savePopupUiState();
      saveContactDraft(item.dataset.company, parseInt(item.dataset.contactIndex), { showFeedback: false })
        .finally(() => { if (panel) panel.remove(); });
    } else if (panel) {
      panel.remove();
    }
    return;
  }
  if (t.matches('.draft-msg-save')) {
    saveContactDraft(t.dataset.company, parseInt(t.dataset.index));
    return;
  }
  if (t.matches('.draft-msg-regenerate')) {
    onRegenerateDraftClick(t.dataset.company, parseInt(t.dataset.index));
    return;
  }
  if (t.matches('.status-pill')) {
    toggleStatus(t.dataset.company, parseInt(t.dataset.index), t.dataset.status, {
      jobId: t.dataset.jobId || null,
      jobTitle: t.dataset.jobTitle || null
    });
    return;
  }
  if (t.matches('.row-delete')) {
    deleteJob(t.dataset.id);
    return;
  }
  if (t.matches('.row-summarize')) {
    onSummarizeClick(t.dataset.id);
    return;
  }
  if (t.matches('.row-autoconnect') && !t.disabled) {
    // Read the per-row count select (immediate sibling). The same class
    // worked for both <input type="number"> and the new <select> — .value
    // returns the chosen option's string, parseInt handles it.
    const countInput = t.parentElement && t.parentElement.querySelector('.row-autoconnect-count');
    const count = Math.max(1, Math.min(10, parseInt(countInput && countInput.value, 10) || 1));
    onAutoConnectClick(t.dataset.id, t.dataset.slug, t.dataset.company, count);
    return;
  }
  if (t.matches('.row-mutual-conns') && !t.disabled) {
    onMutualConnectionsClick(t.dataset.id, t.dataset.slug, t.dataset.company);
    return;
  }
  if (t.matches('.row-block')) {
    if (confirm('לסמן משרה זו כלא מתאימה?\nהיא תוסר מהטבלה ולא תישמר אוטומטית שוב.')) {
      blockJob(t.dataset.id);
    }
    return;
  }
  if (t.matches('.row-park')) {
    parkJob(t.dataset.id);
    return;
  }
  if (t.matches('.row-unpark')) {
    unparkJob(t.dataset.id);
    return;
  }
  if (t.matches('.edit-company')) {
    const row = t.closest('tr');
    const cell = row && row.querySelector('.company');
    if (cell) startCompanyEdit(t.dataset.id, cell);
    return;
  }
  // ⭐ Selected-companies tab (Iteration 26)
  if (t.matches('#sc-add-btn')) {
    const urlInput = document.getElementById('sc-url-input');
    const nameInput = document.getElementById('sc-name-input');
    const url = urlInput ? urlInput.value.trim() : '';
    const name = nameInput ? nameInput.value.trim() : '';
    addSelectedCompany(url, name);
    return;
  }
  if (t.matches('.sc-scan-btn')) {
    scanSelectedCompany(t.dataset.slug, t);
    return;
  }
  if (t.matches('.sc-remove-btn')) {
    removeSelectedCompany(t.dataset.slug);
    return;
  }
  if (t.matches('.sc-expand-btn')) {
    toggleSelectedCompanyExpand(t.dataset.slug);
    return;
  }
});

// Enter key in the sc-url-input adds the company.
tbody.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  if (e.target && (e.target.id === 'sc-url-input' || e.target.id === 'sc-name-input')) {
    e.preventDefault();
    const urlInput = document.getElementById('sc-url-input');
    const nameInput = document.getElementById('sc-name-input');
    const url = urlInput ? urlInput.value.trim() : '';
    const name = nameInput ? nameInput.value.trim() : '';
    addSelectedCompany(url, name);
  }
});

// Persist the auto-connect count selection in memory so it survives the
// re-renders triggered by chrome.storage.onChanged.
tbody.addEventListener('change', (e) => {
  if (e.target.matches('.row-autoconnect-count')) {
    const jobId = e.target.dataset.jobId;
    const n = parseInt(e.target.value, 10) || 1;
    if (jobId) autoConnectCounts.set(jobId, Math.max(1, Math.min(10, n)));
  }
});

// CV upload — file picker change event (bubbles, so we capture at tbody).
tbody.addEventListener('change', (e) => {
  const t = e.target;
  if (t.matches('.job-cv-input')) {
    const jobId = t.dataset.jobId;
    const file = t.files && t.files[0];
    if (!jobId || !file) return;
    if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
      alert('יש להעלות קובץ PDF בלבד.');
      t.value = '';
      return;
    }
    if (file.size > 4.5 * 1024 * 1024) {
      // chrome.storage.local has a 5MB-per-item soft limit; leave headroom.
      alert('הקובץ גדול מדי. גודל מקסימלי: 4.5MB.');
      t.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result; // "data:application/pdf;base64,..."
      chrome.storage.local.get({ jobCvs: {} }, ({ jobCvs }) => {
        jobCvs[jobId] = {
          fileName: file.name,
          size: file.size,
          mime: 'application/pdf',
          data: dataUrl,
          uploadedAt: new Date().toISOString()
        };
        chrome.storage.local.set({ jobCvs }, () => {
          console.log('[LJM popup] CV stored for job', jobId, '·', file.name, file.size, 'bytes');
          // loadAll will fire from onChanged and re-render the row.
        });
      });
    };
    reader.onerror = () => alert('שגיאה בקריאת הקובץ.');
    reader.readAsDataURL(file);
    return;
  }
});

tbody.addEventListener('submit', (e) => {
  if (e.target.matches('.add-contact-form')) {
    e.preventDefault();
    const company = e.target.dataset.company;
    const jobId = e.target.dataset.jobId;
    const input = e.target.querySelector('input');
    const submitBtn = e.target.querySelector('button[type="submit"]');
    const value = input.value.trim();
    if (!value) return;
    // expandedCompanies stores jobIds (per-job expansion). Keep THIS job
    // open after the add-contact form re-renders.
    if (jobId) expandedCompanies.add(jobId);
    // Detect a LinkedIn profile URL — paste a /in/<slug> link to auto-import
    // name, photo, and headline from the profile page. Otherwise treat the
    // input as a plain new-contact name.
    const urlMatch = value.match(/https?:\/\/(?:[a-z]{2,4}\.)?linkedin\.com\/in\/[^\s?#]+/i);
    if (urlMatch) {
      importContactFromProfileUrl(company, urlMatch[0], submitBtn, input);
    } else {
      addContact(company, value);
      input.value = '';
    }
  }
});

// Open the LinkedIn profile in a background tab, let content.js extract
// name/photo/headline, then add the resulting contact to companyContacts.
// While the round-trip is in flight, lock the form and flash status text.
async function importContactFromProfileUrl(company, profileUrl, submitBtn, input) {
  const origSubmitText = submitBtn ? submitBtn.textContent : '';
  if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = '⏳ מייבא...'; }
  if (input) input.disabled = true;
  const reset = (msg) => {
    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = msg || origSubmitText; }
    if (input) input.disabled = false;
    if (msg && submitBtn) setTimeout(() => { submitBtn.textContent = origSubmitText; }, 2500);
  };
  try {
    const result = await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(
        { type: 'IMPORT_CONTACT_FROM_PROFILE', company, profileUrl },
        (resp) => {
          if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
          else resolve(resp);
        });
    });
    if (!result || !result.ok) {
      console.warn('[LJM popup] profile-import failed:', result && result.error);
      reset('✗ שגיאה');
      alert('יבוא נכשל: ' + ((result && result.error) || 'unknown'));
      return;
    }
    // Got the data — append a new contact with all extracted fields.
    chrome.storage.local.get({ companyContacts: {} }, ({ companyContacts }) => {
      if (!companyContacts[company]) companyContacts[company] = [];
      const exists = companyContacts[company].some(c => {
        const sa = (c.profileUrl || '').match(/\/in\/([^/?#]+)/i);
        const sb = (result.profileUrl || '').match(/\/in\/([^/?#]+)/i);
        if (sa && sb && sa[1].toLowerCase() === sb[1].toLowerCase()) return true;
        return c.name && result.name && c.name.toLowerCase().trim() === result.name.toLowerCase().trim();
      });
      if (exists) {
        reset('· כבר קיים');
        if (input) input.value = '';
        return;
      }
      const now = new Date().toISOString();
      companyContacts[company].push({
        name: result.name || '(ללא שם)',
        addedAt: now,
        profileUrl: result.profileUrl || profileUrl,
        headline: result.headline || '',
        photoUrl: result.photoUrl || '',
        status: { connectSent: true, connectAccepted: false, messageSent: false, messageReplied: false, cvSubmitted: false },
        statusDates: { connectSent: now, connectAccepted: null, messageSent: null, messageReplied: null, cvSubmitted: null }
      });
      chrome.storage.local.set({ companyContacts }, () => {
        reset('✓ נוסף');
        if (input) input.value = '';
      });
    });
  } catch (e) {
    console.error('[LJM popup] importContactFromProfileUrl threw:', e);
    reset('✗ שגיאה');
    alert('יבוא נכשל: ' + e.message);
  }
}

exportBtn.addEventListener('click', exportCSV);
clearBtn.addEventListener('click', clearAll);
clearBlocksBtn.addEventListener('click', clearBlocks);

// Quick refresh — silently scan /connections page + push notifications for
// new acceptances + mark them in the table. Doesn't trigger Telegram bubbles.
// Use this when you just want to "check what's new" without proposing anyone.
const refreshNotifBtn = document.getElementById('refresh-notifications-btn');
if (refreshNotifBtn) refreshNotifBtn.addEventListener('click', async () => {
  refreshNotifBtn.disabled = true;
  const original = refreshNotifBtn.textContent;
  refreshNotifBtn.textContent = '⏳ סורק…';
  // Feedback via the button text, NOT alert() — alert() is unreliable in
  // Chrome popups (often suppressed or invisible). Button label flashes
  // the result for a few seconds, then resets.
  const flashAndReset = (label, ms = 2500) => {
    refreshNotifBtn.textContent = label;
    setTimeout(() => {
      refreshNotifBtn.textContent = original;
      refreshNotifBtn.disabled = false;
    }, ms);
  };
  try {
    const result = await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: 'REFRESH_NOTIFICATIONS' }, resp => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve(resp);
      });
    });
    if (!result || !result.ok) {
      console.warn('[LJM popup] refresh notifications failed:', result && result.error);
      flashAndReset('✗ שגיאה', 3000);
      return;
    }
    if (!result.added || result.added === 0) {
      flashAndReset('✓ אין חדש');
    } else {
      // Breakdown if available: separate connections vs messages count.
      const conns = result.addedConnections || 0;
      const msgs = result.addedMessages || 0;
      const label = (conns && msgs)
        ? `✓ ${conns}🤝 ${msgs}💬`
        : (msgs ? `✓ ${msgs} הודעות` : `✓ ${conns || result.added} חיבורים`);
      flashAndReset(label, 3000);
      // Switch to notifications tab + the sub-tab with the most new items.
      if (currentTab !== 'notifications') {
        currentTab = 'notifications';
        document.querySelectorAll('#tabs .tab-btn').forEach(b =>
          b.classList.toggle('active', b.dataset.tab === currentTab));
      }
      // If messages dominate, auto-open that sub-tab. Otherwise stay on
      // connections (the default + the more common case).
      if (msgs > conns) notificationsSubTab = 'messages';
      else if (conns > 0) notificationsSubTab = 'connections';
      savePopupUiState();
      loadAll();
    }
  } catch (e) {
    console.error('[LJM popup] refresh notifications threw:', e);
    flashAndReset('✗ ' + (e.message || 'שגיאה').slice(0, 30), 3000);
  }
});

chrome.storage.onChanged.addListener(changes => {
  if (changes.savedJobs || changes.companyContacts || changes.blockedJobIds ||
      changes.rejectedJobsCache || changes.notifications ||
      changes.selectedCompanies) loadAll();
  // CV uploads/deletes are scoped to the per-job row; no need to rebuild the
  // whole table — just refresh the CV cells in place.
  if (changes.jobCvs) _renderJobCvRows();
  if (changes.mutualConnsResult) {
    const r = changes.mutualConnsResult.newValue;
    if (r) autoAddMutualConns(r);
  }
});

// Auto-add all 1st-degree connections found at a company. Triggered when
// `mutualConnsResult` lands in storage (set by the content script's mutual-
// connections scan). No modal — the user already opted in by clicking the
// "find mutual connections" button, so we just save everyone and show a
// short alert summarizing what landed.
function autoAddMutualConns(result) {
  if (!result) return;
  console.log('[LJM popup] autoAddMutualConns called with', result);
  const candidates = Array.isArray(result.candidates) ? result.candidates : [];
  const company = (result.companyName || '').trim() || '(unknown)';

  if (result.error) {
    alert(`⚠ ${result.error}`);
    chrome.storage.local.set({ mutualConnsResult: null });
    return;
  }
  if (candidates.length === 0) {
    alert(`אין לך חיבורים קיימים ב-${company}.\n\nאם זה לא נכון — ודא שאתה מחובר ל-LinkedIn ושיש לך 1st-degree connections שעובדים שם.`);
    chrome.storage.local.set({ mutualConnsResult: null });
    return;
  }

  chrome.storage.local.get({
    companyContacts: {}, blockedContactsByCompany: {}
  }, ({ companyContacts, blockedContactsByCompany }) => {
    if (!companyContacts[company]) companyContacts[company] = [];
    const blockedSet = new Set(blockedContactsByCompany[company] || []);
    let added = 0, skipped = 0, blocked = 0;
    const now = new Date().toISOString();
    for (const c of candidates) {
      if (!c || !c.name) continue;
      const targetName = (c.name || '').toLowerCase().trim();
      const exists = companyContacts[company].some(x =>
        (x.name || '').toLowerCase().trim() === targetName);
      if (exists) { skipped++; continue; }
      // Per-company block list — user previously said this person no longer
      // works here. Don't re-add automatically.
      if (blockedSet.has(_contactBlockKey(c))) { blocked++; continue; }
      companyContacts[company].push({
        name: c.name,
        addedAt: now,
        profileUrl: c.profileUrl || '',
        headline: c.headline || '',
        photoUrl: c.photoUrl || '',
        status: { connectSent: true, connectAccepted: true, messageSent: false, messageReplied: false, cvSubmitted: false },
        statusDates: { connectSent: now, connectAccepted: now, messageSent: null, messageReplied: null, cvSubmitted: null }
      });
      added++;
    }
    chrome.storage.local.set({
      companyContacts,
      mutualConnsResult: null // clear so popup re-opens don't re-process
    });
    console.log('[LJM popup] auto-added', added, 'skipped', skipped, 'blocked', blocked, 'to', company);
    const lines = [`✓ ${added} חיבורים חדשים נוספו ל-${company}.`];
    if (skipped > 0) lines.push(`(${skipped} כבר היו רשומים — דולגתי עליהם.)`);
    if (blocked > 0) lines.push(`(${blocked} מסומנים כלא ב-${company} — דולגתי עליהם.)`);
    alert(lines.join('\n'));
  });
}

// Popup re-open recovery: Chrome popups close when they lose focus, so if the
// user clicks the mutual-conns button + the scan finishes WHILE the popup is
// closed, our `storage.onChanged` listener never fires (it only listens while
// the popup is alive). On every popup-open, check storage for a fresh result
// and process it here.
(function processStoredMutualConnsOnPopupOpen() {
  chrome.storage.local.get({ mutualConnsResult: null }, ({ mutualConnsResult }) => {
    if (!mutualConnsResult) return;
    // Treat anything < 5 minutes old as "fresh, process". Older = stale, drop.
    if (mutualConnsResult.ts && Date.now() - mutualConnsResult.ts > 5 * 60 * 1000) {
      chrome.storage.local.set({ mutualConnsResult: null });
      return;
    }
    console.log('[LJM popup] found stored mutualConnsResult on open, processing');
    autoAddMutualConns(mutualConnsResult);
  });
})();

async function initChatUI() {
  const historyEl = document.getElementById('ai-chat-history');
  const input = document.getElementById('ai-chat-input');
  const sendBtn = document.getElementById('ai-chat-send');
  const clearBtn = document.getElementById('ai-chat-clear');
  const rulesCountEl = document.getElementById('ai-chat-rules-count');
  if (!historyEl || !sendBtn || !input) return;

  const renderChat = (memory) => {
    if (!memory.chatHistory.length) {
      historyEl.innerHTML = '<div class="ai-chat-empty">אין עדיין שיחות. כתוב פידבק כדי שהסוכן ילמד.</div>';
    } else {
      historyEl.innerHTML = memory.chatHistory.map((m, i) => `
        <div class="ai-chat-msg ai-chat-${m.role === 'user' ? 'user' : 'assistant'}">
          <button class="ai-chat-delete" data-index="${i}" title="מחק פידבק זה (כולל תגובת הסוכן)">×</button>
          <div class="ai-chat-role">${m.role === 'user' ? 'אתה' : 'סוכן'}</div>
          <div class="ai-chat-text">${escapeHtml(m.content)}</div>
        </div>
      `).join('');
      historyEl.scrollTop = historyEl.scrollHeight;
    }
    const userMsgCount = memory.chatHistory.filter(m => m.role === 'user').length;
    rulesCountEl.textContent = `${userMsgCount} פידבקים שמורים (יוזרקו לכל הערכה עתידית)`;
  };

  // Delete a single message + its paired response (user↔assistant).
  historyEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('.ai-chat-delete');
    if (!btn) return;
    const idx = parseInt(btn.dataset.index, 10);
    if (isNaN(idx) || !memory.chatHistory[idx]) return;
    const msg = memory.chatHistory[idx];
    // Determine the indices of the pair to remove.
    let removeIndices;
    if (msg.role === 'user' && memory.chatHistory[idx + 1] && memory.chatHistory[idx + 1].role === 'assistant') {
      removeIndices = [idx, idx + 1];
    } else if (msg.role === 'assistant' && memory.chatHistory[idx - 1] && memory.chatHistory[idx - 1].role === 'user') {
      removeIndices = [idx - 1, idx];
    } else {
      removeIndices = [idx];
    }
    if (!confirm('למחוק פידבק זה (יחד עם תגובת הסוכן הצמודה)?')) return;
    memory.chatHistory = memory.chatHistory.filter((_, i) => !removeIndices.includes(i));
    await saveAgentMemory(memory);
    // Note: deliberately do NOT clear rejectedJobsCache. The per-row 🤖🔄 button
    // lets the user re-evaluate individual rejected jobs against the updated rules.
    renderChat(memory);
  });

  let memory = await loadAgentMemory();
  renderChat(memory);

  const send = async () => {
    const text = (input.value || '').trim();
    if (!text) return;
    const settings = await loadAiSettings();
    if (!settings.apiKey) {
      const d = document.getElementById('ai-settings');
      if (d) d.open = true;
      const s = document.getElementById('ai-settings-status');
      if (s) s.textContent = 'הזן API key תחילה';
      return;
    }
    input.value = '';
    memory.chatHistory.push({ role: 'user', content: text });
    renderChat(memory);
    sendBtn.disabled = true;
    sendBtn.textContent = '⏳';
    try {
      const reply = await window.LJM_agent.chatWithAgent({
        history: memory.chatHistory,
        userProfile: settings.userProfile,
        apiKey: settings.apiKey,
        model: settings.model
      });
      memory.chatHistory.push({ role: 'assistant', content: reply });
      await saveAgentMemory(memory);
      // Note: deliberately do NOT clear rejectedJobsCache. The per-row 🤖🔄 button
      // lets the user re-evaluate individual rejected jobs against the new feedback.
      renderChat(memory);
    } catch (e) {
      // Roll back the user message so the user can retry
      memory.chatHistory.pop();
      alert('שגיאת AI: ' + e.message);
      renderChat(memory);
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = 'שלח';
    }
  };

  sendBtn.addEventListener('click', send);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  });

  clearBtn.addEventListener('click', async () => {
    if (!confirm('למחוק את כל היסטוריית הצ\'אט והפידבק? הסוכן יחזור להתנהג רק לפי הפרופיל.')) return;
    memory = { chatHistory: [] };
    await saveAgentMemory(memory);
    renderChat(memory);
  });
}

// Dedicated chat for refining the OUTREACH MESSAGE style — separate memory from
// the job-filter chat so each agent role only sees its own rules.
async function initMessageChatUI() {
  const historyEl = document.getElementById('msg-chat-history');
  const input = document.getElementById('msg-chat-input');
  const sendBtn = document.getElementById('msg-chat-send');
  const clearBtn = document.getElementById('msg-chat-clear');
  const rulesCountEl = document.getElementById('msg-chat-rules-count');
  if (!historyEl || !sendBtn || !input) return;

  const renderChat = (memory) => {
    if (!memory.chatHistory.length) {
      historyEl.innerHTML = '<div class="ai-chat-empty">אין עדיין שיחות. כתוב פידבק על סגנון ההודעות כדי שהסוכן ילמד.</div>';
    } else {
      historyEl.innerHTML = memory.chatHistory.map((m, i) => `
        <div class="ai-chat-msg ai-chat-${m.role === 'user' ? 'user' : 'assistant'}">
          <button class="msg-chat-delete" data-index="${i}" title="מחק פידבק זה (כולל תגובת הסוכן)">×</button>
          <div class="ai-chat-role">${m.role === 'user' ? 'אתה' : 'סוכן'}</div>
          <div class="ai-chat-text">${escapeHtml(m.content)}</div>
        </div>
      `).join('');
      historyEl.scrollTop = historyEl.scrollHeight;
    }
    const userMsgCount = memory.chatHistory.filter(m => m.role === 'user').length;
    rulesCountEl.textContent = `${userMsgCount} פידבקים שמורים (יוזרקו לכל הודעה עתידית)`;
  };

  historyEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('.msg-chat-delete');
    if (!btn) return;
    const idx = parseInt(btn.dataset.index, 10);
    if (isNaN(idx) || !memory.chatHistory[idx]) return;
    const msg = memory.chatHistory[idx];
    let removeIndices;
    if (msg.role === 'user' && memory.chatHistory[idx + 1] && memory.chatHistory[idx + 1].role === 'assistant') {
      removeIndices = [idx, idx + 1];
    } else if (msg.role === 'assistant' && memory.chatHistory[idx - 1] && memory.chatHistory[idx - 1].role === 'user') {
      removeIndices = [idx - 1, idx];
    } else {
      removeIndices = [idx];
    }
    if (!confirm('למחוק פידבק זה (יחד עם תגובת הסוכן הצמודה)?')) return;
    memory.chatHistory = memory.chatHistory.filter((_, i) => !removeIndices.includes(i));
    await saveMessageAgentMemory(memory);
    renderChat(memory);
  });

  let memory = await loadMessageAgentMemory();
  renderChat(memory);

  const send = async () => {
    const text = (input.value || '').trim();
    if (!text) return;
    const settings = await loadAiSettings();
    if (!settings.apiKey) {
      const d = document.getElementById('ai-settings');
      if (d) d.open = true;
      const s = document.getElementById('ai-settings-status');
      if (s) s.textContent = 'הזן API key תחילה';
      return;
    }
    input.value = '';
    memory.chatHistory.push({ role: 'user', content: text });
    renderChat(memory);
    sendBtn.disabled = true;
    sendBtn.textContent = '⏳';
    try {
      const reply = await window.LJM_agent.chatWithMessageAgent({
        history: memory.chatHistory,
        userProfile: settings.userProfile,
        apiKey: settings.apiKey,
        model: settings.model
      });
      memory.chatHistory.push({ role: 'assistant', content: reply });
      await saveMessageAgentMemory(memory);
      renderChat(memory);
    } catch (e) {
      memory.chatHistory.pop();
      alert('שגיאת AI: ' + e.message);
      renderChat(memory);
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = 'שלח';
    }
  };

  sendBtn.addEventListener('click', send);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  });

  clearBtn.addEventListener('click', async () => {
    if (!confirm('למחוק את כל היסטוריית הצ\'אט של ההודעות? הסוכן יחזור לסגנון בסיסי.')) return;
    memory = { chatHistory: [] };
    await saveMessageAgentMemory(memory);
    renderChat(memory);
  });
}

// ============================================================
// Questionnaire UI — builds structured Hebrew profile from 16 questions
// and injects it into aiSettings.userProfile so every AI eval respects it.
// ============================================================
const QUESTIONNAIRE_MARKER = 'פרופיל המשתמש (נוצר משאלון):';

async function initQuestionnaireUI() {
  const Q = window.LJM_questionnaire;
  if (!Q) return;
  const form = document.getElementById('questionnaire-form');
  const saveBtn = document.getElementById('q-save-btn');
  const resetBtn = document.getElementById('q-reset-btn');
  const statusEl = document.getElementById('q-save-status');
  const statusPill = document.getElementById('q-status-pill');
  const previewEl = document.getElementById('q-preview');
  if (!form || !saveBtn) return;

  const stored = await Q.load();
  let answers = { ...stored.answers };

  const renderForm = () => {
    form.innerHTML = Q.SECTIONS.map(sec => Q.renderSectionHTML(sec, answers)).join('');
  };

  const updatePreview = () => {
    if (previewEl) previewEl.textContent = Q.buildProfile(answers) || '(טרם נענו שאלות)';
  };

  const updateStatusPill = () => {
    const hasAnswers = Object.keys(answers).some(k => {
      const v = answers[k];
      return Array.isArray(v) ? v.length > 0 : !!v;
    });
    if (statusPill) statusPill.hidden = !hasAnswers;
  };

  renderForm();
  updatePreview();
  updateStatusPill();

  form.addEventListener('change', (e) => {
    const input = e.target;
    if (!input.matches('input[data-qid]')) return;
    const qid = input.dataset.qid;
    const qtype = input.dataset.qtype;
    const value = input.value;
    if (qtype === 'radio') {
      answers[qid] = value;
    } else {
      const list = Array.isArray(answers[qid]) ? answers[qid].slice() : [];
      if (input.checked) {
        if (!list.includes(value)) list.push(value);
      } else {
        const idx = list.indexOf(value);
        if (idx !== -1) list.splice(idx, 1);
      }
      answers[qid] = list;
    }
    updatePreview();
    updateStatusPill();
  });

  saveBtn.addEventListener('click', async () => {
    const profileText = Q.buildProfile(answers);
    const generatedAt = new Date().toISOString();
    await Q.save({ answers, generatedAt });

    // Merge generated profile into aiSettings.userProfile, preserving any
    // manual notes the user added that aren't part of the questionnaire block.
    const current = await loadAiSettings();
    const existing = current.userProfile || '';
    const markerIdx = existing.indexOf(QUESTIONNAIRE_MARKER);
    let extra = '';
    if (markerIdx === -1) {
      // No prior questionnaire block — keep whatever was there as manual notes below.
      extra = existing.trim();
    } else {
      // Replace the old questionnaire block; preserve anything BEFORE it as manual notes.
      extra = existing.slice(0, markerIdx).trim();
    }
    const merged = extra
      ? `${extra}\n\n${profileText}`
      : profileText;
    await saveAiSettings({
      apiKey: current.apiKey,
      model: current.model,
      userProfile: merged
    });

    // Reflect the new profile in the AI Settings textarea if it's open / loaded.
    const profileInput = document.getElementById('ai-user-profile');
    if (profileInput) profileInput.value = merged;

    // Note: deliberately do NOT clear rejectedJobsCache. The per-row 🤖🔄 button
    // lets the user re-evaluate individual rejected jobs against the updated profile.

    if (statusEl) {
      statusEl.textContent = '✓ נשמר והוזרק לפרופיל ה-AI';
      setTimeout(() => { statusEl.textContent = ''; }, 3000);
    }
    updateStatusPill();
  });

  resetBtn.addEventListener('click', async () => {
    if (!confirm('לאפס את כל התשובות בשאלון?\n(הפרופיל הקיים בהגדרות AI לא יושפע עד שתלחץ "שמור".)')) return;
    answers = {};
    renderForm();
    updatePreview();
    updateStatusPill();
  });
}

// One-time cleanup of stale headlines that were captured as degree badges
// ("1st", "1st •", "3rd+", etc.) from the old mutual-conns extractor. New
// captures use a smarter extractor that filters these out; we just clear
// any existing bad headlines so the UI no longer shows them.
(function cleanupDegreeHeadlinesOnce() {
  chrome.storage.local.get({
    headlinesCleanedV2: false, companyContacts: {}
  }, ({ headlinesCleanedV2, companyContacts }) => {
    if (headlinesCleanedV2) return;
    const badPattern = /^\s*\d+(st|nd|rd|th)\+?(\s*[·•·\-—]+\s*)?$/i;
    let touched = false;
    for (const list of Object.values(companyContacts)) {
      for (const c of (list || [])) {
        if (c && c.headline && badPattern.test(c.headline.trim())) {
          c.headline = '';
          touched = true;
        }
      }
    }
    const updates = { headlinesCleanedV2: true };
    if (touched) updates.companyContacts = companyContacts;
    chrome.storage.local.set(updates);
  });
})();

// Helper — re-render interview-question panels from cache for every job
// the user had open before closing the popup. Idempotent: skips jobs whose
// cached questions are gone (e.g. after a 🗑️ reset) and removes them from
// the open-set.
// Re-inject draft-message panels for any contact whose key is in
// `expandedDraftPanels`. Called after every loadAll() so a storage-driven
// re-render (e.g. AI persists the draft → companyContacts changes → loadAll
// re-creates contact rows from scratch) doesn't visually drop the panel.
// Uses the FAST PATH of onDraftMessageClick — if the contact has a stored
// `draftMessage`, the panel renders from storage without a new AI call.
function _restoreOpenDraftPanels() {
  if (!expandedDraftPanels.size) return;
  chrome.storage.local.get({ companyContacts: {} }, ({ companyContacts }) => {
    for (const key of [...expandedDraftPanels]) {
      const idx = key.indexOf('::');
      if (idx < 0) { expandedDraftPanels.delete(key); continue; }
      const company = key.slice(0, idx);
      const contactIndex = parseInt(key.slice(idx + 2), 10);
      if (!company || !(contactIndex >= 0)) {
        expandedDraftPanels.delete(key);
        continue;
      }
      const contact = (companyContacts[company] || [])[contactIndex];
      // Only restore from storage when a draft is already saved.
      // If we restore while the original AI call is still running, we'd
      // double-fire the AI request from the re-trigger and the user would
      // get charged twice. The loading state is visually lost mid-flow in
      // that edge case; the panel will re-appear (with content) the
      // moment the in-flight AI call persists its result.
      if (!contact || !contact.draftMessage) continue;
      const item = tbody.querySelector(
        `.contact-item[data-company="${CSS.escape(company)}"][data-contact-index="${contactIndex}"]`
      );
      if (!item) continue; // the row hasn't been rendered yet — next call will catch it
      if (item.querySelector('.draft-message-panel')) continue; // already there
      // Fire-and-forget — onDraftMessageClick is async but the fast path
      // (stored draft) renders synchronously after the storage read.
      onDraftMessageClick(company, contactIndex);
    }
  });
}

async function _restoreOpenInterviewPanels() {
  if (!expandedInterviewPanels.size) return;
  const { savedJobs = [] } = await new Promise(r =>
    chrome.storage.local.get({ savedJobs: [] }, r));
  // The interview-Q panel now lives inside the AI summary row. Make sure the
  // summary is expanded for every job whose panel we're restoring — otherwise
  // the row is display:none and the user can't see the questions.
  let anyAddedToSummary = false;
  for (const jobId of expandedInterviewPanels) {
    if (!expandedSummaries.has(jobId)) {
      expandedSummaries.add(jobId);
      anyAddedToSummary = true;
    }
  }
  if (anyAddedToSummary) applyExpanded();
  for (const jobId of [...expandedInterviewPanels]) {
    const job = savedJobs.find(j => j.id === jobId);
    if (!job || !job.interviewQuestions) {
      expandedInterviewPanels.delete(jobId);
      continue;
    }
    const panel = document.querySelector(
      `.interview-questions-panel[data-job-id="${CSS.escape(jobId)}"]`
    );
    if (panel) {
      try { renderInterviewQuestionsPanel(panel, job.interviewQuestions, job); }
      catch (e) { console.warn('restoreOpenInterviewPanels failed for', jobId, e); }
    }
  }
}

// Restore the saved popup UI state (tab + expanded rows) BEFORE loadAll so
// that the first render uses the persisted state. Then scroll restoration:
// loadAll is callback-based (storage round-trip + DOM render), so we can't
// await it. Instead, set the scroll at multiple delays, and also via
// MutationObserver on the tbody — every time the table re-renders we re-
// apply the saved scroll. Stop if the user scrolls manually.
(async () => {
  const savedScrollY = await restorePopupUiState();
  loadAll();

  // Re-open interview-question panels at multiple delays — first attempt
  // catches the initial render, later ones catch any re-renders. Also
  // re-run via MutationObserver in case the row is rendered late.
  for (const delay of [100, 300, 600, 1200]) {
    setTimeout(_restoreOpenInterviewPanels, delay);
  }
  const tbodyForPanels = document.getElementById('jobs-tbody');
  if (tbodyForPanels) {
    const panelObs = new MutationObserver(() => { _restoreOpenInterviewPanels(); });
    panelObs.observe(tbodyForPanels, { childList: true, subtree: true });
    setTimeout(() => panelObs.disconnect(), 3000);
  }
  if (!savedScrollY || savedScrollY <= 0) return;

  let userTookOver = false;
  let lastSetY = -1;
  const userScrollGuard = () => {
    const cur = _getScrollY();
    // If the current scroll is within a few px of what we just set, it's our
    // own programmatic call — ignore. Otherwise the user scrolled.
    if (Math.abs(cur - lastSetY) < 5) return;
    userTookOver = true;
    console.log('[LJM popup-ui] user took over — stopping auto-restore');
  };
  window.addEventListener('scroll', userScrollGuard, { passive: true });
  document.addEventListener('scroll', userScrollGuard, { passive: true, capture: true });

  const tryScroll = () => {
    if (userTookOver) return false;
    _setScrollY(savedScrollY);
    lastSetY = _getScrollY();
    const reached = lastSetY >= savedScrollY - 5;
    console.log('[LJM popup-ui] tryScroll · saved=' + savedScrollY +
      ' · actual=' + lastSetY + ' · reached=' + reached);
    return reached;
  };

  // Initial burst of attempts at varied delays (covers async loadAll, AI
  // chip render, MutationObserver kick-in).
  for (const delay of [0, 30, 80, 150, 300, 500, 800, 1200, 1800]) {
    setTimeout(tryScroll, delay);
  }

  // Watch the tbody — every time it changes (new rows rendered), re-apply
  // the saved scroll. Stop after 3s OR when the user takes over.
  const tbody = document.getElementById('jobs-tbody');
  if (tbody) {
    const observer = new MutationObserver(() => { tryScroll(); });
    observer.observe(tbody, { childList: true, subtree: true });
    setTimeout(() => observer.disconnect(), 3000);
  }
  // Clean up listeners after the restore window closes.
  setTimeout(() => {
    window.removeEventListener('scroll', userScrollGuard);
    document.removeEventListener('scroll', userScrollGuard, true);
  }, 3000);
})();
initAiSettingsUI();
initTelegramSettingsUI();
initChatUI();
initMessageChatUI();
initQuestionnaireUI();

// While the popup is open, poll Telegram every 10s so a phone-tap is picked up
// fast even before any LinkedIn tab's 30s tick fires. Approvals get dispatched
// to a LinkedIn tab via chrome.tabs.sendMessage (the actual messaging widget
// lives there — popup has no DOM access to LinkedIn). The popup updates the
// Telegram bubble status (sending → sent / failed) once the tab reports back.
async function popupPollTelegramApprovals() {
  if (!window.LJM_agent || !window.LJM_agent.telegramGetUpdates) return;
  let settings;
  try { settings = await loadTelegramSettings(); } catch (_) { return; }
  if (!settings.enabled || !settings.botToken || !settings.chatId) return;
  const { lastTelegramUpdateId = 0 } = await new Promise(r =>
    chrome.storage.local.get({ lastTelegramUpdateId: 0 }, r));
  let updates;
  try {
    updates = await window.LJM_agent.telegramGetUpdates({
      botToken: settings.botToken,
      offset: lastTelegramUpdateId + 1,
      timeout: 0,
      // Same filter as content.js so Telegram doesn't silently drop messages
      // because the last allowed_updates was narrower.
      allowedUpdates: ['callback_query', 'message']
    });
  } catch (e) {
    console.warn('[LJM popup] telegram poll failed:', e.message);
    return;
  }
  if (!updates.length) return;

  // Single-poller rule: when a LinkedIn tab is open, the CONTENT-SCRIPT
  // poller is authoritative for plain text messages (/refresh, /help). We
  // skip them here AND leave them queued (don't advance offset past them)
  // so the content-script poller still picks them up. This avoids the
  // duplicate-summary bug where both pollers responded to the same /refresh.
  const linkedinTabs = await new Promise(r =>
    chrome.tabs.query({ url: ['https://*.linkedin.com/*'] }, r));
  const hasLinkedinTab = !!(linkedinTabs && linkedinTabs.length);

  let maxId = lastTelegramUpdateId;

  for (const u of updates) {
    const isMessage = u.message && typeof u.message.text === 'string';
    const isCallback = !!u.callback_query;

    if (isMessage) {
      if (hasLinkedinTab) {
        // Defer to content-script poller — DON'T process, DON'T advance offset.
        continue;
      }
      // No LinkedIn tab → popup is the only one that can act on this.
      if (typeof u.update_id === 'number' && u.update_id > maxId) maxId = u.update_id;
      try { await popupHandleTelegramMessage(u.message, settings); }
      catch (e) { console.warn('[LJM popup] handleMessage error:', e); }
    } else if (isCallback) {
      // Callbacks: forward to LinkedIn tab if available (it has DOM access
      // for the messaging widget). If not, leave queued.
      if (hasLinkedinTab) {
        if (typeof u.update_id === 'number' && u.update_id > maxId) maxId = u.update_id;
        try {
          await new Promise(r => chrome.tabs.sendMessage(
            linkedinTabs[0].id,
            { type: 'TELEGRAM_CALLBACK', callbackQuery: u.callback_query },
            { frameId: 0 },
            r
          ));
        } catch (e) {
          console.warn('[LJM popup] failed to dispatch callback to tab:', e);
        }
      }
      // else: leave queued, don't advance offset
    } else {
      // Other update types (edited_message, etc.) — just advance offset.
      if (typeof u.update_id === 'number' && u.update_id > maxId) maxId = u.update_id;
    }
  }

  await new Promise(r => chrome.storage.local.set({ lastTelegramUpdateId: maxId }, r));
}

// Keep these in sync with content.js's buildApprovalKeyboard / buildApprovalBubbleText.
// (Can't share modules between popup + content scripts, so duped.)
const POPUP_TELEGRAM_COPY_TEXT_MAX = 256;
function popupBuildApprovalKeyboard(pendingId, messageText) {
  const msg = String(messageText || '');
  let editButton;
  if (msg.length === 0) {
    editButton = { text: '✏️ ערוך', callback_data: 'ed:' + pendingId };
  } else if (msg.length <= POPUP_TELEGRAM_COPY_TEXT_MAX) {
    editButton = { text: '✏️ העתק לעריכה', copy_text: { text: msg } };
  } else {
    editButton = {
      text: '✏️ העתק לעריכה (חלקי)',
      copy_text: { text: msg.slice(0, POPUP_TELEGRAM_COPY_TEXT_MAX - 1) + '…' }
    };
  }
  return [
    [
      { text: '✓ אשר ושלח', callback_data: 'ok:' + pendingId },
      { text: '✗ דחה',       callback_data: 'no:' + pendingId }
    ],
    [
      editButton
    ]
  ];
}
function popupHtmlEscape(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
function popupBuildApprovalBubbleText(entry) {
  const jobLine = entry.jobId && entry.jobTitle
    ? `\nמשרה: ${popupHtmlEscape(entry.jobTitle)}` : '';
  const header = entry.kind === 'reply'
    ? `💬 ${popupHtmlEscape(entry.contactName)} מ-${popupHtmlEscape(entry.companyName)} הגיב/ה להודעה שלך!\nהנה תגובה מוצעת:`
    : `🤝 ${popupHtmlEscape(entry.contactName)} מ-${popupHtmlEscape(entry.companyName)} החזיר/ה לך חיבור!${jobLine}\n\nהנה הודעה מוצעת:`;
  const editHint = '💡 להעתקה מלאה: סמל ⎘ בפינת הקוד למטה. לעריכה: ענה (Reply) להודעה זאת והדבק.';
  return `${header}\n\n<pre>${popupHtmlEscape(entry.message)}</pre>\n\n${editHint}`;
}

// Plain-text Telegram command handler — mirrored from content.js so /refresh
// works even if the popup's poll picks up the update before the content
// script's 30s tick fires.
const _popupProcessedTelegramMessages = new Set();
async function popupHandleTelegramMessage(message, telegramSettings) {
  if (!message || !message.message_id) return;
  if (_popupProcessedTelegramMessages.has(message.message_id)) return;
  _popupProcessedTelegramMessages.add(message.message_id);
  // Cross-tab storage-backed dedup (same key the content script writes).
  const { processedTelegramMessageIds = {} } = await new Promise(r =>
    chrome.storage.local.get({ processedTelegramMessageIds: {} }, r));
  if (processedTelegramMessageIds[message.message_id]) {
    console.log('[LJM popup] telegram-msg: already claimed, skipping', message.message_id);
    return;
  }
  processedTelegramMessageIds[message.message_id] = Date.now();
  await new Promise(r => chrome.storage.local.set({ processedTelegramMessageIds }, r));

  const ts = telegramSettings || {};
  if (!ts.botToken || !ts.chatId) return;
  const fromChatId = message.chat && message.chat.id;
  if (fromChatId != null && String(fromChatId) !== String(ts.chatId)) return;

  const text = String(message.text || '').trim();
  const lower = text.toLowerCase();

  // Reply-to-bubble edit: if this message replies to a pending approval bubble,
  // update the entry.message field and re-render the bubble. Mirrors the
  // content.js handler so the flow works regardless of which poller wins.
  const repliedTo = message.reply_to_message && message.reply_to_message.message_id;
  if (repliedTo) {
    const { pendingTelegramApprovals = {} } = await new Promise(r =>
      chrome.storage.local.get({ pendingTelegramApprovals: {} }, r));
    const pair = Object.entries(pendingTelegramApprovals)
      .find(([, e]) => e && e.telegramMessageId === repliedTo);
    if (pair) {
      const [pendingId, entry] = pair;
      if (entry.status !== 'awaiting') {
        try {
          await window.LJM_agent.telegramSend({
            botToken: ts.botToken, chatId: ts.chatId,
            text: '⚠ ההצעה כבר טופלה — לא ניתן לערוך אותה יותר.',
            replyToMessageId: message.message_id
          });
        } catch (_) {}
        return;
      }
      if (!text) return;

      // Defuse the OLD bubble — strip buttons, mark superseded.
      try {
        await window.LJM_agent.telegramEditMessage({
          botToken: ts.botToken, chatId: ts.chatId,
          messageId: entry.telegramMessageId,
          text: `↪️ ההצעה הזאת עודכנה — ראה הצעה חדשה למטה.\n\n👤 ${entry.contactName} מ-${entry.companyName}`,
          inlineKeyboard: []
        });
      } catch (_) {}

      entry.message = text;
      entry.editedAt = Date.now();

      // Send NEW bubble with the updated text + buttons.
      let newBubble;
      try {
        newBubble = await window.LJM_agent.telegramSend({
          botToken: ts.botToken, chatId: ts.chatId,
          text: popupBuildApprovalBubbleText(entry),
          inlineKeyboard: popupBuildApprovalKeyboard(pendingId, entry.message),
          parseMode: 'HTML'
        });
      } catch (_) {}

      // Re-point the entry's telegramMessageId at the new bubble so future
      // taps + reply-edits target the right one.
      if (newBubble && newBubble.message_id) {
        entry.telegramMessageId = newBubble.message_id;
      }
      await new Promise(r => chrome.storage.local.set({ pendingTelegramApprovals }, r));
      return;
    }
  }

  const isRefresh = /^\/refresh(?:@\w+)?$/i.test(lower) ||
                    lower === 'refresh' || lower === 'רענן';
  const isHelp = lower === '/start' || lower === '/help' || lower === 'help' || lower === '?';

  if (isHelp) {
    try {
      await window.LJM_agent.telegramSend({
        botToken: ts.botToken, chatId: ts.chatId,
        text:
          '🤖 LinkedIn Junior Dev Job Matcher\n\n' +
          'פקודות זמינות:\n' +
          '/refresh — סרוק את עמוד החיבורים ועדכן אילו אנשי קשר אישרו חיבור\n' +
          '/help — תפריט זה\n\n' +
          'בכל בועת הצעה: ✓ אשר · ✗ דחה · ✏️ העתק לעריכה (ענה לבועה והדבק)'
      });
    } catch (_) {}
    return;
  }

  if (isRefresh) {
    try {
      await window.LJM_agent.telegramSend({
        botToken: ts.botToken, chatId: ts.chatId,
        text: '⏳ סורק את עמוד החיבורים שלך…'
      });
    } catch (_) {}
    let result;
    try {
      result = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ type: 'REFRESH_ALL_CONTACTS' }, resp => {
          if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
          else resolve(resp);
        });
      });
    } catch (e) {
      result = { ok: false, error: e.message };
    }
    // Skip standalone summary when a bubble was sent (see content.js for
    // matching logic — the bubble's header carries the same info inline).
    if (result && result.ok && result.picked) return;
    const replyText = formatRefreshReplyForTelegram(result);
    try {
      await window.LJM_agent.telegramSend({
        botToken: ts.botToken, chatId: ts.chatId, text: replyText
      });
    } catch (_) {}
  }
}

// Same shape as content.js's buildRefreshReplyText — keep in sync.
function formatRefreshReplyForTelegram(result) {
  if (!result || !result.ok) {
    return '⚠ הסריקה נכשלה: ' + ((result && result.error) || 'unknown');
  }
  const v = result.verifyStats;
  let verifyLine = '';
  if (v && v.checked > 0) {
    const newly = v.newlyAccepted && v.newlyAccepted.length;
    const remain = v.remainingUnconfirmed || 0;
    verifyLine = `🔍 בדקתי ${v.checked} פרופילים`;
    if (newly > 0) verifyLine += ` · ${newly} אישרו חיבור חדש`;
    if (remain > 0) verifyLine += `\n(נותרו ${remain} פרופילים לבדיקה — שלח /refresh שוב)`;
    verifyLine += '\n\n';
  }
  if (!result.picked) {
    return verifyLine + '✓ אין החזרות חדשות ואין חיבורים בלי הודעה.';
  }
  const remainText = result.remainingCount > 0
    ? `\n\n⏭ נותרו ${result.remainingCount} מועמדים נוספים שלא טופלו. שלח /refresh אחרי שתחליט על ההצעה למעלה.`
    : '';
  if (result.pickType === 'followup') {
    const dateLine = result.picked.acceptedAt
      ? ` (אישר/ה ב-${formatHebDateStr(result.picked.acceptedAt)})`
      : '';
    return verifyLine + (
      `📨 תזכורת: ${result.picked.name} מ-${result.picked.company} כבר אישר/ה את החיבור${dateLine} ` +
      `אבל עדיין לא נשלחה לו/ה הודעה.\nהצעה למעלה — אשר/ה או דחה.` + remainText
    );
  }
  return verifyLine + (
    `✓ ${result.picked.name} מ-${result.picked.company} אישר/ה את החיבור!\n` +
    `הצעת הודעה נשלחה למעלה — אשר/ה או דחה.` + remainText
  );
}
function formatHebDateStr(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return `${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}`;
}
setInterval(popupPollTelegramApprovals, 10_000);
// Also run once shortly after open so the user doesn't wait 10s on first tick.
setTimeout(popupPollTelegramApprovals, 1500);
