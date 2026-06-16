// MV3 service worker. Owns long-running coordination work that can't live
// reliably in the popup (closes when blurred) or content scripts (can't open
// tabs). Currently handles only one job: "refresh all contacts" — opens the
// LinkedIn connections page in a background tab, lets content.js's existing
// analyzeConnections() do the marking, closes the tab, returns the diff.
//
// Triggers:
//   - Popup's "🔄 רענן כל אנשי הקשר" button
//   - Telegram /refresh command (content.js's pollTelegramApprovals routes here)

const CONNECTIONS_URL = 'https://www.linkedin.com/mynetwork/invite-connect/connections/';
const MESSAGES_URL = 'https://www.linkedin.com/messaging/';
// Max time we keep the connections background tab open (single-shot scan).
const REFRESH_MAX_WAIT_MS = 25_000;
const REFRESH_POLL_INTERVAL_MS = 500;
// Per-profile verification (phase 1) — how long to wait for each profile to
// report back its degree, and how many to check per /refresh (limits the
// total /refresh time when the user has many unconfirmed contacts).
const VERIFY_PROFILE_TIMEOUT_MS = 12_000;
const VERIFY_MAX_PROFILES_PER_REFRESH = 10;

// Single-flight guard so two near-simultaneous refresh triggers (popup + Telegram)
// don't spawn two tabs. Subsequent callers piggyback on the in-flight promise.
let _refreshInFlight = null;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === 'REFRESH_ALL_CONTACTS') {
    refreshAllContacts()
      .then(result => sendResponse(result))
      .catch(err => {
        console.warn('[LJM bg] refresh failed:', err);
        sendResponse({ ok: false, error: String(err && err.message || err) });
      });
    return true; // async response
  }

  if (msg.type === 'REFRESH_NOTIFICATIONS') {
    refreshNotifications()
      .then(result => sendResponse(result))
      .catch(err => {
        console.warn('[LJM bg] notifications refresh failed:', err);
        sendResponse({ ok: false, error: String(err && err.message || err) });
      });
    return true;
  }

  if (msg.type === 'SCRAPE_INTERVIEW_QUESTIONS') {
    scrapeInterviewQuestions(msg)
      .then(result => sendResponse(result))
      .catch(err => {
        console.warn('[LJM bg] interview-questions scrape failed:', err);
        sendResponse({ ok: false, error: String(err && err.message || err) });
      });
    return true;
  }

  if (msg.type === 'SCAN_SELECTED_COMPANY') {
    scanSelectedCompany(msg.slug)
      .then(result => sendResponse(result))
      .catch(err => {
        console.warn('[LJM bg] company-jobs scrape failed:', err);
        sendResponse({ ok: false, error: String(err && err.message || err) });
      });
    return true;
  }

  if (msg.type === 'IMPORT_CONTACT_FROM_PROFILE') {
    importContactFromProfileUrl(msg.company, msg.profileUrl)
      .then(result => sendResponse(result))
      .catch(err => {
        console.warn('[LJM bg] profile import failed:', err);
        sendResponse({ ok: false, error: String(err && err.message || err) });
      });
    return true;
  }

  return false;
});

// Open the requested LinkedIn profile in a hidden background tab, ask
// content.js (via `pendingProfileImport` storage intent) to extract name +
// photo + headline, then return the result. Tab is closed at the end.
let _profileImportInFlight = null;
async function importContactFromProfileUrl(company, profileUrl) {
  if (_profileImportInFlight) {
    console.log('[LJM bg] profile-import already in flight — piggybacking');
    return _profileImportInFlight;
  }
  _profileImportInFlight = (async () => {
    try {
      // Normalize URL — must be linkedin.com/in/<slug>/ for content.js to match.
      let normalizedUrl = profileUrl;
      try {
        const u = new URL(profileUrl);
        u.search = '';
        u.hash = '';
        normalizedUrl = u.href;
      } catch (_) {}
      const ts = Date.now();
      await chromeStorageSet({
        pendingProfileImport: { company, profileUrl: normalizedUrl, ts },
        profileImportResult: null
      });
      const tab = await chromeTabsCreate({ url: normalizedUrl, active: false });
      if (!tab || !tab.id) throw new Error('failed to open profile tab');
      // Poll for the result.
      let result = null;
      const startTs = Date.now();
      while (Date.now() - startTs < 30_000) {
        const d = await chromeStorageGet({ profileImportResult: null });
        if (d.profileImportResult && d.profileImportResult.ts >= ts) {
          result = d.profileImportResult;
          break;
        }
        await new Promise(r => setTimeout(r, 500));
      }
      await maybeCloseScanTab(tab.id, 'profile-import');
      await chromeStorageSet({ pendingProfileImport: null, profileImportResult: null });
      if (!result) return { ok: false, error: 'timeout — לא הצלחנו לחלץ פרטים מהפרופיל' };
      return result;
    } finally {
      _profileImportInFlight = null;
    }
  })();
  return _profileImportInFlight;
}

// Lightweight "discover new acceptances" pass — opens /connections in a
// background tab, lets analyzeConnections (in notifications-only mode) flip
// any newly-accepted contacts + push notifications for them. Does NOT trigger
// the Telegram approval flow. Returns { ok, added, addedNames }.
let _notificationsRefreshInFlight = null;
async function refreshNotifications() {
  if (_notificationsRefreshInFlight) {
    console.log('[LJM bg] notifications refresh already in flight — piggybacking');
    return _notificationsRefreshInFlight;
  }
  _notificationsRefreshInFlight = (async () => {
    try {
      await chromeStorageSet({
        notificationsRefreshResult: null,
        pendingNotificationsRefresh: { ts: Date.now() }
      });
      console.log('[LJM bg] opening connections tab for notifications-only refresh');
      const tab = await chromeTabsCreate({ url: CONNECTIONS_URL, active: false });
      if (!tab || !tab.id) throw new Error('failed to open tab');

      const startTs = Date.now();
      let result = null;
      while (Date.now() - startTs < 20_000) {
        const d = await chromeStorageGet({ notificationsRefreshResult: null });
        if (d.notificationsRefreshResult && d.notificationsRefreshResult.ts >= startTs) {
          result = d.notificationsRefreshResult;
          break;
        }
        await new Promise(r => setTimeout(r, 500));
      }

      await maybeCloseScanTab(tab.id, 'notifications-refresh');
      await chromeStorageSet({
        pendingNotificationsRefresh: null,
        notificationsRefreshResult: null
      });

      const phase1 = result || { ok: true, added: 0, addedNames: [] };
      console.log('[LJM bg] phase 1 (connections) done · added=' + phase1.added);

      // ─── PHASE 2: messages refresh ───────────────────────────────────────
      // Open /messaging/ in a background tab. analyzeMessaging runs on every
      // analyze() tick on /messaging/* paths, picks up unread conversations,
      // calls pushNotification({type:'message_received', ...}) for any new
      // incoming reply. pushNotification's 7-day dedup ensures we don't
      // double-notify on the same message.
      const beforeData = await chromeStorageGet({ notifications: [] });
      const beforeIds = new Set(
        (beforeData.notifications || [])
          .filter(n => n.type === 'message_received')
          .map(n => n.id)
      );
      console.log('[LJM bg] phase 2 (messages): opening /messaging/ · before=' + beforeIds.size);
      const msgTab = await chromeTabsCreate({ url: MESSAGES_URL, active: false });
      if (msgTab && msgTab.id) {
        // Give analyzeMessaging time to run: page load (~3s) + a few analyze
        // ticks (~5s) + buffer for pushNotification storage writes.
        await new Promise(r => setTimeout(r, 12000));
        await maybeCloseScanTab(msgTab.id, 'notifications-refresh');
      }
      const afterData = await chromeStorageGet({ notifications: [] });
      const newMessages = (afterData.notifications || [])
        .filter(n => n.type === 'message_received' && !beforeIds.has(n.id));
      console.log('[LJM bg] phase 2 (messages) done · added=' + newMessages.length);

      const addedNames = [
        ...(phase1.addedNames || []),
        ...newMessages.map(n => ({ name: n.contactName, company: n.companyName }))
      ];
      return {
        ok: true,
        added: (phase1.added || 0) + newMessages.length,
        addedNames,
        addedConnections: phase1.added || 0,
        addedMessages: newMessages.length
      };
    } finally {
      _notificationsRefreshInFlight = null;
    }
  })();
  return _notificationsRefreshInFlight;
}

// Scrape interview questions from theworker.co.il for a specific saved job.
// Opens the site's homepage in a background tab; the content script there
// reads `pendingInterviewQuestionsScrape` intent and walks: search box →
// company autocomplete → company page → role dropdown filter → question
// extraction. Writes results to `interviewQuestionsScrapeResult`. We then
// persist into savedJobs[i].interviewQuestions and return to caller.
// Open the dedicated /interviews page (not /) — it has the prominent "search
// by company name" input we drive in step 1. Homepage lacks the same input.
const THEWORKER_HOME_URL = 'https://www.theworker.co.il/interviews';
// 75s — covers init + AI call + up to 5 role iterations (each ~10s of nav +
// lazy-load wait). Each iteration writes intermediate state to storage but
// only the final write to interviewQuestionsScrapeResult unblocks us.
const SCRAPE_INTERVIEW_TIMEOUT_MS = 75_000;
// Single-flight keyed by jobId so two concurrent scrapes for DIFFERENT jobs
// don't collide on the intent storage key (jobs aren't truly independent —
// each opens its own tab, but only one intent fits in storage at a time).
let _scrapeInFlightByJob = new Map();
async function scrapeInterviewQuestions({ jobId, company, roleHint }) {
  if (!jobId || !company) {
    return { ok: false, error: 'missing-jobId-or-company' };
  }
  if (_scrapeInFlightByJob.has(jobId)) {
    console.log('[LJM bg] scrape for', jobId, 'already in flight — piggybacking');
    return _scrapeInFlightByJob.get(jobId);
  }
  const promise = (async () => {
    try {
      const startTs = Date.now();
      await chromeStorageSet({
        interviewQuestionsScrapeResult: null,
        // Clear any stale cross-reload lock + role-iteration state from a
        // previous attempt — these survive across scrapes via storage.
        theWorkerStep1Lock: null,
        pendingTheWorkerRoles: null,
        pendingInterviewQuestionsScrape: {
          jobId, company, roleHint: roleHint || '', ts: startTs
        }
      });
      console.log('[LJM bg] opening theworker.co.il for interview-questions scrape · job=', jobId, '· company=', company);
      // In debug-keep-tab mode, open the tab as ACTIVE so the user sees the
      // in-page debug overlay (theworker blocks DevTools, so this is the only
      // way to observe the scraper). Otherwise open in background.
      const { debugKeepRefreshTabOpen = false } = await chromeStorageGet({ debugKeepRefreshTabOpen: false });
      const tab = await chromeTabsCreate({
        url: THEWORKER_HOME_URL,
        active: !!debugKeepRefreshTabOpen
      });
      if (!tab || !tab.id) throw new Error('failed to open theworker tab');

      // Poll storage for the result. Content script writes when done.
      let result = null;
      while (Date.now() - startTs < SCRAPE_INTERVIEW_TIMEOUT_MS) {
        const d = await chromeStorageGet({ interviewQuestionsScrapeResult: null });
        if (d.interviewQuestionsScrapeResult &&
            d.interviewQuestionsScrapeResult.jobId === jobId &&
            d.interviewQuestionsScrapeResult.ts >= startTs) {
          result = d.interviewQuestionsScrapeResult;
          break;
        }
        await new Promise(r => setTimeout(r, 500));
      }

      await maybeCloseScanTab(tab.id, 'theworker-scrape');
      await chromeStorageSet({
        pendingInterviewQuestionsScrape: null,
        interviewQuestionsScrapeResult: null,
        theWorkerStep1Lock: null,
        pendingTheWorkerRoles: null
      });

      if (!result) {
        console.log('[LJM bg] interview-questions scrape timed out');
        return { ok: false, error: 'scrape-timeout' };
      }
      if (!result.ok) {
        return { ok: false, error: result.error || 'scrape-failed' };
      }

      // Persist into savedJobs[i].interviewQuestions
      const { savedJobs = [] } = await chromeStorageGet({ savedJobs: [] });
      const job = savedJobs.find(j => j.id === jobId);
      if (job) {
        job.interviewQuestions = {
          source: 'theworker.co.il',
          scrapedAt: Date.now(),
          scrapedRoleFilter: result.scrapedRoleFilter || '',
          totalAvailable: result.totalAvailable || 0,
          companyPageUrl: result.companyPageUrl || '',
          questions: result.questions || []
        };
        await chromeStorageSet({ savedJobs });
        console.log('[LJM bg] interview-questions saved for job', jobId,
          '· count=' + (result.questions || []).length +
          '· role=' + (result.scrapedRoleFilter || '?'));
      }
      return {
        ok: true,
        count: (result.questions || []).length,
        scrapedRoleFilter: result.scrapedRoleFilter,
        totalAvailable: result.totalAvailable
      };
    } finally {
      _scrapeInFlightByJob.delete(jobId);
    }
  })();
  _scrapeInFlightByJob.set(jobId, promise);
  return promise;
}

// ============================================================
// ⭐ חברות נבחרות — Iteration 26
// Walk one selected-company's /jobs/ page in a background tab, then visit
// each unseen job via /jobs/view/<id>/ so the existing content.js analyze()
// + handleJob() pipeline saves + AI-evaluates them. The result piggybacks
// on the existing savedJobs flow; we just record discoveredJobIds + status
// on the selectedCompanies entry.
// ============================================================
const COMPANY_JOBS_SCRAPE_TIMEOUT_MS = 60_000 * 18; // 18 min — up to 5 pages × ~3 min
// Single-flight per slug so two concurrent scans of the SAME company don't
// trample each other's intent. Different slugs are NOT serialized — the user
// can fire-and-forget several scans (but in practice the popup disables the
// button so it's rare).
const _companyScanInFlightBySlug = new Map();
async function scanSelectedCompany(slug) {
  if (!slug) return { ok: false, error: 'missing-slug' };
  if (_companyScanInFlightBySlug.has(slug)) {
    console.log('[LJM bg] company-jobs scrape for', slug, 'already in flight — piggybacking');
    return _companyScanInFlightBySlug.get(slug);
  }
  const promise = (async () => {
    const startTs = Date.now();
    let tabId = null;
    let scrapeOk = false;
    let scrapeError = null;
    let discoveredJobIds = [];
    try {
      await chromeStorageSet({
        companyJobsScrapeResult: null,
        pendingCompanyJobsScrape: { slug, ts: startTs }
      });
      console.log('[LJM bg] opening /company/' + slug + '/jobs/ for company-jobs scrape');
      const { debugKeepRefreshTabOpen = false } = await chromeStorageGet({ debugKeepRefreshTabOpen: false });
      const tab = await chromeTabsCreate({
        url: `https://www.linkedin.com/company/${slug}/jobs/`,
        active: !!debugKeepRefreshTabOpen
      });
      if (!tab || !tab.id) throw new Error('failed to open company-jobs tab');
      tabId = tab.id;

      // Poll storage for the result. content.js's runCompanyJobsScrape will
      // navigate the tab through each /jobs/view/<id>/ then write the final
      // result. Generous timeout because each job needs ~8-12s of analyze().
      let result = null;
      while (Date.now() - startTs < COMPANY_JOBS_SCRAPE_TIMEOUT_MS) {
        const d = await chromeStorageGet({ companyJobsScrapeResult: null });
        if (d.companyJobsScrapeResult &&
            d.companyJobsScrapeResult.slug === slug &&
            d.companyJobsScrapeResult.ts >= startTs) {
          result = d.companyJobsScrapeResult;
          break;
        }
        await new Promise(r => setTimeout(r, 1000));
      }

      if (!result) {
        scrapeError = 'scrape-timeout';
      } else if (!result.ok) {
        scrapeError = result.error || 'scrape-failed';
      } else {
        scrapeOk = true;
        discoveredJobIds = Array.isArray(result.discoveredJobIds) ? result.discoveredJobIds : [];
      }
    } finally {
      // Always close the tab and clear the intent, even on error.
      if (tabId != null) {
        await maybeCloseScanTab(tabId, 'company-jobs-scrape');
      }
      await chromeStorageSet({
        pendingCompanyJobsScrape: null,
        companyJobsScrapeResult: null
      });
      // Update the selectedCompanies entry with the final state. Read fresh
      // (the popup may have mutated it during the scan).
      const { selectedCompanies = [] } = await chromeStorageGet({ selectedCompanies: [] });
      const arr = Array.isArray(selectedCompanies) ? selectedCompanies : [];
      const idx = arr.findIndex(c => c.slug === slug);
      if (idx >= 0) {
        const prevIds = Array.isArray(arr[idx].discoveredJobIds) ? arr[idx].discoveredJobIds : [];
        const merged = scrapeOk
          ? Array.from(new Set([...prevIds, ...discoveredJobIds]))
          : prevIds;
        arr[idx].lastScannedAt = new Date().toISOString();
        arr[idx].lastScanStatus = scrapeOk ? 'success' : 'error';
        arr[idx].lastScanError = scrapeOk ? null : (scrapeError || 'unknown');
        arr[idx].lastScanCount = scrapeOk ? discoveredJobIds.length : 0;
        arr[idx].discoveredJobIds = merged;
        await chromeStorageSet({ selectedCompanies: arr });
        console.log('[LJM bg] company-jobs scrape for', slug, 'done · status=' +
          (scrapeOk ? 'success' : 'error') + ' · newCount=' + discoveredJobIds.length +
          ' · totalDiscovered=' + merged.length);
      }
      _companyScanInFlightBySlug.delete(slug);
    }
    return scrapeOk
      ? { ok: true, count: discoveredJobIds.length, discoveredJobIds }
      : { ok: false, error: scrapeError };
  })();
  _companyScanInFlightBySlug.set(slug, promise);
  return promise;
}

async function refreshAllContacts() {
  if (_refreshInFlight) {
    console.log('[LJM bg] refresh already in flight — piggybacking');
    return _refreshInFlight;
  }
  _refreshInFlight = (async () => {
    try {
      // ONE background tab for BOTH phases — saves time opening twice and
      // avoids the visual flash of a second tab appearing at the end.
      console.log('[LJM bg] opening connections page in background tab (one tab for both phases)');
      const tab = await chromeTabsCreate({ url: CONNECTIONS_URL, active: false });
      if (!tab || !tab.id) throw new Error('failed to open tab');

      try {
        // PHASE 1: per-contact verification. Types each pending contact's
        // name in the connections-page search box and reads back which ones
        // appear (= still / now 1st-degree). Marks them as connectAccepted.
        const verifyStats = await verifyPendingConnectionsInTab(tab.id);
        console.log('[LJM bg] phase 1 done · checked=' + verifyStats.checked +
          ' · newly accepted=' + verifyStats.newlyAccepted.length);

        // PHASE 2: single-shot scan on the same tab — picks ONE candidate to
        // propose (new acceptance OR follow-up) and sends the Telegram bubble.
        await chromeStorageSet({
          connectionRefreshResult: null,
          pendingConnectionRefresh: { singleShot: true, ts: Date.now() }
        });

        const startTs = Date.now();
        let result = null;
        while (Date.now() - startTs < REFRESH_MAX_WAIT_MS) {
          const d = await chromeStorageGet({ connectionRefreshResult: null });
          if (d.connectionRefreshResult && d.connectionRefreshResult.ts >= startTs) {
            result = d.connectionRefreshResult;
            break;
          }
          await new Promise(r => setTimeout(r, REFRESH_POLL_INTERVAL_MS));
        }

        await chromeStorageSet({
          pendingConnectionRefresh: null,
          connectionRefreshResult: null
        });

        if (result) {
          console.log('[LJM bg] refresh done · picked=' + (result.picked && result.picked.name),
            '· remaining=' + result.remainingCount);
          return Object.assign({}, result, { verifyStats });
        }
        console.log('[LJM bg] refresh timed out — no new acceptances detected');
        return { ok: true, picked: null, remainingCount: 0, verifyStats };
      } finally {
        // Single tab close at the END of both phases (or keep open per debug flag).
        await maybeCloseScanTab(tab.id, 'refresh');
      }
    } finally {
      _refreshInFlight = null;
    }
  })();
  return _refreshInFlight;
}

// Phase 1 of /refresh: types each pending contact's name in the connections-
// page search box and checks whether a matching card appears. Cards only
// appear for 1st-degree connections → if found, mark `connectAccepted=true`.
//
// The TAB is owned by the caller (`refreshAllContacts`) — this function just
// sets the intent, waits for the content script to write a result, applies it.
// Capped at VERIFY_MAX_PROFILES_PER_REFRESH per call.
async function verifyPendingConnectionsInTab(tabId) {
  // Iteration 19 — dropped entirely. Staging `pendingConnectionVerifyBatch`
  // caused the content script to type up to 10 names into LinkedIn's
  // connections-page search box, which is the textbook bot signature that
  // triggered repeat soft-blocks. The passive scan in `analyzeConnections`
  // (notifications-only mode + the single-shot acceptance scan in Phase 2)
  // catches the common case (recently-accepted contacts at the top of the
  // list). Accept the trade-off of missing older buried pending contacts.
  // To restore the batch verification, delete the early-return below.
  return { checked: 0, newlyAccepted: [], remainingUnconfirmed: 0 };
  // eslint-disable-next-line no-unreachable
  const stats = { checked: 0, newlyAccepted: [], remainingUnconfirmed: 0 };
  const { companyContacts = {}, savedJobs = [] } = await chromeStorageGet({
    companyContacts: {}, savedJobs: []
  });

  // ONLY consider companies that currently have a saved job — those are the
  // ones surfaced in the popup. Contacts at companies whose job was deleted
  // (or never existed) live on as orphans in storage and would otherwise be
  // included here, wasting Phase 1 time searching for names the user
  // doesn't even see in their UI.
  const eligibleCompanies = new Set();
  for (const j of savedJobs) {
    if (j && j.company) eligibleCompanies.add(j.company.trim().toLowerCase());
  }

  // Build the candidate list. NOTE: profileUrl is NO LONGER REQUIRED — the
  // search-box approach works on names alone. Older contacts (longest-ago
  // invite) checked first since they're more likely to have been accepted.
  const unconfirmed = [];
  for (const [company, list] of Object.entries(companyContacts)) {
    if (!eligibleCompanies.has((company || '').trim().toLowerCase())) continue;
    for (const c of (list || [])) {
      if (!c || !c.name) continue;
      if (!c.status || !c.status.connectSent) continue;
      if (c.status.connectAccepted) continue;
      if (c.draftRejected) continue;
      unconfirmed.push({
        name: c.name,
        company,
        sentAt: (c.statusDates && c.statusDates.connectSent) || ''
      });
    }
  }
  unconfirmed.sort((a, b) => (Date.parse(a.sentAt) || 0) - (Date.parse(b.sentAt) || 0));
  stats.remainingUnconfirmed = Math.max(0, unconfirmed.length - VERIFY_MAX_PROFILES_PER_REFRESH);

  const toCheck = unconfirmed.slice(0, VERIFY_MAX_PROFILES_PER_REFRESH);
  if (!toCheck.length) {
    console.log('[LJM bg] phase 1: no unconfirmed contacts to verify');
    return stats;
  }
  console.log('[LJM bg] phase 1: batch-verifying', toCheck.length,
    'of', unconfirmed.length, 'pending contacts via connections-page search');

  // Stage the batch intent BEFORE opening the tab so the content script there
  // sees it on its first analyze() tick.
  const startTs = Date.now();
  await chromeStorageSet({
    pendingConnectionVerifyBatch: {
      candidates: toCheck.map(c => ({ name: c.name, company: c.company })),
      ts: startTs
    },
    connectionVerifyBatchResult: null
  });

  // Tab is owned by the caller — we just wait for the content script on
  // that tab to consume the intent and write the batch result.
  const maxWaitMs = 10_000 + toCheck.length * 2_500;
  let batch = null;
  while (Date.now() - startTs < maxWaitMs) {
    const d = await chromeStorageGet({ connectionVerifyBatchResult: null });
    if (d.connectionVerifyBatchResult && d.connectionVerifyBatchResult.ts >= startTs) {
      batch = d.connectionVerifyBatchResult;
      break;
    }
    await new Promise(r => setTimeout(r, 500));
  }

  await chromeStorageSet({
    pendingConnectionVerifyBatch: null,
    connectionVerifyBatchResult: null
  });

  if (!batch || !Array.isArray(batch.results)) {
    console.log('[LJM bg] phase 1: batch verifier timed out / returned nothing');
    return stats;
  }

  // Apply results to companyContacts in one storage write.
  const cc = await chromeStorageGet({ companyContacts: {} });
  for (const r of batch.results) {
    stats.checked++;
    if (!r.found) continue;
    const list = cc.companyContacts[r.company] || [];
    let touched = false;
    for (const c of list) {
      if (!c || !c.name) continue;
      if (c.name.toLowerCase().trim() !== r.name.toLowerCase().trim()) continue;
      if (!c.status) c.status = {};
      if (!c.statusDates) c.statusDates = {};
      if (!c.status.connectAccepted) {
        c.status.connectAccepted = true;
        c.statusDates.connectAccepted = new Date().toISOString();
        touched = true;
      }
    }
    if (touched) {
      stats.newlyAccepted.push({ name: r.name, company: r.company });
      console.log('[LJM bg] ✓ newly accepted:', r.name, '@', r.company);
    }
  }
  if (stats.newlyAccepted.length) {
    await chromeStorageSet({ companyContacts: cc.companyContacts });
  }
  return stats;
}

// Honors the user's `debugKeepRefreshTabOpen` flag: if enabled, leaves the
// scan tab open and brings it to the foreground so the user can open DevTools
// and inspect the console. Otherwise removes the tab as usual.
//
// The flag applies ONLY to the theworker.co.il scrape — LinkedIn refresh tabs
// always close on completion. (Originally the flag was for both, but it kept
// surprising users: they'd enable it once to debug theworker, then forget,
// and every subsequent 🔔 refresh would leave a connections tab around.)
async function maybeCloseScanTab(tabId, label) {
  // The debug-keep-tab flag applies to scrapes the user typically needs to
  // observe in DevTools / on-screen overlays — theworker (login-gated, no
  // DevTools) and now also the per-company jobs scrape (Iteration 26: the
  // scrape navigates through many job pages and may need debugging).
  const respectsDebugFlag = label === 'theworker-scrape' || label === 'company-jobs-scrape';
  const { debugKeepRefreshTabOpen = false } = respectsDebugFlag
    ? await chromeStorageGet({ debugKeepRefreshTabOpen: false })
    : { debugKeepRefreshTabOpen: false };
  if (debugKeepRefreshTabOpen) {
    console.log('[LJM bg] DEBUG mode — leaving ' + label + ' tab open (id=' + tabId + ')');
    try { await chromeTabsUpdate(tabId, { active: true }); } catch (_) {}
    return;
  }
  try { await chromeTabsRemove(tabId); }
  catch (e) { console.warn('[LJM bg] tab.remove failed:', e); }
}

// Promisified chrome.* helpers (the callback-based shape is awkward to await).
function chromeStorageGet(defaults) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(defaults, d => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(d);
    });
  });
}
function chromeStorageSet(obj) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(obj, () => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    });
  });
}
function chromeTabsCreate(opts) {
  return new Promise((resolve, reject) => {
    chrome.tabs.create(opts, t => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(t);
    });
  });
}
function chromeTabsRemove(tabId) {
  return new Promise((resolve, reject) => {
    chrome.tabs.remove(tabId, () => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    });
  });
}
function chromeTabsUpdate(tabId, updateProps) {
  return new Promise((resolve, reject) => {
    chrome.tabs.update(tabId, updateProps, (t) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(t);
    });
  });
}

