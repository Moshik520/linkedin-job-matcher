// LinkedIn Junior Dev Job Matcher — content script
// Strategy: watch the job panel, extract title + description, score against
// a junior-software-dev profile, and inject a floating verdict badge.
// Also on /messaging/: detect incoming messages and auto-mark
// `status.messageReplied` for matching saved contacts.

const MESSAGING_OUTGOING_PREFIX = /^\s*(you|אתה|את)\s*[:\-]/i;

// Determine message direction with three states: 'out', 'in', 'unknown'.
// Use this instead of a boolean so we can safely skip ambiguous cases instead of
// defaulting to one direction and producing false positives.
function detectMessageDirection(text, contactName) {
  if (!text) return 'unknown';
  const lines = String(text).split('\n').map(l => l.trim()).filter(Boolean);
  for (const line of lines) {
    if (MESSAGING_OUTGOING_PREFIX.test(line)) return 'out';
  }
  if (contactName) {
    const firstName = String(contactName).split(/\s+/)[0];
    if (firstName && firstName.length >= 2) {
      const escaped = firstName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp('^' + escaped + '\\s*[:\\-]', 'i');
      for (const line of lines) {
        if (re.test(line)) return 'in';
      }
    }
  }
  return 'unknown';
}

function isMessagingPage() {
  return location.pathname.startsWith('/messaging/');
}

function isNotificationsPage() {
  return location.pathname.startsWith('/notifications/');
}

function isMyNetworkPage() {
  return location.pathname.startsWith('/mynetwork/');
}

function isCompanyPeoplePage() {
  return /^\/company\/[^/]+\/people\/?/.test(location.pathname);
}

function isProfilePage() {
  // Matches /in/{slug}, /in/{slug}/, /in/{slug}/anything (sub-tabs like /recent-activity)
  return /^\/in\/[^/]+/.test(location.pathname);
}

// Matches the company landing page (e.g. /company/nvidia/) but NOT /company/nvidia/people/.
function isCompanyMainPage() {
  return /^\/company\/[^/]+\/?$/.test(location.pathname);
}

function currentCompanySlugFromMainUrl() {
  const m = location.pathname.match(/^\/company\/([^/]+)\/?$/);
  return m ? m[1] : null;
}

function currentCompanySlugFromUrl() {
  const m = location.pathname.match(/^\/company\/([^/]+)\/people/);
  return m ? m[1] : null;
}

// Patterns that signal a connection invitation was accepted. Group 1 captures the person's name.
// Anchored to the start of a line so we don't match the phrase deep inside an unrelated paragraph.
const ACCEPTED_INVITATION_PATTERNS = [
  /^(.+?)\s+accepted your (?:invitation|connect)/i,
  /^(.+?)\s+is now a connection/i,
  /^(.+?)\s+is now your connection/i,
  /^(.+?)\s+is now connected/i,
  /^(.+?)\s+has accepted your/i,
  /^(.+?)\s+הוסיפ[הת]?\s+אותך/,
  /^(.+?)\s+אישר[הת]?\s+את ההזמנה/,
  /^(.+?)\s+קיבל[הת]?\s+את ההזמנה/,
  /^(.+?)\s+מחוברים?\s+עכשיו/,
  /^(.+?)\s+מקושר[הת]? אתך/  // "מקושר/ת אתך"
];

function extractAcceptedName(text) {
  if (!text) return null;
  const lines = String(text).split('\n').map(l => l.trim()).filter(Boolean).slice(0, 3);
  for (const line of lines) {
    for (const pat of ACCEPTED_INVITATION_PATTERNS) {
      const m = line.match(pat);
      if (m && m[1]) {
        const candidate = m[1].trim();
        if (candidate.length >= 2 && candidate.length <= 80) return candidate;
      }
    }
  }
  return null;
}

function normalizeName(s) {
  return (s || '')
    .toLowerCase()
    .replace(/[֑-ׇ]/g, '') // strip Hebrew niqqud
    .replace(/\s+/g, ' ')
    .trim();
}

function fuzzyMatchName(target, candidate) {
  if (!target || !candidate) return false;
  if (target === candidate) return true;
  const minLen = Math.min(target.length, candidate.length);
  if (minLen < 4) return false;
  // 1. Substring match (handles extra words around either side)
  if (target.includes(candidate) || candidate.includes(target)) return true;
  // 2. All-words match — every word from the shorter name appears somewhere in the longer text.
  //    Catches reordered names ("Shalaev Dima" vs "Dima Shalaev") and trailing/leading title noise.
  const short = target.length <= candidate.length ? target : candidate;
  const long  = target.length <= candidate.length ? candidate : target;
  const shortWords = short.split(/\s+/).filter(w => w.length >= 2);
  if (shortWords.length === 0) return false;
  return shortWords.every(w => long.includes(w));
}

const TITLE_POSITIVE = [
  'software', 'developer', 'engineer', 'programmer',
  'frontend', 'front-end', 'front end',
  'backend', 'back-end', 'back end',
  'fullstack', 'full-stack', 'full stack',
  'web developer', 'web dev',
  'מפתח', 'מפתחת', 'תוכנה', 'פיתוח'
];

const TITLE_NEGATIVE = [
  'senior', 'sr.', ' sr ', 'lead ', 'principal', 'staff',
  'architect', 'manager', 'director', 'head of',
  'devops', 'sre', 'data scientist', 'ml engineer', 'qa', 'tester',
  'product manager', 'project manager',
  'בכיר', 'בכירה', 'מוביל', 'מובילה', 'ראש צוות', 'ארכיטקט', 'מנהל'
];

const TITLE_JUNIOR_BOOST = [
  'junior', 'jr.', ' jr ', 'entry', 'graduate', 'intern', 'trainee',
  'ג\'וניור', 'גוניור', 'מתמחה', 'סטודנט'
];

// Experience signals that suggest the job is OK for someone with <=1 year.
const EXPERIENCE_PATTERNS_OK = [
  /\b0\s*[-–to]+\s*1\s*years?\b/i,
  /\bup\s*to\s*1\s*year\b/i,
  /\b1\s*\+?\s*year[s]?\s*(of\s*)?(experience)?\b/i, // "1 year experience" — borderline OK
  /\bless\s*than\s*(1|one|a)\s*year\b/i,
  /\bno\s*(prior\s*)?experience\b/i,
  /\bentry[\s-]?level\b/i,
  /\bjunior\b/i,
  /\bintern(ship)?\b/i,
  /\bgraduate\b/i,
  /\bללא\s*ניסיון\b/,
  /\bעד\s*שנה\b/,
  /\bשנה\s*ניסיון\b/,
  /\bג'וניור\b/
];

// Experience signals that disqualify (too senior).
const EXPERIENCE_PATTERNS_BAD = [
  /\b([2-9]|1[0-9])\s*\+?\s*years?\s*(of)?\s*(experience|exp)?\b/i,
  /\bminimum\s*(of\s*)?[2-9]\s*years\b/i,
  /\bat\s*least\s*[2-9]\s*years\b/i,
  /\b[2-9]\+?\s*שנים\s*ניסיון\b/,
  /\bלפחות\s*[2-9]\s*שנים\b/,
  /\bמעל\s*[2-9]\s*שנים\b/
];

function findFirstText(selectors, root, filter) {
  for (const sel of selectors) {
    try {
      const el = root.querySelector(sel);
      if (el && el.innerText && el.innerText.trim()) {
        const raw = el.innerText.trim();
        // Optional filter — used for company name extraction to skip
        // elements that captured the wrong text (e.g. an "About the company"
        // section heading concatenated below the real name).
        const out = filter ? filter(raw) : raw;
        if (out) {
          console.log('[LJM] matched selector:', sel);
          return out;
        }
        // Selector matched but filter rejected the content — keep looking.
      }
    } catch (e) {
      console.warn('[LJM] bad selector', sel, e);
    }
  }
  return '';
}

// Pulls a clean company name out of an innerText blob. LinkedIn's redesigned
// UI sometimes lets `[class*="company-name"]` match a container that includes
// the wrong text — e.g. "Tenable\nWho is Tenable?\n..." or a job-description
// section heading like "What You'll Bring". We pick the first non-trivial
// line that isn't a section heading, isn't widget chrome, and isn't
// description-length.
function _cleanCompanyName(raw) {
  if (!raw) return '';
  const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);
  for (const line of lines) {
    // Skip "About the company" / "Who is X?" section headings.
    if (/^(Who\s+is\b|About\s+(the\s+)?company\b|About\s+us\b|Our\s+(story|company)\b|מי\s+הם\b|אודות\b|על\s+החברה\b)/i.test(line)) continue;
    // Skip job-description section headings — very common false positives.
    if (/^(What\b|Why\b|How\b|When\b|Where\b|Which\b)/i.test(line)) continue;
    if (/^(Responsibilities|Requirements|Qualifications|Benefits|Skills|Experience|Description|Job\s+description|Role|Position|Overview|We\b|You\b|The\s+role\b)/i.test(line)) continue;
    // "You'll" / "You will" / "we are" are strong signals this is description text.
    if (/\b(you['’]ll|you\s+will|we\s+are|we['’]re)\b/i.test(line)) continue;
    // Widget chrome — followers / employees / "Follow" button text.
    if (/^\d+[\d,+]*\s*(followers|employees|עוקבים|עובדים)\b/i.test(line)) continue;
    if (/^(Follow|עקוב|See more|Show more)\b/i.test(line)) continue;
    // Real company names are rarely > 60 chars.
    if (line.length > 60) continue;
    // Strip recruiter ATS suffixes appended after the legal-form clause, e.g.
    // "WorldQuant, LLC-newtonsoftware" → "WorldQuant". The pattern is:
    //   "<name>, <legal-form>-<ats-handle>"  OR  "<name>-<ats-handle>".
    // The ATS handle is always a lowercase word (newtonsoftware, lever, greenhouse,
    // workday, smartrecruiters, etc.) glued to the company string with a hyphen.
    let cleaned = line
      .replace(/,\s*(LLC|L\.L\.C\.?|Inc|Inc\.?|Ltd|Ltd\.?|Corp|Corp\.?|Co\.?|GmbH|S\.?A\.?|AG|LLP|SARL|SRL|Pty|Pte)\s*-\s*[a-z][a-z0-9]+\s*$/i, '')
      .replace(/\s*-\s*(newtonsoftware|lever|greenhouse|workday|smartrecruiters|icims|jobvite|breezy|bamboohr|ashby|gem|recruitee|teamtailor)\s*$/i, '')
      .replace(/,\s*(LLC|L\.L\.C\.?|Inc|Inc\.?|Ltd|Ltd\.?|Corp|Corp\.?|Co\.?|GmbH|S\.?A\.?|AG|LLP|SARL|SRL|Pty|Pte)\s*$/i, '');
    // Strip trailing punctuation that's never part of a company name.
    return cleaned.replace(/[?:.,\s]+$/, '').trim();
  }
  return '';
}

// Try to find the company name + URL from a link whose href targets the
// company's LinkedIn page. This is the MOST reliable source — the anchor's
// text is, by definition, the company name (LinkedIn renders it that way).
// Use this BEFORE the generic class-based selectors which can match the
// wrong DOM region after LinkedIn UI updates. Returns null if nothing found.
function _findCompanyFromAnchor(root) {
  const anchors = (root || document).querySelectorAll('a[href*="/company/"]');
  for (const a of anchors) {
    const href = a.getAttribute('href') || '';
    // Skip non-company-page anchors that just happen to have "/company/" in
    // their URL (rare but possible — feed redirects etc).
    if (/\/(feed|jobs|messaging|notifications)\//.test(href)) continue;
    // Skip company-logo images that wrap an empty <span> or "aria-label" only.
    const raw = (a.innerText || a.textContent || '').trim();
    if (!raw) continue;
    const cleaned = _cleanCompanyName(raw);
    if (!cleaned) continue;
    let fullHref = href;
    try { fullHref = new URL(href, location.origin).href; } catch (_) {}
    return { name: cleaned, link: fullHref };
  }
  return null;
}

// Pull the "X weeks ago" / "Reposted 3 days ago" / Hebrew equivalent out of the
// job top-card. LinkedIn renders this as part of the primary-description
// container line, alongside location + applicant count, e.g.:
//   "Tel Aviv District, Israel · 2 weeks ago · 26 applicants"
// We try a few selectors first, then fall back to scanning the whole top-card's
// text for any phrase matching "<n> <unit> ago" (or its "Reposted ..." variant).
// Returns the matched phrase verbatim ("2 weeks ago", "Reposted 3 days ago",
// "לפני שבועיים") so the popup can display whatever the user is used to seeing.
// Parse a relative-time string ("11 hours ago", "Reposted 3 days ago", Hebrew
// equivalents) into the number of milliseconds since the post went up.
// Returns `null` when the string can't be parsed. Caller does:
//   postedAtTs = Date.now() - _parseRelativeAgoToMs(text)
function _parseRelativeAgoToMs(s) {
  if (!s) return null;
  const en = String(s).match(/(\d+|a|an|one|about\s+(?:a|an|one|\d+))\s+(minute|hour|day|week|month|year)s?\s+ago/i);
  if (en) {
    let nStr = en[1].toLowerCase().replace(/^about\s+/, '');
    const n = (nStr === 'a' || nStr === 'an' || nStr === 'one') ? 1 : parseInt(nStr, 10);
    const unit = en[2].toLowerCase();
    const factor = {
      minute: 60_000,
      hour: 3_600_000,
      day: 86_400_000,
      week: 604_800_000,
      month: 30 * 86_400_000,
      year: 365 * 86_400_000
    }[unit];
    return n * factor;
  }
  // Hebrew — handle dual/plural forms. "שעה" = 1 hour, "שעתיים" = 2, "X שעות" = N.
  const he = String(s);
  const HEBREW_UNITS = {
    'דקה': { n: 1, ms: 60_000 }, 'דקות': { ms: 60_000 },
    'שעה': { n: 1, ms: 3_600_000 }, 'שעתיים': { n: 2, ms: 3_600_000 }, 'שעות': { ms: 3_600_000 },
    'יום': { n: 1, ms: 86_400_000 }, 'יומיים': { n: 2, ms: 86_400_000 }, 'ימים': { ms: 86_400_000 },
    'שבוע': { n: 1, ms: 604_800_000 }, 'שבועיים': { n: 2, ms: 604_800_000 }, 'שבועות': { ms: 604_800_000 },
    'חודש': { n: 1, ms: 30 * 86_400_000 }, 'חודשיים': { n: 2, ms: 30 * 86_400_000 }, 'חודשים': { ms: 30 * 86_400_000 },
    'שנה': { n: 1, ms: 365 * 86_400_000 }, 'שנתיים': { n: 2, ms: 365 * 86_400_000 }, 'שנים': { ms: 365 * 86_400_000 }
  };
  const hMatch = he.match(/לפני\s+(?:כ-?\s*)?(?:(\d+)\s+)?(דקה|דקות|שעה|שעתיים|שעות|יום|יומיים|ימים|שבוע|שבועיים|שבועות|חודש|חודשיים|חודשים|שנה|שנתיים|שנים)/);
  if (hMatch) {
    const num = hMatch[1] ? parseInt(hMatch[1], 10) : null;
    const word = hMatch[2];
    const info = HEBREW_UNITS[word];
    if (info) {
      const n = num != null ? num : (info.n || 1);
      return n * info.ms;
    }
  }
  return null;
}

function _extractPostedAt(root) {
  const doc = root || document;
  // English: "(Reposted )?<n> minute(s)|hour(s)|day(s)|week(s)|month(s)|year(s) ago"
  // Hebrew:  "לפני <n>? (דקה|דקות|שעה|שעות|יום|ימים|שבוע|שבועיים|שבועות|חודש|חודשיים|חודשים|שנה|שנתיים|שנים)"
  const RE_EN = /(?:reposted\s+)?(?:about\s+)?(\d+|a|an|one)\s+(minute|hour|day|week|month|year)s?\s+ago/i;
  const RE_HE = /לפני\s+(?:כ-?\s*)?(?:\d+\s+)?(דקה|דקות|שעה|שעות|יום|ימים|שבוע|שבועיים|שבועות|חודש|חודשיים|חודשים|שנה|שנתיים|שנים)/;
  const tryText = (text) => {
    if (!text) return '';
    const enMatch = text.match(RE_EN);
    if (enMatch) return enMatch[0].replace(/\s+/g, ' ').trim();
    const heMatch = text.match(RE_HE);
    if (heMatch) return heMatch[0].replace(/\s+/g, ' ').trim();
    return '';
  };
  // Strategy 1 — explicit class names at document level. These classes ONLY
  // appear in the selected job's detail panel; LinkedIn doesn't reuse them
  // in sidebar list cards, so this can't pull "X weeks ago" from another job.
  const explicitSels = [
    '.job-details-jobs-unified-top-card__primary-description-container',
    '.job-details-jobs-unified-top-card__primary-description',
    '.jobs-unified-top-card__primary-description',
    '.jobs-unified-top-card__subtitle-secondary-grouping',
    '.jobs-details-top-card__subtitle',
    '.posted-time-ago__text',
    '[class*="posted-time-ago"]'
  ];
  for (const sel of explicitSels) {
    try {
      const el = doc.querySelector(sel);
      if (!el) continue;
      const found = tryText(el.innerText || el.textContent || '');
      if (found) return found;
    } catch (_) {}
  }
  // Strategy 2 — find the DETAIL HEADER's metadata <p>. LinkedIn's redesigned
  // UI hashes all class names (e.g. `_354585b3`), but the header layout is
  // very stable structurally: it's a short, SINGLE-LINE <p> element whose
  // innerText follows the pattern "<location> · <X ago> · <applicants>",
  // sitting near the top of the page.
  //
  // List-view cards (which also contain "X ago") are MULTI-line: company,
  // location, "Posted X ago", etc. each on their own line. We exclude them
  // by requiring innerText with <=1 newline and length <= 250 chars.
  //
  // We iterate <p> elements in document order — the detail header sits
  // near the top of the DOM, so it's picked up before anything else.
  try {
    const ps = doc.querySelectorAll('p');
    for (const el of ps) {
      const text = (el.innerText || el.textContent || '').trim();
      if (text.length < 10 || text.length > 250) continue;
      // Multi-line content is almost certainly a list card or description
      // paragraph, not the inline header metadata line.
      if ((text.match(/\n/g) || []).length > 1) continue;
      // Require the time-ago pattern to be flanked by separators on at least
      // one side — that's how the header line looks (loc · X ago · count).
      // Skip plain prose paragraphs that happen to mention an age.
      if (!/[·•.,]\s*(?:reposted\s+)?(?:about\s+)?(?:\d+|a|an|one)\s+(?:minute|hour|day|week|month|year)s?\s+ago/i.test(text)
          && !/(?:reposted\s+)?(?:about\s+)?(?:\d+|a|an|one)\s+(?:minute|hour|day|week|month|year)s?\s+ago\s*[·•.,]/i.test(text)) {
        // Hebrew variant — "לפני" flanked by separators
        if (!/[·•.,]\s*לפני/.test(text) && !/לפני[^·]{2,40}[·•.,]/.test(text)) continue;
      }
      const found = tryText(text);
      if (found) return found;
    }
  } catch (_) {}
  // Strategy 3 — anchor on the title element returned by the same selectors
  // extractJob() uses. Catches job-detail-page (/jobs/view/{id}/) views
  // where there's no "Selected, " a11y prefix because there's no list.
  try {
    const titleSels = [
      '.job-details-jobs-unified-top-card__job-title',
      '.jobs-unified-top-card__job-title',
      '.jobs-details-top-card__job-title',
      'h1.topcard__title',
      '.jobs-search__job-details h1',
      '.job-view-layout h1',
      'main h1',
      'h1'
    ];
    let titleEl = null;
    for (const sel of titleSels) {
      try {
        const el = doc.querySelector(sel);
        if (el) { titleEl = el; break; }
      } catch (_) {}
    }
    if (titleEl) {
      // Walk text nodes in document order starting from titleEl's subtree
      // forward. Collect up to 3000 chars and scan for the posted-time.
      const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, null);
      let passedTitle = false;
      let collected = '';
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!passedTitle) {
          if (titleEl.contains(node)) passedTitle = true;
          continue;
        }
        if (titleEl.contains(node)) continue;
        const v = node.nodeValue || '';
        if (!v.trim()) continue;
        collected += v + ' ';
        if (collected.length > 3000) break;
      }
      const found = tryText(collected);
      if (found) return found;
    }
  } catch (_) {}
  // Strategy 4 — last-resort, used when none of the above pin down the
  // selected job. Try `.tvm__text--low-emphasis` — first occurrence is most
  // likely the header. Inaccurate on list views (might pick a sidebar card).
  try {
    const el = doc.querySelector('.tvm__text--low-emphasis');
    if (el) {
      const found = tryText(el.innerText || el.textContent || '');
      if (found) return found;
    }
  } catch (_) {}
  return '';
}

function findFirstHref(selectors, root) {
  for (const sel of selectors) {
    try {
      const el = root.querySelector(sel);
      const href = el && el.getAttribute && el.getAttribute('href');
      if (href) {
        try { return new URL(href, location.origin).href; }
        catch (_) { return href; }
      }
    } catch (e) {
      console.warn('[LJM] bad selector', sel, e);
    }
  }
  return '';
}

function extractJob() {
  let title = findFirstText([
    '.job-details-jobs-unified-top-card__job-title',
    '.jobs-unified-top-card__job-title',
    'h1.topcard__title',
    '.jobs-details-top-card__job-title',
    '.jobs-search__job-details h1',
    '.job-view-layout h1',
    'main h1',
    'h1'
  ], document);

  // Prefer the anchor-to-company-page strategy — the most reliable signal
  // for BOTH the company name AND the company URL across LinkedIn UI
  // redesigns. The link's visible text is the company name by definition.
  let company = '';
  let companyLink = '';
  const fromAnchor = _findCompanyFromAnchor(document);
  if (fromAnchor) {
    company = fromAnchor.name;
    companyLink = fromAnchor.link;
  }
  if (!company) {
    company = findFirstText([
      '.job-details-jobs-unified-top-card__company-name a',
      '.job-details-jobs-unified-top-card__company-name',
      '.jobs-unified-top-card__company-name a',
      '.jobs-unified-top-card__company-name',
      '.topcard__org-name-link',
      '.jobs-details-top-card__company-url',
      '[class*="company-name"] a',
      '[class*="company-name"]'
    ], document, _cleanCompanyName);
  }
  if (!companyLink) {
    companyLink = findFirstHref([
      '.job-details-jobs-unified-top-card__company-name a',
      '.jobs-unified-top-card__company-name a',
      '.topcard__org-name-link',
      '.jobs-details-top-card__company-url',
      '[class*="company-name"] a'
    ], document);
  }

  // Description extraction — two strategies:
  // 1. Try semantic selectors (legacy LinkedIn).
  // 2. Fall back to "About the job" / "Job Description" / "תיאור המשרה" text-anchor search
  //    across the whole DOM (handles redesigned LinkedIn with hashed CSS class names).
  // Use textContent (not innerText) so we capture text hidden behind LinkedIn's "...more" CSS clip.
  let description = '';
  {
    const descSelectors = [
      '#job-details',
      '.jobs-description__content .jobs-box__html-content',
      '.jobs-description-content__text',
      '.jobs-description__container',
      '.description__text',
      '.show-more-less-html__markup',
      '.jobs-description',
      'article.jobs-description__container',
      '[class*="jobs-description"]'
    ];
    for (const sel of descSelectors) {
      try {
        const el = document.querySelector(sel);
        if (!el) continue;
        // Use structured text (preserves bullets + newlines) so requirements sections
        // can be cleanly extracted later.
        const text = getStructuredText(el);
        if (text && text.length > 100) {
          description = text;
          break;
        }
      } catch (e) {}
    }
  }
  if (!description || description.length < 100) {
    description = extractJobDescriptionByAnchor();
  }

  // Fallback: locate the active job by its ID in URL or known patterns
  if (!title || !description) {
    const id = getJobId();
    let anchor = null;
    if (id) {
      anchor = document.querySelector(`a[href*="/jobs/view/${id}"]`);
    }
    if (!anchor) {
      // Try to find the "Selected" / aria-current item
      anchor = document.querySelector('[aria-current="true"] a[href*="/jobs/view/"]')
            || document.querySelector('.jobs-search-results-list__list-item--active a[href*="/jobs/view/"]')
            || document.querySelector('li[class*="--active"] a[href*="/jobs/view/"]')
            || document.querySelector('li[class*="selected"] a[href*="/jobs/view/"]');
    }
    if (anchor) {
      const container = findJobContainer(anchor, id);

      if (!title) {
        title = (anchor.innerText || '').trim();
      }
      if (container) {
        if (!company) {
          const cAnchor = container.querySelector('a[href*="/company/"]');
          if (cAnchor) {
            company = _cleanCompanyName((cAnchor.innerText || '').trim());
            if (!companyLink) {
              try { companyLink = new URL(cAnchor.getAttribute('href'), location.origin).href; }
              catch (_) { companyLink = cAnchor.getAttribute('href') || ''; }
            }
          }
        }
        if (!description) {
          description = (container.innerText || '').trim();
        }
      }
    }

    // Text-based fallback for company name (when no <a href="/company/"> exists)
    if (!company && description) {
      const lines = description.split('\n').map(l => l.trim()).filter(Boolean);
      const titleNorm = (title || '').toLowerCase();
      // Section/UI headers that must NOT be treated as a company name
      const sectionHeaders = /^(about the (job|role|company|team|position|us)|job description|description|requirements?|qualifications?|responsibilities|what (you|we)['']?ll? (do|bring|need)|what we (offer|provide|are looking for)|benefits|overview|the role|the position|about us|the company)\s*[:.]?$/i;
      const skip = /\b(israel|district|on[-\s]?site|hybrid|remote|posted|days?\s+ago|weeks?\s+ago|months?\s+ago|hours?\s+ago|easy apply|viewed|verified|company alumni|actively reviewing|applicants?|skip to|jump menu|how promoted|results|be an early applicant|early applicant|share|save|apply)\b/i;
      for (const raw of lines) {
        const line = raw.replace(/^Selected,\s*/i, '').trim();
        if (!line) continue;
        if (line.toLowerCase() === titleNorm) continue;
        if (/^\d/.test(line)) continue;
        if (line.length > 80 || line.length < 2) continue;
        if (skip.test(line)) continue;
        if (sectionHeaders.test(line)) continue;
        company = line;
        break;
      }
    }
  }

  // Posted-time-ago string ("2 weeks ago" / "לפני שבועיים" / "Reposted 3 days ago").
  // Best-effort: empty string when LinkedIn doesn't render a clear marker on this page.
  const postedAt = _extractPostedAt(document);
  // Compute the absolute timestamp of the posting so the popup can render a
  // FRESH "X hours/days ago" string on every popup open (not a stale snapshot
  // from when we scanned). postedAtReposted preserves the "Reposted" prefix
  // visual when re-formatting.
  const _agoMs = _parseRelativeAgoToMs(postedAt);
  const postedAtTs = (_agoMs != null) ? (Date.now() - _agoMs) : null;
  const postedAtReposted = /reposted/i.test(postedAt || '');

  const where = (window.top === window.self) ? 'TOP' : 'iframe:' + location.pathname;
  console.log('[LJM]', where, 'extractJob ->', { titleLen: title.length, companyLen: company.length, descLen: description.length, hasCompanyLink: !!companyLink, postedAt, postedAtTs, title: title.slice(0,60) });
  return { title, company, companyLink, description, postedAt, postedAtTs, postedAtReposted };
}

function getJobId() {
  const m1 = location.pathname.match(/\/jobs\/view\/(\d+)/);
  if (m1) return m1[1];
  const params = new URLSearchParams(location.search);
  return params.get('currentJobId') || null;
}

// Walk an element's DOM and produce a text representation that preserves block structure:
// newlines after block elements and "• " prefixes before list items. Includes hidden content
// (unlike innerText), so we capture text behind LinkedIn's "...more" CSS clip while still
// keeping the bullet/list shape used in the requirements section.
function getStructuredText(el) {
  if (!el) return '';
  const out = [];
  const BLOCK = new Set(['div','p','section','article','header','footer','aside','h1','h2','h3','h4','h5','h6','ul','ol','table','tr']);
  const visit = (node) => {
    if (!node) return;
    if (node.nodeType === 3) { out.push(node.nodeValue || ''); return; }
    if (node.nodeType !== 1) return;
    // Skip our own injected UI (badge, deep-scan/collect buttons, rejected log) so their
    // text doesn't leak into scraped job descriptions.
    if (node.id && /^ljm-/.test(node.id)) return;
    const tag = node.tagName ? node.tagName.toLowerCase() : '';
    if (tag === 'script' || tag === 'style') return;
    if (tag === 'br') { out.push('\n'); return; }
    if (tag === 'li') out.push('\n• ');
    else if (BLOCK.has(tag)) out.push('\n');
    for (const child of node.childNodes) visit(child);
    if (BLOCK.has(tag) && tag !== 'li') out.push('\n');
  };
  if (el.id && /^ljm-/.test(el.id)) return ''; // never scrape our own UI root
  visit(el);
  return out.join('')
    .replace(/[ \t ]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Fallback description extraction for the redesigned LinkedIn UI where class names are hashed.
// Scans the entire DOM (including shadow roots) for an element whose textContent contains an
// "About the job" / "Job Description" / "תיאור המשרה" marker, slices from that marker onward,
// and returns the longest such slice. Preserves bullet/newline structure via getStructuredText.
function extractJobDescriptionByAnchor() {
  if (typeof deepGetAllElements !== 'function') return '';
  const MARKER = /(About the job|Job Description|תיאור המשרה|דרישות התפקיד|תיאור התפקיד)/i;
  const all = deepGetAllElements();
  let bestSlice = '';
  for (const el of all) {
    if (!el.tagName) continue;
    if (el.children && el.children.length > 250) continue;
    // Use structured text (preserves bullets + newlines) instead of flat textContent
    const raw = getStructuredText(el);
    if (raw.length < 100 || raw.length > 50000) continue;
    const m = raw.match(MARKER);
    if (!m) continue;
    const sliced = raw.slice(m.index).trim();
    if (sliced.length > bestSlice.length) bestSlice = sliced;
  }
  return bestSlice;
}

function findJobContainer(anchor, jobId) {
  // Strategy 1: data-job-id attribute on ancestor
  if (jobId) {
    const byData = anchor.closest(`[data-job-id="${jobId}"]`);
    if (byData && (byData.innerText || '').trim().length > 50) return byData;
  }

  // Strategy 2: known LinkedIn list-item classes
  const knownSelectors = [
    'li.jobs-search-results__list-item',
    'li.scaffold-layout__list-item',
    'div.job-card-container',
    'div.base-card',
    '[class*="job-card-container"]',
    '[class*="job-card-list"]',
    '[class*="jobs-search-results__list-item"]'
  ];
  for (const sel of knownSelectors) {
    const el = anchor.closest(sel);
    if (el && (el.innerText || '').trim().length > 50) return el;
  }

  // Strategy 3: any li/article/role=listitem ancestor with substantial text
  const generic = ['li', 'article', '[role="listitem"]'];
  for (const sel of generic) {
    const el = anchor.closest(sel);
    if (el && (el.innerText || '').trim().length > 50) return el;
  }

  // Strategy 4: walk up until we find an ancestor with enough text
  let el = anchor.parentElement;
  for (let depth = 0; el && depth < 10 && el !== document.body; depth++) {
    const text = (el.innerText || '').trim();
    if (text.length > 80 && text.length < 4000) return el;
    el = el.parentElement;
  }

  return null;
}

function getJobLink() {
  const id = getJobId();
  if (id) return `https://www.linkedin.com/jobs/view/${id}/`;
  return location.href;
}

function scoreJob(job) {
  const reasons = [];
  let score = 0;
  const t = (job.title || '').toLowerCase();
  const d = (job.description || '').toLowerCase();
  const all = t + '\n' + d;

  const titleHit = TITLE_POSITIVE.find(k => t.includes(k.toLowerCase()));
  if (titleHit) {
    score += 2;
    reasons.push(`✓ תפקיד פיתוח בכותרת ("${titleHit.trim()}")`);
  } else {
    reasons.push('✗ הכותרת לא נראית כמו תפקיד פיתוח');
    score -= 1;
  }

  const titleNeg = TITLE_NEGATIVE.find(k => t.includes(k.toLowerCase()));
  if (titleNeg) {
    score -= 4;
    reasons.push(`✗ תפקיד שלא מתאים לג'וניור ("${titleNeg.trim()}")`);
  }

  const juniorBoost = TITLE_JUNIOR_BOOST.find(k => t.includes(k.toLowerCase()));
  if (juniorBoost) {
    score += 3;
    reasons.push(`✓ "${juniorBoost.trim()}" בכותרת`);
  }

  const expBad = EXPERIENCE_PATTERNS_BAD.find(r => r.test(all));
  if (expBad) {
    const m = all.match(expBad);
    score -= 4;
    reasons.push(`✗ דורש יותר מדי ניסיון: "${(m && m[0] || '').trim()}"`);
  }

  const expOk = EXPERIENCE_PATTERNS_OK.find(r => r.test(all));
  if (expOk) {
    const m = all.match(expOk);
    score += 3;
    reasons.push(`✓ ניסיון מתאים: "${(m && m[0] || '').trim()}"`);
  }

  if (!expOk && !expBad) {
    reasons.push('· לא נמצא אזכור מפורש של שנות ניסיון');
  }

  let verdict;
  if (score >= 3) verdict = 'match';
  else if (score <= -2) verdict = 'no-match';
  else verdict = 'maybe';

  return { score, verdict, reasons };
}

// Single floating panel on the right that lists every scanned job — both matches
// (with save/block buttons) and rejections (with reason). Loading entries appear
// while Claude is evaluating, then get replaced by the final verdict in place.
// Two tabs: "scans" = live job results; "summaries" = post-deep-scan summary cards.
function ensureScanLogPanel() {
  let panel = document.getElementById('ljm-scan-log');
  if (panel) { panel.style.display = ''; return panel; }
  panel = document.createElement('div');
  panel.id = 'ljm-scan-log';
  panel.dataset.collapsed = '0';
  panel.dataset.activeTab = 'scans';
  panel.innerHTML = `
    <div class="ljm-sl-header">
      <button class="ljm-sl-toggle" type="button" title="כווץ / הרחב">▲</button>
      <span class="ljm-sl-title">🤖 חלון סריקה</span>
      <button class="ljm-sl-pause" type="button" title="כבה/הפעל סריקת משרות בכל הדפים">⏸</button>
      <button class="ljm-sl-clear" type="button" title="נקה רשימה">🗑️</button>
      <button class="ljm-sl-close" type="button" title="סגור">×</button>
    </div>
    <div class="ljm-sl-tabs">
      <button class="ljm-sl-tab active" type="button" data-tab="scans">📋 משרות <span class="ljm-sl-tab-count" data-for="scans">0</span></button>
      <button class="ljm-sl-tab" type="button" data-tab="connections">📨 חיבורים <span class="ljm-sl-tab-count" data-for="connections">0</span></button>
      <button class="ljm-sl-tab" type="button" data-tab="summaries">📊 סיכומים <span class="ljm-sl-tab-count" data-for="summaries">0</span></button>
    </div>
    <div class="ljm-sl-list" data-tab="scans"></div>
    <div class="ljm-sl-list" data-tab="connections" style="display:none"></div>
    <div class="ljm-sl-list ljm-sl-summaries" data-tab="summaries" style="display:none"></div>
  `;
  document.body.appendChild(panel);
  panel.querySelector('.ljm-sl-close').addEventListener('click', () => { panel.style.display = 'none'; });
  panel.querySelector('.ljm-sl-clear').addEventListener('click', () => {
    const activeTab = panel.dataset.activeTab || 'scans';
    const list = panel.querySelector(`.ljm-sl-list[data-tab="${activeTab}"]`);
    if (list) list.innerHTML = '';
    if (activeTab === 'summaries') {
      // also clear persisted summaries
      chrome.storage.local.set({ deepScanSummaries: [] });
    }
    updateScanLogCount(panel);
  });
  panel.querySelector('.ljm-sl-toggle').addEventListener('click', () => {
    const collapsed = panel.dataset.collapsed === '1';
    panel.dataset.collapsed = collapsed ? '0' : '1';
    panel.querySelector('.ljm-sl-toggle').textContent = collapsed ? '▲' : '▼';
  });
  // Pause / resume the global job-scan switch. Stored in chrome.storage.local
  // so the choice survives navigation; reflected back via the onChanged listener
  // declared near the top of this file.
  panel.querySelector('.ljm-sl-pause').addEventListener('click', () => {
    const next = !_scanPaused;
    chrome.storage.local.set({ scanPaused: next }, () => {
      console.log('[LJM] scan ' + (next ? 'PAUSED' : 'RESUMED') + ' globally');
    });
  });
  // Reflect the initial pause state into the button + title.
  updateScanPauseButton(panel);
  // Tab switching
  panel.querySelectorAll('.ljm-sl-tab').forEach(tabBtn => {
    tabBtn.addEventListener('click', () => switchScanLogTab(tabBtn.dataset.tab));
  });
  // Load persisted summaries into the summaries tab.
  loadPersistedSummaries();
  return panel;
}

// Reflect _scanPaused into the panel: swap the button icon (⏸/▶), tint the
// title red when paused, update the tooltip. Safe to call without a panel —
// just no-ops if none exists yet.
function updateScanPauseButton(panel) {
  panel = panel || document.getElementById('ljm-scan-log');
  if (!panel) return;
  const btn = panel.querySelector('.ljm-sl-pause');
  const title = panel.querySelector('.ljm-sl-title');
  if (btn) {
    btn.textContent = _scanPaused ? '▶' : '⏸';
    btn.title = _scanPaused
      ? 'הפעל מחדש את סריקת המשרות בכל הדפים'
      : 'כבה את סריקת המשרות בכל הדפים';
    btn.classList.toggle('ljm-sl-paused', _scanPaused);
  }
  if (title) {
    title.textContent = _scanPaused ? '⏸ הסריקה כבויה' : '🤖 חלון סריקה';
    title.classList.toggle('ljm-sl-title-paused', _scanPaused);
  }
}

function switchScanLogTab(tab) {
  const panel = document.getElementById('ljm-scan-log');
  if (!panel) return;
  panel.dataset.activeTab = tab;
  panel.querySelectorAll('.ljm-sl-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  panel.querySelectorAll('.ljm-sl-list').forEach(list => {
    list.style.display = list.dataset.tab === tab ? '' : 'none';
  });
}

function updateScanLogCount(panel) {
  panel = panel || document.getElementById('ljm-scan-log');
  if (!panel) return;
  ['scans', 'connections', 'summaries'].forEach(t => {
    const list = panel.querySelector(`.ljm-sl-list[data-tab="${t}"]`);
    const countEl = panel.querySelector(`.ljm-sl-tab-count[data-for="${t}"]`);
    if (list && countEl) {
      countEl.textContent = String(list.querySelectorAll('.ljm-sl-item, .ljm-sl-summary-item').length);
    }
  });
}

function loadPersistedSummaries() {
  chrome.storage.local.get({ deepScanSummaries: [] }, ({ deepScanSummaries }) => {
    const panel = document.getElementById('ljm-scan-log');
    if (!panel) return;
    const list = panel.querySelector('.ljm-sl-list[data-tab="summaries"]');
    if (!list) return;
    list.innerHTML = '';
    // newest first
    for (const s of [...deepScanSummaries].reverse()) {
      list.appendChild(buildSummaryItem(s));
    }
    updateScanLogCount(panel);
  });
}

function buildSummaryItem(s) {
  const item = document.createElement('div');
  item.className = 'ljm-sl-summary-item';
  const dt = new Date(s.timestamp);
  const dateStr = isNaN(dt.getTime()) ? '' : dt.toLocaleString('he-IL', {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
  });
  const durSec = s.durationMs ? (s.durationMs / 1000).toFixed(1) : null;
  item.innerHTML = `
    <div class="ljm-sl-summary-head">
      <span class="ljm-sl-summary-when">${escapeHtml(dateStr)}</span>
      ${durSec ? `<span class="ljm-sl-summary-dur">⏱ ${escapeHtml(durSec)} ש'</span>` : ''}
    </div>
    <div class="ljm-sl-summary-stats">
      <div class="ljm-sl-stat">📊 סה"כ: <strong>${s.total}</strong></div>
      <div class="ljm-sl-stat ljm-stat-new">🆕 חדשות שנסרקו: <strong>${s.newScanned}</strong></div>
      <div class="ljm-sl-stat ljm-stat-skipped">⏭ נסרקו בעבר (דולג): <strong>${s.skipped}</strong></div>
      ${s.newMatch != null ? `<div class="ljm-sl-stat ljm-stat-match">✓ מתאימות: <strong>${s.newMatch}</strong></div>` : ''}
      ${s.newMaybe != null ? `<div class="ljm-sl-stat ljm-stat-maybe">? אולי: <strong>${s.newMaybe}</strong></div>` : ''}
      ${s.newNoMatch != null ? `<div class="ljm-sl-stat ljm-stat-no-match">✗ נדחו: <strong>${s.newNoMatch}</strong></div>` : ''}
      ${s.newError ? `<div class="ljm-sl-stat ljm-stat-error">⚠ שגיאות: <strong>${s.newError}</strong></div>` : ''}
    </div>
  `;
  return item;
}

// Persist a new summary and render it at the top of the summaries tab.
async function addScanSummary(summary) {
  summary.timestamp = summary.timestamp || new Date().toISOString();
  const { deepScanSummaries = [] } = await new Promise(r =>
    chrome.storage.local.get({ deepScanSummaries: [] }, r));
  deepScanSummaries.push(summary);
  deepScanSummaries.splice(0, Math.max(0, deepScanSummaries.length - 50)); // keep last 50
  await new Promise(r => chrome.storage.local.set({ deepScanSummaries }, r));

  const panel = ensureScanLogPanel();
  const list = panel.querySelector('.ljm-sl-list[data-tab="summaries"]');
  if (list) {
    list.insertBefore(buildSummaryItem(summary), list.firstChild);
  }
  // Switch to the summaries tab so the user immediately sees the result.
  switchScanLogTab('summaries');
  updateScanLogCount(panel);
}

// Add or update an entry in the unified scan-log panel.
// entry = { state, jobId, title, company, score, reasoning, isBlocked, job, result, idHint, linkHint, elapsedMs, category? }
// category: 'connections' routes the entry into the 📨 חיבורים tab; default 'scans' routes into 📋 משרות.
function addScanLogEntry(entry) {
  const panel = ensureScanLogPanel();
  const tab = entry.category === 'connections' ? 'connections' : 'scans';
  const list = panel.querySelector(`.ljm-sl-list[data-tab="${tab}"]`);
  if (!list) return;

  // Compute BOTH possible keys for this entry; lookup tries each so that an entry first
  // added with no jobId (e.g. via logRejectedJob) and later re-added with a jobId (or
  // vice versa) merges into a single row instead of creating a duplicate.
  // An explicit entry.dedupKey beats both — used for company-wide status rows
  // ("looking for dev N/M…") that don't have a per-person title/jobId.
  const explicitKey = entry.dedupKey ? 'k:' + entry.dedupKey : '';
  const idKey = entry.jobId ? 'id:' + entry.jobId : '';
  const t = (entry.title || '').toLowerCase().trim();
  const c = (entry.company || '').toLowerCase().trim();
  const tcKey = (t && c) ? 'tc:' + t + '|' + c : '';
  const primaryKey = explicitKey || idKey || tcKey || ('anon:' + Date.now() + ':' + Math.random());

  let item = null;
  if (explicitKey) item = list.querySelector(`[data-key-explicit="${CSS.escape(explicitKey)}"]`);
  if (!item && idKey) item = list.querySelector(`[data-key-id="${CSS.escape(idKey)}"]`);
  if (!item && tcKey) item = list.querySelector(`[data-key-tc="${CSS.escape(tcKey)}"]`);

  if (!item) {
    item = document.createElement('div');
    item.className = 'ljm-sl-item';
    if (list.firstChild) list.insertBefore(item, list.firstChild);
    else list.appendChild(item);
  } else {
    if (list.firstChild !== item) list.insertBefore(item, list.firstChild);
  }

  // Store BOTH keys so future lookups can match by either dimension.
  item.dataset.key = primaryKey;
  if (explicitKey) item.dataset.keyExplicit = explicitKey;
  if (idKey) item.dataset.keyId = idKey;
  if (tcKey) item.dataset.keyTc = tcKey;

  const state = entry.state;
  const isBlocked = !!entry.isBlocked;
  const verdictClass = isBlocked ? 'blocked' : state;
  const verdictText = isBlocked ? '🚫 מסומן' : ({
    loading: '⏳ Claude מעריך…',
    match: '✓ מתאים',
    maybe: '? אולי',
    'no-match': '✗ נדחה',
    error: '⚠ שגיאה'
  }[state] || state);

  const titleLine = `${escapeHtml(entry.title || '(ללא כותרת)')}${entry.company ? ' · ' + escapeHtml(entry.company) : ''}`;
  const reasonHtml = entry.reasoning
    ? `<div class="ljm-sl-reason"><bdi>${escapeHtml(entry.reasoning)}</bdi></div>` : '';
  const scoreHtml = (entry.score != null && state !== 'loading')
    ? `<span class="ljm-sl-score">ציון ${entry.score}</span>` : '';
  const elapsedHtml = entry.elapsedMs != null
    ? `<span class="ljm-sl-elapsed">· ${(entry.elapsedMs/1000).toFixed(1)} ש'</span>` : '';

  let actionsHtml = '';
  if (state === 'loading') {
    actionsHtml = '<span class="ljm-sl-spinner-row"><span class="ljm-ai-spinner"></span></span>';
  } else if (isBlocked) {
    actionsHtml = '<button class="ljm-sl-unblock" type="button">✓ בטל סימון</button>';
  } else if (state === 'match' || state === 'maybe') {
    actionsHtml = `
      <button class="ljm-sl-save" type="button">שמור לטבלה</button>
      <button class="ljm-sl-block" type="button" title="סמן כלא מתאימה">🚫</button>
      <span class="ljm-sl-status"></span>
    `;
  }

  item.className = `ljm-sl-item ljm-sl-${verdictClass}`;
  item.innerHTML = `
    <div class="ljm-sl-row1">
      <span class="ljm-sl-verdict">${verdictText}</span>
      ${scoreHtml}
      ${elapsedHtml}
      <button class="ljm-sl-item-remove" type="button" title="הסר מהרשימה">×</button>
    </div>
    <div class="ljm-sl-row2">${titleLine}</div>
    ${reasonHtml}
    ${actionsHtml ? `<div class="ljm-sl-actions">${actionsHtml}</div>` : ''}
  `;

  const saveBtn = item.querySelector('.ljm-sl-save');
  if (saveBtn && entry.job && entry.result) {
    saveBtn.addEventListener('click', async () => {
      const ok = await saveJob(entry.job, entry.result, entry.idHint, entry.linkHint);
      const statusEl = item.querySelector('.ljm-sl-status');
      if (statusEl) {
        statusEl.textContent = ok ? '✓ נשמר' : '· כבר שמור';
        setTimeout(() => { statusEl.textContent = ''; }, 1500);
      }
    });
  }
  const blockBtn = item.querySelector('.ljm-sl-block');
  if (blockBtn) {
    blockBtn.addEventListener('click', () => {
      setBlocked(entry.jobId || entry.idHint, true, () => {
        addScanLogEntry({ ...entry, isBlocked: true });
      });
    });
  }
  const unblockBtn = item.querySelector('.ljm-sl-unblock');
  if (unblockBtn) {
    unblockBtn.addEventListener('click', () => {
      setBlocked(entry.jobId || entry.idHint, false, () => {
        addScanLogEntry({ ...entry, isBlocked: false });
      });
    });
  }
  const removeBtn = item.querySelector('.ljm-sl-item-remove');
  if (removeBtn) {
    removeBtn.addEventListener('click', () => {
      item.remove();
      updateScanLogCount(panel);
    });
  }

  updateScanLogCount(panel);
}

// Backwards-compatible wrapper — many call sites still use renderBadge.
// Routes everything into the unified scan-log panel on the right.
function renderBadge(result, job, idHint, linkHint) {
  const id = idHint || getJobId();
  chrome.storage.local.get({ blockedJobIds: [] }, ({ blockedJobIds }) => {
    const isBlocked = !!(id && blockedJobIds.includes(id));
    addScanLogEntry({
      state: result.verdict,
      jobId: id || '',
      title: job.title || '',
      company: job.company || '',
      score: result.score,
      reasoning: (Array.isArray(result.reasons) && result.reasons[0]) ? result.reasons[0] : '',
      isBlocked,
      job, result, idHint, linkHint
    });
  });
}

function setBlocked(id, blocked, callback) {
  if (!id) { if (callback) callback(); return; }
  chrome.storage.local.get({ blockedJobIds: [], savedJobs: [] }, (data) => {
    let { blockedJobIds, savedJobs } = data;
    blockedJobIds = blockedJobIds.filter(x => x !== id);
    let toSet = { blockedJobIds };
    if (blocked) {
      blockedJobIds.push(id);
      // Also remove from savedJobs so it doesn't sit there marked as match
      const filtered = savedJobs.filter(j => j.id !== id);
      if (filtered.length !== savedJobs.length) toSet.savedJobs = filtered;
    }
    chrome.storage.local.set(toSet, () => {
      console.log('[LJM]', blocked ? 'blocked' : 'unblocked', id);
      if (callback) callback();
    });
  });
}

async function saveJob(job, result, jobIdHint, linkHint, aiSummary) {
  const id = jobIdHint || getJobId() || (job.title + '|' + job.company);
  const record = {
    id,
    title: job.title || '',
    company: job.company || '',
    companyLink: job.companyLink || '',
    description: (job.description || '').slice(0, 2000),
    link: linkHint || getJobLink(),
    postedAt: job.postedAt || '',
    postedAtTs: (typeof job.postedAtTs === 'number') ? job.postedAtTs : null,
    postedAtReposted: !!job.postedAtReposted,
    score: result.score,
    verdict: result.verdict,
    savedAt: new Date().toISOString()
  };
  if (aiSummary) record.aiSummary = aiSummary;
  return new Promise(resolve => {
    chrome.storage.local.get({ savedJobs: [] }, ({ savedJobs }) => {
      // Find existing — first by id, then fall back to aggressive (title, company) dedup key.
      // Try both the record's title (from right panel) and the job parameter's title
      // (might differ if caller passed card-list title separately).
      let existingIdx = savedJobs.findIndex(j => j.id === id);
      if (existingIdx === -1 && record.title && record.company) {
        const candidates = [aggressiveDedupKey(record.title, record.company)];
        if (job && job.title && job.company) {
          const altKey = aggressiveDedupKey(job.title, job.company);
          if (!candidates.includes(altKey)) candidates.push(altKey);
        }
        for (const key of candidates) {
          existingIdx = savedJobs.findIndex(j => aggressiveDedupKey(j.title, j.company) === key);
          if (existingIdx !== -1) break;
        }
      }

      if (existingIdx === -1) {
        savedJobs.unshift(record);
        chrome.storage.local.set({ savedJobs }, () => {
          console.log('[LJM] saved job', id);
          resolve(true);
        });
        return;
      }

      const existing = savedJobs[existingIdx];
      let changed = false;
      // If the existing record has a synthetic id but the new save has a real one, upgrade.
      const existingIsSynth = String(existing.id || '').startsWith('syn:');
      const newIsSynth = String(id).startsWith('syn:');
      if (existingIsSynth && !newIsSynth) {
        existing.id = id;
        changed = true;
      }
      for (const key of ['title', 'company', 'companyLink', 'description', 'link', 'postedAt']) {
        if (!existing[key] && record[key]) {
          existing[key] = record[key];
          changed = true;
        } else if (key === 'companyLink' && record[key] && existing[key]
                   && /\/search\/results\/companies\//.test(existing[key])
                   && !/\/search\/results\/companies\//.test(record[key])) {
          existing[key] = record[key];
          changed = true;
        }
        // NOTE: `postedAt` and `postedAtTs` are NOT refreshed when the
        // existing record already has a value. The display ages naturally
        // from the stored absolute timestamp. Refreshing per-visit caused
        // popup re-render thrashing (postedAtTs drifts seconds-per-tick).
      }
      // First-capture only — legacy records that have postedAt but no Ts/Reposted
      // yet still get filled. After that they're stable.
      if (typeof record.postedAtTs === 'number' && typeof existing.postedAtTs !== 'number') {
        existing.postedAtTs = record.postedAtTs;
        changed = true;
      }
      if (typeof record.postedAtReposted === 'boolean' && typeof existing.postedAtReposted !== 'boolean') {
        existing.postedAtReposted = record.postedAtReposted;
        changed = true;
      }
      // When the new save has a real description (single-job extractor), prefer its verdict/score.
      if (record.description && !existing.description) {
        if (existing.verdict !== record.verdict || existing.score !== record.score) {
          existing.verdict = record.verdict;
          existing.score = record.score;
          changed = true;
        }
      }
      // Attach AI summary if provided and not already set.
      if (aiSummary && !existing.aiSummary) {
        existing.aiSummary = aiSummary;
        // The AI verdict is authoritative — adopt it on this update too.
        if (existing.verdict !== record.verdict || existing.score !== record.score) {
          existing.verdict = record.verdict;
          existing.score = record.score;
        }
        changed = true;
      }
      if (changed) {
        chrome.storage.local.set({ savedJobs }, () => {
          console.log('[LJM] updated existing job', existing.id);
          resolve(true);
        });
      } else {
        resolve(false);
      }
    });
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

// Per-job AI status. Routed through the unified scan-log panel.
// loading state needs job context to render a meaningful row.
let _currentLoadingEntry = null;
function setBadgeAiStatusForJob(state, { job, jobIdHint, linkHint, text, elapsedMs }) {
  const id = jobIdHint || getJobId();
  if (state === 'loading') {
    _currentLoadingEntry = {
      state: 'loading',
      jobId: id || '',
      title: (job && job.title) || '',
      company: (job && job.company) || '',
      idHint: jobIdHint,
      linkHint
    };
    addScanLogEntry(_currentLoadingEntry);
    console.log('[LJM] AI status: loading', _currentLoadingEntry.title);
  } else if (state === 'error') {
    addScanLogEntry({
      state: 'error',
      jobId: id || '',
      title: (job && job.title) || '',
      company: (job && job.company) || '',
      reasoning: text || '⚠ שגיאת AI'
    });
    console.log('[LJM] AI status: error', text);
  }
  // 'done' state is implicit — the next addScanLogEntry call with the final verdict
  // replaces the loading entry in place (same key).
}

// Backwards-compatible thin wrapper for the old API (no job context).
function setBadgeAiStatus(state, text) {
  if (state === 'loading' && _currentLoadingEntry) return; // already shown
  if (state === 'done') return; // handled implicitly by replacement
  console.log('[LJM] AI status (legacy):', state, text || '');
}

function showLoadingBadge() {
  if (!isTopFrame || isMessagingPage() || isNotificationsPage() || isMyNetworkPage() || isCompanyPeoplePage() || isProfilePage() || isCompanyMainPage() || isMutualConnsSearchPage()) return;
  // Pre-create the unified scan-log panel so the user immediately sees the extension is active.
  ensureScanLogPanel();
}

const isTopFrame = window.top === window.self;
let lastFingerprint = '';

// Global "pause scanning" switch. When true, analyze() short-circuits the
// job-extraction path (extractJob/handleJob/decorateJobList/deep-scan) so the
// scan log stops getting new entries — regardless of which page the user is on.
// Other automatic behaviors (message detection, connection-acceptance
// notifications, refresh flows triggered by user intent) keep working.
// Persisted in chrome.storage.local.scanPaused so it survives navigation.
let _scanPaused = false;
chrome.storage.local.get({ scanPaused: false }, ({ scanPaused }) => {
  _scanPaused = !!scanPaused;
  // Reflect initial state into the panel (if it has already been created).
  if (typeof updateScanPauseButton === 'function') updateScanPauseButton();
});
chrome.storage.onChanged.addListener(changes => {
  if (changes.scanPaused) {
    _scanPaused = !!changes.scanPaused.newValue;
    if (typeof updateScanPauseButton === 'function') updateScanPauseButton();
  }
});

// Refresh time-sensitive metadata on a saved or rejected job (postedAt,
// companyLink, link) every time the user views the page — even on revisits
// where handleJob would otherwise early-return on the fingerprint guard or
// on the "already in rejected cache" guard. Idempotent: writes to storage
// only when there's an actual delta. Updates BOTH savedJobs and
// rejectedJobsCache so the matched-jobs table AND the rejected-jobs table
// both stay current.
async function refreshSavedJobMetadata(job, jobIdHint, linkHint) {
  if (!job) return;
  if (!job.postedAt && !job.companyLink) return; // nothing to write
  try {
    const id = jobIdHint || getJobId();
    const aggKey = (typeof aggressiveDedupKey === 'function')
      ? aggressiveDedupKey(job.title || '', job.company || '')
      : null;
    const linkNow = linkHint || getJobLink();
    const { savedJobs, rejectedJobsCache } = await new Promise(r =>
      chrome.storage.local.get({ savedJobs: [], rejectedJobsCache: [] }, r));
    const writes = {};

    // savedJobs match — by id, then by aggressive title+company key.
    const sIdx = savedJobs.findIndex(j => {
      if (id && String(j.id) === String(id)) return true;
      if (aggKey && aggressiveDedupKey(j.title, j.company) === aggKey) return true;
      return false;
    });
    if (sIdx >= 0) {
      const existing = savedJobs[sIdx];
      const u = {};
      // NOTE: postedAt / postedAtTs / postedAtReposted are NOT refreshed
      // on every page visit anymore. They drifted by a few seconds every
      // analyze() tick (postedAtTs = Date.now() - relativeMs), which made
      // the popup re-render constantly ("jumping"). The display ages
      // automatically anyway — `_formatRelativeAgo(postedAtTs)` in the
      // popup computes the fresh "X hours ago" from the unchanging stored
      // timestamp. The original value is captured by saveJob() at first
      // save; that's enough. If you ever need to re-scrape postedAt for
      // a stored job, do it from saveJob (e.g., via re-evaluation), not
      // here from the per-tick refreshSavedJobMetadata.
      if (job.companyLink && !existing.companyLink) u.companyLink = job.companyLink;
      if (linkNow && !existing.link) u.link = linkNow;
      if (Object.keys(u).length > 0) {
        Object.assign(savedJobs[sIdx], u);
        writes.savedJobs = savedJobs;
        console.log('[LJM] refreshed saved-job metadata', existing.id, u);
      }
    }

    // rejectedJobsCache match — by jobId, then by aggKey (rejectedJobsCache
    // entries store aggKey directly; fall back to recomputing).
    const rIdx = rejectedJobsCache.findIndex(r => {
      if (id && r.jobId && String(r.jobId) === String(id)) return true;
      if (aggKey) {
        const key = r.aggKey || (r.title && r.company ? aggressiveDedupKey(r.title, r.company) : '');
        if (key && key === aggKey) return true;
      }
      return false;
    });
    if (rIdx >= 0) {
      const existing = rejectedJobsCache[rIdx];
      const u = {};
      // Same as the savedJobs branch — postedAt/Ts/Reposted are NOT
      // refreshed per analyze() tick. Display ages naturally from the
      // stored timestamp.
      if (job.companyLink && !existing.companyLink) u.companyLink = job.companyLink;
      if (linkNow && !existing.link) u.link = linkNow;
      if (Object.keys(u).length > 0) {
        Object.assign(rejectedJobsCache[rIdx], u);
        writes.rejectedJobsCache = rejectedJobsCache;
        console.log('[LJM] refreshed rejected-job metadata', existing.jobId || existing.title, u);
      }
    }

    if (Object.keys(writes).length === 0) return;
    chrome.storage.local.set(writes);
  } catch (e) {
    console.warn('[LJM] refreshSavedJobMetadata failed', e);
  }
}

async function handleJob(job, result, jobIdHint, linkHint) {
  // Always refresh time-sensitive metadata FIRST — runs even when the
  // fingerprint guard below early-returns. This is how "postedAt" goes from
  // "2 weeks ago" to "1 week ago" / "3 weeks ago" as the posting ages.
  refreshSavedJobMetadata(job, jobIdHint, linkHint);

  const fp = (job.title || '') + '|' + (job.description || '').slice(0, 200);
  if (fp === lastFingerprint) return;
  lastFingerprint = fp;
  console.log('[LJM] handling job', { verdict: result.verdict, score: result.score });

  // Don't double-evaluate during deep-scan — that flow already drives the panel itself.
  // Returning BEFORE renderBadge prevents a flicker (local-scoring entry briefly visible
  // before deep-scan replaces it with its own loading row).
  if (deepScanInProgress) return;

  // Render local-scoring badge immediately so the user sees something while AI thinks.
  renderBadge(result, job, jobIdHint, linkHint);

  const id = jobIdHint || getJobId();

  // Respect blocked list — same as before, no save and no AI call.
  const { blockedJobIds } = await new Promise(r => chrome.storage.local.get({ blockedJobIds: [] }, r));
  if (id && blockedJobIds.includes(id)) {
    console.log('[LJM] skipping — job is blocked', id);
    return;
  }

  // Try AI evaluation if configured + we have a real description.
  const hasAi = !!(typeof window !== 'undefined' && window.LJM_agent && window.LJM_agent.evaluateAndSummarizeJob);
  const aiSettings = hasAi ? await loadAiSettingsFromContent() : null;
  const canUseAi = !!(aiSettings && aiSettings.apiKey && job.description && job.description.length > 100);

  if (canUseAi) {
    // Skip the AI call if we already have an aiSummary for this job (same id OR same title+company).
    const { savedJobs } = await new Promise(r => chrome.storage.local.get({ savedJobs: [] }, r));
    const aggKey = (typeof aggressiveDedupKey === 'function')
      ? aggressiveDedupKey(job.title || '', job.company || '')
      : null;
    const cached = savedJobs.find(j => {
      if (id && j.id === id && j.aiSummary) return true;
      if (aggKey && j.aiSummary && aggressiveDedupKey(j.title, j.company) === aggKey) return true;
      return false;
    });
    if (cached) {
      // Re-render badge with cached AI verdict so the user sees the smarter assessment.
      const cachedResult = {
        verdict: cached.verdict,
        score: cached.score,
        reasons: [(cached.aiSummary && cached.aiSummary.personalNotes) || (cached.aiSummary && cached.aiSummary.roleSummary) || '']
      };
      renderBadge(cachedResult, job, jobIdHint, linkHint);
      console.log('[LJM] using cached AI evaluation for', job.title);
      // Even when skipping the AI call, refresh time-sensitive metadata on the
      // existing record. Specifically: postedAt (the "X weeks ago" string)
      // ages between visits, so re-write it whenever we have a fresher value.
      // Also fill companyLink / link if they were empty on the cached record.
      if (job.postedAt || job.companyLink || (linkHint || getJobLink())) {
        const updates = {};
        if (job.postedAt && cached.postedAt !== job.postedAt) updates.postedAt = job.postedAt;
        if (job.companyLink && !cached.companyLink) updates.companyLink = job.companyLink;
        const linkNow = linkHint || getJobLink();
        if (linkNow && !cached.link) updates.link = linkNow;
        if (Object.keys(updates).length > 0) {
          const idx = savedJobs.findIndex(j => j === cached);
          if (idx >= 0) {
            Object.assign(savedJobs[idx], updates);
            chrome.storage.local.set({ savedJobs }, () => {
              console.log('[LJM] refreshed cached job metadata', updates);
            });
          }
        }
      }
      return;
    }

    // Also check rejected-cache so we don't re-query AI for jobs already known to be no-match.
    const cachedReject = await findInRejectedCache({ jobId: id, title: job.title, company: job.company });
    if (cachedReject) {
      console.log('[LJM] already in rejected cache:', job.title, '—', cachedReject.reasoning);
      // Surface this in the unified panel so the user sees why it was rejected previously.
      addScanLogEntry({
        state: 'no-match',
        jobId: id || '',
        title: job.title || '',
        company: job.company || '',
        reasoning: '(מהמטמון) ' + (cachedReject.reasoning || '')
      });
      return;
    }

    setBadgeAiStatusForJob('loading', { job, jobIdHint, linkHint });
    const aiStartTs = Date.now();
    try {
      const aiResult = await window.LJM_agent.evaluateAndSummarizeJob({
        description: job.description,
        userProfile: aiSettings.userProfile,
        apiKey: aiSettings.apiKey,
        model: aiSettings.model,
        agentMemory: aiSettings.agentMemory
      });
      const aiElapsedMs = Date.now() - aiStartTs;
      const verdictNorm = String(aiResult.verdict || '').toLowerCase().replace(/_/g, '-').trim();
      console.log('[LJM] AI verdict (single click):', verdictNorm, '|', job.title, '— reason:', aiResult.reasoning, '· took', aiElapsedMs + 'ms');

      const aiResultObj = {
        verdict: (verdictNorm === 'match' || verdictNorm === 'maybe' || verdictNorm === 'no-match') ? verdictNorm : 'maybe',
        score: typeof aiResult.score === 'number' ? aiResult.score : 5,
        reasons: [aiResult.reasoning || '']
      };
      const aiSummary = {
        yearsRequired: aiResult.yearsRequired || null,
        technologies: Array.isArray(aiResult.technologies) ? aiResult.technologies : [],
        roleSummary: aiResult.roleSummary || '',
        personalNotes: aiResult.personalNotes || '',
        generatedAt: new Date().toISOString(),
        model: aiSettings.model
      };

      // Render AI-informed entry in the unified panel — replaces the loading row.
      // Pass elapsedMs so the user sees how long Claude took.
      const id2 = jobIdHint || getJobId();
      chrome.storage.local.get({ blockedJobIds: [] }, ({ blockedJobIds }) => {
        const isBlocked = !!(id2 && blockedJobIds.includes(id2));
        addScanLogEntry({
          state: aiResultObj.verdict,
          jobId: id2 || '',
          title: job.title || '',
          company: job.company || '',
          score: aiResultObj.score,
          reasoning: aiResult.reasoning || aiResult.personalNotes || '',
          isBlocked,
          elapsedMs: aiElapsedMs,
          job, result: aiResultObj, idHint: jobIdHint, linkHint
        });
      });
      _currentLoadingEntry = null;

      if (aiResultObj.verdict === 'match' || aiResultObj.verdict === 'maybe') {
        const saved = await saveJob(job, aiResultObj, jobIdHint, linkHint, aiSummary);
        if (saved) console.log('[LJM] AI-saved', aiResultObj.verdict, job.title);
      } else {
        // no-match — already rendered in the unified panel via addScanLogEntry above
        // (do NOT call logRejectedJob here — it would add a duplicate entry).
        // Persist so we don't re-query AI for this same posting next time.
        await addToRejectedCache({
          jobId: id,
          title: job.title,
          company: job.company,
          reasoning: aiResult.reasoning,
          model: aiSettings.model,
          description: job.description,
          link: getJobLink(),
          companyLink: job.companyLink,
          postedAt: job.postedAt,
          postedAtTs: job.postedAtTs,
          postedAtReposted: job.postedAtReposted
        });
      }
      return;
    } catch (e) {
      console.warn('[LJM] AI evaluation failed — falling back to local scoring', e);
      setBadgeAiStatusForJob('error', { job, jobIdHint, linkHint, text: '⚠ שגיאת AI: ' + e.message });
      _currentLoadingEntry = null;
      // fall through to local save below
    }
  }

  // Local fallback (no API key, no description, or AI errored) — original behaviour.
  if (result.verdict === 'match') {
    saveJob(job, result, jobIdHint, linkHint).then(saved => {
      if (saved) console.log('[LJM] auto-saved match (local)');
    });
  }
}

// Deep query — traverses open shadow roots in addition to the regular DOM.
// LinkedIn's redesigned messaging widget lives inside a Shadow DOM web component,
// so a plain document.querySelectorAll can't see into it.
function deepQuerySelectorAll(selector, root) {
  const out = [];
  const visit = (r) => {
    try { r.querySelectorAll(selector).forEach(el => out.push(el)); } catch (_) {}
    const all = r.querySelectorAll ? r.querySelectorAll('*') : [];
    for (const el of all) {
      if (el.shadowRoot) visit(el.shadowRoot);
    }
  };
  visit(root || document);
  return out;
}

function deepGetAllElements(root) {
  const all = [];
  const visit = (r) => {
    const els = r.querySelectorAll ? r.querySelectorAll('*') : [];
    for (const el of els) {
      all.push(el);
      if (el.shadowRoot) visit(el.shadowRoot);
    }
  };
  visit(root || document);
  return all;
}

// Detect whether a conversation row has unread (new, not-yet-read) messages.
// LinkedIn marks unread rows in several overlapping ways: a CSS modifier like
// `--unread`, an aria-label containing "unread"/"new"/"לא נקרא", or a numeric
// badge/counter element. Match ANY of these — false positives are rare and
// (thanks to lastReplyPreview dedup) self-correct on the next scan.
function _isMessagingRowUnread(row) {
  if (!row) return false;
  // 1. CSS class on the row itself or any descendant — "unread" appears in
  //    LinkedIn's class modifier (e.g. msg-conversation-card--unread).
  const rowCls = (row.className || '').toString();
  if (/unread/i.test(rowCls)) return true;
  if (row.querySelector && row.querySelector('[class*="unread" i]')) return true;
  // 2. aria-label hint
  const aria = (row.getAttribute('aria-label') || '').toLowerCase();
  if (/unread|לא\s*נקרא|חדש/.test(aria)) return true;
  // 3. Numeric badge/counter (some skins render a pill with a count)
  const badge = row.querySelector && row.querySelector(
    '[class*="badge" i], [class*="notification-badge" i], [class*="unread-count" i]'
  );
  if (badge) {
    const t = (badge.innerText || badge.textContent || '').trim();
    if (t && /^\d+$/.test(t)) return true;
  }
  return false;
}

function extractMessagingActivity() {
  const results = [];

  // 1. Conversation rows — appears both on /messaging/ inbox AND in the overlay's collapsed list.
  //    Use deep query so we also see into shadow roots used by the redesigned LinkedIn UI.
  //    NOTE: we used to filter to "unread only" here, but that broke the
  //    expected behavior of 🔔 רענן when the user had already read the reply
  //    in LinkedIn (it stops being unread → never picked up). Now we scan
  //    EVERY visible conversation and rely on per-contact dedup:
  //    `lastReplyPreview` blocks re-processing the same message, and
  //    pushNotification's 7-day window blocks duplicate notifications.
  const rowSelectors = [
    'li.msg-conversation-listitem',
    '[class*="msg-conversation-listitem"]',
    '[class*="msg-conversation-card"]',
    'ul[class*="conversations-list"] li',
    'ul[class*="msg-conversations"] li'
  ];
  let rows = [];
  for (const sel of rowSelectors) {
    const list = deepQuerySelectorAll(sel);
    if (list.length) { rows = list; break; }
  }
  let unreadCount = 0;
  for (const row of rows) {
    const unread = _isMessagingRowUnread(row);
    if (unread) unreadCount++;
    const nameEl = row.querySelector(
      '[class*="msg-conversation-listitem__participant-names"], ' +
      '[class*="msg-conversation-card__participant-names"], ' +
      'h3, .truncate'
    );
    const previewEl = row.querySelector(
      '[class*="msg-conversation-card__message-snippet"], ' +
      '[class*="msg-conversation-listitem__message-snippet"], ' +
      '[class*="message-snippet"]'
    );
    const name = (nameEl && nameEl.innerText || '').trim();
    const preview = (previewEl && previewEl.innerText || '').trim();
    if (name) {
      const direction = detectMessageDirection(preview, name);
      results.push({ name, preview, direction, source: 'list', unread });
    }
  }
  if (rows.length > 0) {
    console.log('[LJM] messaging: ' + rows.length + ' rows · ' + unreadCount + ' unread (scanning all)');
  }

  // 2. Open chat bubbles in the floating overlay — legacy LinkedIn UI (deep search for shadow roots too)
  const bubbles = deepQuerySelectorAll(
    '[class*="msg-overlay-conversation-bubble"]:not([class*="list-bubble"])'
  );
  for (const bubble of bubbles) {
    const headerEl = bubble.querySelector(
      '[class*="conversation-bubble-header__title"], ' +
      '[class*="msg-overlay-bubble-header__title"], ' +
      'header h2, ' +
      'header [class*="title"]'
    );
    const name = (headerEl && headerEl.innerText || '').trim();
    if (!name) continue;

    const messages = bubble.querySelectorAll('[class*="msg-s-event-listitem"]');
    if (!messages.length) continue;
    const lastMsg = messages[messages.length - 1];
    const cls = lastMsg.className || '';
    // Only mark direction when we have a clear signal. Default to 'unknown'.
    let direction = 'unknown';
    if (/--other|--from-others/i.test(cls)) direction = 'in';
    else if (/--self|--from-self|--own/i.test(cls)) direction = 'out';

    results.push({ name, preview: '', direction, source: 'bubble' });
  }

  // 3. ARIA-label fallback for redesigned LinkedIn UI (class names are obfuscated like _71a222e9)
  const ariaSelectors = [
    '[role="dialog"][aria-label*="message" i]',
    '[role="dialog"][aria-label*="conversation" i]',
    '[role="dialog"][aria-label*="הודע"]',
    '[role="dialog"][aria-label*="שיח"]',
    'aside[aria-label*="messag" i]',
    'aside[aria-label*="conversation" i]',
    'section[aria-label*="conversation" i]',
    '[data-test-id*="messaging"]',
    '[data-test-id*="conversation"]'
  ];
  const ariaPanels = new Set();
  for (const sel of ariaSelectors) {
    try {
      deepQuerySelectorAll(sel).forEach(e => ariaPanels.add(e));
    } catch (_) { /* ignore bad selector */ }
  }
  for (const panel of ariaPanels) {
    const rect = panel.getBoundingClientRect();
    if (rect.width < 120 || rect.height < 120) continue; // too small to be a chat panel
    const nameEl = panel.querySelector('h1, h2, h3, [aria-level="2"], [aria-level="3"]');
    const name = (nameEl && nameEl.innerText || '').trim();
    if (!name || name.length < 2 || name.length > 80) continue;

    const messages = panel.querySelectorAll('li, [role="listitem"]');
    if (!messages.length) continue;
    const lastMsg = messages[messages.length - 1];
    const text = (lastMsg.innerText || '').trim();
    if (!text) continue;
    const direction = detectMessageDirection(text, name);
    results.push({ name, preview: text.slice(0, 80), direction, source: 'aria' });
  }

  // 4. Floating widget discovery — find the bottom-right floating messaging panel
  //    (works through shadow DOM on the redesigned LinkedIn UI).
  const widget = findFloatingMessagingWidget();
  if (widget) {
    // Deep search inside the widget root (which may itself be a shadow root or contain one)
    const widgetRoot = widget.shadowRoot || widget;
    const candidateRows = deepQuerySelectorAll('li, [role="listitem"], a[href*="/messaging/"]', widgetRoot);
    for (const row of candidateRows) {
      // Skip elements that are too small (icons/buttons)
      const rect = row.getBoundingClientRect();
      if (rect.height < 40) continue;

      const textLines = (row.innerText || '').split('\n').map(l => l.trim()).filter(Boolean);
      if (textLines.length < 1) continue;

      const name = textLines[0];
      if (!name || name.length < 2 || name.length > 80) continue;
      if (/^(messaging|הודעות|focused|other|search|new message|all messages)$/i.test(name)) continue;

      const preview = textLines.slice(1).join('\n');
      const direction = detectMessageDirection(preview, name);
      results.push({ name, preview: preview.slice(0, 100), direction, source: 'widget' });
    }
  }

  return results;
}

// Locate the floating messaging widget by CSS position + viewport anchor.
// Searches both the regular DOM and open shadow roots — the redesigned LinkedIn UI
// renders the widget inside a Shadow DOM web component.
function findFloatingMessagingWidget() {
  // Fast path: LinkedIn's modern UI uses recognizable hooks for the bottom-right
  // overlay even when class names are obfuscated. Try a few well-known selectors
  // first before falling back to the position-based heuristic.
  const fastHits = (typeof deepQuerySelectorAll === 'function')
    ? deepQuerySelectorAll(
        '#msg-overlay, aside#msg-overlay, ' +
        '[id*="msg-overlay" i], [class*="msg-overlay" i], ' +
        'aside[aria-label="Messaging" i], aside[aria-label*="messaging" i]'
      )
    : [];
  for (const el of fastHits) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return el;
  }

  const vh = window.innerHeight;
  const vw = window.innerWidth;
  let best = null;
  let bestArea = Infinity;

  // Get all elements including those inside shadow roots
  const all = deepGetAllElements();
  for (const el of all) {
    if (!el.tagName) continue;
    const tag = el.tagName.toLowerCase();
    if (!['div', 'aside', 'section', 'header'].includes(tag)) continue;

    let cs;
    try { cs = getComputedStyle(el); } catch (_) { continue; }
    if (!/fixed|sticky|absolute/.test(cs.position)) continue;

    const r = el.getBoundingClientRect();
    if (r.width < 200 || r.width > 800) continue;
    if (r.height < 30) continue;
    // Loosened: was bottom > vh - 250. Sometimes the widget sits a bit higher.
    if (r.bottom < vh - 400 || r.bottom > vh + 100) continue;
    if (r.right < vw * 0.4) continue;

    const area = r.width * r.height;
    if (area < bestArea) {
      bestArea = area;
      best = el;
    }
  }
  return best;
}

// Append a notification record to chrome.storage.local.notifications. The popup's
// new "🔔 התראות" tab displays these. Dedup: ignores duplicates of same type +
// contact within the last 7 days (prevents spam from analyze* running every tick).
// Returns `true` if a notification was actually appended, `false` if it was
// deduplicated (no-op).
async function pushNotification({ type, contactName, companyName, profileUrl, photoUrl, msg, replyKind }) {
  if (!type || !contactName) return false;
  return new Promise(resolve => {
    chrome.storage.local.get({ notifications: [] }, ({ notifications }) => {
      const list = Array.isArray(notifications) ? notifications : [];
      const now = Date.now();
      const dupWindow = 7 * 24 * 60 * 60 * 1000;
      const targetName = (contactName || '').toLowerCase().trim();
      const targetCompany = (companyName || '').toLowerCase().trim();
      // Normalize preview text — collapse whitespace + trim — so LinkedIn's
      // occasional render-time differences (e.g. extra newline) don't break
      // the dedup match for the SAME message.
      const normMsg = (s) => (s || '').replace(/\s+/g, ' ').trim();
      const targetMsg = normMsg(msg);
      const isDupe = list.some(n =>
        n.type === type &&
        (n.contactName || '').toLowerCase().trim() === targetName &&
        (n.companyName || '').toLowerCase().trim() === targetCompany &&
        (now - n.ts) < dupWindow &&
        // For message_received, distinct preview text = distinct event.
        // Bob's "hey thanks" Monday and Bob's "let's chat?" Tuesday are
        // both real notifications even though sender/company match.
        // Other types (connect_accepted) keep the original behavior —
        // a person only accepts your invitation once, so name+company is
        // a sufficient dedup key.
        (type !== 'message_received' || normMsg(n.msg) === targetMsg)
      );
      if (isDupe) { resolve(false); return; }
      list.push({
        id: now + '-' + Math.random().toString(36).slice(2, 7),
        ts: now,
        type,
        contactName: contactName || '',
        companyName: companyName || '',
        profileUrl: profileUrl || '',
        photoUrl: photoUrl || '',
        msg: msg || '',
        replyKind: replyKind || '',
        seen: false
      });
      // Keep last 200
      const trimmed = list.slice(Math.max(0, list.length - 200));
      console.log('[LJM] notification pushed:', type, contactName, '@', companyName);
      chrome.storage.local.set({ notifications: trimmed }, () => resolve(true));
    });
  });
}

// ============================================================
// Telegram push-approval flow — when a connection is accepted AND the
// company has a saved matching job, draft an outreach message, push it
// to the user's phone via Telegram, store a pending entry keyed by a
// unique pendingId so the polling loop (below) can dispatch the user's
// tap on ✓/✗ back into the messaging widget.
// ============================================================

// In-memory dedup so two near-simultaneous analyzeConnections/Notifications
// don't both fire the draft+send for the same contact within one minute.
const _enqueueTelegramSeen = new Map(); // key = contactName|company → ts

// Persist a draft outreach message on a specific contact (name + company match).
// Used by: enqueueTelegramApproval (initial AI draft), the 🔄 regen handler,
// and the reply-edit handler — so the popup's draft panel and the Telegram
// bubble stay in sync via the single source of truth: c.draftMessage.
//
// Match scope: (name, company) pair. If the same person is tracked under
// multiple companies, each has its own draft (different jobs → different
// outreach).
// Mark/unmark a contact as "draft rejected" — the user dismissed the AI proposal
// for them. Future /refresh runs skip this contact entirely. Surfaced in the
// popup with a visual indicator + a "↶ שחזר" button to undo.
async function markContactDraftRejected(contactName, companyName, rejected) {
  if (!contactName || !companyName) return;
  const { companyContacts = {} } = await new Promise(r =>
    chrome.storage.local.get({ companyContacts: {} }, r));
  const list = companyContacts[companyName];
  if (!Array.isArray(list) || !list.length) return;
  const target = typeof normalizeName === 'function'
    ? normalizeName(contactName) : contactName.toLowerCase().trim();
  let touched = false;
  for (const c of list) {
    if (!c || !c.name) continue;
    const cn = typeof normalizeName === 'function'
      ? normalizeName(c.name) : c.name.toLowerCase().trim();
    const match = typeof fuzzyMatchName === 'function'
      ? fuzzyMatchName(target, cn) : (cn === target);
    if (!match) continue;
    if (!!c.draftRejected !== !!rejected) {
      c.draftRejected = !!rejected;
      c.draftRejectedAt = rejected ? new Date().toISOString() : null;
      touched = true;
    }
  }
  if (touched) await new Promise(r => chrome.storage.local.set({ companyContacts }, r));
}

// Mark a contact as "skipped" — temporary (24h). The /refresh follow-up sort
// pushes skipped contacts to the END of the queue so the next call surfaces a
// DIFFERENT person. Skipped contacts come back after 24h or after all other
// candidates are exhausted.
//
// Also increments `skipCount` so the sort can break ties by "least-skipped
// first" — otherwise when ALL candidates are skipped, the FIRST in the list
// keeps reappearing on every skip-and-refresh cycle.
async function markContactSkipped(contactName, companyName) {
  if (!contactName || !companyName) return;
  const { companyContacts = {} } = await new Promise(r =>
    chrome.storage.local.get({ companyContacts: {} }, r));
  const list = companyContacts[companyName];
  if (!Array.isArray(list) || !list.length) return;
  const target = typeof normalizeName === 'function'
    ? normalizeName(contactName) : contactName.toLowerCase().trim();
  let touched = false;
  for (const c of list) {
    if (!c || !c.name) continue;
    const cn = typeof normalizeName === 'function'
      ? normalizeName(c.name) : c.name.toLowerCase().trim();
    const match = typeof fuzzyMatchName === 'function'
      ? fuzzyMatchName(target, cn) : (cn === target);
    if (!match) continue;
    c.lastSkippedAt = Date.now();
    c.skipCount = (c.skipCount || 0) + 1;
    touched = true;
  }
  if (touched) await new Promise(r => chrome.storage.local.set({ companyContacts }, r));
}

async function updateContactDraftMessage(contactName, companyName, newDraft) {
  if (!contactName || !companyName) return;
  const { companyContacts = {} } = await new Promise(r =>
    chrome.storage.local.get({ companyContacts: {} }, r));
  const list = companyContacts[companyName];
  if (!Array.isArray(list) || !list.length) return;
  const target = typeof normalizeName === 'function'
    ? normalizeName(contactName) : contactName.toLowerCase().trim();
  let touched = false;
  for (const c of list) {
    if (!c || !c.name) continue;
    const cn = typeof normalizeName === 'function'
      ? normalizeName(c.name) : c.name.toLowerCase().trim();
    const match = typeof fuzzyMatchName === 'function'
      ? fuzzyMatchName(target, cn) : (cn === target);
    if (!match) continue;
    if (c.draftMessage !== newDraft) {
      c.draftMessage = newDraft;
      c.draftMessageUpdatedAt = new Date().toISOString();
      touched = true;
    }
  }
  if (touched) await new Promise(r => chrome.storage.local.set({ companyContacts }, r));
}

async function enqueueTelegramApproval(contact, companyName, options) {
  if (!isTopFrame) return { ok: false, error: 'not-top-frame' };
  const bypassDedup = !!(options && options.bypassDedup);
  try {
    const settings = await new Promise(r => chrome.storage.local.get({
      telegramSettings: { botToken: '', chatId: '', enabled: false }
    }, r));
    const ts = settings.telegramSettings || {};
    if (!ts.enabled || !ts.botToken || !ts.chatId) {
      return { ok: false, error: 'telegram-disabled' };
    }

    if (!contact || !contact.name) return { ok: false, error: 'missing-contact-name' };
    const dupKey = (contact.name || '').toLowerCase().trim() + '|' +
                   (companyName || '').toLowerCase().trim();
    const now = Date.now();
    if (!bypassDedup) {
      const lastSent = _enqueueTelegramSeen.get(dupKey);
      if (lastSent && (now - lastSent) < 60_000) {
        return { ok: false, error: 'dedup-recent' };
      }
    }
    _enqueueTelegramSeen.set(dupKey, now);

    // Find the most relevant saved job at this company — prefer match → maybe → any.
    const { savedJobs = [] } = await new Promise(r =>
      chrome.storage.local.get({ savedJobs: [] }, r));
    const companyJobs = savedJobs.filter(j =>
      (j.company || '').trim().toLowerCase() === (companyName || '').trim().toLowerCase()
    );
    const job = companyJobs.find(j => j.verdict === 'match')
      || companyJobs.find(j => j.verdict === 'maybe')
      || companyJobs[0];
    if (!job) {
      console.log('[LJM] telegram: no saved job for', companyName, '— skipping push');
      return { ok: false, error: 'no-job-for-company' };
    }

    if (!window.LJM_agent || !window.LJM_agent.draftOutreachMessage || !window.LJM_agent.telegramSend) {
      console.warn('[LJM] telegram: agent.js not loaded');
      return { ok: false, error: 'agent-not-loaded' };
    }

    // Prefer a previously-saved draft (edited in popup OR sent before via Telegram).
    // Only call Claude if there isn't one yet — saves API cost AND keeps the
    // user's manual edits authoritative.
    const { companyContacts = {} } = await new Promise(r =>
      chrome.storage.local.get({ companyContacts: {} }, r));
    const liveList = companyContacts[companyName] || [];
    const liveContact = liveList.find(c =>
      c && c.name && (typeof fuzzyMatchName === 'function'
        ? fuzzyMatchName(normalizeName(c.name), normalizeName(contact.name))
        : c.name.toLowerCase().trim() === (contact.name || '').toLowerCase().trim())
    );

    let messageText = liveContact && liveContact.draftMessage ? liveContact.draftMessage : '';
    if (messageText) {
      console.log('[LJM] telegram: reusing stored draft for', contact.name, '@', companyName);
    } else {
      const ai = await loadAiSettingsFromContent();
      if (!ai.apiKey) {
        console.warn('[LJM] telegram: no API key — cannot draft message');
        return { ok: false, error: 'no-api-key' };
      }
      const { messageAgentMemory = { chatHistory: [] } } = await new Promise(r =>
        chrome.storage.local.get({ messageAgentMemory: { chatHistory: [] } }, r));
      console.log('[LJM] telegram: drafting NEW message for', contact.name, '@', companyName);
      try {
        messageText = await window.LJM_agent.draftOutreachMessage({
          contact,
          job,
          userProfile: ai.userProfile,
          apiKey: ai.apiKey,
          model: ai.model,
          agentMemory: ai.agentMemory,
          messageAgentMemory
        });
      } catch (e) {
        console.warn('[LJM] telegram: draftOutreachMessage failed:', e.message);
        return { ok: false, error: 'claude-draft-failed: ' + e.message };
      }
      if (!messageText) return { ok: false, error: 'claude-returned-empty' };
      // Persist the freshly-generated draft to the contact for future reuse.
      await updateContactDraftMessage(contact.name, companyName, messageText);
    }

    // Generate a short unique pendingId so callback_data fits Telegram's 64-byte limit.
    const pendingId = 'p' + now.toString(36) + '-' + Math.random().toString(36).slice(2, 7);

    // Build an entry shape so we can reuse buildApprovalBubbleText (same code
    // path as regen/reply-edit). pickType + acceptedAt + remainingCount come
    // from the caller (analyzeConnections single-shot) so the bubble's
    // header can distinguish "new acceptance" from "follow-up reminder"
    // and include the "N remaining" hint inline (replaces the separate
    // summary message that used to be sent after the bubble).
    const tempEntry = {
      contactName: contact.name,
      companyName: companyName || '',
      message: messageText,
      jobId: job.id || '',
      jobTitle: job.title || '',
      kind: 'approval',
      pickType: (options && options.pickType) || 'new-acceptance',
      acceptedAt: (options && options.acceptedAt) || '',
      remainingCount: (options && typeof options.remainingCount === 'number')
        ? options.remainingCount : 0
    };
    const fullText = buildApprovalBubbleText(tempEntry);
    const inlineKeyboard = buildApprovalKeyboard(pendingId, messageText);

    // Try HTML first (for the <pre> copy icon). If Telegram rejects (e.g.
    // bad entity, unsupported tag) — fall back to plain text WITHOUT <pre>
    // so the bubble still reaches the user. Better some bubble than none.
    let sent;
    let lastSendError = '';
    try {
      sent = await window.LJM_agent.telegramSend({
        botToken: ts.botToken,
        chatId: ts.chatId,
        text: fullText,
        inlineKeyboard,
        parseMode: 'HTML' // required for the <pre> code-block copy icon to render
      });
    } catch (e) {
      lastSendError = e.message || String(e);
      console.warn('[LJM] telegram: HTML send failed, retrying as plain text:', lastSendError);
      // Build plain version: strip <pre> wrapping + un-escape entities so
      // the message renders as normal Hebrew text (no monospace, no copy icon
      // but the bubble does appear).
      const plainHeader = `🤝 ${contact.name} מ-${companyName} החזיר/ה לך חיבור!\nמשרה: ${job.title || '(ללא כותרת)'}\n\nהנה הודעה מוצעת:`;
      const plainEditHint = '💡 לעריכה: ענה (Reply) להודעה זאת עם הטקסט החדש.';
      const plainText = `${plainHeader}\n\n────────────\n${messageText}\n────────────\n\n${plainEditHint}`;
      try {
        sent = await window.LJM_agent.telegramSend({
          botToken: ts.botToken,
          chatId: ts.chatId,
          text: plainText,
          inlineKeyboard
        });
      } catch (e2) {
        console.warn('[LJM] telegram: plain-text send ALSO failed:', e2.message);
        return { ok: false, error: 'telegram-send-failed: ' + (e2.message || lastSendError) };
      }
    }
    if (!sent || !sent.message_id) {
      return { ok: false, error: 'no-message-id-returned' };
    }

    // Store the proposal — the poller looks this up by pendingId when the user taps.
    const { pendingTelegramApprovals = {} } = await new Promise(r =>
      chrome.storage.local.get({ pendingTelegramApprovals: {} }, r));
    pendingTelegramApprovals[pendingId] = {
      contactName: contact.name,
      profileUrl: contact.profileUrl || '',
      photoUrl: contact.photoUrl || '',
      companyName: companyName || '',
      jobId: job.id || '',
      jobTitle: job.title || '', // needed by buildApprovalBubbleText on regen/edit
      message: messageText,
      telegramMessageId: sent.message_id,
      status: 'awaiting',
      // Context for bubble re-rendering (edit / status updates)
      pickType: tempEntry.pickType,
      acceptedAt: tempEntry.acceptedAt,
      remainingCount: tempEntry.remainingCount,
      ts: now
    };
    await new Promise(r => chrome.storage.local.set({ pendingTelegramApprovals }, r));
    console.log('[LJM] telegram: pushed approval', pendingId, '· tg msg_id=' + sent.message_id);
    return { ok: true, telegramMessageId: sent.message_id, pendingId };
  } catch (e) {
    console.warn('[LJM] enqueueTelegramApproval unexpected error:', e);
    return { ok: false, error: 'unexpected: ' + (e && e.message || e) };
  }
}

function analyzeMessaging() {
  // Run in any frame (top OR iframe) — LinkedIn's redesigned UI sometimes renders the
  // floating messaging widget inside an iframe that covers the viewport.
  const rows = extractMessagingActivity();
  if (!rows.length) return; // silent — no overlay/inbox visible on this page
  chrome.storage.local.get({ companyContacts: {}, savedJobs: [] }, ({ companyContacts, savedJobs }) => {
    let changed = false;
    for (const row of rows) {
      const target = normalizeName(row.name);
      if (!target) continue;
      let targetStatusKey;
      if (row.direction === 'out') targetStatusKey = 'messageSent';
      else if (row.direction === 'in') targetStatusKey = 'messageReplied';
      else continue;
      // Update EVERY matching contact across all companies (same person may appear
      // as a contact at multiple companies the user is tracking).
      for (const [company, list] of Object.entries(companyContacts)) {
        for (let i = 0; i < list.length; i++) {
          const c = list[i];
          if (!fuzzyMatchName(target, normalizeName(c.name))) continue;
          if (!c.status) {
            c.status = {
              connectSent: true, connectAccepted: false,
              messageSent: false, messageReplied: false, cvSubmitted: false
            };
          }
          if (!c.statusDates) c.statusDates = {};

          if (targetStatusKey === 'messageSent') {
            // Outgoing — append a 'sent' entry to the message history (Iteration 17).
            // De-dup within this analyze() tick is handled by extractMessagingActivity
            // returning unique conversations. Avoid double-appends within the same
            // session by checking the most recent history entry.
            const last = (c.messageHistory && c.messageHistory[c.messageHistory.length - 1]) || null;
            const tooSoon = last && last.type === 'sent' &&
              (Date.now() - new Date(last.date).getTime()) < 5 * 60 * 1000; // 5min
            if (!tooSoon) {
              const job = _pickRelevantJob(company, savedJobs);
              _appendMessageHistory(c, 'sent', job, company);
              changed = true;
              console.log('[LJM] auto-detected sent message · ', c.name, '@', company);
            }
          } else if (targetStatusKey === 'messageReplied') {
            // Incoming message — classify by the contact's PRIOR state, then
            // bump a counter so subsequent messages from the same person also
            // surface as notifications (not just the first reply).
            //
            // Dedup by exact preview text so the same conversation row
            // appearing across multiple analyze() ticks counts once.
            const newPreview = (row.preview || '').replace(/\s+/g, ' ').trim();
            const lastPreview = (c.status.lastReplyPreview || '').replace(/\s+/g, ' ').trim();
            if (newPreview && newPreview === lastPreview) {
              // Same message we already processed for this contact — skip.
              continue;
            }

            // Iteration 17 — derive "had we sent before?" from messageHistory
            // (the canonical store) rather than the legacy boolean.
            const hadSent = Array.isArray(c.messageHistory)
              && c.messageHistory.some(e => e && e.type === 'sent');
            const priorReplyCount = c.status.messageReplyCount || 0;
            let replyKind;
            if (!hadSent) {
              // They messaged us before we ever reached out — unprompted contact.
              replyKind = 'unprompted';
            } else if (priorReplyCount === 0) {
              // First time they reply to OUR outreach.
              replyKind = 'first-reply';
            } else {
              // They've replied before; this is an additional message.
              replyKind = 'follow-up';
            }

            // Append a 'received' entry to the message history (Iteration 17).
            const job = _pickRelevantJob(company, savedJobs);
            _appendMessageHistory(c, 'received', job, company);
            c.status.messageReplyCount = priorReplyCount + 1;
            c.status.lastReplyPreview = newPreview;
            c.statusDates.lastMessageReplied = new Date().toISOString();
            changed = true;
            console.log('[LJM] message reply ·', c.name, '@', company,
              '· kind=' + replyKind, '· count=' + c.status.messageReplyCount);

            pushNotification({
              type: 'message_received',
              contactName: c.name,
              companyName: company,
              profileUrl: c.profileUrl,
              photoUrl: c.photoUrl,
              msg: row.preview || '',
              replyKind
            });
          }
        }
      }
    }
    if (changed) chrome.storage.local.set({ companyContacts });
  });
}

// Pick the most-relevant saved job for a company (match → maybe → any). Used
// when a message event (send/receive) needs to be tagged with a job context.
// Returns null when no saved job exists for that company.
function _pickRelevantJob(contactCompany, savedJobs) {
  const target = (contactCompany || '').trim();
  if (!target) return null;
  const companyJobs = (savedJobs || []).filter(j =>
    (j && j.company || '').trim() === target);
  return companyJobs.find(j => j.verdict === 'match')
      || companyJobs.find(j => j.verdict === 'maybe')
      || companyJobs[0]
      || null;
}

// Append a message-history entry to a contact (Iteration 17). Used at every
// site that previously did `c.status.messageSent = true; c.statusDates...`.
// `job` may be null when the call site doesn't know the job context (e.g.,
// the in-page messaging-widget auto-detector). `fallbackCompany` is used to
// label the entry's jobCompany when `job` is null.
function _appendMessageHistory(contact, type, job, fallbackCompany) {
  if (!contact) return null;
  if (!Array.isArray(contact.messageHistory)) contact.messageHistory = [];
  const entry = {
    type, // 'sent' | 'received'
    jobId: (job && job.id) || null,
    jobTitle: (job && job.title) || null,
    jobCompany: (job && job.company) || fallbackCompany || null,
    date: new Date().toISOString()
  };
  contact.messageHistory.push(entry);
  console.log('[LJM] messageHistory +', type, '·', contact.name,
    '· job=' + (entry.jobTitle || '(unknown)'),
    '· @' + (entry.jobCompany || '?'));
  return entry;
}

// Mirror of popup.js `_contactBlockKey` — used by the auto-add logic in
// analyzeConnections to check whether a candidate is on the per-company
// "do not auto-add" list. Prefers profile slug; falls back to normalized name.
function _contactBlockKeyContent(c) {
  if (c && c.profileUrl) {
    const m = String(c.profileUrl).match(/\/in\/([^/?#]+)/i);
    if (m) return 'slug:' + m[1].toLowerCase().replace(/\/$/, '');
  }
  if (c && c.name) return 'name:' + String(c.name).toLowerCase().trim();
  return '';
}

// Extract the canonical /in/<slug> portion of a LinkedIn profile URL so we can
// compare profile URLs across formats ("/in/foo", "/in/foo/", absolute vs
// relative, with or without ?query). Returns '' when the input doesn't have
// the /in/<slug> shape.
function _normalizeProfileSlug(url) {
  if (!url) return '';
  const m = String(url).match(/\/in\/([^/?#]+)/i);
  return m ? m[1].toLowerCase().replace(/\/$/, '') : '';
}

// Given a row (from extractConnectionsList or extractNotificationActivity) and
// the full companyContacts map, return all saved-contact candidates that match
// the row — disambiguating duplicate names by profileUrl when possible.
//
// Why: a user can have two saved contacts with the same name at different
// companies (e.g., "Ortal Cohen" at Foretellix AND at IBI). A name-only match
// would flip BOTH on a single connection acceptance and push two notifications
// — only one is real. profileUrl uniquely identifies the right person.
//
// Returns: array of { company, index, contact }. Empty when no match.
function _findSavedContactsForRow(row, companyContacts) {
  const target = normalizeName(row && row.name);
  if (!target) return [];
  const nameMatches = [];
  for (const [company, list] of Object.entries(companyContacts || {})) {
    for (let i = 0; i < list.length; i++) {
      if (fuzzyMatchName(target, normalizeName(list[i].name))) {
        nameMatches.push({ company, index: i, contact: list[i] });
      }
    }
  }
  // 0 or 1 candidates — nothing to disambiguate.
  if (nameMatches.length <= 1) return nameMatches;
  // Multiple name matches — try the profileUrl disambiguator.
  const rowSlug = _normalizeProfileSlug(row && row.profileUrl);
  if (!rowSlug) {
    console.warn('[LJM] ambiguous name match "' + target + '" — no profileUrl on row, marking ALL candidates');
    return nameMatches;
  }
  const urlMatches = nameMatches.filter(m =>
    _normalizeProfileSlug(m.contact.profileUrl) === rowSlug
  );
  if (urlMatches.length === 1) {
    console.log('[LJM] disambiguated "' + target + '" by profileUrl →',
      urlMatches[0].company + '[' + urlMatches[0].index + ']');
    return urlMatches;
  }
  if (urlMatches.length === 0) {
    console.warn('[LJM] no profileUrl match for "' + target + '" — falling back to name-only candidates (' + nameMatches.length + ')');
    return nameMatches;
  }
  // >1 url matches — rare (same person tracked under two companies on purpose).
  return urlMatches;
}

function extractNotificationActivity() {
  const results = [];
  // Cover both the /notifications/ page list AND the dropdown popup that opens from any page.
  // deepQuerySelectorAll also traverses open shadow roots used by LinkedIn's redesigned UI.
  const items = deepQuerySelectorAll('li, article, [role="article"], [role="listitem"]');
  const seen = new Set();
  for (const item of items) {
    const text = (item.innerText || '').slice(0, 500);
    if (!text) continue;
    const name = extractAcceptedName(text);
    if (!name) continue;
    const key = normalizeName(name);
    if (seen.has(key)) continue;
    seen.add(key);
    // Also pull the profile link from this notification item — used downstream
    // to disambiguate when two saved contacts share this name.
    const a = item.querySelector && item.querySelector('a[href*="/in/"]');
    const href = a ? (a.getAttribute('href') || '') : '';
    const profileUrl = href ? (href.startsWith('http') ? href : 'https://www.linkedin.com' + href) : '';
    results.push({ name, profileUrl });
  }
  return results;
}

// Extract entries from the Connections list page (linkedin.com/mynetwork/invite-connect/connections/).
// Connection cards on the modern UI are divs (not li/article), so we anchor on the leaf element
// whose text is literally "Connected on <date>" and walk up to find a card that contains a profile
// link (a[href*="/in/"]). The link's text is the contact's name.
function extractConnectionsList() {
  const results = [];
  const seen = new Set();

  // Find leaf elements whose text starts with a "Connected on" prefix (English or Hebrew).
  const dateLeaves = deepGetAllElements().filter(el => {
    if (el.children && el.children.length > 0) return false;
    const t = (el.textContent || '').trim();
    return /^(Connected\s+on|מחובר[הת]?\s+מ|התחבר[הת]?\s+ב)\s+\S/i.test(t);
  });

  for (const dateEl of dateLeaves) {
    const dateText = (dateEl.textContent || '').trim();
    const m = dateText.match(/^(?:Connected\s+on|מחובר[הת]?\s+מ|התחבר[הת]?\s+ב)\s+(.+)$/i);
    if (!m) continue;
    const connectionDate = m[1].trim();

    // Walk up to find a container that holds a profile link.
    let card = dateEl.parentElement;
    let nameLink = null;
    for (let depth = 0; card && depth < 10 && card !== document.body; depth++) {
      nameLink = card.querySelector ? card.querySelector('a[href*="/in/"]') : null;
      if (nameLink) break;
      card = card.parentElement;
    }
    if (!nameLink) continue;

    // LinkedIn often wraps both the name AND the title/headline in the same anchor — innerText
    // therefore contains "Name\n\nTitle". Take only the first line so we get just the name.
    const fullLinkText = (nameLink.innerText || nameLink.textContent || '').trim();
    const name = fullLinkText.split('\n')[0].trim().replace(/\s+/g, ' ');
    if (!name || name.length < 2 || name.length > 80) continue;

    const key = normalizeName(name);
    if (seen.has(key)) continue;
    seen.add(key);

    // Extract headline (line below the name, before "Connected on…"). Used
    // for auto-attaching new connections to a saved-jobs company.
    let headline = '';
    if (card) {
      const cardText = (card.innerText || '').trim();
      const lines = cardText.split('\n').map(l => l.trim()).filter(Boolean);
      const nameIdx = lines.findIndex(l => l === name || l.startsWith(name + ' '));
      if (nameIdx >= 0) {
        for (let i = nameIdx + 1; i < lines.length; i++) {
          const cand = lines[i];
          if (/^Connected\s+on|^מחובר|^התחבר/i.test(cand)) break;
          if (/^Message$|^הודעה$/i.test(cand)) continue;
          if (cand.length < 3 || cand.length > 200) continue;
          headline = cand;
          break;
        }
      }
    }

    // Profile URL — useful for auto-added contacts.
    const href = nameLink.getAttribute('href') || '';
    const profileUrl = href ? (href.startsWith('http') ? href : 'https://www.linkedin.com' + href) : '';

    results.push({ name, connectionDate, headline, profileUrl });
  }

  return results;
}

// Pull a company name from a connection's headline ("Software Engineer @ NVIDIA",
// "AI Engineer at Appdome", "Backend @ Wix · Tel Aviv"). Returns the company
// part or empty if none matches.
function _guessCompanyFromHeadline(headline) {
  if (!headline) return '';
  // Pattern A: " @ COMPANY" or " at COMPANY"
  let m = headline.match(/\s[@]\s*(.+?)(?:\s*·.*)?$/);
  if (m) return m[1].trim();
  m = headline.match(/\sat\s+(.+?)(?:\s*·.*)?$/i);
  if (m) return m[1].trim();
  return '';
}

// Fuzzy-equals between two company strings (case-insensitive, strip trim/punct).
function _companyEqualsFuzzy(a, b) {
  if (!a || !b) return false;
  const norm = (s) => s.toLowerCase().replace(/[^a-zא-ת0-9]/g, '').trim();
  const na = norm(a), nb = norm(b);
  if (!na || !nb) return false;
  return na === nb || na.includes(nb) || nb.includes(na);
}

// In-flight guard so the same MutationObserver burst doesn't spawn multiple
// concurrent scans (each would race on storage + on the same Telegram-draft).
let _analyzeConnectionsBusy = false;

async function analyzeConnections() {
  if (!isTopFrame) return;
  if (_analyzeConnectionsBusy) return;

  // While Phase 1 (batch verification) is in progress on this same tab, skip
  // the regular connect-accept analysis — the search filter is changing the
  // visible rows constantly, which would otherwise cause spurious flips +
  // confused state.
  const batchData = await new Promise(r =>
    chrome.storage.local.get({ pendingConnectionVerifyBatch: null }, r));
  if (batchData.pendingConnectionVerifyBatch &&
      batchData.pendingConnectionVerifyBatch.ts &&
      (Date.now() - batchData.pendingConnectionVerifyBatch.ts) < 60_000) {
    return;
  }

  // NOTIFICATIONS-ONLY intent — set by the popup's "🔔 רענן התראות" button.
  // Scans the connections page, flips connectAccepted=true for matching
  // tracked contacts, pushes a connect_accepted notification for each.
  // EXPLICITLY does NOT call enqueueTelegramApproval — this flow is just
  // for keeping the in-extension notifications list fresh.
  const notifData = await new Promise(r =>
    chrome.storage.local.get({ pendingNotificationsRefresh: null }, r));
  const notifIntent = notifData.pendingNotificationsRefresh;
  let notifActive = !!(notifIntent && notifIntent.ts &&
                       (Date.now() - notifIntent.ts) < 60_000);
  if (notifActive && !/\/mynetwork\/invite-connect\/connections/i.test(location.pathname)) {
    notifActive = false; // only run in the dedicated background tab
  }
  const notifMature = notifActive && (Date.now() - notifIntent.ts) > 2_000;

  _analyzeConnectionsBusy = true;
  try {
    // Detect if a background-triggered "single-shot" refresh is in progress.
    // When set: process at most ONE candidate (new acceptance OR follow-up),
    // AWAIT the Telegram push, then write `connectionRefreshResult` so the
    // background worker can return a precise outcome and close the tab. This
    // guarantees the user sees the AI approval bubble even when the scan tab
    // lives only ~25s.
    const intentData = await new Promise(r =>
      chrome.storage.local.get({ pendingConnectionRefresh: null }, r));
    const intent = intentData.pendingConnectionRefresh;
    let intentActive = !!(intent && intent.singleShot && intent.ts &&
                          (Date.now() - intent.ts) < 60_000);
    // Cross-tab guard: only the connections-page tab participates in single-
    // shot processing. Other LinkedIn tabs (feed, jobs, profiles) would
    // otherwise also enter single-shot mode (since intent is in shared
    // storage), race the background's dedicated tab, and either pick a stale
    // candidate from their own stale dedup map or spam duplicate bubbles.
    if (intentActive && !/\/mynetwork\/invite-connect\/connections/i.test(location.pathname)) {
      intentActive = false;
    }
    // Intent "mature" after 3s — give the page time to render at least some
    // connections before deciding "no new acceptances; check follow-ups".
    const intentMature = intentActive && (Date.now() - intent.ts) > 3_000;

    const rows = extractConnectionsList();
    // Normal mode: bail if the page hasn't rendered any rows yet — the
    // MutationObserver will fire us again on the next DOM change.
    // Single-shot mode: even if rows are empty, we still want to try the
    // follow-up branch (which reads only from storage) — but only AFTER the
    // intent matures, so we give the page a chance to load fresh acceptances.
    // Notifications-only mode: needs rows. If empty, wait (intent will retry).
    if (!rows.length) {
      if (!intentActive && !notifActive) return;
      if (intentActive && !intentMature) return;
      if (notifActive && !notifMature) return;
      if (notifActive && !rows.length) return; // notifications mode needs rows
      // intent is mature + rows empty → fall through to followup-only check below.
    }

    const { companyContacts = {} } = await new Promise(r =>
      chrome.storage.local.get({ companyContacts: {} }, r));

    // Collect all (row, contact, company) triples — both flips and date updates.
    // We'll iterate this list in DOM-order so "first new acceptance" in single-
    // shot mode means the topmost recent connection on the page.
    // _findSavedContactsForRow disambiguates duplicate names via profileUrl
    // (e.g., two saved "Ortal Cohen"s at different companies — only the one
    // whose profileUrl matches the row gets flipped).
    const flips = [];  // { c, company, row }
    const dateUpdates = []; // { c, company, row } (no flip needed)
    for (const row of rows) {
      const matches = _findSavedContactsForRow(row, companyContacts);
      for (const { company, contact: c } of matches) {
        if (!c.status) {
          c.status = {
            connectSent: true, connectAccepted: false,
            messageSent: false, messageReplied: false, cvSubmitted: false
          };
        }
        if (!c.statusDates) c.statusDates = {};
        if (!c.status.connectAccepted) {
          flips.push({ c, company, row });
        } else if (row.connectionDate) {
          dateUpdates.push({ c, company, row });
        }
      }
    }

    // NOTIFICATIONS-ONLY mode: walk EVERY tracked contact that's in the
    // connections list (both new flips AND already-accepted), update the
    // table where needed, and push a notification for each. The
    // pushNotification 7-day dedup means contacts the user has already been
    // notified about recently are skipped silently — so the user only sees
    // genuinely-new notifications, including ones that were silently marked
    // accepted by Phase 1 of /refresh in the past (without a notification).
    if (notifActive) {
      // AUTO-ADD: walk every row whose name doesn't match an existing tracked
      // contact, parse the company out of its headline, and if a saved job
      // exists for that company, append the row as an already-accepted
      // contact. This lets the user see notifications for connections they
      // made directly on LinkedIn (without first adding them via the popup).
      const trackedNames = new Set();
      for (const list of Object.values(companyContacts)) {
        for (const c of list) trackedNames.add(normalizeName(c.name));
      }
      const { savedJobs = [], blockedContactsByCompany = {} } = await new Promise(r =>
        chrome.storage.local.get({ savedJobs: [], blockedContactsByCompany: {} }, r));
      const trackedCompanies = new Set(
        savedJobs.map(j => (j.company || '').trim()).filter(Boolean)
      );
      const autoAddedRows = []; // { c, company, row }
      for (const row of rows) {
        const tName = normalizeName(row.name);
        if (!tName || trackedNames.has(tName)) continue;
        const guessed = _guessCompanyFromHeadline(row.headline || '');
        if (!guessed) continue;
        // Find a tracked company that matches the guess fuzzily.
        let matchedCompany = null;
        for (const tc of trackedCompanies) {
          if (_companyEqualsFuzzy(tc, guessed)) { matchedCompany = tc; break; }
        }
        if (!matchedCompany) continue;
        // Check the per-company block list — the user previously marked this
        // person as "no longer at <company>". Skip re-adding.
        const blocked = blockedContactsByCompany[matchedCompany] || [];
        const blockKey = _contactBlockKeyContent({ name: row.name, profileUrl: row.profileUrl });
        if (blockKey && blocked.includes(blockKey)) {
          console.log('[LJM] auto-add skipped (blocked from company): "' + row.name + '" @ ' + matchedCompany);
          continue;
        }
        // Add to companyContacts.
        if (!companyContacts[matchedCompany]) companyContacts[matchedCompany] = [];
        const newContact = {
          name: row.name,
          profileUrl: row.profileUrl || '',
          status: {
            connectSent: true,
            connectAccepted: false, // will flip below
            messageSent: false,
            messageReplied: false,
            cvSubmitted: false
          },
          statusDates: {},
          connectionDate: row.connectionDate || ''
        };
        companyContacts[matchedCompany].push(newContact);
        trackedNames.add(tName);
        autoAddedRows.push({ c: newContact, company: matchedCompany, row });
        console.log('[LJM] auto-added contact "' + row.name +
          '" to company "' + matchedCompany + '" (headline: "' +
          (row.headline || '').slice(0, 80) + '")');
      }
      // Treat auto-added contacts as fresh flips so notifications fire below.
      for (const a of autoAddedRows) flips.push(a);

      // Combine flips (newly accepted) + dateUpdates (already accepted but
      // matched on the page). We want to consider both for notifications.
      const allMatched = [];
      for (const f of flips) allMatched.push({ ...f, wasFlip: true });
      for (const d of dateUpdates) allMatched.push({ ...d, wasFlip: false });

      const flippedNames = [];
      for (const { c, company, row, wasFlip } of allMatched) {
        if (!c.status) c.status = {};
        if (!c.statusDates) c.statusDates = {};
        if (wasFlip) {
          c.status.connectAccepted = true;
          if (!c.statusDates.connectAccepted) {
            c.statusDates.connectAccepted = row.connectionDate
              ? row.connectionDate : new Date().toISOString();
          }
          flippedNames.push({ name: c.name, company });
        }
        if (row.connectionDate && c.connectionDate !== row.connectionDate) {
          c.connectionDate = row.connectionDate;
        }
      }
      await new Promise(r => chrome.storage.local.set({ companyContacts }, r));

      // Push notifications for ALL matched (deduped internally by
      // pushNotification's 7-day window). Count how many actually got
      // appended (i.e., weren't deduped) — those are the ones surfaced to
      // the user as "new" in the bell tab.
      //
      // Iterate in REVERSE order — `allMatched` is built top-down from the
      // LinkedIn connections page (newest acceptance at index 0). Without
      // reversal, the newest acceptance would be pushed FIRST → lowest ts →
      // sink to the bottom of the panel under our DESC-by-ts sort. By
      // reversing, the OLDEST acceptance gets pushed first (lowest ts), the
      // NEWEST acceptance gets pushed last (highest ts), and the popup's
      // DESC sort then places the newest LinkedIn acceptance at the TOP —
      // matching the user's expectation that "the person I just connected
      // with most recently shows up first".
      const notifiedNames = [];
      for (let i = allMatched.length - 1; i >= 0; i--) {
        const { c, company } = allMatched[i];
        const pushed = await pushNotification({
          type: 'connect_accepted',
          contactName: c.name,
          companyName: company,
          profileUrl: c.profileUrl,
          photoUrl: c.photoUrl
        });
        if (pushed) notifiedNames.push({ name: c.name, company });
      }

      await new Promise(r => chrome.storage.local.set({
        pendingNotificationsRefresh: null,
        notificationsRefreshResult: {
          ok: true,
          added: notifiedNames.length,
          addedNames: notifiedNames,
          newlyFlipped: flippedNames.length,
          ts: Date.now()
        }
      }, r));
      console.log('[LJM] notifications-refresh: matched=' + allMatched.length +
        ', new notifications=' + notifiedNames.length +
        ', newly flipped=' + flippedNames.length);
      return;
    }

    // SINGLE-SHOT mode: pick ONE contact to propose, await Telegram push,
    // write result. Priority:
    //   1) NEW acceptance found on page (most time-sensitive)
    //   2) FOLLOW-UP — accepted in the past but no message ever sent
    //      (only contacts at companies with a saved job, not already in a
    //       pending approval bubble)
    if (intentActive) {
      // Branch 1: any new acceptances on the connections page?
      if (flips.length > 0) {
        const picked = flips[0];
        picked.c.status.connectAccepted = true;
        if (!picked.c.statusDates.connectAccepted) {
          picked.c.statusDates.connectAccepted = picked.row.connectionDate
            ? picked.row.connectionDate : new Date().toISOString();
        }
        console.log('[LJM] single-shot: auto-marked connectAccepted for',
          picked.c.name, '@', picked.company,
          '· remaining unprocessed:', flips.length - 1);

        await new Promise(r => chrome.storage.local.set({
          companyContacts,
          pendingConnectionRefresh: null
        }, r));

        pushNotification({
          type: 'connect_accepted',
          contactName: picked.c.name,
          companyName: picked.company,
          profileUrl: picked.c.profileUrl,
          photoUrl: picked.c.photoUrl
        });

        // CRITICAL: await so the background worker waits for the push to
        // actually land on Telegram (drafting + sending takes 3-8 seconds).
        // bypassDedup=true because /refresh is an EXPLICIT user trigger — the
        // 60s in-memory dedup is meant for analyze* firing on every DOM tick,
        // not for the user pressing the refresh button.
        // pickType/remainingCount embed in the bubble header so we don't need
        // a separate summary message after.
        const sendResult = await enqueueTelegramApproval(picked.c, picked.company, {
          bypassDedup: true,
          pickType: 'new-acceptance',
          remainingCount: flips.length - 1
        });

        if (!sendResult || !sendResult.ok) {
          await new Promise(r => chrome.storage.local.set({
            connectionRefreshResult: {
              ok: false,
              error: `נמצא ${picked.c.name} מ-${picked.company} אבל שליחת הבועה נכשלה: ${(sendResult && sendResult.error) || 'unknown'}`,
              ts: Date.now()
            }
          }, r));
          return;
        }

        await new Promise(r => chrome.storage.local.set({
          connectionRefreshResult: {
            ok: true,
            pickType: 'new-acceptance',
            picked: {
              name: picked.c.name,
              company: picked.company
            },
            remainingCount: flips.length - 1,
            ts: Date.now()
          }
        }, r));
        return;
      }

      // Branch 2: no new acceptances. Look for follow-ups — contacts that
      // accepted in the past but no message has been sent yet. Filter to
      // contacts whose company has a saved job (otherwise the AI draft would
      // be skipped) and exclude anyone with an open pending approval.
      const { savedJobs = [] } = await new Promise(r =>
        chrome.storage.local.get({ savedJobs: [] }, r));
      const eligibleCompanies = new Set();
      for (const j of savedJobs) {
        if (j && j.company) eligibleCompanies.add(j.company.trim().toLowerCase());
      }

      // NOTE: removed the `recentlyPendingNames` filter. User feedback was
      // that /refresh should keep proposing the SAME person until they're
      // explicitly approved/rejected — not advance to the next on its own
      // just because a bubble is sitting awaiting a decision. So we no
      // longer treat "has an awaiting Telegram bubble" as exclusion.
      // De-dup against duplicate SENDS (vs duplicate proposals) is handled
      // by the c.status.messageSent guard in the 'ok' callback handler.

      // Walk all contacts; collect candidates. Use a Map keyed by name|company
      // to dedup the case where the same person is tracked under multiple
      // companies (we only want one entry per contact in the candidate list).
      const followupCandidates = [];
      const skippedReasons = []; // diagnostic — why each candidate was excluded
      for (const [company, list] of Object.entries(companyContacts)) {
        const companyEligible = eligibleCompanies.has((company || '').trim().toLowerCase());
        if (!companyEligible) {
          if ((list || []).length > 0) {
            skippedReasons.push(`${company} → no-saved-job (${list.length} contacts)`);
          }
          continue;
        }
        for (const c of (list || [])) {
          if (!c || !c.name) continue;
          const tag = `${c.name}@${company}`;
          if (!c.status || !c.status.connectAccepted) { skippedReasons.push(`${tag} → not-accepted`); continue; }
          // Iteration 17 — check messageHistory (canonical) instead of the
          // legacy `status.messageSent` flag.
          const alreadyMessaged = Array.isArray(c.messageHistory)
            && c.messageHistory.some(e => e && e.type === 'sent');
          if (alreadyMessaged) { skippedReasons.push(`${tag} → already-messaged`); continue; }
          if (c.draftRejected) { skippedReasons.push(`${tag} → draft-rejected`); continue; }
          followupCandidates.push({
            c, company,
            acceptedAt: (c.statusDates && c.statusDates.connectAccepted) || ''
          });
        }
      }
      console.log('[LJM] followup: candidates=' + followupCandidates.length +
        '; eligible-companies=' + eligibleCompanies.size +
        '; skipped:', skippedReasons);

      if (followupCandidates.length > 0) {
        // Sort: most-recently-accepted first — they're more likely to remember us.
        followupCandidates.sort((a, b) => {
          const ta = Date.parse(a.acceptedAt) || 0;
          const tb = Date.parse(b.acceptedAt) || 0;
          return tb - ta;
        });
        const picked = followupCandidates[0];
        console.log('[LJM] single-shot: follow-up reminder for',
          picked.c.name, '@', picked.company,
          '· accepted=' + picked.acceptedAt,
          '· remaining candidates=' + (followupCandidates.length - 1));

        await new Promise(r => chrome.storage.local.set({
          pendingConnectionRefresh: null
        }, r));

        // Reuse the same enqueueTelegramApproval — it doesn't care WHEN the
        // acceptance happened, only that the contact has a matched job + telegram is enabled.
        // bypassDedup for the same reason as the new-acceptance branch above.
        // pickType='followup' so the bubble header says "📨 תזכורת" instead of "🤝 החזיר/ה".
        const sendResult = await enqueueTelegramApproval(picked.c, picked.company, {
          bypassDedup: true,
          pickType: 'followup',
          acceptedAt: picked.acceptedAt,
          remainingCount: followupCandidates.length - 1
        });

        // If the bubble didn't actually go out (Telegram API error, missing
        // job, etc.), tell the user — otherwise the "📨 תזכורת" summary is
        // a lie ("הצעה למעלה" with nothing above).
        if (!sendResult || !sendResult.ok) {
          await new Promise(r => chrome.storage.local.set({
            connectionRefreshResult: {
              ok: false,
              error: `נמצא ${picked.c.name} מ-${picked.company} אבל שליחת הבועה נכשלה: ${(sendResult && sendResult.error) || 'unknown'}`,
              ts: Date.now()
            }
          }, r));
          return;
        }

        await new Promise(r => chrome.storage.local.set({
          connectionRefreshResult: {
            ok: true,
            pickType: 'followup',
            picked: {
              name: picked.c.name,
              company: picked.company,
              acceptedAt: picked.acceptedAt
            },
            remainingCount: followupCandidates.length - 1,
            ts: Date.now()
          }
        }, r));
        return;
      }

      // Nothing to do. Two conditions are sufficient to declare "no candidates":
      //   (a) we've scanned a populated connections list (rows >= 5), OR
      //   (b) the intent has been active long enough that the page should have
      //       had time to load (intentMature, i.e. >3s ago).
      // The follow-up branch above doesn't need rows from the DOM at all — it
      // walks storage only — so as long as intent is mature, we can be sure
      // there are no follow-up candidates to surface.
      if (rows.length >= 5 || intentMature) {
        await new Promise(r => chrome.storage.local.set({
          pendingConnectionRefresh: null,
          connectionRefreshResult: {
            ok: true,
            pickType: 'none',
            picked: null,
            remainingCount: 0,
            ts: Date.now()
          }
        }, r));
      }
      return;
    }

    // NORMAL mode: process ALL flips + date updates (existing behavior).
    // Same reverse-iteration trick as the notifications-only branch above —
    // ensures the NEWEST LinkedIn acceptance (top of flips) is pushed LAST
    // (highest ts) and lands at the TOP of the bell panel under DESC sort.
    let changed = false;
    for (let i = flips.length - 1; i >= 0; i--) {
      const { c, company, row } = flips[i];
      c.status.connectAccepted = true;
      changed = true;
      console.log('[LJM] auto-marked connectAccepted for', c.name, '@', company);
      pushNotification({
        type: 'connect_accepted',
        contactName: c.name,
        companyName: company,
        profileUrl: c.profileUrl,
        photoUrl: c.photoUrl
      });
      // Fire-and-forget Telegram push — normal mode doesn't await each one.
      enqueueTelegramApproval(c, company);
      if (row.connectionDate && !c.statusDates.connectAccepted) {
        c.statusDates.connectAccepted = row.connectionDate;
      }
    }
    for (const { c, company, row } of dateUpdates) {
      if (c.connectionDate !== row.connectionDate) {
        c.connectionDate = row.connectionDate;
        changed = true;
      }
      if (c.statusDates.connectAccepted !== row.connectionDate) {
        c.statusDates.connectAccepted = row.connectionDate;
        changed = true;
        console.log('[LJM] set connectAccepted date for', c.name, '@', company, '->', row.connectionDate);
      }
    }
    if (changed) await new Promise(r => chrome.storage.local.set({ companyContacts }, r));
  } finally {
    _analyzeConnectionsBusy = false;
  }
}

function analyzeNotifications() {
  const rows = extractNotificationActivity();
  if (!rows.length) return;
  chrome.storage.local.get({ companyContacts: {} }, ({ companyContacts }) => {
    let changed = false;
    for (const row of rows) {
      // _findSavedContactsForRow disambiguates duplicate names via profileUrl
      // (extracted from the notification item — see extractNotificationActivity).
      const matches = _findSavedContactsForRow(row, companyContacts);
      for (const { company, contact: c } of matches) {
        if (!c.status) {
          c.status = {
            connectSent: true, connectAccepted: false,
            messageSent: false, messageReplied: false, cvSubmitted: false
          };
        }
        if (!c.statusDates) c.statusDates = {};
        if (!c.status.connectAccepted) {
          c.status.connectAccepted = true;
          if (!c.statusDates.connectAccepted) {
            c.statusDates.connectAccepted = new Date().toISOString();
          }
          changed = true;
          console.log('[LJM] auto-marked connectAccepted for', c.name, '@', company);
          pushNotification({
            type: 'connect_accepted',
            contactName: c.name,
            companyName: company,
            profileUrl: c.profileUrl,
            photoUrl: c.photoUrl
          });
          // Additive: also push a Telegram approval with a drafted message (if configured).
          enqueueTelegramApproval(c, company);
        }
      }
    }
    if (changed) chrome.storage.local.set({ companyContacts });
  });
}

// ============================================================
// Dev-card highlighting + one-click contact adding (iteration 3)
// ============================================================

// Lines that look like LinkedIn UI noise rather than a real role/headline.
// We skip these when walking down from the name to find the actual headline.
// Examples covered:
//   "2nd degree connection", "3rd+ degree connection"
//   "· 2nd" (bullet + ordinal, when LinkedIn splits the degree label into multiple lines)
//   bare "2nd", "1st degree"
//   "Follow" / "Connect" / "Message" / "View profile" / "Pending" / "Send" / "Invitation sent"
//   "(she/her)" pronouns (handled separately below)
const PEOPLE_CARD_LINE_NOISE = /^(\s*[·•]?\s*\d+(st|nd|rd|th)\+?(\s+degree(\s+connection)?)?|follow|following|connect|message|view profile|pending|send|invitation sent|works here|see more|out of network|premium\s*member|top voice|status is online|status is offline)\s*$/i;

function extractPeopleCards() {
  const profileAnchors = deepQuerySelectorAll('a[href*="/in/"]');
  const cardsByHref = new Map();
  for (const a of profileAnchors) {
    const href = a.getAttribute('href') || '';
    const profileUrl = href.split('?')[0].split('#')[0];
    if (!profileUrl || cardsByHref.has(profileUrl)) continue;
    const linkText = (a.innerText || a.textContent || '').trim();
    const name = linkText.split('\n')[0].trim().replace(/\s+/g, ' ');
    if (!name || name.length < 2 || name.length > 80) continue;
    if (/works here/i.test(name)) continue; // "X works here" anchor — featured card, not a real person row

    let card = a.parentElement;
    let chosenCard = null;
    let headline = '';
    for (let d = 0; card && d < 8 && card !== document.body; d++) {
      const rect = card.getBoundingClientRect();
      if (rect.width >= 200 && rect.width <= 900 && rect.height >= 60 && rect.height <= 400) {
        const txt = (card.innerText || '').trim();
        if (txt.length > name.length + 3) {
          const lines = txt.split('\n').map(l => l.trim()).filter(Boolean);
          const nameIdx = lines.findIndex(l => l.includes(name));
          if (nameIdx >= 0) {
            // Walk forward from the name, skipping standard LinkedIn UI labels,
            // pronoun parentheticals (e.g., "(she/her)"), and the name itself.
            for (let j = nameIdx + 1; j < lines.length && j < nameIdx + 8; j++) {
              const line = lines[j];
              if (!line) continue;
              if (line === name) continue;
              if (PEOPLE_CARD_LINE_NOISE.test(line)) continue;
              if (/^\([^)]+\)$/.test(line)) continue; // pronouns like "(she/her)"
              if (line.length < 3 || line.length > 200) continue;
              headline = line;
              break;
            }
            if (headline) {
              chosenCard = card;
              break;
            }
          }
        }
      }
      card = card.parentElement;
    }
    if (!chosenCard || !headline) continue;

    // Profile photo URL — search the widest single-person scope first, then fall
    // back to a global slug-based lookup. LinkedIn lazy-loads, so save-time
    // re-extract via extractPhotoFromCardWithLazyLoad is the final safety net.
    const photoUrl =
      extractPhotoFromCardEl(getPhotoSearchScope(chosenCard)) ||
      findPhotoBySlug(chosenCard);

    cardsByHref.set(profileUrl, { name, headline, profileUrl, cardEl: chosenCard, photoUrl });
  }
  return [...cardsByHref.values()];
}

// Find the widest ancestor of cardEl that still represents ONE PERSON. The check
// counts UNIQUE /in/{slug} values — LinkedIn often wraps the photo in one <a> and
// the name in another <a>, both pointing to the SAME profile. Counting raw links
// would wrongly trip the multi-profile guard and stop before reaching the photo.
function getPhotoSearchScope(cardEl) {
  if (!cardEl) return cardEl;
  const countUniqueSlugs = (el) => {
    const slugs = new Set();
    for (const link of el.querySelectorAll('a[href*="/in/"]')) {
      const m = (link.getAttribute('href') || '').match(/\/in\/([^/?#]+)/);
      if (m) slugs.add(m[1]);
    }
    return slugs.size;
  };
  let scope = cardEl;
  let el = cardEl.parentElement;
  for (let i = 0; i < 6 && el && el !== document.body; i++) {
    if (countUniqueSlugs(el) > 1) break;
    scope = el;
    el = el.parentElement;
  }
  return scope;
}

// Last-resort photo lookup: find ALL <a href="/in/{slug}/"> in the document that
// point to the same person as cardEl, and inspect any <img> inside each. Useful
// when LinkedIn's DOM structure places the photo in a totally separate container
// from the name (no shared ancestor at all, e.g. grid layouts).
function findPhotoBySlug(cardEl) {
  if (!cardEl) return '';
  const nameAnchor = cardEl.querySelector('a[href*="/in/"]');
  const href = nameAnchor && nameAnchor.getAttribute('href');
  const m = (href || '').match(/\/in\/([^/?#]+)/);
  if (!m) return '';
  const slug = m[1];
  // All anchors anywhere in the document pointing to this same slug.
  const anchors = document.querySelectorAll('a[href*="/in/' + slug + '"]');
  for (const a of anchors) {
    // Look for an img inside this anchor (LinkedIn often wraps the photo this way).
    const img = a.querySelector('img');
    if (!img) continue;
    const attrs = [
      img.getAttribute('src'),
      img.getAttribute('data-delayed-url'),
      img.getAttribute('data-src'),
      img.getAttribute('data-li-src')
    ];
    const srcset = img.getAttribute('srcset');
    if (srcset) attrs.push(srcset.split(',')[0].trim().split(/\s+/)[0]);
    for (const src of attrs) {
      if (src && /^https?:\/\/(media|static)[-.]?licdn\.com\//i.test(src)) return src;
    }
  }
  return '';
}

// Scroll the card into view (triggers LinkedIn's IntersectionObserver lazy-load),
// then poll the <img> attributes until a LinkedIn-CDN URL resolves or we time out.
// Falls back gracefully to '' if the image never loads — caller saves no photo.
async function extractPhotoFromCardWithLazyLoad(cardEl, maxMs) {
  if (!cardEl) return '';
  const scope = getPhotoSearchScope(cardEl);
  const tryAll = () => extractPhotoFromCardEl(scope) || findPhotoBySlug(cardEl);
  // Fast path — maybe already loaded.
  const immediate = tryAll();
  if (immediate) return immediate;
  // Trigger lazy-load by scrolling into view.
  try { cardEl.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (_) {}
  const start = Date.now();
  const budget = maxMs || 500;
  while (Date.now() - start < budget) {
    await new Promise(r => setTimeout(r, 150));
    const u = tryAll();
    if (u) return u;
  }
  console.log('[LJM] photo extract failed for', (cardEl.querySelector('a[href*="/in/"]')?.getAttribute('href') || '(unknown slug)'));
  return '';
}

// Try every reasonable place LinkedIn might stash a profile photo URL. Used both
// at extraction time and at save time (LinkedIn lazy-loads, so the src may only
// resolve after the user has interacted with the card).
function extractPhotoFromCardEl(cardEl) {
  if (!cardEl) return '';
  const tryImg = (img) => {
    if (!img) return '';
    const attrs = [
      img.getAttribute('src'),
      img.getAttribute('data-delayed-url'),
      img.getAttribute('data-src'),
      img.getAttribute('data-li-src')
    ];
    // First entry of srcset (highest-priority candidate)
    const srcset = img.getAttribute('srcset');
    if (srcset) {
      const first = srcset.split(',')[0].trim().split(/\s+/)[0];
      if (first) attrs.push(first);
    }
    for (const src of attrs) {
      if (!src) continue;
      if (/^https?:\/\/(media|static)[-.]?licdn\.com\//i.test(src)) return src;
    }
    return '';
  };
  for (const img of cardEl.querySelectorAll('img')) {
    const u = tryImg(img);
    if (u) return u;
  }
  // Shadow-DOM-aware second pass
  if (typeof deepQuerySelectorAll === 'function') {
    for (const img of deepQuerySelectorAll('img', cardEl)) {
      const u = tryImg(img);
      if (u) return u;
    }
  }
  return '';
}

function scorePersonRole(headline) {
  const h = (headline || '').toLowerCase();
  if (!h) return { isDev: false };
  if (TITLE_NEGATIVE.some(k => h.includes(k.toLowerCase()))) return { isDev: false };
  const hit = TITLE_POSITIVE.find(k => h.includes(k.toLowerCase()));
  return { isDev: !!hit, matchedKeyword: hit || null };
}

function isAlreadySavedContact(name, companyContacts) {
  const target = normalizeName(name);
  if (!target) return null;
  const found = [];
  for (const [company, list] of Object.entries(companyContacts || {})) {
    for (const c of list) {
      if (fuzzyMatchName(target, normalizeName(c.name))) {
        found.push(company);
        break;
      }
    }
  }
  return found.length ? found : null;
}

function getKnownCompanies(companyContacts, savedJobs) {
  const set = new Set();
  for (const k of Object.keys(companyContacts || {})) {
    if (k) set.add(k);
  }
  for (const j of savedJobs || []) {
    if (j && j.company) set.add(j.company);
  }
  return [...set];
}

function closeCompanyPicker() {
  const existing = document.querySelector('.ljm-company-picker');
  if (existing) existing.remove();
  document.removeEventListener('click', onDocClickClosePicker, true);
  document.removeEventListener('keydown', onEscClosePicker, true);
}

function onDocClickClosePicker(e) {
  if (e.target.closest('.ljm-company-picker') || e.target.closest('.ljm-add-contact-btn')) return;
  closeCompanyPicker();
}

function onEscClosePicker(e) {
  if (e.key === 'Escape') closeCompanyPicker();
}

function showCompanyPicker(anchorBtn, card) {
  closeCompanyPicker();
  chrome.storage.local.get({ companyContacts: {}, savedJobs: [] }, ({ companyContacts, savedJobs }) => {
    const companies = getKnownCompanies(companyContacts, savedJobs);
    const picker = document.createElement('div');
    picker.className = 'ljm-company-picker';
    if (!companies.length) {
      picker.innerHTML = `<div class="ljm-picker-empty">אין חברות שמורות עדיין. שמור משרה תחילה.</div>`;
    } else {
      picker.innerHTML = companies
        .map(c => `<button class="ljm-picker-item" data-company="${escapeHtml(c)}">${escapeHtml(c)}</button>`)
        .join('');
    }
    document.body.appendChild(picker);

    // Position near the button
    const r = anchorBtn.getBoundingClientRect();
    picker.style.top = (window.scrollY + r.bottom + 4) + 'px';
    picker.style.left = (window.scrollX + r.left) + 'px';

    picker.addEventListener('click', (e) => {
      const btn = e.target.closest('.ljm-picker-item');
      if (!btn) return;
      const company = btn.dataset.company;
      addContactFromCard(card, company, anchorBtn);
      closeCompanyPicker();
    });

    setTimeout(() => {
      document.addEventListener('click', onDocClickClosePicker, true);
      document.addEventListener('keydown', onEscClosePicker, true);
    }, 0);
  });
}

function addContactFromCard(card, companyName, anchorBtn) {
  chrome.storage.local.get({ companyContacts: {} }, async ({ companyContacts }) => {
    if (!companyContacts[companyName]) companyContacts[companyName] = [];
    const target = normalizeName(card.name);
    const exists = companyContacts[companyName].some(c => fuzzyMatchName(target, normalizeName(c.name)));
    if (exists) {
      if (anchorBtn) {
        anchorBtn.textContent = '✓ נוסף';
        anchorBtn.setAttribute('data-saved', '1');
      }
      return;
    }
    // Force-load the photo (scroll into view + brief wait) — LinkedIn lazy-loads,
    // so the src may be empty for off-screen cards.
    const latestPhoto = card.photoUrl || await extractPhotoFromCardWithLazyLoad(card.cardEl, 500);
    const now = new Date().toISOString();
    companyContacts[companyName].push({
      name: card.name,
      addedAt: now,
      profileUrl: card.profileUrl,
      headline: card.headline,
      photoUrl: latestPhoto || '',
      status: { connectSent: true, connectAccepted: false, messageSent: false, messageReplied: false, cvSubmitted: false },
      statusDates: { connectSent: now, connectAccepted: null, messageSent: null, messageReplied: null, cvSubmitted: null }
    });
    chrome.storage.local.set({ companyContacts }, () => {
      console.log('[LJM] added contact', card.name, '@', companyName);
      if (anchorBtn) {
        anchorBtn.textContent = '✓ נוסף';
        anchorBtn.setAttribute('data-saved', '1');
      }
    });
  });
}

// Poll the DOM for a selector to appear — used by auto-connect to wait for LinkedIn's
// "Add a note" modal to open after clicking Connect.
function waitForElement(selector, maxMs) {
  return new Promise(resolve => {
    const start = Date.now();
    const tick = () => {
      const el = document.querySelector(selector);
      if (el) return resolve(el);
      if (Date.now() - start > maxMs) return resolve(null);
      setTimeout(tick, 150);
    };
    tick();
  });
}

// Wait for an element to DISAPPEAR — used to confirm a modal closed after clicking Send.
function waitForElementGone(selector, maxMs) {
  return new Promise(resolve => {
    const start = Date.now();
    const tick = () => {
      const el = document.querySelector(selector);
      if (!el) return resolve(true);
      if (Date.now() - start > maxMs) return resolve(false);
      setTimeout(tick, 150);
    };
    tick();
  });
}

// Full synthetic click sequence — covers handlers attached to pointerdown / mousedown
// rather than the high-level click event. Reused for both Connect and Send.
function fakeClick(el) {
  try { el.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (_) {}
  const events = ['pointerover', 'mouseover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
  for (const type of events) {
    try { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true })); } catch (_) {}
  }
  try { el.click(); } catch (_) {}
}

// Find a Connect "button-like element" INSIDE a given DOM scope. LinkedIn variously
// renders this as a <button>, an <a>, or a <div role="button">, so we cast a wide net.
function findConnectButtonIn(scope) {
  if (!scope) return null;
  const clickables = scope.querySelectorAll('button, a, [role="button"]');
  // aria-label-based pass
  for (const b of clickables) {
    const al = (b.getAttribute('aria-label') || '').toLowerCase();
    if (!al) continue;
    if (al.includes('connect') || (al.includes('invite') && al.includes('connect'))) return b;
  }
  // Text-based pass
  for (const b of clickables) {
    const t = (b.innerText || b.textContent || '').trim().toLowerCase();
    if (!t || t.length > 30) continue;
    if (t === 'connect' || t === '+ connect' || t === 'connect+' ||
        t === 'התחבר' || t === 'להתחבר' || t === '+ התחבר') return b;
  }
  return null;
}

// Collect ALL Connect-looking buttons anywhere on the page. Used by the proximity
// fallback when walking up the DOM from the card didn't surface a button (LinkedIn's
// markup sometimes places the action buttons in a separate container).
function findAllConnectButtonsOnPage() {
  return findAllActionButtonsOnPage('connect');
}

// Generic page-wide scan for buttons of a given action type. type ∈ 'connect' | 'pending' | 'message'.
function findAllActionButtonsOnPage(type) {
  const out = new Set();
  const scopes = (typeof deepGetAllElements === 'function')
    ? [document, ...deepGetAllElements()]
    : [document];
  const matchers = {
    connect: {
      al: (s) => s.includes('connect') || (s.includes('invite') && s.includes('connect')),
      txt: (t) => ['connect', '+ connect', 'connect+', 'התחבר', 'להתחבר', '+ התחבר'].includes(t)
    },
    pending: {
      al: (s) => s.includes('pending') || s.includes('withdraw invitation'),
      txt: (t) => ['pending', 'ממתין', 'ממתינה'].includes(t)
    },
    message: {
      al: (s) => s.includes('message'),
      txt: (t) => ['message', 'שלח הודעה', 'הודעה'].includes(t)
    },
    follow: {
      // "Follow" only — exclude "Unfollow" / "Following" which mean opposite states.
      al: (s) => /\bfollow\b/.test(s) && !s.includes('unfollow') && !s.includes('following'),
      txt: (t) => ['follow', '+ follow', '+follow', 'עקוב', 'לעקוב', '+ עקוב'].includes(t)
    }
  };
  const m = matchers[type];
  if (!m) return [];
  for (const scope of scopes) {
    if (!scope.querySelectorAll) continue;
    for (const b of scope.querySelectorAll('button, a, [role="button"]')) {
      const al = (b.getAttribute('aria-label') || '').toLowerCase();
      if (al && m.al(al)) { out.add(b); continue; }
      const t = (b.innerText || b.textContent || '').trim().toLowerCase();
      if (t && t.length <= 30 && m.txt(t)) out.add(b);
    }
  }
  return [...out];
}

// For a given button, walk UP looking for an ancestor that contains EXACTLY ONE profile
// link. That link's href is the "owner" — the person the button belongs to. Returns null
// if the owner is ambiguous (multiple links in scope) or no link exists nearby.
function findButtonOwnerProfileUrl(btn) {
  let el = btn;
  for (let i = 0; i < 10 && el; i++) {
    if (el.querySelector) {
      const hrefs = [...new Set(
        [...el.querySelectorAll('a[href*="/in/"]')]
          .map(l => (l.getAttribute('href') || '').split('?')[0].split('#')[0])
          .filter(Boolean)
      )];
      if (hrefs.length === 1) return hrefs[0];
      if (hrefs.length > 1) return null; // ambiguous — bail
    }
    el = el.parentElement;
  }
  return null;
}

// Build a profileUrl → button map by walking each action button UP to its owner.
function buildActionButtonMap(type) {
  const map = new Map();
  for (const btn of findAllActionButtonsOnPage(type)) {
    const owner = findButtonOwnerProfileUrl(btn);
    if (owner && !map.has(owner)) map.set(owner, btn);
  }
  return map;
}

// Find a "Pending" button near a card. LinkedIn shows this instead of Connect when
// the user has already sent an invitation (still awaiting acceptance).
function findPendingButtonNearCard(card) {
  if (!card || !card.cardEl) return null;
  const findIn = (scope) => {
    const clickables = scope.querySelectorAll('button, a, [role="button"]');
    for (const b of clickables) {
      const al = (b.getAttribute('aria-label') || '').toLowerCase();
      if (al && (al.includes('pending') || al.includes('withdraw invitation'))) return b;
    }
    for (const b of clickables) {
      const t = (b.innerText || b.textContent || '').trim().toLowerCase();
      if (!t || t.length > 20) continue;
      if (t === 'pending' || t === 'ממתין' || t === 'ממתינה') return b;
    }
    return null;
  };
  const direct = findIn(card.cardEl);
  if (direct) return direct;
  let el = card.cardEl;
  for (let i = 0; i < 6 && el && el.parentElement; i++) {
    el = el.parentElement;
    const profileLinks = el.querySelectorAll('a[href*="/in/"]');
    if (profileLinks.length > 1) break;
    const btn = findIn(el);
    if (btn) return btn;
  }
  return null;
}

// Returns true iff the card shows a "1st degree connection" badge — the only reliable
// signal that the user is genuinely connected to this person. The "Message" button
// alone is NOT enough: LinkedIn also surfaces it for Open Profile / Premium / InMail
// people who are NOT 1st-degree.
function isFirstDegreeConnection(card) {
  if (!card || !card.cardEl) return false;
  // Signal 1: aria-label inside the card — LinkedIn's accessibility tag for the badge.
  const ariaHit = [...card.cardEl.querySelectorAll('[aria-label]')]
    .some(el => /1st degree connection/i.test(el.getAttribute('aria-label') || ''));
  if (ariaHit) return true;
  // Signal 2: visible "1st" badge in the card text. Strict context — must be bordered
  // by separator/edge on the left and either "degree" / a separator / end on the right
  // (so we don't match "1st place" / "1st time").
  const text = (card.cardEl.innerText || '').trim();
  if (/(^|[\s·•|])1st(\s+degree|\s*[·•|]|\s*$)/.test(text)) return true;
  return false;
}

// Find a "Message" button near a card — combined with isFirstDegreeConnection this
// becomes a reliable 1st-degree indicator. The function alone is NOT enough; see
// pickEligibleDev for the gating.
function findMessageButtonNearCard(card) {
  if (!card || !card.cardEl) return null;
  const findIn = (scope) => {
    const clickables = scope.querySelectorAll('button, a, [role="button"]');
    for (const b of clickables) {
      const al = (b.getAttribute('aria-label') || '').toLowerCase();
      if (al && al.includes('message')) return b;
    }
    for (const b of clickables) {
      const t = (b.innerText || b.textContent || '').trim().toLowerCase();
      if (!t || t.length > 20) continue;
      if (t === 'message' || t === 'שלח הודעה' || t === 'הודעה') return b;
    }
    return null;
  };
  const direct = findIn(card.cardEl);
  if (direct) return direct;
  let el = card.cardEl;
  for (let i = 0; i < 6 && el && el.parentElement; i++) {
    el = el.parentElement;
    const profileLinks = el.querySelectorAll('a[href*="/in/"]');
    if (profileLinks.length > 1) break;
    const btn = findIn(el);
    if (btn) return btn;
  }
  return null;
}

// Verify a candidate Connect button actually belongs to the given person card.
// Walks UP from the button until it finds an ancestor containing a profile link;
// returns true iff that link's href matches the card's profileUrl. This guards
// against the proximity-based Strategy 3 picking another person's button when
// the original card has no Connect (e.g. already invited / 1st-degree connection).
function verifyButtonBelongsToPerson(btn, card) {
  if (!btn || !card || !card.profileUrl) return false;
  const targetHref = card.profileUrl;
  let el = btn;
  for (let i = 0; i < 10 && el; i++) {
    if (el.querySelector) {
      const link = el.querySelector('a[href*="/in/"]');
      if (link) {
        const href = (link.getAttribute('href') || '').split('?')[0].split('#')[0];
        return href === targetHref;
      }
    }
    el = el.parentElement;
  }
  return false;
}

// Find the Connect button for a specific dev card. Strategy:
//   1. Look inside the cardEl itself.
//   2. Walk up the DOM until we find one (stop when we'd be picking another person's button).
//   3. Spatial fallback — pick the Connect button on the page whose bounding rect is
//      closest to the dev's profile anchor. Required when LinkedIn renders the actions
//      in a sibling container that's not an ancestor of the name.
function findConnectButtonNearCard(card) {
  if (!card || !card.cardEl) return null;

  // Strategy 1: inside the card.
  const direct = findConnectButtonIn(card.cardEl);
  if (direct) { console.log('[LJM] connect btn via strategy 1 (in card)'); return direct; }

  // Strategy 2: walk up ancestors.
  let el = card.cardEl;
  for (let i = 0; i < 6 && el && el.parentElement; i++) {
    el = el.parentElement;
    const profileLinks = el.querySelectorAll('a[href*="/in/"]');
    if (profileLinks.length > 1) break; // would risk picking another person's Connect
    const btn = findConnectButtonIn(el);
    if (btn) { console.log('[LJM] connect btn via strategy 2 (ancestor depth', i + 1, ')'); return btn; }
  }

  // Strategy 3: spatial proximity — find the closest Connect button on the page.
  const allConnect = findAllConnectButtonsOnPage();
  console.log('[LJM] strategy 3 fallback — found', allConnect.length, 'Connect buttons total on page');
  if (!allConnect.length) return null;

  const anchor = card.cardEl.querySelector('a[href*="/in/"]') || card.cardEl;
  const ar = anchor.getBoundingClientRect();
  const ax = ar.left + ar.width / 2;
  const ay = ar.top + ar.height / 2;

  let best = null;
  let bestDist = Infinity;
  for (const b of allConnect) {
    const r = b.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue; // hidden
    const bx = r.left + r.width / 2;
    const by = r.top + r.height / 2;
    // Penalise vertical distance more than horizontal (cards are usually wider than tall),
    // since the right Connect button should be near-below or near-above the name.
    const dist = Math.hypot(bx - ax, (by - ay) * 1.2);
    if (dist < bestDist) { bestDist = dist; best = b; }
  }
  if (best && bestDist < 500) {
    console.log('[LJM] connect btn via strategy 3 (proximity, dist=' + Math.round(bestDist) + 'px)');
    return best;
  }
  console.log('[LJM] no Connect button found by any strategy. Closest dist:', bestDist);
  return null;
}

// Auto-connect runner — fires from analyze() when we're on a /company/{slug}/people/ page
// AND chrome.storage has a pendingAutoConnect intent for that slug. Sends ONE connection
// request to the first developer (MVP), then clears the intent.
let _autoConnectRanThisLoad = false;
let _mutualConnsRanThisLoad = false;

// Matches LinkedIn's "1st-degree people at company X" filtered search URL.
function isMutualConnsSearchPage() {
  return /^\/search\/results\/people\//.test(location.pathname)
    && /currentCompany=/i.test(location.search)
    && /network=/i.test(location.search);
}

// Mutual-connections check — two-phase flow:
//   Phase 1 (on /company/{slug}/): extract company ID from page HTML, then
//           navigate the SAME tab to LinkedIn's faceted People search filtered
//           to 1st-degree at that company.
//   Phase 2 (on /search/results/people/?currentCompany=...&network=...): the
//           search results page contains exactly the user's 1st-degree contacts
//           at the company — extract them with the existing card extractor.
async function runMutualConnsCheck() {
  if (!isTopFrame) return;
  if (_mutualConnsRanThisLoad) return;
  const onMain = isCompanyMainPage();
  const onSearch = isMutualConnsSearchPage();
  if (!onMain && !onSearch) return;
  _mutualConnsRanThisLoad = true;

  const { pendingMutualConnsCheck } = await new Promise(r =>
    chrome.storage.local.get({ pendingMutualConnsCheck: null }, r));
  if (!pendingMutualConnsCheck) {
    _mutualConnsRanThisLoad = false;
    return;
  }

  const companyName = pendingMutualConnsCheck.companyName || pendingMutualConnsCheck.companySlug || '';
  const slug = pendingMutualConnsCheck.companySlug;

  const finishWith = async (result) => {
    await new Promise(r => chrome.storage.local.set({
      mutualConnsResult: {
        companyName,
        companySlug: slug,
        savedJobId: pendingMutualConnsCheck.savedJobId,
        ts: Date.now(),
        ...result
      },
      pendingMutualConnsCheck: null
    }, r));
    setTimeout(() => { try { window.close(); } catch (_) {} }, 1500);
  };

  // ===== Phase 1: company main page → extract ID → navigate to search =====
  if (onMain) {
    const currentSlug = currentCompanySlugFromMainUrl();
    if (currentSlug !== slug) { _mutualConnsRanThisLoad = false; return; }
    console.log('[LJM] mutual-conns Phase 1 — extracting company ID for', companyName);

    // Look for company ID in page HTML. LinkedIn embeds it in several places:
    //   urn:li:fsd_company:18696467
    //   urn:li:company:18696467
    //   "companyId":18696467
    //   /company/18696467/  (sometimes redirected)
    let companyId = null;
    const extractFromHtml = (html) => {
      const m = html.match(/urn:li:fsd_company:(\d{4,})/)
        || html.match(/urn:li:company:(\d{4,})/)
        || html.match(/"companyId":\s*(\d{4,})/)
        || html.match(/\/company\/(\d{4,})(?:\/|"|\?)/);
      return m ? m[1] : null;
    };

    // Wait up to 6 s for the page to fully render so the urn is in the DOM/scripts.
    for (let attempt = 0; attempt < 30 && !companyId; attempt++) {
      companyId = extractFromHtml(document.documentElement.outerHTML);
      if (companyId) break;
      await new Promise(r => setTimeout(r, 200));
    }

    if (!companyId) {
      console.log('[LJM] mutual-conns Phase 1 — failed to find company ID');
      await finishWith({ candidates: [], error: 'לא הצלחתי לחלץ את ה-ID של החברה מהדף' });
      return;
    }

    console.log('[LJM] mutual-conns Phase 1 — found company ID:', companyId, '→ navigating to search');
    // Navigate SAME tab to faceted People search filtered to 1st-degree at this company.
    const searchUrl = 'https://www.linkedin.com/search/results/people/' +
      '?origin=FACETED_SEARCH' +
      '&network=%5B%22F%22%5D' +
      '&currentCompany=%5B%22' + encodeURIComponent(companyId) + '%22%5D';
    window.location.href = searchUrl;
    return;
  }

  // ===== Phase 2: search-results page → extract people cards =====
  console.log('[LJM] mutual-conns Phase 2 — extracting people from search results');

  // Search-results extractor — works regardless of LinkedIn's container class names
  // by filtering profile links via their COMPUTED FONT-SIZE.
  // Main result name = larger text (14-18px). Mutual-connection inline links inside
  // a result (e.g. "X, Y and 10 other mutual connections") = small text (~12-13px).
  const extractSearchResultPeople = () => {
    const allLinks = document.querySelectorAll('a[href*="/in/"]');
    const seen = new Set();
    const results = [];

    for (const link of allLinks) {
      const href = link.getAttribute('href') || '';
      const profileUrl = href.split('?')[0].split('#')[0];
      if (!profileUrl || seen.has(profileUrl)) continue;

      // Font-size gate — main name is rendered prominently (≥14px); mutual-conn
      // inline links are smaller.
      const style = window.getComputedStyle(link);
      const fontSize = parseFloat(style.fontSize) || 0;
      if (fontSize < 14) continue;

      // The link must contain a name string (not just an avatar image).
      const linkText = (link.innerText || link.textContent || '').trim();
      const name = linkText.split('\n')[0].trim().replace(/\s+/g, ' ');
      if (!name || name.length < 2 || name.length > 80) continue;
      if (/^(view|message|connect|follow|הצג|שלח|התחבר)$/i.test(name)) continue;

      // Walk up to find the surrounding card-shaped container (for photo/headline lookup).
      let container = link.parentElement;
      for (let i = 0; i < 8 && container; i++) {
        const rect = container.getBoundingClientRect();
        if (rect.width >= 300 && rect.height >= 80) break;
        container = container.parentElement;
      }
      if (!container) container = link.parentElement;

      // Photo — first LinkedIn-CDN <img> in the container with substantial size.
      let photoUrl = '';
      for (const img of container.querySelectorAll('img')) {
        const src = img.getAttribute('src') || img.getAttribute('data-delayed-url') || '';
        if (!/^https?:\/\/(media|static)[-.]?licdn\.com\//i.test(src)) continue;
        const imgRect = img.getBoundingClientRect();
        if (imgRect.width >= 40 && imgRect.height >= 40) { photoUrl = src; break; }
      }

      // Headline extraction. Empirically `entity-result__primary-subtitle`
      // in LinkedIn's CURRENT layout contains the DEGREE badge ("1st •")
      // rather than the job title — so we DON'T trust subtitle classes
      // anymore. Instead, walk the card's visible text lines and pick the
      // first one that isn't degree / action-button / mutual-connections
      // noise. Also strip a "1st • " prefix if it's leading the candidate.
      const isHeadlineNoise = (s) => {
        if (!s) return true;
        const lower = s.toLowerCase();
        return (
          /^\d+(st|nd|rd|th)\+?$/i.test(s) ||                           // "1st", "3rd+"
          /^\d+(st|nd|rd|th)\+?\s*(degree|connection)/i.test(s) ||      // "1st degree connection"
          /^(degree|connection)$/i.test(s) ||
          /^[·•·]+$/.test(s) ||                                     // bullets only
          /^[·•·]\s*\d+(st|nd|rd|th)/i.test(s) ||                  // "· 1st"
          /^(connect|message|follow|pending|view profile|withdraw)\b/i.test(lower) ||
          /^(הצג|שלח הודעה|התחבר|עקוב|בקשה נשלחה|בקשה נמשכת)\b/.test(s) ||
          /^\d+\s*mutual/i.test(lower) ||
          /\bmutual connections?\b/i.test(lower) ||
          /\bare mutual connections?\b/i.test(lower)
        );
      };
      const stripDegreePrefix = (s) => {
        return s
          .replace(/^\s*\d+(st|nd|rd|th)\+?\s*[·•·\-—]?\s*/i, '')
          .replace(/^\s*[·•·]+\s*/, '')
          .trim();
      };

      let headline = '';
      const containerText = (container.innerText || '').trim();
      const lines = containerText.split('\n').map(l => l.trim()).filter(Boolean);
      const nameLower = name.toLowerCase();
      const nameIdx = lines.findIndex(l => l.toLowerCase().includes(nameLower));
      const startAt = nameIdx >= 0 ? nameIdx + 1 : 0;
      for (let j = startAt; j < lines.length && j < startAt + 10; j++) {
        let cand = lines[j];
        // First try stripping a "1st • " / "3rd+ · " prefix if present.
        const stripped = stripDegreePrefix(cand);
        if (stripped && stripped !== cand && !isHeadlineNoise(stripped) && stripped.length >= 3) {
          cand = stripped;
        }
        if (isHeadlineNoise(cand)) continue;
        if (!cand || cand.length < 3 || cand.length > 200) continue;
        // Reject if it's the contact name itself (e.g. "Yuval Lilienstern\nYuval Lilienstern").
        if (cand.toLowerCase() === nameLower) continue;
        headline = cand;
        break;
      }

      seen.add(profileUrl);
      results.push({ name, headline, profileUrl, photoUrl });
    }
    return results;
  };

  // Wait for the results to render. Search results take a moment to populate.
  let candidates = [];
  for (let attempt = 0; attempt < 40; attempt++) {
    candidates = extractSearchResultPeople();
    if (candidates.length > 0) break;
    await new Promise(r => setTimeout(r, 300));
  }

  // Optionally scroll to load additional results (LinkedIn lazy-loads beyond first page).
  for (let scroll = 0; scroll < 3; scroll++) {
    const before = candidates.length;
    try { window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }); } catch (_) {}
    await new Promise(r => setTimeout(r, 600));
    candidates = extractSearchResultPeople();
    if (candidates.length <= before) break;
  }
  try { window.scrollTo({ top: 0, behavior: 'instant' }); } catch (_) {}

  console.log('[LJM] mutual-conns Phase 2 — captured', candidates.length, 'candidates');
  await finishWith({ candidates });
}


async function runAutoConnect() {
  if (!isTopFrame || !isCompanyPeoplePage()) return;
  if (_autoConnectRanThisLoad) return; // single-shot per page load
  // Set the flag BEFORE the first await — otherwise concurrent analyze() ticks can
  // race past the check together and both proceed, producing duplicate entries.
  _autoConnectRanThisLoad = true;
  const slug = currentCompanySlugFromUrl();
  if (!slug) { _autoConnectRanThisLoad = false; return; }

  // All log entries from this function and its inner helpers (handleConnectMode,
  // handleCheckProfileMode, etc.) route into the "📨 חיבורים" tab AND get mirrored
  // to chrome.storage.autoConnectActivity so the popup can display them after the
  // People-page tab closes. Loading entries are skipped from persistence (too noisy).
  const addScanLogEntry = (entry) => {
    globalThis.addScanLogEntry({ ...entry, category: 'connections' });
    if (entry.state && entry.state !== 'loading') {
      publishAutoConnectActivity({
        level: entry.state,
        msg: entry.reasoning || '',
        candidate: entry.title || '',
        company: entry.company || ''
      });
    }
  };

  const { pendingAutoConnect } = await new Promise(r =>
    chrome.storage.local.get({ pendingAutoConnect: null }, r));
  if (!pendingAutoConnect || pendingAutoConnect.companySlug !== slug) {
    // Not our intent — release the flag so a future intent for this same page can fire.
    _autoConnectRanThisLoad = false;
    return;
  }

  const clearIntent = () => new Promise(r => chrome.storage.local.set({ pendingAutoConnect: null }, r));

  // Single deterministic key for ALL company-wide status entries (loading / final
  // summary / "no candidates" error) — so each new status REPLACES the previous one
  // instead of stacking up rows. Person-specific entries (per-name) keep their own keys.
  const statusKey = 'autoconnect-status:' + (pendingAutoConnect.companyName || slug).toLowerCase();

  // Show a "searching" entry so the user sees activity while we expand the list.
  addScanLogEntry({
    state: 'loading',
    title: pendingAutoConnect.companyName || slug,
    reasoning: 'מחפש מפתח בעמוד…',
    dedupKey: statusKey
  });

  // Load existing contacts so we can skip people we've already added (so consecutive
  // clicks on the same job's button progress through the dev list rather than repeatedly
  // trying the same first person).
  const companyName = pendingAutoConnect.companyName || slug;
  const { companyContacts: existingMap = {} } = await new Promise(r =>
    chrome.storage.local.get({ companyContacts: {} }, r));
  const existingForCompany = existingMap[companyName] || [];
  const alreadyContactedNames = new Set(
    existingForCompany.map(c => (typeof normalizeName === 'function')
      ? normalizeName(c.name || '')
      : (c.name || '').toLowerCase().trim())
  );

  // Give LinkedIn a moment to render the people cards (the page is heavy and renders late).
  // Poll up to 5 s for at least one card to appear.
  let cards = [];
  for (let attempt = 0; attempt < 25; attempt++) {
    cards = (typeof extractPeopleCards === 'function') ? extractPeopleCards() : [];
    if (cards.length) break;
    await new Promise(r => setTimeout(r, 200));
  }

  // Hover a card to expose any action buttons that LinkedIn renders only on hover.
  async function hoverCard(cardEl) {
    if (!cardEl) return;
    try { cardEl.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (_) {}
    await new Promise(r => setTimeout(r, 150));
    for (const type of ['mouseover', 'mouseenter', 'pointerover', 'pointerenter']) {
      try { cardEl.dispatchEvent(new MouseEvent(type, { bubbles: true })); } catch (_) {}
    }
    await new Promise(r => setTimeout(r, 350));
  }

  // Try every candidate in the list and return the FIRST that satisfies:
  //   (a) headline scores as dev
  //   (b) name not already in companyContacts for this company
  //   (c) has a recognisable Connect state — one of:
  //       'connect'  → Connect button visible (we'll click & send invite)
  //       'pending'  → invite already sent (just record the relationship)
  //       'connected'→ already 1st-degree (no click, mark connectAccepted too)
  //
  // Uses a one-shot DOM scan to map profileUrl → button (each action type) so the
  // common case is O(N) and avoids hovering every card individually.
  function pickEligibleDev(cardList) {
    const connectMap = buildActionButtonMap('connect');
    const pendingMap = buildActionButtonMap('pending');
    const messageMap = buildActionButtonMap('message');
    const followMap = buildActionButtonMap('follow');
    console.log('[LJM] action maps:', {
      connect: connectMap.size, pending: pendingMap.size,
      message: messageMap.size, follow: followMap.size
    });

    for (const candidate of cardList) {
      const score = (typeof scorePersonRole === 'function') ? scorePersonRole(candidate.headline || '') : { isDev: false };
      if (!score || !score.isDev) continue;
      const candidateName = (typeof normalizeName === 'function')
        ? normalizeName(candidate.name || '')
        : (candidate.name || '').toLowerCase().trim();
      if (alreadyContactedNames.has(candidateName)) continue;

      const url = candidate.profileUrl;
      if (connectMap.has(url)) {
        return { devCard: candidate, mode: 'connect', connectBtn: connectMap.get(url) };
      }
      if (pendingMap.has(url)) {
        return { devCard: candidate, mode: 'pending' };
      }
      if (messageMap.has(url) || followMap.has(url)) {
        // Either:
        //   - Message visible → could be 1st-degree OR Open Profile / InMail
        //   - Follow only visible → LinkedIn shows Follow when Connect is hidden behind More
        // Both are ambiguous on the People page — punt to the profile page where
        // runProfileCheck opens the More menu and disambiguates.
        return { devCard: candidate, mode: 'check_profile' };
      }
      console.log('[LJM] dev', candidate.name, 'has no recognised action button — skipping');
    }
    return null;
  }

  // Helper: find LinkedIn's "Show more results" button. The selectors are kept loose
  // because LinkedIn varies the markup across A/B tests and locales. Uses deepQuerySelectorAll
  // so we also see buttons inside shadow roots when present.
  const findShowMoreButton = () => {
    const candidates = [
      ...(typeof deepQuerySelectorAll === 'function'
        ? deepQuerySelectorAll('button[aria-label*="Show more results" i]')
        : []),
      ...(typeof deepQuerySelectorAll === 'function'
        ? deepQuerySelectorAll('button[aria-label*="Show more" i]')
        : []),
      ...(typeof deepQuerySelectorAll === 'function'
        ? deepQuerySelectorAll('button.scaffold-finite-scroll__load-button')
        : []),
      ...(typeof deepQuerySelectorAll === 'function'
        ? deepQuerySelectorAll('button[class*="show-more" i]')
        : []),
      ...document.querySelectorAll('button[aria-label*="Show more results" i], button[aria-label*="Show more" i], button.scaffold-finite-scroll__load-button, button[class*="show-more" i]')
    ];
    // Plus a text-based scan (covers Hebrew + edge cases where aria-label is missing).
    const allButtons = (typeof deepQuerySelectorAll === 'function')
      ? deepQuerySelectorAll('button')
      : [...document.querySelectorAll('button')];
    for (const b of allButtons) {
      const t = (b.innerText || b.textContent || '').trim().toLowerCase();
      if (!t) continue;
      if (t === 'show more results' || t === 'show more' || t.includes('show more results') ||
          t.includes('להציג עוד תוצאות') || t.includes('הצג עוד תוצאות') || t.includes('הצג עוד')) {
        candidates.push(b);
      }
    }
    // Pick the first visible one (offsetParent != null means rendered + visible).
    return candidates.find(b => b && b.offsetParent !== null) || candidates[0] || null;
  };

  const MAX_EXPANSIONS = 15;

  // Try to find an eligible dev in the currently-loaded cards. If none, expand the
  // list (click "Show more results" / scroll) and try again, up to MAX_EXPANSIONS.
  async function findEligibleWithExpansion() {
    let cards = (typeof extractPeopleCards === 'function') ? extractPeopleCards() : [];
    let picked = pickEligibleDev(cards);
    for (let expansion = 0; !picked && expansion < MAX_EXPANSIONS; expansion++) {
      const beforeCount = cards.length;
      try { window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }); } catch (_) {}
      await new Promise(r => setTimeout(r, 300));
      const moreBtn = findShowMoreButton();
      console.log('[LJM] auto-connect expansion', expansion + 1, '— cards:', beforeCount,
        '— moreBtn:', moreBtn ? (moreBtn.getAttribute('aria-label') || moreBtn.innerText || '(unnamed)').slice(0, 60) : 'NONE');
      if (moreBtn) {
        try { moreBtn.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (_) {}
        await new Promise(r => setTimeout(r, 150));
        try { moreBtn.click(); } catch (_) {}
        try { moreBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); } catch (_) {}
      }
      let grew = false;
      for (let wait = 0; wait < 20; wait++) {
        await new Promise(r => setTimeout(r, 200));
        cards = (typeof extractPeopleCards === 'function') ? extractPeopleCards() : [];
        if (cards.length > beforeCount) { grew = true; break; }
      }
      picked = pickEligibleDev(cards);
      if (!grew && !findShowMoreButton()) break;
    }
    return { picked, cardCount: cards.length };
  }

  // Inline Connect mode: click Connect button → wait for "Add a note" modal → click
  // Send without a note → wait for modal to close. Returns true on success.
  async function handleConnectMode(picked) {
    const devCard = picked.devCard;
    const connectBtn = picked.connectBtn;
    console.log('[LJM] clicking Connect for', devCard.name);
    addScanLogEntry({
      state: 'loading', title: devCard.name, company: companyName,
      reasoning: 'שולח בקשת חיבור…'
    });
    const dialogsBefore = new Set(document.querySelectorAll('[role="dialog"]'));
    fakeClick(connectBtn);
    let dialog = null;
    const dialogWaitStart = Date.now();
    while (Date.now() - dialogWaitStart < 3000) {
      for (const d of document.querySelectorAll('[role="dialog"]')) {
        if (!dialogsBefore.has(d)) { dialog = d; break; }
      }
      if (dialog) break;
      await new Promise(r => setTimeout(r, 150));
    }
    if (!dialog) {
      addScanLogEntry({ state: 'error', title: devCard.name, company: companyName,
        reasoning: '⚠ הלחיצה על Connect לא פתחה מודאל — אולי כפתור שגוי' });
      return false;
    }
    let sendBtn = dialog.querySelector(
      'button[aria-label*="Send without a note" i], ' +
      'button[aria-label*="Send invitation" i], ' +
      'button[aria-label^="Send" i]'
    );
    if (!sendBtn) {
      sendBtn = [...dialog.querySelectorAll('button')].find(b => {
        const t = (b.innerText || b.textContent || '').trim().toLowerCase();
        return ['send', 'send without a note', 'send invitation', 'send now',
                'send invite', 'שלח', 'שלח בקשה'].includes(t);
      });
    }
    if (!sendBtn) {
      addScanLogEntry({ state: 'error', title: devCard.name, company: companyName,
        reasoning: '⚠ המודאל נפתח אבל לא נמצא כפתור Send בתוכו' });
      return false;
    }
    fakeClick(sendBtn);
    const closed = await waitForElementGone('[role="dialog"]', 3000);
    if (!closed) {
      addScanLogEntry({ state: 'error', title: devCard.name, company: companyName,
        reasoning: '⚠ לחצתי Send אבל המודאל לא נסגר — ייתכן שהשליחה נכשלה' });
      return false;
    }
    await persistPeoplePageContact(devCard, 'connect');
    addScanLogEntry({ state: 'match', title: devCard.name, company: companyName,
      reasoning: '✓ נשלחה בקשת חיבור · נשמר ב-' + companyName });
    return true;
  }

  // Pending or connected (already 1st-degree found inline on the people-page card).
  async function handlePendingOrConnectedMode(picked, mode) {
    const devCard = picked.devCard;
    await persistPeoplePageContact(devCard, mode);
    const reason = mode === 'pending'
      ? '⏳ בקשת חיבור הייתה כבר Pending · נוסף ל-' + companyName
      : '✓ כבר מחובר/ת (1st) · נוסף ל-' + companyName;
    addScanLogEntry({ state: 'match', title: devCard.name, company: companyName, reasoning: reason });
    return true;
  }

  // Open the dev's profile in a new tab so runProfileCheck can disambiguate Message
  // / Follow / Pending. Wait (via storage listener) until the profile tab signals
  // completion via lastAutoConnectResult.
  async function handleCheckProfileMode(picked) {
    const devCard = picked.devCard;
    // Force-load the People-page photo so the intent passed to the profile tab
    // already has it (skips the profile-page-header fallback in persistProfileContact).
    const latestPhoto = devCard.photoUrl || await extractPhotoFromCardWithLazyLoad(devCard.cardEl, 500);
    await new Promise(r => chrome.storage.local.set({
      pendingProfileCheck: {
        profileUrl: devCard.profileUrl,
        candidateName: devCard.name,
        candidateHeadline: devCard.headline,
        candidatePhotoUrl: latestPhoto || '',
        companyName,
        companyPeopleUrl: location.href,
        autoCloseTab: true,
        requestedAt: new Date().toISOString()
      }
    }, r));
    addScanLogEntry({
      state: 'loading', title: devCard.name, company: companyName,
      reasoning: 'בודק סטטוס בפרופיל (כרטיסיה חדשה)…'
    });
    const target = devCard.profileUrl.startsWith('http')
      ? devCard.profileUrl
      : 'https://www.linkedin.com' + devCard.profileUrl;
    window.open(target, '_blank');
    const result = await waitForProfileTabResult(devCard.profileUrl, 90000);
    if (!result) {
      addScanLogEntry({
        state: 'error', title: devCard.name, company: companyName,
        reasoning: '⚠ פג זמן ההמתנה לכרטיסיית הפרופיל'
      });
      return false;
    }
    return true;
  }

  // Shared persistence — used by handleConnect / handlePendingOrConnected (the
  // check_profile branch persists itself inside the profile tab).
  async function persistPeoplePageContact(devCard, mode) {
    const now = new Date().toISOString();
    const isConnected = (mode === 'connected');
    // Force-load the photo: scroll card into view + wait up to 500ms for LinkedIn's
    // IntersectionObserver lazy-load to fire. Handles off-screen candidates where
    // the <img> exists but has no src yet.
    const latestPhoto = devCard.photoUrl || await extractPhotoFromCardWithLazyLoad(devCard.cardEl, 500);
    return new Promise(resolve => {
      chrome.storage.local.get({ companyContacts: {} }, ({ companyContacts }) => {
        if (!companyContacts[companyName]) companyContacts[companyName] = [];
        companyContacts[companyName].push({
          name: devCard.name,
          addedAt: now,
          profileUrl: devCard.profileUrl,
          headline: devCard.headline,
          photoUrl: latestPhoto || '',
          status: {
            connectSent: true,
            connectAccepted: isConnected,
            messageSent: false, messageReplied: false, cvSubmitted: false
          },
          statusDates: {
            connectSent: now,
            connectAccepted: isConnected ? now : null,
            messageSent: null, messageReplied: null, cvSubmitted: null
          }
        });
        chrome.storage.local.set({ companyContacts }, resolve);
      });
    });
  }

  // Refresh the "already contacted" set from the latest storage state — important
  // between iterations since handleCheckProfileMode writes from another tab.
  async function refreshAlreadyContacted() {
    const { companyContacts: latest = {} } = await new Promise(r =>
      chrome.storage.local.get({ companyContacts: {} }, r));
    const latestForCompany = latest[companyName] || [];
    alreadyContactedNames.clear();
    for (const c of latestForCompany) {
      alreadyContactedNames.add((typeof normalizeName === 'function')
        ? normalizeName(c.name || '')
        : (c.name || '').toLowerCase().trim());
    }
  }

  // ===== Iteration loop — send up to `totalCount` connections sequentially =====
  const totalCount = Math.max(1, parseInt(pendingAutoConnect.remainingCount, 10) || 1);
  let successCount = 0;

  for (let iter = 0; iter < totalCount; iter++) {
    if (totalCount > 1) {
      addScanLogEntry({
        state: 'loading',
        title: companyName,
        reasoning: `מחפש מפתח ${iter + 1}/${totalCount}…`,
        dedupKey: statusKey
      });
    }
    await refreshAlreadyContacted();

    const { picked, cardCount } = await findEligibleWithExpansion();
    if (!picked) {
      addScanLogEntry({
        state: 'error', title: companyName,
        reasoning: totalCount > 1
          ? `הסתיים: ${successCount}/${totalCount} חיבורים נשלחו · אין יותר מועמדים (${cardCount} נסרקו)`
          : `⚠ לא נמצא מפתח חדש עם כפתור Connect זמין (${cardCount} אנשים נסרקו, ${alreadyContactedNames.size} כבר באנשי קשר)`,
        dedupKey: statusKey
      });
      break;
    }
    const devCard = picked.devCard;
    const mode = picked.mode;
    console.log('[LJM] auto-connect iteration', `${iter + 1}/${totalCount}`, ': picked', devCard.name, '· mode=' + mode);

    let ok = false;
    if (mode === 'connect') {
      ok = await handleConnectMode(picked);
    } else if (mode === 'pending' || mode === 'connected') {
      ok = await handlePendingOrConnectedMode(picked, mode);
    } else if (mode === 'check_profile') {
      ok = await handleCheckProfileMode(picked);
    }

    if (ok) {
      successCount++;
      alreadyContactedNames.add((typeof normalizeName === 'function')
        ? normalizeName(devCard.name)
        : (devCard.name || '').toLowerCase().trim());
    } else {
      console.log('[LJM] iteration failed — stopping loop');
      break;
    }

    if (iter < totalCount - 1) {
      await new Promise(r => setTimeout(r, 1500));
    }
  }

  if (totalCount > 1) {
    addScanLogEntry({
      state: 'match', title: companyName,
      reasoning: `✓ סיום: ${successCount}/${totalCount} חיבורים נשלחו / נשמרו`,
      dedupKey: statusKey
    });
  } else if (successCount > 0) {
    // Single-mode success: per-person row already says what happened. Remove the
    // leftover "מחפש מפתח בעמוד…" status row so the panel isn't cluttered.
    const panel = document.getElementById('ljm-scan-log');
    if (panel) {
      const wanted = 'k:' + statusKey;
      for (const el of panel.querySelectorAll('[data-key-explicit]')) {
        if (el.dataset.keyExplicit === wanted) { el.remove(); break; }
      }
      updateScanLogCount(panel);
    }
  }

  await clearIntent();

  // Flush pending storage writes (publishAutoConnectActivity is fire-and-forget
  // inside the addScanLogEntry wrapper; this guarantees ALL writes complete before
  // we close the tab, otherwise the activity log may lose final entries).
  await new Promise(r => chrome.storage.local.set({ _ljmAutoConnectFlush: Date.now() }, r));

  // Auto-close the People page after the user has had a moment to see the final state.
  // The tab was opened by window.open from the popup (script-initiated), so the
  // browser allows window.close() to succeed here.
  setTimeout(() => {
    try { window.close(); } catch (_) {}
  }, 1500);
}

// Resolve when the profile tab writes a lastAutoConnectResult for the given profileUrl
// (or when maxMs elapses). Used by runAutoConnect's loop to wait between iterations
// that involve check_profile navigation.
function waitForProfileTabResult(expectedProfileUrl, maxMs) {
  return new Promise(resolve => {
    const expectedSlugMatch = (expectedProfileUrl || '').match(/\/in\/([^/?#]+)/);
    const expectedSlug = expectedSlugMatch ? expectedSlugMatch[1] : null;
    let timer = null;
    const listener = (changes, area) => {
      if (area !== 'local' || !changes.lastAutoConnectResult) return;
      const result = changes.lastAutoConnectResult.newValue;
      if (!result) return;
      const slugMatch = (result.profileUrl || '').match(/\/in\/([^/?#]+)/);
      if (slugMatch && expectedSlug && slugMatch[1] === expectedSlug) {
        chrome.storage.onChanged.removeListener(listener);
        if (timer) clearTimeout(timer);
        resolve(result);
      }
    };
    chrome.storage.onChanged.addListener(listener);
    timer = setTimeout(() => {
      chrome.storage.onChanged.removeListener(listener);
      resolve(null);
    }, maxMs || 90000);
  });
}

// ============================================================
// Profile-page check — disambiguates "Message" by opening the person's profile,
// clicking "More", and inspecting the dropdown for Connect / Remove connection.
// Triggered when runAutoConnect on a People page punts a Message-only candidate
// here via the pendingProfileCheck intent.
// ============================================================
let _profileCheckRanThisLoad = false;

// Walk up from a button to detect if it sits inside a sidebar card that belongs
// to a DIFFERENT /in/{slug}/ profile (e.g. "More profiles for you" cards). If the
// nearest profile-link ancestor points elsewhere → this button isn't for us.
function isButtonForCurrentProfile(btn, currentSlug) {
  if (!currentSlug) return true; // can't determine — be permissive
  let el = btn;
  for (let i = 0; i < 12 && el; i++) {
    if (el.querySelector) {
      const links = el.querySelectorAll('a[href*="/in/"]');
      for (const link of links) {
        const href = link.getAttribute('href') || '';
        const m = href.match(/\/in\/([^/?#]+)/);
        if (m && m[1] !== currentSlug) {
          return false; // sidebar card for someone else
        }
      }
    }
    el = el.parentElement;
  }
  return true; // no foreign profile link found nearby → assume it's for the current profile
}

// Find a top-level Pending button on the profile header — indicates an invite has
// already been sent (awaiting acceptance). Same scoping rules as findTopLevelConnectButton.
function findTopLevelPendingButton() {
  const currentSlugMatch = location.pathname.match(/^\/in\/([^/]+)/);
  const currentSlug = currentSlugMatch ? currentSlugMatch[1] : null;
  const all = (typeof deepQuerySelectorAll === 'function')
    ? deepQuerySelectorAll('button, a, [role="button"]')
    : [...document.querySelectorAll('button, a, [role="button"]')];
  for (const b of all) {
    if (b.closest && (b.closest('[role="menu"]') || b.closest('.artdeco-dropdown__content'))) continue;
    if (!isButtonForCurrentProfile(b, currentSlug)) continue;
    const al = (b.getAttribute('aria-label') || '').toLowerCase();
    const rawText = (b.innerText || b.textContent || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const stripped = rawText.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    const matches =
      al.includes('pending') ||
      al.includes('withdraw invitation') ||
      stripped === 'pending' ||
      stripped === 'ממתין' ||
      stripped === 'ממתינה';
    if (!matches) continue;
    const rect = b.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    return b;
  }
  return null;
}

// Find a Connect button at the TOP-LEVEL of the profile page (next to Message/More) —
// NOT inside an open dropdown, and NOT inside a sidebar card for a DIFFERENT person.
// Some LinkedIn profile layouts surface Connect as a primary header button (especially
// for 2nd/3rd-degree devs that LinkedIn wants to encourage you to connect with).
//
// Casts a wide net: includes <a> and [role="button"] (LinkedIn sometimes renders the
// Connect action as a non-<button> element via their artdeco-button design system).
// Text matching strips leading/trailing non-word chars (icons render as "+ Connect").
function findTopLevelConnectButton() {
  const currentSlugMatch = location.pathname.match(/^\/in\/([^/]+)/);
  const currentSlug = currentSlugMatch ? currentSlugMatch[1] : null;
  const all = (typeof deepQuerySelectorAll === 'function')
    ? deepQuerySelectorAll('button, a, [role="button"]')
    : [...document.querySelectorAll('button, a, [role="button"]')];
  for (const b of all) {
    // Skip elements inside open dropdowns — those are handled by the More-menu branch.
    if (b.closest && (b.closest('[role="menu"]') || b.closest('.artdeco-dropdown__content'))) continue;
    // Skip elements that belong to another profile (sidebar "More profiles for you").
    if (!isButtonForCurrentProfile(b, currentSlug)) continue;
    const al = (b.getAttribute('aria-label') || '').toLowerCase();
    const rawText = (b.innerText || b.textContent || '').trim().toLowerCase().replace(/\s+/g, ' ');
    // Strip leading/trailing non-word characters so "+ Connect" / " Connect " all
    // normalise to "connect".
    const stripped = rawText.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    const matches =
      // aria-label variants
      al === 'connect' ||
      al.startsWith('connect ') ||
      al.endsWith(' connect') ||
      /invite .* to connect/i.test(al) ||
      al.startsWith('connect with ') ||
      // Stripped visible text — exact match against our known labels
      stripped === 'connect' ||
      stripped === 'התחבר' ||
      stripped === 'להתחבר';
    if (!matches) continue;
    const rect = b.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    return b;
  }
  return null;
}

// Find the top-level "Message" button on a profile header — used by the contact-
// row "💬 הודעה" button to surface LinkedIn's floating messaging widget. Same
// scoping rules as findTopLevelConnectButton (skip dropdowns + sidebar profiles).
function findTopLevelMessageButton() {
  const currentSlugMatch = location.pathname.match(/^\/in\/([^/]+)/);
  const currentSlug = currentSlugMatch ? currentSlugMatch[1] : null;
  const all = (typeof deepQuerySelectorAll === 'function')
    ? deepQuerySelectorAll('button, a, [role="button"]')
    : [...document.querySelectorAll('button, a, [role="button"]')];
  for (const b of all) {
    if (b.closest && (b.closest('[role="menu"]') || b.closest('.artdeco-dropdown__content'))) continue;
    if (!isButtonForCurrentProfile(b, currentSlug)) continue;
    const al = (b.getAttribute('aria-label') || '').toLowerCase();
    const rawText = (b.innerText || b.textContent || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const stripped = rawText.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    const matches =
      al === 'message' ||
      al.startsWith('message ') ||
      al.startsWith('send message') ||
      stripped === 'message' ||
      stripped === 'הודעה' ||
      stripped === 'שלח הודעה';
    if (!matches) continue;
    const rect = b.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    return b;
  }
  return null;
}

let _messageOpenRanThisLoad = false;

// Auto-click the profile header's "Message" button when pendingMessageOpen
// matches the current profile. Opens LinkedIn's floating messaging widget
// (bottom-right) with this contact's conversation pre-loaded.
async function runMessageOpenCheck() {
  if (!isTopFrame || !isProfilePage()) return false;
  if (_messageOpenRanThisLoad) return false;
  const { pendingMessageOpen } = await new Promise(r =>
    chrome.storage.local.get({ pendingMessageOpen: null }, r));
  if (!pendingMessageOpen || !pendingMessageOpen.profileUrl) return false;
  // Match by slug — intent profileUrl ends with /in/{slug}/, current pathname also.
  const intentSlugMatch = (pendingMessageOpen.profileUrl || '').match(/\/in\/([^/?#]+)/);
  const currentSlugMatch = location.pathname.match(/^\/in\/([^/?#]+)/);
  if (!intentSlugMatch || !currentSlugMatch || intentSlugMatch[1] !== currentSlugMatch[1]) return false;
  // Stale check — ignore intents older than 2 minutes (user probably abandoned).
  if (Date.now() - (pendingMessageOpen.ts || 0) > 2 * 60 * 1000) {
    chrome.storage.local.set({ pendingMessageOpen: null });
    return false;
  }
  _messageOpenRanThisLoad = true;

  // Wait for the profile header to render the Message button.
  let msgBtn = null;
  for (let i = 0; i < 30 && !msgBtn; i++) {
    msgBtn = findTopLevelMessageButton();
    if (!msgBtn) await new Promise(r => setTimeout(r, 200));
  }

  if (msgBtn) {
    console.log('[LJM] message-open: clicking Message for', pendingMessageOpen.contactName || '(?)');
    try { msgBtn.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (_) {}
    await new Promise(r => setTimeout(r, 200));
    if (typeof fakeClick === 'function') fakeClick(msgBtn);
    else { try { msgBtn.click(); } catch (_) {} }
  } else {
    console.log('[LJM] message-open: Message button not found on profile');
    chrome.storage.local.set({ pendingMessageOpen: null });
    if (pendingMessageOpen.telegramApprovalId) {
      await reportTelegramApprovalResult(pendingMessageOpen.telegramApprovalId,
        { ok: false, error: 'profile-message-button-not-found' });
    }
    return true;
  }

  // If the intent includes a messageBody — we're in the Telegram-approval
  // fallback path: profile→Message→widget opens here, now type body + send.
  if (pendingMessageOpen.messageBody) {
    // Wait for the widget header to appear in the bottom-right + give it a
    // beat to settle (LinkedIn animates it open).
    await new Promise(r => setTimeout(r, 1500));
    const result = await openMessagingWidgetInPlace(
      pendingMessageOpen.contactName || '',
      pendingMessageOpen.profileUrl,
      {
        messageBody: pendingMessageOpen.messageBody,
        _skipComposeClick: true,
        // Honor the popup's "leave Send to the user" flag (set on the
        // "💬 הודעה" button). Telegram-approval intents never set this so
        // they still auto-send.
        skipSendClick: !!pendingMessageOpen.skipSendClick,
        // Forward markOnSend (company/contactIndex/jobId/jobTitle) so the
        // user's Send click appends a history entry with the right context.
        markOnSend: pendingMessageOpen.markOnSend || null
      }
    );
    chrome.storage.local.set({ pendingMessageOpen: null });
    if (pendingMessageOpen.telegramApprovalId) {
      await reportTelegramApprovalResult(pendingMessageOpen.telegramApprovalId, result);
    }
    return true;
  }

  // Clear the intent so a future visit doesn't re-trigger.
  chrome.storage.local.set({ pendingMessageOpen: null });
  // Don't close the tab — the user types in the messaging widget here.
  return true;
}

// Called from the profile-navigation fallback after a Telegram-approved auto-send
// succeeds OR fails on the profile flow. Looks up the pending entry by id,
// updates its Telegram message + contact status.
// Extract a contact's degree-of-connection from the CURRENT profile page DOM.
// Returns '1st' | '2nd' | '3rd' | 'pending' | 'self' | 'unknown'.
//
// LinkedIn's profile page renders the degree in multiple places depending on
// the UI version — we try several heuristics and take the first that works.
function extractProfileDegree() {
  const all = (typeof deepGetAllElements === 'function')
    ? deepGetAllElements()
    : [...document.querySelectorAll('*')];

  // Heuristic 1: span with class containing "dist-value" (older UI) — text is "1st" / "2nd" / "3rd+"
  for (const el of all) {
    if (!el.className || !el.className.toString) continue;
    const cls = el.className.toString();
    if (!/dist-value|distance-badge/i.test(cls)) continue;
    const t = (el.innerText || el.textContent || '').trim().toLowerCase();
    if (t === '1st') return '1st';
    if (t === '2nd') return '2nd';
    if (t === '3rd' || t === '3rd+') return '3rd';
  }

  // Heuristic 2: aria-label hints (Hebrew + English) on degree badges/icons.
  for (const el of all) {
    if (!el.getAttribute) continue;
    const aria = (el.getAttribute('aria-label') || '').toLowerCase();
    if (!aria) continue;
    if (aria.includes('1st degree connection') || aria === '1st' ||
        aria.includes('דרגה ראשונה') || aria.includes('1st-degree')) return '1st';
    if (aria.includes('2nd degree') || aria.includes('דרגה שנייה') || aria === '2nd') return '2nd';
    if (aria.includes('3rd+ degree') || aria.includes('3rd degree') || aria === '3rd') return '3rd';
  }

  // Heuristic 3: text-content match near the top of the page (within the header card).
  // Look for a small leaf element whose text is exactly "1st", "2nd", "3rd", or "3rd+".
  const leaves = all.filter(el =>
    el.children && el.children.length === 0 &&
    el.tagName && /^(SPAN|DIV|LI)$/i.test(el.tagName)
  );
  for (const el of leaves) {
    const t = (el.textContent || '').trim();
    if (t === '· 1st' || t === '1st degree connection' || /^1st(\s*degree)?$/i.test(t)) return '1st';
    if (t === '· 2nd' || /^2nd(\s*degree)?$/i.test(t)) return '2nd';
    if (t === '· 3rd+' || t === '· 3rd' || /^3rd\+?(\s*degree)?$/i.test(t)) return '3rd';
  }

  // Heuristic 4: primary CTA button on the profile.
  // - "Message" present (without "Connect") → most likely 1st-degree
  // - "Pending" → invitation already sent, not accepted yet
  // - "Connect" present → not yet 1st-degree
  const cta = (sel) => {
    const els = (typeof deepQuerySelectorAll === 'function') ? deepQuerySelectorAll(sel) : [...document.querySelectorAll(sel)];
    return els.find(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.top < 700; // above the fold-ish
    });
  };
  if (cta('button[aria-label*="Pending" i]')) return 'pending';
  const hasMessageCta = !!cta('button[aria-label*="Message " i], a[href*="/messaging/"][role="button"]');
  const hasConnectCta = !!cta('button[aria-label*="Invite" i][aria-label*="connect" i], button[aria-label="Connect" i]');
  if (hasMessageCta && !hasConnectCta) return '1st';
  if (hasConnectCta) return '2nd';

  return 'unknown';
}

// Profile-page handler for the per-contact verification flow triggered by
// background.js's `VERIFY_PENDING_CONNECTIONS`. Reads `pendingConnectionVerify`
// from storage; if the slug matches the current profile, extracts the degree
// and writes `connectionVerifyResult` back so the background worker can read
// it and decide what to do (mark accepted / move on).
let _connectionVerifyRanThisLoad = false;
async function runConnectionVerifyCheck() {
  if (!isTopFrame || !isProfilePage()) return false;
  if (_connectionVerifyRanThisLoad) return false;
  const { pendingConnectionVerify } = await new Promise(r =>
    chrome.storage.local.get({ pendingConnectionVerify: null }, r));
  if (!pendingConnectionVerify || !pendingConnectionVerify.profileUrl) return false;
  // Slug-match guard — only run if we're on the EXPECTED profile (otherwise
  // a stale intent from a previous /refresh could mis-fire on a profile the
  // user navigated to manually).
  const intentSlug = (pendingConnectionVerify.profileUrl.match(/\/in\/([^/?#]+)/) || [])[1];
  const currentSlug = (location.pathname.match(/^\/in\/([^/?#]+)/) || [])[1];
  if (!intentSlug || !currentSlug || intentSlug !== currentSlug) return false;
  if (Date.now() - (pendingConnectionVerify.ts || 0) > 60_000) {
    // Stale intent — clear and ignore.
    await new Promise(r => chrome.storage.local.set({ pendingConnectionVerify: null }, r));
    return false;
  }
  _connectionVerifyRanThisLoad = true;

  // Retry up to ~5 seconds for the degree indicator to render (profile UI
  // can be slow to populate after navigation).
  let degree = 'unknown';
  for (let i = 0; i < 25 && degree === 'unknown'; i++) {
    degree = extractProfileDegree();
    if (degree === 'unknown') await new Promise(r => setTimeout(r, 200));
  }
  console.log('[LJM] connection-verify:', pendingConnectionVerify.contactName,
    '@', pendingConnectionVerify.companyName, '→ degree=' + degree);

  await new Promise(r => chrome.storage.local.set({
    connectionVerifyResult: {
      profileUrl: pendingConnectionVerify.profileUrl,
      contactName: pendingConnectionVerify.contactName,
      companyName: pendingConnectionVerify.companyName,
      degree,
      ts: Date.now()
    },
    pendingConnectionVerify: null
  }, r));
  return true;
}

// ============================================================
// Interview-questions scraper for theworker.co.il
// Triggered by background.js's SCRAPE_INTERVIEW_QUESTIONS via a
// `pendingInterviewQuestionsScrape: {jobId, company, roleHint, ts}` intent.
//
// State machine driven by current URL:
//   1. On the homepage `/`: type company name in the search input + click
//      the first autocomplete option → navigates to /company/interviews/...
//   2. On a /company/interviews/... page: pick the closest role from the
//      role <select> via simple word-overlap with roleHint, wait for the
//      filtered list to render, extract question cards, write result.
//
// Result shape:
//   interviewQuestionsScrapeResult: {
//     jobId, ok, error?,
//     scrapedRoleFilter, totalAvailable, companyPageUrl,
//     questions: [{role, interviewMonth, postedDate, processNotes,
//                  questionText, sourceUrl}],
//     ts
//   }
// ============================================================
let _theWorkerScrapeRanThisLoad = false;

// Find the orange "submit" (magnifying-glass) button that sits right next to
// the company-name input. theworker autocompletes only on Hebrew input, so
// when we type English we rely on clicking this button to submit the search.
function findTheWorkerSearchSubmitButton(input) {
  if (!input) return null;
  const inputRect = input.getBoundingClientRect();
  const inputCenterY = (inputRect.top + inputRect.bottom) / 2;
  const candidates = [...document.querySelectorAll(
    'button, [role="button"], input[type="submit"], input[type="image"], a[href*="search"]'
  )];

  // Pass 1 — strong identifiers: aria-label/title/text says "search" / "חפש".
  const SEARCH_HINT = /חפש|חיפוש|search|submit|🔍/i;
  for (const btn of candidates) {
    if (btn === input) continue;
    const r = btn.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const btnCenterY = (r.top + r.bottom) / 2;
    if (Math.abs(btnCenterY - inputCenterY) > 40) continue;
    const dx = Math.min(
      Math.abs(r.right - inputRect.left),
      Math.abs(r.left - inputRect.right)
    );
    if (dx > 150) continue;
    const label = [
      btn.getAttribute('aria-label') || '',
      btn.getAttribute('title') || '',
      btn.getAttribute('value') || '',
      btn.innerText || btn.textContent || '',
      // Inline SVG hints — a magnifying glass icon often has an inline title
      ...[...btn.querySelectorAll('title, [aria-label]')].map(x => x.textContent || x.getAttribute('aria-label') || '')
    ].join(' ');
    if (SEARCH_HINT.test(label)) return btn;
    // Also: an input[type=submit] right next to a search input is highly
    // suggestive even without a label.
    if ((btn.tagName === 'INPUT') && /submit|image/.test((btn.getAttribute('type') || '').toLowerCase())) {
      return btn;
    }
  }

  // Pass 2 — visual proximity only: same row, ≤100px horizontal distance.
  let best = null;
  let bestDist = Infinity;
  for (const btn of candidates) {
    if (btn === input) continue;
    const r = btn.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const btnCenterY = (r.top + r.bottom) / 2;
    if (Math.abs(btnCenterY - inputCenterY) > 30) continue;
    const dx = Math.min(
      Math.abs(r.right - inputRect.left),
      Math.abs(r.left - inputRect.right)
    );
    if (dx > 100) continue;
    // Skip large nav/menu items
    if (r.width > 250) continue;
    if (dx < bestDist) { bestDist = dx; best = btn; }
  }
  return best;
}

// Heuristic search for the company-name input on theworker. Placeholders are
// in Hebrew so we match either by placeholder, aria-label, or by being a
// large visible text input near the top of the page.
function findTheWorkerCompanySearchInput() {
  const candidates = [...document.querySelectorAll('input[type="text"], input:not([type]), input[type="search"]')];
  for (const el of candidates) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const ph = (el.getAttribute('placeholder') || '');
    const aria = (el.getAttribute('aria-label') || '');
    // /interviews page uses "חפש מידע על חברה" (literally "search info about company")
    if (
      ph.includes('הקלד שם חברה') || ph.includes('שם חברה') ||
      ph.includes('חפש מידע על חברה') || ph.includes('מידע על חברה') ||
      ph.includes('חפש חברה') || ph.includes('חיפוש חברה') ||
      aria.includes('חברה') || aria.includes('company')
    ) {
      console.log('[LJM theworker] matched company input by placeholder/aria:', ph || aria);
      return el;
    }
  }
  // Fallback: largest visible text input in the top half of the page.
  let best = null;
  let bestArea = 0;
  for (const el of candidates) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.top > window.innerHeight * 0.5) continue;
    if (r.width < 150) continue;
    const area = r.width * r.height;
    if (area > bestArea) { best = el; bestArea = area; }
  }
  return best;
}

// React-aware char-by-char typing (same pattern used elsewhere in this file).
function _theWorkerTypeIntoInput(input, text) {
  const proto = window.HTMLInputElement && window.HTMLInputElement.prototype;
  const nativeSetter = proto && Object.getOwnPropertyDescriptor(proto, 'value').set;
  input.focus();
  try { input.select(); } catch (_) {}
  if (nativeSetter) nativeSetter.call(input, '');
  else input.value = '';
  input.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'deleteContentBackward' }));
  let cur = '';
  for (const ch of text) {
    cur += ch;
    if (nativeSetter) nativeSetter.call(input, cur);
    else input.value = cur;
    input.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: ch }));
    input.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true }));
  }
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

// Diagnostic helper — dumps every element below the input that has text,
// with its tag/rect/text/children-count. Run this when the autocomplete
// detector fails so we can see exactly what the suggestion element looks
// like in the actual DOM.
function _theWorkerDumpAutocompleteCandidates(input) {
  if (!input) return;
  const inputRect = input.getBoundingClientRect();
  const all = [...document.querySelectorAll('*')];
  const candidates = [];
  for (const el of all) {
    if (el === input) continue;
    if (el.contains(input)) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.top < inputRect.bottom - 5) continue;
    if (r.top > inputRect.bottom + 200) continue;
    const horizOverlap = Math.min(r.right, inputRect.right) - Math.max(r.left, inputRect.left);
    if (horizOverlap < 40) continue;
    const txt = (el.innerText || el.textContent || '').trim();
    if (!txt || txt.length > 200) continue;
    candidates.push({
      tag: el.tagName.toLowerCase(),
      cls: (el.className || '').toString().slice(0, 40),
      id: (el.id || '').slice(0, 30),
      role: el.getAttribute('role') || '',
      childN: el.children.length,
      txt: txt.slice(0, 80),
      x: Math.round(r.left), y: Math.round(r.top),
      w: Math.round(r.width), h: Math.round(r.height),
      el
    });
  }
  console.log('[LJM theworker] dump · inputRect=' +
    JSON.stringify({x: Math.round(inputRect.left), y: Math.round(inputRect.top),
      w: Math.round(inputRect.width), h: Math.round(inputRect.height)}));
  console.log('[LJM theworker] dump · candidates below input:', candidates.length);
  for (const c of candidates.slice(0, 25)) {
    console.log('[LJM theworker]   →', c.tag,
      'cls=' + c.cls,
      'role=' + c.role,
      'children=' + c.childN,
      'y=' + c.y, 'h=' + c.h, 'w=' + c.w,
      '· text=' + JSON.stringify(c.txt));
  }
}

// Wait for an autocomplete-like dropdown to appear under the input.
// Returns the first visible option element, or null on timeout.
//
// theworker.co.il's autocomplete shows up as a small box immediately below
// the input, containing the company's Hebrew name (e.g. type "IBI Investment
// House" → see "IBI בית השקעות"). The exact tag varies (div / li / a / ...),
// so we walk all elements and filter geometrically:
//   - vertically: top edge within [inputBottom-5, inputBottom+200]
//   - horizontally: overlaps with input's horizontal extent
//   - leaf-ish: no descendants that themselves have visible distinct text
//   - text: 2..100 chars, not the input's own value verbatim
async function _theWorkerWaitForAutocompleteOption(input, maxMs = 4000) {
  const inputRect = input.getBoundingClientRect();
  const inputValue = (input.value || '').trim();
  const deadline = Date.now() + maxMs;
  let pollCount = 0;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 200));
    pollCount++;
    // Scan a broad selector — include divs/spans/anchors/li because the
    // popup may be rendered as a plain div container.
    const all = [...document.querySelectorAll('li, a, [role="option"], [role="listbox"] *, div, span, td, tr')];
    for (const el of all) {
      if (el === input) continue;
      if (el.contains(input)) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;

      // Geometry — must sit just below the input, overlap horizontally.
      if (r.top < inputRect.bottom - 5) continue;
      if (r.top > inputRect.bottom + 200) continue;
      const horizOverlap = Math.min(r.right, inputRect.right) - Math.max(r.left, inputRect.left);
      if (horizOverlap < 40) continue;

      // Size sanity — autocomplete row is roughly input width and not huge.
      if (r.width > inputRect.width * 3) continue;
      if (r.height > 80) continue;

      // Must be leaf-ish: no child with its own distinct text (avoid catching
      // big container divs that wrap many options).
      let hasTexyChild = false;
      for (const c of el.children) {
        const ct = (c.textContent || '').trim();
        if (ct.length > 2 && ct.length < 200) { hasTexyChild = true; break; }
      }
      if (hasTexyChild && el.children.length > 1) continue;

      const txt = (el.innerText || el.textContent || '').trim();
      if (!txt || txt.length < 2 || txt.length > 100) continue;
      // Skip the typed value verbatim — we want the *suggestion* (usually Hebrew),
      // not a reflection of what we typed.
      if (inputValue && txt === inputValue) continue;
      // Skip common UI chrome text.
      if (/^(חיפוש|search|menu|פתח|סגור|אנגלית|עברית|תפריט)$/i.test(txt)) continue;
      // Skip if it's actually inside the input/form chrome (e.g. placeholder)
      if (el.matches('input, textarea, select, button')) continue;

      console.log('[LJM theworker] autocomplete found after', pollCount,
        'polls · tag=' + el.tagName.toLowerCase() + ' · text=', txt.slice(0, 80));
      return el;
    }
  }
  console.warn('[LJM theworker] autocomplete wait timed out after', pollCount, 'polls');
  return null;
}

// On the company page, pick the role <option> whose text most overlaps with
// the saved job's title. Returns the picked option text (for storage).
function _theWorkerPickRoleOption(roleHint) {
  const selects = [...document.querySelectorAll('select')];
  if (!selects.length) return { picked: null, label: '' };
  // Prefer the select whose options include role-like values. Otherwise
  // fall back to the first <select> visible on the page.
  let target = null;
  for (const s of selects) {
    const r = s.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const opts = [...s.options].map(o => (o.text || '').trim()).filter(Boolean);
    if (!opts.length) continue;
    if (opts.some(t => /תפקיד/.test(t))) { target = s; break; }
    if (!target) target = s;
  }
  if (!target) return { picked: null, label: '' };

  const hintWords = new Set(
    (roleHint || '').toLowerCase().split(/\s+/)
      .filter(w => w.length >= 3)
  );
  let bestIdx = 0;
  let bestScore = 0;
  for (let i = 0; i < target.options.length; i++) {
    const text = (target.options[i].text || '').trim();
    if (!text) continue;
    if (/כל התפקידים/i.test(text)) continue; // skip the default; only use as fallback
    const words = text.toLowerCase().split(/\s+/).filter(w => w.length >= 3);
    let score = 0;
    for (const w of words) if (hintWords.has(w)) score++;
    if (score > bestScore) { bestScore = score; bestIdx = i; }
  }
  // If no overlap found, leave on default "כל התפקידים" (index 0 typically).
  // Otherwise pick the best.
  if (bestScore > 0) {
    target.selectedIndex = bestIdx;
    target.dispatchEvent(new Event('change', { bubbles: true }));
    return { picked: target, label: (target.options[bestIdx].text || '').trim() };
  }
  // Default — leave alone but report what it shows.
  return { picked: target, label: (target.options[target.selectedIndex || 0].text || '').trim() };
}

// Walk DOM to extract question cards. Each card has a heading like
// "ראיון לתפקיד {ROLE}" + labelled rows (פרטים כלליים / שאלות מתוך הראיון / תשובות).
function extractInterviewQuestionEntries(maxCount = 10) {
  // Pass 1 — find all heading elements ("ראיון לתפקיד {ROLE} {MONTH YEAR}").
  // Take the INNERMOST element holding the heading text (so a parent <div>
  // doesn't count if its child <span>/<h3> has the same prefix).
  const all = [...document.querySelectorAll('*')];
  const headings = [];
  for (const el of all) {
    const t = (el.textContent || '').trim();
    if (!t || !/^ראיון\s+לתפקיד\s+\S/.test(t)) continue;
    let isAncestor = false;
    for (const c of el.children) {
      const ct = (c.textContent || '').trim();
      if (/^ראיון\s+לתפקיד\s+\S/.test(ct)) { isAncestor = true; break; }
    }
    if (!isAncestor) headings.push({ el, text: t });
  }
  console.log('[LJM theworker] extract: found', headings.length, 'heading candidates · sample:',
    headings.slice(0, 3).map(h => h.text.slice(0, 60)));

  // Walks the DOM tree in document order, returning the next NODE (including
  // text nodes) after `node`. We need text nodes because theworker uses
  // <td>line1<br>line2<br>line3</td> layouts — the lines are siblings of <br>
  // (not separate elements), and an element-only walk misses them entirely.
  function _nextNodeInDocOrder(node) {
    if (node.firstChild) return node.firstChild;
    let cur = node;
    while (cur) {
      if (cur.nextSibling) return cur.nextSibling;
      cur = cur.parentNode;
    }
    return null;
  }

  // Detect inline JS template noise from theworker's jQuery editable() widget
  // for "הוסף תשובה". The previous broad filter (function/var/<input/braces)
  // rejected real questions that happened to mention these terms (e.g. "מה
  // ההבדל בין var ו-let?" or questions with code snippets). This narrow
  // filter targets ONLY identifiers unique to the theworker editor template
  // — those will never appear in a real interview question.
  function _isCodeOrTemplate(s) {
    if (!s) return false;
    // theworker-specific identifiers (unique to their editor template)
    if (/editor_ok_button|interview\/newanswer|edit_me_\d+/i.test(s)) return true;
    // jQuery selector pattern that's part of the editable() template
    if (/\$\([\'"]:input[\'"]/.test(s)) return true;
    // jQuery editable widget config object signature
    if (/cssclass\s*:\s*[\'"][\w\-]+[\'"]/.test(s)) return true;
    return false;
  }

  // Pass 2 — for each heading, collect the leaf elements (no children) that
  // appear AFTER it and BEFORE the next heading in document order. These
  // leaves form the heading's "card" — they're guaranteed to be unique to
  // it, so we never accidentally merge or drop cards (the previous
  // card-walking approach with seenCards de-duped neighbouring cards that
  // happened to share a parent container).
  const results = [];
  let skippedNoQuestion = 0;
  for (let hi = 0; hi < headings.length; hi++) {
    if (results.length >= maxCount) break;
    const h = headings[hi];
    const nextHeadEl = headings[hi + 1] ? headings[hi + 1].el : null;

    // Walk text nodes (NOT just elements) so we capture content inside
    // <td>line1<br>line2</td> — the lines are text-node siblings of <br>.
    // Each entry in cardTexts is a trimmed string.
    const cardTexts = [];
    let cur = h.el;
    let walked = 0;
    while (cur && walked < 800) {
      cur = _nextNodeInDocOrder(cur);
      if (!cur) break;
      // Stop at next heading element.
      if (nextHeadEl) {
        if (cur === nextHeadEl) break;
        if (cur.nodeType === 1 && cur.contains && cur.contains(nextHeadEl)) break;
      }
      // Only process text nodes (nodeType 3).
      if (cur.nodeType === 3) {
        // Skip text inside <script>/<style>/<textarea> — those hold inline
        // JS templates that would otherwise look like question text.
        const p = cur.parentNode;
        if (p && p.nodeType === 1 &&
            (p.closest('script') || p.closest('style') || p.closest('textarea'))) {
          walked++;
          continue;
        }
        const t = cur.textContent.trim();
        if (t) cardTexts.push(t);
      }
      walked++;
    }

    // Parse heading: "ראיון לתפקיד {ROLE} {MONTH YEAR?}"
    const m = h.text.match(/^ראיון\s+לתפקיד\s+(.+)$/);
    const headingTail = m ? m[1].trim() : '';
    const monthMatch = headingTail.match(/(.+?)\s+([֐-׿A-Za-z]+\s*\d{4})\s*$/);
    const role = monthMatch ? monthMatch[1].trim() : headingTail;
    const interviewMonth = monthMatch ? monthMatch[2].trim() : '';

    // Scan text strings for the labelled rows + posted-date pattern.
    let processNotes = '';
    let questionText = '';
    let postedDate = '';
    // NOTE: regex \b (word boundary) does NOT work on Hebrew characters in
    // JavaScript — `/^תשובות\b/.test("תשובות")` returns false. So we use
    // an explicit alternation: end-of-string or a non-Hebrew separator.
    const isNextSectionLabel = (v) =>
      /^שאלות\s+מתוך/.test(v) ||
      /^תשובות($|[:\s])/.test(v) ||
      /^פרטים\s+כלליים/.test(v) ||
      /^הוסף\s+תשובה/.test(v);

    for (let i = 0; i < cardTexts.length; i++) {
      const t = cardTexts[i];
      if (!t) continue;
      const dm = t.match(/^(\d{1,2}\.\d{1,2}\.\d{4})$/);
      if (dm) { postedDate = dm[1]; continue; }

      if (/^פרטים\s+כלליים/.test(t)) {
        const parts = [];
        for (let j = i + 1; j < cardTexts.length; j++) {
          const v = cardTexts[j];
          if (!v) continue;
          if (isNextSectionLabel(v)) break;
          if (_isCodeOrTemplate(v)) continue;
          parts.push(v);
        }
        processNotes = parts.join('\n');
      }
      if (/^שאלות\s+מתוך/.test(t)) {
        const parts = [];
        for (let j = i + 1; j < cardTexts.length; j++) {
          const v = cardTexts[j];
          if (!v) continue;
          if (isNextSectionLabel(v)) break;
          if (_isCodeOrTemplate(v)) continue;
          parts.push(v);
        }
        questionText = parts.join('\n');
      }
    }
    if (!questionText) { skippedNoQuestion++; continue; }
    results.push({
      role,
      interviewMonth,
      postedDate,
      processNotes,
      questionText,
      sourceUrl: location.href.split('#')[0]
    });
  }
  console.log('[LJM theworker] extract: kept', results.length, '· skipped (no question text)=' + skippedNoQuestion);
  return results;
}

// ============================================================
// ⭐ חברות נבחרות — per-company jobs scrape (Iteration 26)
// Triggered by the `pendingCompanyJobsScrape` intent set by background.js.
// State machine:
//   - On /company/<slug>/jobs/: scroll-load cards → extract jobIds →
//     filter to unseen (vs savedJobs + rejectedJobsCache) → cap at 20 →
//     persist `companyJobsScrapeProgress` → navigate to first /jobs/view/.
//   - On /jobs/view/<id>/: wait ~9s for the existing analyze() → extractJob()
//     → handleJob() pipeline to save/reject the job, then advance cursor →
//     either navigate to the next jobId OR write `companyJobsScrapeResult`
//     when the queue is exhausted.
// Per-job timeout is generous because analyze() debounce + AI call can take
// 8s on slow runs. The whole scrape is bounded by background.js (~6 min).
// ============================================================
let _companyJobsTickInFlight = false;
const COMPANY_JOBS_SCRAPE_NAV_DEBOUNCE_MS = 3_000;
// LinkedIn geographic id for Israel — applied to every company-jobs scrape
// so the scan covers only Israel-based positions (matches the user's job-
// search scope; a DealHub Worldwide result returns USA/UK roles too).
const COMPANY_JOBS_SCRAPE_GEO_ID = '101620260';
const COMPANY_JOBS_SCRAPE_GEO_NAME = 'Israel';
// When set, startDeepScan() filters its card list to only cards belonging to
// the target company. Avoids polluting savedJobs with "Top job picks for you"
// recommendations interleaved into a company-filtered jobs-search page.
// Shape: { slug: 'dealhub-ai', name: 'DealHub.ai', normalizedKeys: ['dealhubai', 'dealhub'] }
let _activeCompanyJobsScrapeFilter = null;
// LinkedIn paginates /jobs/search/ at 25 results per page (offset via
// &start=N). Cap the company-jobs scrape at 5 pages = 125 jobs — far more
// than any company will have for junior-level roles.
const COMPANY_JOBS_SCRAPE_MAX_PAGES = 5;
const COMPANY_JOBS_SCRAPE_PAGE_SIZE = 25;

async function runCompanyJobsScrape() {
  // CRITICAL: only run in the top frame. content.js is injected into iframes
  // too (all_frames:true), and from an iframe location.assign() would navigate
  // the IFRAME — not the parent — and the URL we'd compute against
  // window.location is the iframe's URL (e.g. merchantpool1.linkedin.com/...
  // beacon endpoint), which corrupts the &start= pagination math.
  if (!isTopFrame) return false;
  if (_companyJobsTickInFlight) return false;
  _companyJobsTickInFlight = true;
  try {
    return await _runCompanyJobsScrapeImpl();
  } catch (e) {
    console.error('[LJM company-jobs] tick threw:', e);
    return false;
  } finally {
    _companyJobsTickInFlight = false;
  }
}

async function _runCompanyJobsScrapeImpl() {
  // Bail fast if no intent in storage. This runs on EVERY analyze() tick on
  // EVERY LinkedIn page — keep the early-out cheap.
  const { pendingCompanyJobsScrape: intent } = await new Promise(r =>
    chrome.storage.local.get({ pendingCompanyJobsScrape: null }, r));
  if (!intent || !intent.slug) return false;
  if (Date.now() - (intent.ts || 0) > 20 * 60_000) {
    console.warn('[LJM company-jobs] intent stale (>20min), clearing');
    _activeCompanyJobsScrapeFilter = null;
    await new Promise(r => chrome.storage.local.set({
      pendingCompanyJobsScrape: null,
      companyJobsScrapeProgress: null,
      companyJobsScrapeResult: { ok: false, slug: intent.slug, error: 'stale-intent', ts: Date.now() }
    }, r));
    return false;
  }
  if (_scanPaused) {
    console.warn('[LJM company-jobs] global scan-paused — aborting scrape');
    _activeCompanyJobsScrapeFilter = null;
    await _writeCompanyJobsResult(intent.slug, false, [], 'scan-paused');
    return false;
  }

  const { companyJobsScrapeProgress: progress } = await new Promise(r =>
    chrome.storage.local.get({ companyJobsScrapeProgress: null }, r));

  // ============ INIT phase ============
  if (!progress || progress.slug !== intent.slug) {
    // LinkedIn redesign (2024+): /company/<slug>/jobs/ now shows a
    // recommendation carousel WITHOUT data-job-id attributes. The full list
    // lives at /jobs/search/?f_C=<numericCompanyId> behind a "Show all jobs →"
    // link. State machine:
    //   - If on /company/<slug>/jobs/: find the "Show all jobs" anchor, click
    //     it (well, navigate to its href). Bail and wait for the next tick on
    //     the new URL.
    //   - If on /jobs/search/ with f_C= param: this is the actual jobs list.
    //     Scroll, extract, queue, navigate to first job.
    //   - Else: probably still loading — wait.
    const expectedCompanyJobsPath = `/company/${intent.slug}/jobs/`;
    const onCompanyJobsLanding = location.pathname === expectedCompanyJobsPath ||
      location.pathname === expectedCompanyJobsPath.replace(/\/$/, '');
    const onJobsSearch = location.pathname.startsWith('/jobs/search') &&
      /[?&]f_C=/.test(location.search || '');

    if (onCompanyJobsLanding) {
      const showAll = _findShowAllJobsLink();
      if (!showAll) {
        // LinkedIn may still be lazy-rendering the section. Give it a tick
        // before giving up — the analyze() poll will retry every ~2s.
        console.log('[LJM company-jobs] on company landing, no "Show all jobs" yet — waiting');
        return false;
      }
      // Debounce: don't fire the same navigation twice in a row when the page
      // hasn't finished loading. Store the lastNavigateAt-on-landing marker.
      const sinceNav = Date.now() - (intent._showAllNavAt || 0);
      if (sinceNav < COMPANY_JOBS_SCRAPE_NAV_DEBOUNCE_MS) return false;
      const showAllHrefRaw = showAll.href ||
        (showAll.getAttribute('href') || '').replace(/^\//, 'https://www.linkedin.com/');
      const showAllHref = _forceIsraelGeoFilter(showAllHrefRaw);
      console.log('[LJM company-jobs] clicking "Show all jobs" (forced ' +
        COMPANY_JOBS_SCRAPE_GEO_NAME + ') →', showAllHref);
      await new Promise(r => chrome.storage.local.set({
        pendingCompanyJobsScrape: { ...intent, _showAllNavAt: Date.now() }
      }, r));
      location.assign(showAllHref);
      return true;
    }

    if (!onJobsSearch) {
      // Probably in the middle of the show-all navigation, or LinkedIn
      // redirected somewhere unexpected. Wait.
      console.log('[LJM company-jobs] waiting for jobs-search URL · current=' + location.pathname + location.search);
      return false;
    }

    // We're on /jobs/search/?f_C=<id>. Before starting the deep scan, make
    // sure the URL carries the Israel geo filter — LinkedIn defaults to
    // Worldwide which surfaces remote/US/UK roles for global companies and
    // bloats the results with positions the user can't apply to.
    const currentGeo = new URLSearchParams(location.search || '').get('geoId');
    if (currentGeo !== COMPANY_JOBS_SCRAPE_GEO_ID) {
      const sinceNav = Date.now() - (intent._geoForceNavAt || 0);
      if (sinceNav >= COMPANY_JOBS_SCRAPE_NAV_DEBOUNCE_MS) {
        const israelUrl = _forceIsraelGeoFilter(location.href);
        console.log('[LJM company-jobs] enforcing ' + COMPANY_JOBS_SCRAPE_GEO_NAME +
          ' geo filter (was geoId=' + (currentGeo || '(none)') + ') → ' + israelUrl);
        await new Promise(r => chrome.storage.local.set({
          pendingCompanyJobsScrape: { ...intent, _geoForceNavAt: Date.now() }
        }, r));
        location.assign(israelUrl);
        return true;
      }
    }

    // Reuse the existing deep-scan flow (walks every card, clicks, AI-evaluates,
    // saves) and snapshot ids before starting so we can diff to learn what was new.
    // Also activate the company-slug FILTER so startDeepScan skips the
    // interleaved "Top job picks for you" recommendations.
    const { savedJobs = [], rejectedJobsCache = [] } = await new Promise(r =>
      chrome.storage.local.get({ savedJobs: [], rejectedJobsCache: [] }, r));
    const preScanSavedIds = savedJobs.map(j => String(j.id));
    const preScanRejectedIds = (rejectedJobsCache || []).map(r => String(r.jobId || ''));

    // Page-offset bookkeeping: read the current &start= param so we know
    // which LinkedIn page we're on (0 = page 1, 25 = page 2, ...).
    const currentStart = parseInt(
      new URLSearchParams(location.search || '').get('start') || '0', 10
    ) || 0;

    const newProgress = {
      slug: intent.slug,
      phase: 'deep-scanning',
      preScanSavedIds,
      preScanRejectedIds,
      pageStart: currentStart,
      cumulativeDiscoveredIds: [],
      scanStartedAt: Date.now()
    };
    _activeCompanyJobsScrapeFilter = await _buildCompanyScrapeFilter(intent.slug);
    await new Promise(r => chrome.storage.local.set({ companyJobsScrapeProgress: newProgress }, r));
    console.log('[LJM company-jobs] starting deep scan on /jobs/search/?f_C=... · pageStart=' +
      currentStart + ' · filter=' + JSON.stringify(_activeCompanyJobsScrapeFilter) +
      ' · preScan: saved=' + preScanSavedIds.length + ', rejected=' + preScanRejectedIds.length);
    if (!deepScanInProgress) {
      startDeepScan().catch(e => console.error('[LJM company-jobs] deep-scan threw:', e));
    } else {
      console.log('[LJM company-jobs] deepScanInProgress already true — piggybacking');
    }
    return true;
  }

  // ============ DEEP-SCANNING phase ============
  if (progress.phase === 'deep-scanning') {
    if (deepScanInProgress) {
      console.log('[LJM company-jobs] deep scan still in progress · waiting');
      // Refresh the filter every tick in case content.js reloaded mid-scan.
      if (!_activeCompanyJobsScrapeFilter || _activeCompanyJobsScrapeFilter.slug !== progress.slug) {
        _activeCompanyJobsScrapeFilter = await _buildCompanyScrapeFilter(progress.slug);
      }
      return false;
    }
    // Deep scan finished. Diff vs the pre-scan snapshot to learn what's new.
    const { savedJobs = [], rejectedJobsCache = [] } = await new Promise(r =>
      chrome.storage.local.get({ savedJobs: [], rejectedJobsCache: [] }, r));
    const preSaved = new Set(progress.preScanSavedIds || []);
    const preRejected = new Set(progress.preScanRejectedIds || []);
    const newSavedIds = savedJobs
      .filter(j => !preSaved.has(String(j.id)))
      .map(j => String(j.id));
    const newRejectedIds = (rejectedJobsCache || [])
      .filter(r => !preRejected.has(String(r.jobId || '')))
      .map(r => String(r.jobId || ''))
      .filter(Boolean);
    const newThisPage = [...new Set([...newSavedIds, ...newRejectedIds])];
    const cumulative = [...new Set([
      ...(progress.cumulativeDiscoveredIds || []),
      ...newThisPage
    ])];
    const pageNum = Math.floor((progress.pageStart || 0) / COMPANY_JOBS_SCRAPE_PAGE_SIZE) + 1;
    console.log('[LJM company-jobs] page ' + pageNum + ' done · newThisPage=' +
      newThisPage.length + ' (saved=' + newSavedIds.length + ', rejected=' + newRejectedIds.length +
      ') · cumulative=' + cumulative.length);

    // Stop conditions:
    //   1. Cap reached — bail to keep the scrape bounded.
    //   2. Page 2+ found 0 new jobs — we've passed the last company result.
    if (pageNum >= COMPANY_JOBS_SCRAPE_MAX_PAGES) {
      console.log('[LJM company-jobs] reached max pages (' + COMPANY_JOBS_SCRAPE_MAX_PAGES + ') — stopping');
      _activeCompanyJobsScrapeFilter = null;
      await _writeCompanyJobsResult(progress.slug, true, cumulative, null);
      return true;
    }
    if (newThisPage.length === 0 && pageNum > 1) {
      console.log('[LJM company-jobs] page ' + pageNum + ' added 0 new jobs — assuming end of results');
      _activeCompanyJobsScrapeFilter = null;
      await _writeCompanyJobsResult(progress.slug, true, cumulative, null);
      return true;
    }

    // Navigate to next page. LinkedIn's pagination is via &start=<offset>.
    const nextStart = (progress.pageStart || 0) + COMPANY_JOBS_SCRAPE_PAGE_SIZE;
    const url = new URL(location.href);
    url.searchParams.set('start', String(nextStart));
    // Drop currentJobId so LinkedIn doesn't pin the right pane to a page-1 job.
    url.searchParams.delete('currentJobId');
    const nextUrl = url.toString();

    // Re-snapshot with the LATEST storage state (page-1 jobs are now "preScan"
    // for page 2's diff).
    const newPreSaved = savedJobs.map(j => String(j.id));
    const newPreRejected = (rejectedJobsCache || []).map(r => String(r.jobId || ''));
    const updated = {
      ...progress,
      phase: 'navigating-to-next-page',
      pageStart: nextStart,
      preScanSavedIds: newPreSaved,
      preScanRejectedIds: newPreRejected,
      cumulativeDiscoveredIds: cumulative,
      pageNavAt: Date.now()
    };
    await new Promise(r => chrome.storage.local.set({ companyJobsScrapeProgress: updated }, r));
    console.log('[LJM company-jobs] navigating to page ' + (pageNum + 1) + ' → ' + nextUrl);
    location.assign(nextUrl);
    return true;
  }

  // ============ NAVIGATING-TO-NEXT-PAGE phase ============
  // After we set location.assign() above, this tick fires once the new page
  // has loaded. We detect arrival via the &start= param matching the
  // expected pageStart, then flip back to 'deep-scanning' and fire startDeepScan.
  if (progress.phase === 'navigating-to-next-page') {
    const onJobsSearch = location.pathname.startsWith('/jobs/search') &&
      /[?&]f_C=/.test(location.search || '');
    const currentStart = parseInt(
      new URLSearchParams(location.search || '').get('start') || '0', 10
    ) || 0;
    if (!onJobsSearch || currentStart !== progress.pageStart) {
      // Still loading or LinkedIn rewrote the URL — wait for next tick.
      // Bail after 15s to avoid an infinite wait.
      if (Date.now() - (progress.pageNavAt || 0) > 15_000) {
        console.warn('[LJM company-jobs] navigation to page seems stuck — finalizing with cumulative');
        _activeCompanyJobsScrapeFilter = null;
        await _writeCompanyJobsResult(progress.slug, true, progress.cumulativeDiscoveredIds || [], null);
        return true;
      }
      return false;
    }
    // Re-snapshot to capture any background storage writes during navigation.
    const { savedJobs = [], rejectedJobsCache = [] } = await new Promise(r =>
      chrome.storage.local.get({ savedJobs: [], rejectedJobsCache: [] }, r));
    const updated = {
      ...progress,
      phase: 'deep-scanning',
      preScanSavedIds: savedJobs.map(j => String(j.id)),
      preScanRejectedIds: (rejectedJobsCache || []).map(r => String(r.jobId || ''))
    };
    _activeCompanyJobsScrapeFilter = await _buildCompanyScrapeFilter(progress.slug);
    await new Promise(r => chrome.storage.local.set({ companyJobsScrapeProgress: updated }, r));
    console.log('[LJM company-jobs] arrived at page ' +
      (Math.floor(currentStart / COMPANY_JOBS_SCRAPE_PAGE_SIZE) + 1) + ' — firing deep scan');
    if (!deepScanInProgress) {
      startDeepScan().catch(e => console.error('[LJM company-jobs] deep-scan threw:', e));
    }
    return true;
  }

  console.warn('[LJM company-jobs] unknown progress phase:', progress.phase);
  return false;
}

async function _writeCompanyJobsResult(slug, ok, discoveredJobIds, error) {
  console.log('[LJM company-jobs] writing result · slug=' + slug + ' · ok=' + ok +
    ' · discovered=' + (discoveredJobIds || []).length + (error ? ' · error=' + error : ''));
  await new Promise(r => chrome.storage.local.set({
    pendingCompanyJobsScrape: null,
    companyJobsScrapeProgress: null,
    companyJobsScrapeResult: {
      ok, slug,
      discoveredJobIds: discoveredJobIds || [],
      error: error || null,
      ts: Date.now()
    }
  }, r));
}

// Normalize a name/slug/url to a lowercase alphanumeric key for fuzzy match.
// "DealHub.ai" → "dealhubai" · "dealhub-ai" → "dealhubai" · "Wix" → "wix"
function _normalizeCompanyKey(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

// Look up the selectedCompanies entry and build a filter the deep-scan can
// use to drop non-target cards. We bundle the slug AND the display-name AS
// WELL AS any variants (e.g. user typed "DealHub" but LinkedIn renders
// "DealHub.ai") — each normalized via _normalizeCompanyKey — so the
// substring/prefix match in _cardMatchesCompanyFilter has multiple chances.
async function _buildCompanyScrapeFilter(slug) {
  const { selectedCompanies = [] } = await new Promise(r =>
    chrome.storage.local.get({ selectedCompanies: [] }, r));
  const entry = (selectedCompanies || []).find(c => c.slug === slug);
  const name = entry ? entry.name : slug;
  const slugKey = _normalizeCompanyKey(slug);
  const nameKey = _normalizeCompanyKey(name);
  // Also strip a trailing -ai/-io/-co suffix from the slug — LinkedIn often
  // collapses these in the canonical URL (`dealhub-ai` → `dealhub`).
  const slugTrimKey = slugKey.replace(/(ai|io|co|inc|ltd)$/, '');
  const normalizedKeys = [...new Set([slugKey, nameKey, slugTrimKey].filter(k => k && k.length >= 2))];
  return { slug, name, normalizedKeys };
}

// Test whether a card belongs to the target company. Matches by:
//   1. card.companyLink contains /company/<slug>/  (canonical)
//   2. normalized card.company starts-with or is-contained-by any filter key
//   3. extracted slug from card.companyLink normalized matches any key
// The filter has multiple keys (slug + name + variants) to tolerate the many
// ways LinkedIn renders the same company.
function _cardMatchesCompanyFilter(card, filter) {
  if (!card) return false;
  const keys = filter.normalizedKeys || [];
  if (keys.length === 0) return true; // permissive when filter is degenerate
  const link = String(card.companyLink || '').toLowerCase();
  // Strategy A: substring match on the company-page slug embedded in the link.
  for (const k of keys) {
    if (k && link.includes('/company/' + k)) return true;
    if (k && link.includes('/company/' + k.replace(/(\d+)$/, ''))) return true;
  }
  // Strategy B: extract the slug between /company/ and the next / and compare
  // normalized.
  const m = link.match(/\/company\/([^/?#]+)/);
  if (m) {
    const linkKey = _normalizeCompanyKey(m[1]);
    for (const k of keys) {
      if (k && linkKey && (linkKey === k || linkKey.startsWith(k) || k.startsWith(linkKey))) return true;
    }
  }
  // Strategy C: compare normalized card.company against filter keys.
  const companyKey = _normalizeCompanyKey(card.company || '');
  if (companyKey) {
    for (const k of keys) {
      if (!k) continue;
      if (companyKey === k) return true;
      if (companyKey.startsWith(k) || k.startsWith(companyKey)) return true;
    }
  }
  return false;
}

// Force the Israel geo filter onto a jobs-search URL. LinkedIn's
// /company/<slug>/jobs/ "Show all jobs" link defaults to Worldwide which
// surfaces US/UK roles for global companies; we narrow it here so the
// company-jobs scrape stays inside Israel. Idempotent — re-applying yields
// the same URL, so pagination continues to use these params.
function _forceIsraelGeoFilter(rawUrl) {
  try {
    const u = new URL(rawUrl);
    u.searchParams.set('geoId', COMPANY_JOBS_SCRAPE_GEO_ID);
    u.searchParams.set('location', COMPANY_JOBS_SCRAPE_GEO_NAME);
    u.searchParams.set('distance', '25');
    // Drop legacy filter keys that may pin the search to a different geo.
    u.searchParams.delete('f_PP');
    u.searchParams.delete('refresh');
    return u.toString();
  } catch (_) {
    return rawUrl;
  }
}

// Find the "Show all jobs →" anchor on /company/<slug>/jobs/ (and its Hebrew
// equivalent "הצג את כל המשרות"). LinkedIn renders this as a link to
// /jobs/search/?f_C=<numericCompanyId>&geoId=...&... so the f_C= heuristic
// is a strong secondary signal even when the visible text doesn't match.
function _findShowAllJobsLink() {
  const anchors = deepQuerySelectorAll('a[href*="/jobs/search"]');
  // First pass: anchors whose visible text says "Show all jobs" (or Hebrew).
  for (const a of anchors) {
    const text = ((a.innerText || a.textContent) || '').trim();
    if (!text) continue;
    if (/show all jobs/i.test(text)) return a;
    if (/הצג את כל המשרות/.test(text)) return a;
    if (/כל המשרות/.test(text)) return a;
  }
  // Second pass: any anchor with f_C= in the href is almost certainly it.
  for (const a of anchors) {
    const href = a.getAttribute('href') || '';
    if (/[?&]f_C=/.test(href)) return a;
  }
  return null;
}

async function runTheWorkerScrape() {
  // Outer wrapper — catch ANYTHING so background never waits the full 35s on
  // a silent failure. The inner _runTheWorkerScrapeImpl does the actual work
  // and may throw; we'll write an error result here in that case.
  try {
    return await _runTheWorkerScrapeImpl();
  } catch (e) {
    console.error('[LJM theworker] unexpected error in runTheWorkerScrape:', e);
    try {
      const { pendingInterviewQuestionsScrape: intent } = await new Promise(r =>
        chrome.storage.local.get({ pendingInterviewQuestionsScrape: null }, r));
      if (intent && intent.jobId) {
        await new Promise(r => chrome.storage.local.set({
          pendingInterviewQuestionsScrape: null,
          interviewQuestionsScrapeResult: {
            jobId: intent.jobId, ok: false,
            error: 'content-script-threw: ' + (e && e.message || e),
            ts: Date.now()
          }
        }, r));
      }
    } catch (_) {}
    return false;
  }
}

async function _runTheWorkerScrapeImpl() {
  if (!location.hostname.endsWith('theworker.co.il')) return false;
  console.log('[LJM theworker] runTheWorkerScrape tick · path=' + location.pathname +
    ' · _ranThisLoad=' + _theWorkerScrapeRanThisLoad);
  if (_theWorkerScrapeRanThisLoad) return false;

  const { pendingInterviewQuestionsScrape: intent, theWorkerStep1Lock: step1Lock } = await new Promise(r =>
    chrome.storage.local.get({ pendingInterviewQuestionsScrape: null, theWorkerStep1Lock: null }, r));
  if (!intent || !intent.jobId || !intent.company) {
    console.log('[LJM theworker] no intent in storage yet — will retry next tick');
    return false;
  }
  console.log('[LJM theworker] intent found:', intent);
  if (Date.now() - (intent.ts || 0) > 5 * 60_000) {
    console.warn('[LJM theworker] intent is stale, clearing');
    await new Promise(r => chrome.storage.local.set({ pendingInterviewQuestionsScrape: null }, r));
    return false;
  }

  // Determine which step of the state machine we're on by URL.
  const path = location.pathname || '/';
  const onCompanyInterviewsPage = /^\/company\/interviews\//.test(path);
  // After the search submit, the site sometimes lands on a different tab of
  // the same company (e.g. /company/reviews/... or /company/salaries/...) —
  // they share the same 3-tab nav. We detect this and click "שאלות מראיונות"
  // to get to the interviews tab.
  const onCompanyOtherTab = /^\/company\/(reviews|salaries|salary)\//.test(path);

  if (onCompanyOtherTab) {
    // Step 1.5 — we're on the right company but the wrong tab. Click the
    // "שאלות מראיונות" tab.
    _theWorkerScrapeRanThisLoad = true;
    console.log('[LJM theworker] step 1.5 — on company "' + path.split('/')[2] +
      '" tab, switching to interviews tab');
    // Find the link/button whose visible text is "שאלות מראיונות".
    const allClickables = [...document.querySelectorAll('a, button, [role="button"]')];
    let interviewsTab = null;
    for (const el of allClickables) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const txt = (el.innerText || el.textContent || '').trim();
      if (/^שאלות\s+מ?ראיונות$/.test(txt) || /^ראיונות$/.test(txt)) {
        // Prefer anchors with href containing /company/interviews/
        const href = el.getAttribute('href') || '';
        if (href.includes('/company/interviews/')) { interviewsTab = el; break; }
        if (!interviewsTab) interviewsTab = el;
      }
    }
    if (interviewsTab) {
      console.log('[LJM theworker] clicking interviews tab:',
        (interviewsTab.getAttribute('href') || interviewsTab.innerText || '').slice(0, 80));
      const startUrl = location.href;
      try { interviewsTab.click(); } catch (_) {}
      // If it's an anchor with href but click didn't navigate (some sites
      // intercept), fall back to direct location assignment.
      for (let i = 0; i < 15; i++) {
        await new Promise(r => setTimeout(r, 200));
        if (location.href !== startUrl) {
          console.log('[LJM theworker] step 1.5 navigated to:', location.href);
          return true;
        }
      }
      const href = interviewsTab.getAttribute('href');
      if (href) {
        const absoluteHref = href.startsWith('http') ? href :
          new URL(href, location.href).href;
        console.log('[LJM theworker] step 1.5 click did not navigate — using location.href:', absoluteHref);
        location.href = absoluteHref;
        return true;
      }
    }
    // Couldn't find the tab — build URL manually from the current path:
    // /company/reviews/{HEBREW}/{slug} → /company/interviews/{HEBREW}/{slug}
    const newPath = path.replace(/^\/company\/(reviews|salaries|salary)\//, '/company/interviews/');
    if (newPath !== path) {
      console.log('[LJM theworker] step 1.5 falling back to manual URL rewrite:', newPath);
      location.href = newPath + location.search + location.hash;
      return true;
    }
    console.warn('[LJM theworker] step 1.5 — could not find interviews tab and could not rewrite URL');
    await new Promise(r => chrome.storage.local.set({
      pendingInterviewQuestionsScrape: null,
      theWorkerStep1Lock: null,
      interviewQuestionsScrapeResult: {
        jobId: intent.jobId, ok: false,
        error: 'interviews-tab-not-found',
        companyPageUrl: location.href,
        ts: Date.now()
      }
    }, r));
    return true;
  }

  if (!onCompanyInterviewsPage) {
    // CROSS-RELOAD LOCK — if the submit/Enter causes a full page reload back
    // to /interviews, our in-memory `_theWorkerScrapeRanThisLoad` resets,
    // and without this storage-based guard we'd re-type + re-submit forever.
    // Lock is keyed by jobId so a re-click by the user (which sets a fresh
    // intent with a new ts) gets a clean attempt.
    if (step1Lock && step1Lock.jobId === intent.jobId &&
        (Date.now() - (step1Lock.ts || 0)) < 30_000) {
      console.warn('[LJM theworker] step 1 already attempted for this job within 30s — bailing to avoid reload loop');
      _theWorkerScrapeRanThisLoad = true;
      // Treat as a failed scrape so background times out cleanly rather than
      // us spinning forever. Background will return an error to the popup.
      await new Promise(r => chrome.storage.local.set({
        pendingInterviewQuestionsScrape: null,
        theWorkerStep1Lock: null,
        interviewQuestionsScrapeResult: {
          jobId: intent.jobId, ok: false,
          error: 'submit-caused-reload-loop',
          companyPageUrl: location.href,
          ts: Date.now()
        }
      }, r));
      return true;
    }
    // Acquire the lock BEFORE typing — any reload triggered by our submit
    // will then hit the bail branch above on the next tick.
    await new Promise(r => chrome.storage.local.set({
      theWorkerStep1Lock: { jobId: intent.jobId, url: location.href, ts: Date.now() }
    }, r));
    // Step 1: homepage → type company + click autocomplete (or fall back
    // to direct URL navigation if autocomplete doesn't trigger, which can
    // happen because theworker's autocomplete is keyed on the Hebrew name
    // and our `intent.company` is usually English).
    _theWorkerScrapeRanThisLoad = true;
    console.log('[LJM theworker] step 1 — typing company:', intent.company);
    let searchInput = findTheWorkerCompanySearchInput();
    for (let i = 0; i < 30 && !searchInput; i++) {
      await new Promise(r => setTimeout(r, 200));
      searchInput = findTheWorkerCompanySearchInput();
    }
    if (!searchInput) {
      console.warn('[LJM theworker] company search input not found — falling back to direct URL');
      const slug = (intent.company || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
      if (slug) {
        location.href = `https://www.theworker.co.il/company/interviews/${encodeURIComponent(intent.company)}/${slug}`;
        return true;
      }
      await new Promise(r => chrome.storage.local.set({
        pendingInterviewQuestionsScrape: null,
        interviewQuestionsScrapeResult: {
          jobId: intent.jobId, ok: false,
          error: 'search-input-not-found', ts: Date.now()
        }
      }, r));
      return true;
    }

    console.log('[LJM theworker] search input found · placeholder=',
      (searchInput.getAttribute('placeholder') || '').slice(0, 40));
    _theWorkerTypeIntoInput(searchInput, intent.company);
    console.log('[LJM theworker] typed · input.value=', searchInput.value);

    // Give the site time to debounce + render the autocomplete dropdown.
    await new Promise(r => setTimeout(r, 900));

    // Neutralise any enclosing <form> — if the input is inside one, the
    // Enter key (or our submit button click) would trigger a form submission
    // that reloads back to /interviews and re-enters our state machine in a
    // loop. Removing the form action makes it a no-op.
    const enclosingForm = searchInput.closest('form');
    if (enclosingForm) {
      console.log('[LJM theworker] neutralising enclosing form to prevent reload submit');
      try {
        enclosingForm.removeAttribute('action');
        enclosingForm.setAttribute('onsubmit', 'return false;');
        enclosingForm.addEventListener('submit', (e) => {
          e.preventDefault(); e.stopPropagation();
          console.log('[LJM theworker] blocked form submit');
        }, { capture: true });
      } catch (e) { console.warn('[LJM theworker] form neutralise threw:', e); }
    }

    // Path A1 — keyboard selection (most reliable). Just like a human:
    // press ArrowDown to highlight the first suggestion, then Enter to pick
    // it. Works regardless of how the suggestion is rendered in DOM.
    console.log('[LJM theworker] Path A1 — trying ArrowDown + Enter');
    const startUrl1 = location.href;
    try {
      searchInput.focus();
      for (const evt of ['keydown', 'keypress', 'keyup']) {
        searchInput.dispatchEvent(new KeyboardEvent(evt, {
          key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, which: 40, bubbles: true, cancelable: true
        }));
      }
      await new Promise(r => setTimeout(r, 250));
      for (const evt of ['keydown', 'keypress', 'keyup']) {
        searchInput.dispatchEvent(new KeyboardEvent(evt, {
          key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true
        }));
      }
    } catch (e) {
      console.warn('[LJM theworker] keyboard nav threw:', e);
    }
    // Wait up to 3s for navigation
    for (let i = 0; i < 15; i++) {
      await new Promise(r => setTimeout(r, 200));
      if (location.href !== startUrl1) {
        console.log('[LJM theworker] A1 navigated to:', location.href);
        return true;
      }
    }

    // Path A2 — try to find the suggestion element in DOM and click it.
    console.log('[LJM theworker] Path A2 — DOM scan for autocomplete element');
    _theWorkerDumpAutocompleteCandidates(searchInput);
    const option = await _theWorkerWaitForAutocompleteOption(searchInput, 2000);
    if (option) {
      console.log('[LJM theworker] A2 clicking option:', (option.innerText || '').trim().slice(0, 60));
      const startUrl2 = location.href;
      try { option.click(); } catch (_) {}
      try { option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); } catch (_) {}
      try { option.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); } catch (_) {}
      // Wait up to 3s for navigation
      for (let i = 0; i < 15; i++) {
        await new Promise(r => setTimeout(r, 200));
        if (location.href !== startUrl2) {
          console.log('[LJM theworker] A2 navigated to:', location.href);
          return true;
        }
      }
      console.warn('[LJM theworker] A2 click did not navigate');
    }

    // Path B — click the orange submit (magnifying-glass) button to the
    // right of the search input on /interviews. The site treats this as a
    // company-info search and navigates to the company page on submit.
    const submitBtn = findTheWorkerSearchSubmitButton(searchInput);
    if (submitBtn) {
      console.log('[LJM theworker] no autocomplete — clicking submit button:',
        (submitBtn.getAttribute('aria-label') || submitBtn.innerText || submitBtn.title || '<submit>').slice(0, 60));
      // Also dispatch Enter on the input as a belt-and-braces submit, in case
      // the site listens on either. Click after, so a form handler still fires.
      try {
        searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        searchInput.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        searchInput.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      } catch (_) {}
      try { submitBtn.click(); } catch (_) {}
      // Submit may either navigate or render in-place results. Wait up to
      // ~5s for the URL to change. If it doesn't, fall through to direct URL.
      const startUrl = location.href;
      let navigated = false;
      for (let i = 0; i < 25; i++) {
        await new Promise(r => setTimeout(r, 200));
        if (location.href !== startUrl) { navigated = true; break; }
      }
      if (navigated) {
        console.log('[LJM theworker] submit caused navigation to:', location.href);
        return true;
      }
      // No navigation — maybe the site rendered an autocomplete-style list
      // in response to the submit. Try one more autocomplete pass.
      const lateOption = await _theWorkerWaitForAutocompleteOption(searchInput, 1500);
      if (lateOption) {
        console.log('[LJM theworker] post-submit option appeared — clicking');
        try { lateOption.click(); } catch (_) {}
        return true;
      }
      console.warn('[LJM theworker] submit click did not navigate — falling back to direct URL');
    } else {
      console.warn('[LJM theworker] no submit button found near input — falling back to direct URL');
    }

    // Path C — fall back to direct URL navigation. theworker uses an
    // english slug at the end of /company/interviews/{HEBREW}/{slug}, and
    // often redirects to the canonical Hebrew form if we hit the slug.
    const slug = (intent.company || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
    if (slug) {
      const target = `https://www.theworker.co.il/company/interviews/${encodeURIComponent(intent.company)}/${slug}`;
      console.log('[LJM theworker] navigating to:', target);
      location.href = target;
      return true;
    }
    await new Promise(r => chrome.storage.local.set({
      pendingInterviewQuestionsScrape: null,
      interviewQuestionsScrapeResult: {
        jobId: intent.jobId, ok: false,
        error: 'company-not-found', ts: Date.now()
      }
    }, r));
    return true;
  }

  // Step 2: on company interviews page. Pick role + scrape.
  _theWorkerScrapeRanThisLoad = true;
  console.log('[LJM theworker] step 2 — on company page, picking role + scraping · url=' + location.href);

  // Wait for the page to render the role dropdown OR at least some question
  // headings.
  // The site uses lazy-loading on scroll — questions don't render until the
  // user scrolls down. Programmatically scroll a bit so the DOM populates.
  const triggerScroll = () => {
    try {
      window.scrollTo({ top: 300, behavior: 'instant' });
      // also try targeting the document element + body in case the site uses
      // a custom scroll container.
      document.documentElement.scrollTop = 300;
      if (document.body) document.body.scrollTop = 300;
    } catch (_) {}
  };
  triggerScroll();

  let hasContent = false;
  let lastHeadingCount = -1;
  // Heading detector: accept ANY element whose textContent starts with
  // "ראיון לתפקיד {non-space}", as long as no child of it also matches the
  // same pattern (we want the INNERMOST element holding the heading text —
  // not its ancestors, who would also match by inheritance).
  const findHeadings = () => {
    const all = [...document.querySelectorAll('*')];
    const out = [];
    for (const el of all) {
      const t = (el.textContent || '').trim();
      if (!/^ראיון\s+לתפקיד\s+\S/.test(t)) continue;
      // Skip if a child element also starts with this prefix (ancestor case).
      let skip = false;
      for (const c of el.children) {
        const ct = (c.textContent || '').trim();
        if (/^ראיון\s+לתפקיד\s+\S/.test(ct)) { skip = true; break; }
      }
      if (!skip) out.push(el);
    }
    return out;
  };
  for (let i = 0; i < 40; i++) {
    const headings = findHeadings();
    // Print on every change OR every 5 ticks (every ~1.25s) so the user sees
    // progress in the overlay and knows the loop is alive.
    if (headings.length !== lastHeadingCount || i % 5 === 0) {
      console.log('[LJM theworker] step 2 wait · tick ' + i + '/40 · headings=' + headings.length);
      lastHeadingCount = headings.length;
    }
    if (headings.length >= 1) { hasContent = true; break; }
    // Re-trigger scroll every few ticks in case the first one didn't take
    // (e.g. site overrode our scrollTop after we set it).
    if (i === 4 || i === 12 || i === 20) triggerScroll();
    await new Promise(r => setTimeout(r, 250));
  }
  console.log('[LJM theworker] step 2 wait DONE · hasContent=' + hasContent);
  if (!hasContent) {
    // Diagnostic dump — page seems to be the overview, not the questions list.
    console.warn('[LJM theworker] step 2 — no "ראיון לתפקיד" headings after 10s');
    const allText = (document.body && document.body.innerText) || '';
    // Login wall check
    if (/התחבר|התחברות|להתחבר|אנא התחבר|להמשך לצפייה|חברי הקהילה|הכנס|כניסה לאתר/.test(allText)) {
      console.warn('[LJM theworker] possible login wall detected');
    }

    // Look for actionable "ראיונות עבודה" / "שאלות מראיונות" buttons/links
    // in the page body (NOT the top nav). After a search, the company page
    // sometimes shows an overview with a big "ראיונות עבודה" button you have
    // to click to load the questions section.
    const interviewBtnCandidates = [...document.querySelectorAll('a, button, [role="button"], div[onclick], span[onclick]')]
      .filter(el => {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return false;
        if (r.top < 0 || r.top > window.innerHeight * 2) return false;
        const txt = (el.innerText || el.textContent || '').trim();
        return /^(ראיונות\s*עבודה|שאלות\s*מראיונות|שאלות\s*ראיונות)$/.test(txt);
      });
    console.log('[LJM theworker] interview-button candidates count:', interviewBtnCandidates.length);
    for (const el of interviewBtnCandidates.slice(0, 5)) {
      const r = el.getBoundingClientRect();
      console.log('[LJM theworker]   →', el.tagName.toLowerCase(),
        'text=' + JSON.stringify((el.innerText || '').trim().slice(0, 40)),
        'w=' + Math.round(r.width), 'h=' + Math.round(r.height),
        'href=' + (el.getAttribute('href') || '').slice(0, 80));
    }
    // If we found a big-looking button (height > 30, width > 80), click it.
    const bigInterviewBtn = interviewBtnCandidates.find(el => {
      const r = el.getBoundingClientRect();
      return r.height >= 25 && r.width >= 60;
    });
    if (bigInterviewBtn) {
      console.log('[LJM theworker] clicking interview-section button to reveal questions');
      const startUrl = location.href;
      try { bigInterviewBtn.click(); } catch (_) {}
      // Wait for either navigation or DOM update (headings appearing)
      for (let i = 0; i < 30; i++) {
        await new Promise(r => setTimeout(r, 250));
        const headings = [...document.querySelectorAll('*')].filter(el => {
          if (el.children && el.children.length > 0) return false;
          return /^ראיון\s+לתפקיד\s+\S/.test((el.textContent || '').trim());
        });
        if (headings.length >= 1) { hasContent = true; break; }
        if (location.href !== startUrl) {
          console.log('[LJM theworker] interview button navigated to:', location.href);
          // Reset the run-this-load flag so the next analyze() tick picks it up
          _theWorkerScrapeRanThisLoad = false;
          return true; // let the new page render handle step 2
        }
      }
      if (hasContent) console.log('[LJM theworker] questions revealed after button click');
    }

    // Still no content — full diagnostic dump (longer this time).
    if (!hasContent) {
      console.log('[LJM theworker] page innerText (first 1500 chars):', allText.slice(0, 1500));
      const allLeaves = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6, p, div, span, td, li, a, button')]
        .filter(el => !el.children || el.children.length === 0)
        .map(el => (el.textContent || '').trim())
        .filter(t => t.length > 2 && t.length < 200);
      const ראיוןMentions = allLeaves.filter(t => /ראיון/.test(t)).slice(0, 15);
      const תפקידMentions = allLeaves.filter(t => /תפקיד/.test(t)).slice(0, 10);
      console.log('[LJM theworker] leaves with "ראיון":', ראיוןMentions);
      console.log('[LJM theworker] leaves with "תפקיד":', תפקידMentions);
      // Dump links whose href mentions interviews
      const interviewLinks = [...document.querySelectorAll('a[href*="interview"], a[href*="ראיון"]')]
        .map(a => ({ text: (a.innerText || a.textContent || '').trim().slice(0, 50), href: a.getAttribute('href') }))
        .slice(0, 10);
      console.log('[LJM theworker] interview-related links:', interviewLinks);
    }
  }
  if (!hasContent) {
    console.warn('[LJM theworker] no question headings found on company page');
    // Distinguish "company has zero questions" (theworker shows
    // "אין עדיין שאלות מראיונות עבודה") from generic "didn't find anything".
    // The first case is a clean negative result for the user — not a failure.
    const allText = (document.body && document.body.innerText) || '';
    const isCompanyWithNoQuestions = /אין\s+עדיין\s+שאלות\s+מראיונות|אין\s+שאלות\s+מראיונות/.test(allText);
    const errorCode = isCompanyWithNoQuestions
      ? 'company-has-no-questions'
      : 'no-questions-or-login-required';
    await new Promise(r => chrome.storage.local.set({
      pendingInterviewQuestionsScrape: null,
      interviewQuestionsScrapeResult: {
        jobId: intent.jobId, ok: false,
        error: errorCode,
        companyPageUrl: location.href,
        ts: Date.now()
      }
    }, r));
    return true;
  }

  // ── ROLE-ITERATION STATE MACHINE ─────────────────────────────────────────
  // The role <select> on theworker dispatches a real navigation when the
  // user picks an option (the site doesn't accept ?role=X as a URL filter —
  // we verified this in v1, every "filtered" URL returned the same default
  // questions). So we use the site's native mechanism: select.value = role,
  // dispatch 'change'. Phases:
  //   1. INIT (no pending state): read <select> options, ask AI to pick
  //      relevant roles, save pendingTheWorkerRoles, then trigger the FIRST
  //      role by setting select.value + dispatching change. Page navigates.
  //   2. ITER PICK (on baseUrl, pending exists): set select.value to
  //      roleList[idx], dispatch change → page navigates.
  //   3. ITER EXTRACT (NOT on baseUrl, pending exists): extract questions
  //      from the role-result page, push to aggregated, advance idx, then
  //      navigate back to baseUrl. Next analyze() tick picks the next role.
  //   4. END: when idx == roleList.length, save final result + clear state.
  //
  // The role-result page may be a cross-company view (/interview/role/rev/
  // {role}) — we extract whatever questions are visible there. If we need
  // to filter by company in v2, we'll add a per-card company check.

  // Read the "1 - 10 מתוך X" counter — informational for the user.
  let totalAvailable = 0;
  const counterCand = [...document.querySelectorAll('*')].find(el => {
    if (el.children && el.children.length > 0) return false;
    return /\d+\s*-\s*\d+\s*מתוך\s+\d+/.test((el.textContent || '').trim());
  });
  if (counterCand) {
    const m = counterCand.textContent.match(/מתוך\s+(\d+)/);
    if (m) totalAvailable = parseInt(m[1], 10) || 0;
  }
  console.log('[LJM theworker] totalAvailable=' + totalAvailable);

  // Helper — find the role <select> on the current page.
  function _findRoleSelect() {
    const allSelects = [...document.querySelectorAll('select')];
    let best = null;
    for (const s of allSelects) {
      const opts = [...s.options].map(o => (o.text || '').trim()).filter(Boolean);
      if (!opts.length) continue;
      // Prefer the one whose options include the "כל התפקידים" sentinel.
      if (opts.some(t => /^כל התפקידים\b/.test(t))) return s;
      if (!best) best = s;
    }
    return best;
  }

  // Helper — set <select> to a labelled option, dispatch change, wait for
  // navigation. Returns the new URL on nav, or null if no nav happened.
  async function _pickRoleAndAwaitNav(sel, roleLabel) {
    let idx = -1;
    for (let i = 0; i < sel.options.length; i++) {
      if ((sel.options[i].text || '').trim() === roleLabel) { idx = i; break; }
    }
    if (idx < 0) {
      console.warn('[LJM theworker] role not found in <select>: "' + roleLabel + '"');
      return null;
    }
    const startUrl = location.href;
    sel.selectedIndex = idx;
    sel.value = sel.options[idx].value;
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    console.log('[LJM theworker]   dispatched change · select.value=' + sel.value);
    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 200));
      if (location.href !== startUrl) {
        console.log('[LJM theworker]   navigated to: ' + location.href);
        return location.href;
      }
    }
    console.warn('[LJM theworker]   no navigation after 6s · still on ' + location.href);
    return null;
  }

  // Helper — write the final result + clear state.
  async function _writeResult(intent, pending, fallbackTotal) {
    const uniqueRoles = pending && Array.isArray(pending.roleList)
      ? [...new Set(pending.roleList)] : [];
    console.log('[LJM theworker] FINAL · ' + (pending ? pending.aggregated.length : 0) +
      ' questions across ' + uniqueRoles.length + ' role(s)');
    await new Promise(r => chrome.storage.local.set({
      pendingInterviewQuestionsScrape: null,
      pendingTheWorkerRoles: null,
      interviewQuestionsScrapeResult: {
        jobId: intent.jobId,
        ok: true,
        scrapedRoleFilter: uniqueRoles.join(', '),
        scrapedRoles: uniqueRoles,
        totalAvailable: (pending && pending.totalAvailable) || fallbackTotal || 0,
        companyPageUrl: (pending && pending.baseUrl) || location.href,
        questions: (pending && pending.aggregated) || [],
        ts: Date.now()
      }
    }, r));
  }

  // Load any in-progress iteration state.
  const { pendingTheWorkerRoles: pending } = await new Promise(r =>
    chrome.storage.local.get({ pendingTheWorkerRoles: null }, r));

  // ── ITER PHASE — pending state already exists ────────────────────────────
  if (pending && pending.jobId === intent.jobId && Array.isArray(pending.roleList)) {
    if (Date.now() - (pending.ts || 0) > 5 * 60_000) {
      console.warn('[LJM theworker] pendingTheWorkerRoles stale, clearing');
      await new Promise(r => chrome.storage.local.set({ pendingTheWorkerRoles: null }, r));
      // fall through to INIT
    } else {
      // Are we on the company base page (pickRole sub-phase) or on the
      // role-result page (extract sub-phase)?
      const currentBase = location.origin + location.pathname;
      const onBase = currentBase === pending.baseUrl;

      if (onBase) {
        // PICK sub-phase — set <select> to roleList[idx], dispatch change.
        const currentRole = pending.roleList[pending.idx];
        console.log('[LJM theworker] ITER pickRole · idx=' + pending.idx + '/' +
          pending.roleList.length + ' · role="' + currentRole + '"');
        const sel = _findRoleSelect();
        if (!sel) {
          console.warn('[LJM theworker]   no <select> on baseUrl — saving partial result');
          await _writeResult(intent, pending, totalAvailable);
          return true;
        }
        // Touch ts to keep state alive across navigation.
        pending.ts = Date.now();
        await new Promise(r => chrome.storage.local.set({ pendingTheWorkerRoles: pending }, r));
        const navUrl = await _pickRoleAndAwaitNav(sel, currentRole);
        if (!navUrl) {
          // No navigation — skip this role and move on.
          console.warn('[LJM theworker]   skipping role (no nav)');
          pending.idx += 1;
          await new Promise(r => chrome.storage.local.set({ pendingTheWorkerRoles: pending }, r));
          if (pending.idx >= pending.roleList.length) {
            await _writeResult(intent, pending, totalAvailable);
          } else {
            // Try the next one. We're still on baseUrl, so let the next
            // analyze() tick pick this up (re-set the run-flag false).
            _theWorkerScrapeRanThisLoad = false;
            scheduleAnalyze();
          }
          return true;
        }
        // Navigation succeeded; page will reload to the role-result URL.
        return true;
      }

      // EXTRACT sub-phase — we're on the role-result page.
      const currentRole = pending.roleList[pending.idx];
      console.log('[LJM theworker] ITER extract · idx=' + pending.idx + '/' +
        pending.roleList.length + ' · role="' + currentRole + '" · url=' + location.href);
      // Trigger a scroll to wake any lazy-loaded entries.
      try { window.scrollTo(0, 400); } catch (_) {}
      await new Promise(r => setTimeout(r, 600));
      const qs = extractInterviewQuestionEntries(8);
      console.log('[LJM theworker]   → extracted ' + qs.length + ' questions for "' + currentRole + '"');
      qs.forEach(q => { q.sourceRoleFilter = currentRole; });
      pending.aggregated.push(...qs);
      pending.idx += 1;
      pending.ts = Date.now();

      if (pending.idx < pending.roleList.length) {
        await new Promise(r => chrome.storage.local.set({ pendingTheWorkerRoles: pending }, r));
        console.log('[LJM theworker]   → navigating back to baseUrl for next role');
        location.href = pending.baseUrl;
        return true;
      }
      await _writeResult(intent, pending, totalAvailable);
      return true;
    }
  }

  // ── INIT PHASE — no pending state ────────────────────────────────────────
  console.log('[LJM theworker] INIT phase — finding role dropdown');
  const initSel = _findRoleSelect();
  const allOptionTexts = initSel
    ? [...initSel.options].map(o => (o.text || '').trim()).filter(Boolean)
    : [];
  const filterableOptions = allOptionTexts.filter(t => !/^כל התפקידים\b/.test(t));
  console.log('[LJM theworker]   <select> found=' + !!initSel +
    ' · total options=' + allOptionTexts.length +
    ' · filterable=' + filterableOptions.length);

  // Load saved job + AI settings.
  const { savedJobs = [], aiSettings = {} } = await new Promise(r =>
    chrome.storage.local.get({ savedJobs: [], aiSettings: {} }, r));
  const job = savedJobs.find(j => j.id === intent.jobId);
  const jobTitle = (job && job.title) || intent.roleHint || '';
  const jobDescription = (job && job.description) || '';
  const apiKey = aiSettings && aiSettings.apiKey;
  const model = aiSettings && aiSettings.model;
  console.log('[LJM theworker]   apiKey set=' + !!apiKey +
    ' · LJM_agent=' + (typeof window.LJM_agent !== 'undefined') +
    ' · jobTitle=' + JSON.stringify(jobTitle).slice(0, 60));

  let pickedRoles = [];
  if (apiKey && filterableOptions.length > 0 &&
      typeof window.LJM_agent !== 'undefined' &&
      typeof window.LJM_agent.selectRelevantInterviewRoles === 'function') {
    try {
      console.log('[LJM theworker]   asking AI to pick relevant roles...');
      pickedRoles = await window.LJM_agent.selectRelevantInterviewRoles({
        allRoles: filterableOptions, jobTitle, jobDescription, apiKey, model
      });
      console.log('[LJM theworker]   AI picked ' + pickedRoles.length + ' roles:', pickedRoles);
    } catch (e) {
      console.warn('[LJM theworker]   AI failed: ' + (e && e.message));
    }
  }

  // No AI roles? Fall back to extracting the default (unfiltered) view.
  if (pickedRoles.length === 0 || !initSel) {
    console.log('[LJM theworker] no AI roles / no select — extracting default view');
    const qs = extractInterviewQuestionEntries(15);
    qs.forEach(q => { q.sourceRoleFilter = q.role || 'לא ידוע'; });
    await new Promise(r => chrome.storage.local.set({
      pendingInterviewQuestionsScrape: null,
      pendingTheWorkerRoles: null,
      interviewQuestionsScrapeResult: {
        jobId: intent.jobId,
        ok: true,
        scrapedRoleFilter: 'כל התפקידים (ללא סינון)',
        scrapedRoles: ['כל התפקידים'],
        totalAvailable,
        companyPageUrl: location.href,
        questions: qs,
        ts: Date.now()
      }
    }, r));
    return true;
  }

  // Save state + kick off iteration by picking the first role via <select>.
  const baseUrl = location.origin + location.pathname;
  const initialState = {
    jobId: intent.jobId,
    baseUrl,
    roleList: pickedRoles,
    idx: 0,
    aggregated: [],
    totalAvailable,
    ts: Date.now()
  };
  await new Promise(r => chrome.storage.local.set({ pendingTheWorkerRoles: initialState }, r));
  console.log('[LJM theworker] INIT → picking first role "' + pickedRoles[0] + '" via <select>');
  const navUrl = await _pickRoleAndAwaitNav(initSel, pickedRoles[0]);
  if (!navUrl) {
    // <select> change didn't navigate — fall back to default extraction
    console.warn('[LJM theworker] <select> change did not navigate — saving default extract');
    const qs = extractInterviewQuestionEntries(15);
    qs.forEach(q => { q.sourceRoleFilter = q.role || 'לא ידוע'; });
    await new Promise(r => chrome.storage.local.set({
      pendingInterviewQuestionsScrape: null,
      pendingTheWorkerRoles: null,
      interviewQuestionsScrapeResult: {
        jobId: intent.jobId,
        ok: true,
        scrapedRoleFilter: 'כל התפקידים (select לא הגיב)',
        scrapedRoles: ['כל התפקידים'],
        totalAvailable,
        companyPageUrl: location.href,
        questions: qs,
        ts: Date.now()
      }
    }, r));
  }
  // navigation succeeded; page will reload, ITER takes over.
  return true;
}

// Batch verifier for the /connections page. Background opens this page once
// with `pendingConnectionVerifyBatch: {candidates, ts}` set in storage; we
// type each candidate's name into the search box, wait for the filter to
// settle, and check if a matching connection card appears. Cards only appear
// for 1st-degree connections — if found, the contact is confirmed.
//
// Returns via storage: `connectionVerifyBatchResult: {results, ts}`
let _batchVerifyRanThisLoad = false;

function findConnectionsSearchInput() {
  const candidates = (typeof deepQuerySelectorAll === 'function')
    ? deepQuerySelectorAll('input, [contenteditable="true"]')
    : [...document.querySelectorAll('input, [contenteditable="true"]')];

  // Pass 1 — strongly-matching identifiers (placeholder/aria-label/id).
  for (const el of candidates) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const ph = (el.getAttribute('placeholder') || '').toLowerCase();
    const aria = (el.getAttribute('aria-label') || '').toLowerCase();
    const id = (el.id || '').toLowerCase();
    const name = (el.getAttribute('name') || '').toLowerCase();
    if (
      // English placeholders LinkedIn has used
      ph.includes('search by name') ||
      ph.includes('search by first or last name') ||
      ph.includes('search connections') ||
      // Hebrew variants
      ph.includes('חפש לפי שם') || ph.includes('חיפוש לפי שם') ||
      ph.includes('חפש חיבורים') || ph.includes('חיפוש חיבורים') ||
      // generic "search ... name"
      (ph.includes('search') && ph.includes('name')) ||
      // aria-label hints
      (aria.includes('search') && (aria.includes('connection') || aria.includes('name'))) ||
      aria.includes('search by name') ||
      // id + name hints
      id.includes('mn-connections-search') ||
      id.includes('connections-search') ||
      name.includes('connections-search') ||
      name === 'search'
    ) {
      return el;
    }
  }
  // Pass 2 — any text-ish input near the top of the page, reasonably wide.
  for (const el of candidates) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.top > 500) continue;
    if (r.width < 150) continue;
    const tag = el.tagName.toLowerCase();
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type !== 'text' && type !== 'search' && type !== '') continue;
    }
    return el;
  }
  return null;
}

async function runBatchConnectionVerifyOnConnectionsPage() {
  // Iteration 19 — dropped entirely. Typing 10 names into LinkedIn's
  // connections-page search box on every 🔔 רענן was the textbook bot
  // signature that triggered repeat soft-blocks. The passive scan in
  // `analyzeConnections` (notifications-only mode) catches the common
  // case (recently-accepted contacts at the top of the list); we accept
  // the trade-off of missing contacts buried deeper. To restore, remove
  // this early-return.
  return false;
  // eslint-disable-next-line no-unreachable
  if (!isTopFrame) return false;
  if (!/\/mynetwork\/invite-connect\/connections/i.test(location.pathname)) return false;
  if (_batchVerifyRanThisLoad) return false;

  const { pendingConnectionVerifyBatch: intent } = await new Promise(r =>
    chrome.storage.local.get({ pendingConnectionVerifyBatch: null }, r));
  if (!intent || !Array.isArray(intent.candidates) || !intent.candidates.length) return false;
  if (Date.now() - (intent.ts || 0) > 5 * 60_000) {
    await new Promise(r => chrome.storage.local.set({ pendingConnectionVerifyBatch: null }, r));
    return false;
  }
  _batchVerifyRanThisLoad = true;
  console.log('[LJM] batch-verify: starting with', intent.candidates.length, 'candidates');

  // STEP 1: wait for the page to LOAD CONNECTIONS — extractConnectionsList
  // must find at least 3 entries before we trust the page is ready. Otherwise
  // typing in the search box happens against an empty page and reports
  // false negatives for everyone.
  let initialRows = 0;
  for (let i = 0; i < 60; i++) { // up to 15s
    initialRows = extractConnectionsList().length;
    if (initialRows >= 3) break;
    await new Promise(r => setTimeout(r, 250));
  }
  console.log('[LJM] batch-verify: connections list loaded, ' + initialRows + ' rows visible initially');
  if (initialRows === 0) {
    console.warn('[LJM] batch-verify: connections list never appeared — aborting');
    await new Promise(r => chrome.storage.local.set({
      pendingConnectionVerifyBatch: null,
      connectionVerifyBatchResult: { error: 'connections-list-empty', results: [], ts: Date.now() }
    }, r));
    return true;
  }

  // STEP 2: locate search input. Retry a few times since LinkedIn might
  // render it slightly after the list.
  let searchInput = null;
  for (let i = 0; i < 40 && !searchInput; i++) {
    searchInput = findConnectionsSearchInput();
    if (!searchInput) await new Promise(r => setTimeout(r, 250));
  }
  if (!searchInput) {
    // Diagnostic dump
    const allInputs = (typeof deepQuerySelectorAll === 'function')
      ? deepQuerySelectorAll('input, [contenteditable="true"]') : [];
    console.warn('[LJM] batch-verify: search input not found. Visible inputs (' + allInputs.length + '):');
    allInputs.slice(0, 12).forEach((el, i) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0) return;
      console.log(`  [${i}] tag=${el.tagName}`,
        'type=' + (el.getAttribute('type') || ''),
        'ph=' + JSON.stringify((el.getAttribute('placeholder') || '').slice(0, 50)),
        'al=' + JSON.stringify((el.getAttribute('aria-label') || '').slice(0, 50)),
        'id=' + JSON.stringify((el.id || '').slice(0, 40)),
        'rect=' + JSON.stringify({ w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top) })
      );
    });
    await new Promise(r => chrome.storage.local.set({
      pendingConnectionVerifyBatch: null,
      connectionVerifyBatchResult: { error: 'search-input-not-found', results: [], ts: Date.now() }
    }, r));
    return true;
  }
  console.log('[LJM] batch-verify: search input found',
    'tag=' + searchInput.tagName,
    'placeholder=' + JSON.stringify((searchInput.getAttribute('placeholder') || '').slice(0, 60)),
    'aria-label=' + JSON.stringify((searchInput.getAttribute('aria-label') || '').slice(0, 60)));

  // STEP 3: robust typing helpers — try React-native setter first, then
  // fall back to execCommand('insertText') (which dispatches a full event
  // chain including beforeinput/input/change).
  const proto = window.HTMLInputElement && window.HTMLInputElement.prototype;
  const nativeSetter = proto && Object.getOwnPropertyDescriptor(proto, 'value').set;
  const clearAndType = (input, text) => {
    input.focus();
    // First wipe whatever's there. select() + delete via execCommand if available.
    try { input.select(); } catch (_) {}
    if (nativeSetter) nativeSetter.call(input, '');
    else input.value = '';
    input.dispatchEvent(new InputEvent('input', {
      bubbles: true, cancelable: true, inputType: 'deleteContentBackward'
    }));
    // Strategy A: setter + char-by-char InputEvent (React-aware)
    let cur = '';
    for (const ch of text) {
      cur += ch;
      if (nativeSetter) nativeSetter.call(input, cur);
      else input.value = cur;
      input.dispatchEvent(new InputEvent('input', {
        bubbles: true, cancelable: true, inputType: 'insertText', data: ch
      }));
      input.dispatchEvent(new KeyboardEvent('keyup', {
        key: ch, bubbles: true, cancelable: true
      }));
    }
    // Strategy B fallback: if the value didn't stick OR didn't filter,
    // try execCommand('insertText') which dispatches all the events LinkedIn
    // might be listening for. This is non-destructive — we only invoke it
    // if the React path didn't take.
    if ((input.value || '').trim().toLowerCase() !== text.toLowerCase()) {
      try {
        input.focus();
        input.select();
        document.execCommand('delete', false);
        document.execCommand('insertText', false, text);
      } catch (_) {}
    }
    // Final touch: dispatch change (in case anyone listens for that).
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };

  // Wait for the filtered row count to STABILIZE (or change from initialRows).
  // LinkedIn's filter is usually 300-800ms; we poll up to 3s.
  const waitForFilter = async (label) => {
    let last = -1;
    let stable = 0;
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 200));
      const n = extractConnectionsList().length;
      if (n === last) {
        stable++;
        if (stable >= 2) return n;
      } else {
        stable = 0;
        last = n;
      }
    }
    return last;
  };

  // Fallback matcher #1: scan all visible profile links (a[href*="/in/"]) and
  // check if any of their visible text fuzzy-matches the candidate. Works
  // even when LinkedIn replaces the list with a search-results component.
  const findInVisibleProfileLinks = (name) => {
    const key = normalizeName(name);
    if (!key || key.length < 2) return null;
    const links = (typeof deepQuerySelectorAll === 'function')
      ? deepQuerySelectorAll('a[href*="/in/"]')
      : [...document.querySelectorAll('a[href*="/in/"]')];
    for (const link of links) {
      const r = link.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const text = (link.innerText || link.textContent || '').trim();
      if (!text) continue;
      const firstLine = text.split('\n')[0].trim().replace(/\s+/g, ' ');
      if (firstLine.length < 2 || firstLine.length > 80) continue;
      if (fuzzyMatchName(normalizeName(firstLine), key)) {
        return firstLine;
      }
    }
    return null;
  };

  // Fallback matcher #2: brute scan of all visible leaf text nodes for the
  // candidate name as a standalone string. After typing in the search box,
  // LinkedIn shows only matching connections — so if the full name appears
  // as visible text anywhere on the page, it's almost certainly because a
  // matching connection card exists. (The typed text in the search input
  // doesn't count — input.value isn't part of textContent.)
  const findInPageText = (name) => {
    const targetLower = (name || '').toLowerCase().trim();
    if (!targetLower || targetLower.length < 3) return null;
    const all = (typeof deepGetAllElements === 'function')
      ? deepGetAllElements()
      : [...document.querySelectorAll('*')];
    for (const el of all) {
      if (!el || !el.children) continue;
      if (el.children.length > 0) continue; // leaf only
      const r = el.getBoundingClientRect && el.getBoundingClientRect();
      if (!r || r.width === 0 || r.height === 0) continue;
      const t = (el.textContent || '').trim();
      if (!t) continue;
      if (t.toLowerCase() === targetLower) return t;
    }
    return null;
  };

  const countVisibleProfileLinks = () => {
    const links = (typeof deepQuerySelectorAll === 'function')
      ? deepQuerySelectorAll('a[href*="/in/"]')
      : [...document.querySelectorAll('a[href*="/in/"]')];
    return links.filter(l => {
      const r = l.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }).length;
  };

  // Look for LinkedIn's "No results found" empty-state. Matches English + Hebrew
  // wording variants we've observed. Used as a SIGNAL that the search is done
  // and there's no match — so we can stop waiting early.
  const pageShowsNoResults = () => {
    const all = (typeof deepGetAllElements === 'function')
      ? deepGetAllElements()
      : [...document.querySelectorAll('*')];
    for (const el of all) {
      if (!el || !el.children) continue;
      if (el.children.length > 0) continue;
      const r = el.getBoundingClientRect && el.getBoundingClientRect();
      if (!r || r.width === 0 || r.height === 0) continue;
      const t = (el.textContent || '').trim();
      if (!t) continue;
      const lower = t.toLowerCase();
      if (lower === 'no results found' || lower === 'no results' ||
          lower.startsWith('no results found') ||
          t === 'אין תוצאות' || t === 'לא נמצאו תוצאות' ||
          t.startsWith('לא נמצאו תוצאות') || t.startsWith('אין תוצאות')) {
        return true;
      }
    }
    return false;
  };

  // Wait for the search to SETTLE — either a matching card appears or the
  // "No results found" empty state appears. Beats a fixed sleep because we
  // proceed the instant LinkedIn finishes, not after a worst-case timeout.
  //
  // Initial 600ms delay to let LinkedIn clear the previous query's cards
  // (otherwise we'd potentially match against stale results that haven't
  // been replaced yet).
  const waitForSearchSettlement = async (candidateName, maxMs = 5000) => {
    const startTs = Date.now();
    await new Promise(r => setTimeout(r, 600));
    while (Date.now() - startTs < maxMs) {
      // Did LinkedIn settle on "no results"?
      if (pageShowsNoResults()) return { state: 'no-results', matchedName: '' };
      // Did a matching card render? (profile-link or plain text leaf)
      const profileMatch = findInVisibleProfileLinks(candidateName);
      if (profileMatch) return { state: 'found', matchedName: profileMatch };
      const textMatch = findInPageText(candidateName);
      if (textMatch) return { state: 'found', matchedName: textMatch };
      await new Promise(r => setTimeout(r, 200));
    }
    return { state: 'timeout', matchedName: '' };
  };

  const results = [];
  for (const candidate of intent.candidates) {
    try {
      clearAndType(searchInput, candidate.name);
      const settlement = await waitForSearchSettlement(candidate.name);

      const found = settlement.state === 'found';
      results.push({
        name: candidate.name,
        company: candidate.company,
        found,
        matchedName: settlement.matchedName,
        verdict: settlement.state
      });
      const icon = settlement.state === 'found' ? '✓ FOUND'
                 : settlement.state === 'no-results' ? '✗ no results'
                 : '⏱ timeout';
      console.log(`[LJM] batch-verify: "${candidate.name}" → ${icon}`,
        settlement.matchedName ? `(matched: ${settlement.matchedName})` : '',
        `· visibleLinks=${countVisibleProfileLinks()}`);
    } catch (e) {
      console.warn('[LJM] batch-verify error for', candidate.name, ':', e.message);
      results.push({
        name: candidate.name,
        company: candidate.company,
        found: false,
        error: e.message
      });
    }
  }

  // Clear the search box at end so the page is in a clean state.
  try { clearAndType(searchInput, ''); } catch (_) {}

  await new Promise(r => chrome.storage.local.set({
    pendingConnectionVerifyBatch: null,
    connectionVerifyBatchResult: { results, ts: Date.now() }
  }, r));
  console.log('[LJM] batch-verify: done. Results:', JSON.stringify(results.map(r => `${r.name}=${r.found ? 'Y' : 'N'}`)));
  return true;
}

async function reportTelegramApprovalResult(pendingId, result) {
  try {
    const settings = await new Promise(r => chrome.storage.local.get({
      telegramSettings: { botToken: '', chatId: '', enabled: false }
    }, r));
    const ts = settings.telegramSettings || {};
    if (!ts.botToken || !ts.chatId) return;
    const { pendingTelegramApprovals = {} } = await new Promise(r =>
      chrome.storage.local.get({ pendingTelegramApprovals: {} }, r));
    const entry = pendingTelegramApprovals[pendingId];
    if (!entry) return;

    if (result && result.ok) {
      entry.status = 'sent';
      await new Promise(r => chrome.storage.local.set({ pendingTelegramApprovals }, r));
      // Append a 'sent' entry to messageHistory (Iteration 17). The Telegram
      // approval entry already carries jobId — look it up so the history row
      // shows the job title.
      const { companyContacts = {}, savedJobs = [] } = await new Promise(r =>
        chrome.storage.local.get({ companyContacts: {}, savedJobs: [] }, r));
      const approvalJob = entry.jobId
        ? (savedJobs.find(j => j.id === entry.jobId) || null)
        : null;
      const target = (typeof normalizeName === 'function') ? normalizeName(entry.contactName) : entry.contactName.toLowerCase();
      let touched = false;
      for (const [company, list] of Object.entries(companyContacts)) {
        for (const c of (list || [])) {
          if (!c || !c.name) continue;
          const cn = (typeof normalizeName === 'function') ? normalizeName(c.name) : c.name.toLowerCase();
          const match = (typeof fuzzyMatchName === 'function')
            ? fuzzyMatchName(target, cn) : (cn === target);
          if (!match) continue;
          if (!c.status) c.status = {};
          if (!c.statusDates) c.statusDates = {};
          const job = approvalJob || _pickRelevantJob(company, savedJobs);
          _appendMessageHistory(c, 'sent', job, company);
          touched = true;
        }
      }
      if (touched) await new Promise(r => chrome.storage.local.set({ companyContacts }, r));
      try {
        await window.LJM_agent.telegramEditMessage({
          botToken: ts.botToken,
          chatId: ts.chatId,
          messageId: entry.telegramMessageId,
          text: `✓ נשלח ל-${entry.contactName} (${entry.companyName}).\n\n${entry.message}`,
          inlineKeyboard: []
        });
      } catch (_) {}
    } else {
      entry.status = 'failed';
      entry.lastError = (result && result.error) || 'unknown';
      await new Promise(r => chrome.storage.local.set({ pendingTelegramApprovals }, r));
      const reason = (result && result.error) ? ` (${result.error})` : '';
      try {
        await window.LJM_agent.telegramEditMessage({
          botToken: ts.botToken,
          chatId: ts.chatId,
          messageId: entry.telegramMessageId,
          text: `⚠ שליחה אוטומטית נכשלה${reason}.\nשלח ידנית: ${entry.profileUrl || ''}\n\n${entry.message}`,
          inlineKeyboard: [[{ text: '🔁 נסה שוב', callback_data: 'rt:' + pendingId }]]
        });
      } catch (_) {}
    }
  } catch (e) {
    console.warn('[LJM] reportTelegramApprovalResult error:', e);
  }
}

// Shared modal handling — clicks a Connect-style button (already located),
// waits for the "Send without a note" / "Send invitation" button, clicks it,
// confirms the modal closes, persists the contact + logs success.
// Returns true on success, false on failure (error already logged).
async function clickConnectAndSendInvitation(intent, connectBtn) {
  // Route log entries from this helper into the "📨 חיבורים" tab + popup activity log.
  const addScanLogEntry = (entry) => {
    globalThis.addScanLogEntry({ ...entry, category: 'connections' });
    if (entry.state && entry.state !== 'loading') {
      publishAutoConnectActivity({
        level: entry.state,
        msg: entry.reasoning || '',
        candidate: entry.title || '',
        company: entry.company || ''
      });
    }
  };
  console.log('[LJM] profile-check: clicking Connect —',
    'aria-label:', connectBtn.getAttribute('aria-label'),
    '· text:', (connectBtn.innerText || '').trim());
  fakeClick(connectBtn);

  // Find the Send button directly (don't rely on a [role="dialog"] container).
  const findInvitationSendBtn = () => {
    const candidates = (typeof deepQuerySelectorAll === 'function')
      ? deepQuerySelectorAll('button')
      : [...document.querySelectorAll('button')];
    for (const b of candidates) {
      const al = (b.getAttribute('aria-label') || '').toLowerCase();
      const t = (b.innerText || b.textContent || '').trim().toLowerCase();
      const matches = al.includes('send without a note') ||
                      al.includes('send invitation') ||
                      t === 'send without a note' ||
                      t === 'send invitation';
      if (!matches) continue;
      const rect = b.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      return b;
    }
    return null;
  };

  let sendBtn = null;
  const sendWaitStart = Date.now();
  while (Date.now() - sendWaitStart < 4000) {
    sendBtn = findInvitationSendBtn();
    if (sendBtn) break;
    await new Promise(r => setTimeout(r, 150));
  }

  if (!sendBtn) {
    const visibleBtns = [...document.querySelectorAll('button')]
      .filter(b => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })
      .slice(0, 15)
      .map(b => ({ al: b.getAttribute('aria-label'), txt: (b.innerText || '').trim().slice(0, 50) }));
    console.log('[LJM] no invitation Send button. Visible buttons sample:', visibleBtns);
    addScanLogEntry({
      state: 'error', title: intent.candidateName,
      company: intent.companyName,
      reasoning: '⚠ לחיצה על Connect לא פתחה מודאל (לא נמצא Send without a note)'
    });
    return false;
  }

  console.log('[LJM] profile-check: clicking Send —',
    'aria-label:', sendBtn.getAttribute('aria-label'),
    '· text:', (sendBtn.innerText || '').trim());
  fakeClick(sendBtn);

  const closed = await new Promise(resolve => {
    const start = Date.now();
    const tick = () => {
      if (!findInvitationSendBtn()) return resolve(true);
      if (Date.now() - start > 3000) return resolve(false);
      setTimeout(tick, 150);
    };
    tick();
  });
  if (!closed) {
    addScanLogEntry({
      state: 'error', title: intent.candidateName,
      company: intent.companyName,
      reasoning: '⚠ המודאל לא נסגר אחרי Send'
    });
    return false;
  }

  await persistProfileContact(intent, { connectSent: true, connectAccepted: false });
  addScanLogEntry({
    state: 'match', title: intent.candidateName,
    company: intent.companyName,
    reasoning: '✓ נשלחה בקשת חיבור (מתוך פרופיל) · נשמר ב-' + intent.companyName
  });
  await publishAutoConnectResult(intent, 'connect');
  return true;
}

// Publish a successful auto-connect outcome to chrome.storage so the *other* tab
// (the People page that opened this profile tab) can pick it up via the
// storage onChanged listener and render the success entry in its scan-log panel.
// Append a single auto-connect activity record to chrome.storage. The popup picks
// these up and renders them in a top-of-popup activity log so the user sees results
// even after the People page tab self-closes.
async function publishAutoConnectActivity(entry) {
  return new Promise(resolve => {
    chrome.storage.local.get({ autoConnectActivity: [] }, (data) => {
      const list = Array.isArray(data.autoConnectActivity) ? data.autoConnectActivity : [];
      const newEntry = {
        ts: Date.now(),
        level: entry.level || 'info',
        msg: entry.msg || '',
        candidate: entry.candidate || '',
        company: entry.company || ''
      };
      list.push(newEntry);
      console.log('[LJM] activity published:', newEntry);
      // Keep last 100 entries
      const trimmed = list.slice(Math.max(0, list.length - 100));
      chrome.storage.local.set({ autoConnectActivity: trimmed }, resolve);
    });
  });
}

async function publishAutoConnectResult(intent, mode) {
  return new Promise(r => chrome.storage.local.set({
    lastAutoConnectResult: {
      candidateName: intent.candidateName,
      candidateHeadline: intent.candidateHeadline,
      profileUrl: intent.profileUrl,
      companyName: intent.companyName,
      companyPeopleUrl: intent.companyPeopleUrl,
      mode,
      timestamp: Date.now()
    }
  }, r));
}

async function persistProfileContact(intent, statusFlags) {
  const now = new Date().toISOString();
  const accepted = !!statusFlags.connectAccepted;
  // Prefer the People-page photo passed through the intent. If absent, fall back to
  // querying the profile header on the current page for a LinkedIn-CDN-hosted <img>.
  // LinkedIn changes class names frequently so we cast a wide net.
  let photoUrl = intent.candidatePhotoUrl || '';
  const tryImgAttrs = (img) => {
    const attrs = [
      img.getAttribute('src'),
      img.getAttribute('data-delayed-url'),
      img.getAttribute('data-src'),
      img.getAttribute('data-li-src')
    ];
    const srcset = img.getAttribute('srcset');
    if (srcset) attrs.push(srcset.split(',')[0].trim().split(/\s+/)[0]);
    for (const src of attrs) {
      if (src && /^https?:\/\/(media|static)[-.]?licdn\.com\//i.test(src)) return src;
    }
    return '';
  };
  if (!photoUrl) {
    // Strategy 1: targeted class/alt selectors (loose — many class variants exist)
    const candidates = document.querySelectorAll([
      'img.pv-top-card__photo',
      'img.profile-photo-edit__preview',
      'img[class*="profile-photo" i]',
      'img[class*="presence-entity__image" i]',
      'img[class*="top-card-profile-picture" i]',
      'img[alt*="profile photo" i]',
      'img[alt*="profile picture" i]'
    ].join(', '));
    for (const img of candidates) {
      const u = tryImgAttrs(img);
      if (u) { photoUrl = u; break; }
    }
  }
  if (!photoUrl) {
    // Strategy 2: any LinkedIn-CDN <img> in the top portion of the page with
    // profile-photo-ish dimensions (50–300px square-ish).
    for (const img of document.querySelectorAll('img')) {
      const rect = img.getBoundingClientRect();
      if (rect.top < -100 || rect.top > 600) continue;
      if (rect.width < 50 || rect.width > 300) continue;
      const u = tryImgAttrs(img);
      if (u) { photoUrl = u; break; }
    }
  }
  if (!photoUrl) {
    // Strategy 3: brief wait + retry — handles LinkedIn's lazy-load where the
    // top-card photo only resolves after a short delay.
    for (let attempt = 0; attempt < 5 && !photoUrl; attempt++) {
      await new Promise(r => setTimeout(r, 300));
      for (const img of document.querySelectorAll('img')) {
        const rect = img.getBoundingClientRect();
        if (rect.top < -100 || rect.top > 600) continue;
        if (rect.width < 50 || rect.width > 300) continue;
        const u = tryImgAttrs(img);
        if (u) { photoUrl = u; break; }
      }
    }
  }
  console.log('[LJM] persistProfileContact photo →', photoUrl ? photoUrl.slice(0, 80) : '(none)');
  return new Promise(resolve => {
    chrome.storage.local.get({ companyContacts: {} }, ({ companyContacts }) => {
      const company = intent.companyName || '(unknown)';
      if (!companyContacts[company]) companyContacts[company] = [];
      companyContacts[company].push({
        name: intent.candidateName || '',
        addedAt: now,
        profileUrl: intent.profileUrl || '',
        headline: intent.candidateHeadline || '',
        photoUrl,
        status: {
          connectSent: true,
          connectAccepted: accepted,
          messageSent: false, messageReplied: false, cvSubmitted: false
        },
        statusDates: {
          connectSent: now,
          connectAccepted: accepted ? now : null,
          messageSent: null, messageReplied: null, cvSubmitted: null
        }
      });
      chrome.storage.local.set({ companyContacts }, resolve);
    });
  });
}

// Triggered by the popup's "paste a LinkedIn URL" add-contact flow. When the
// background script opens the profile page in a hidden tab, this picks up the
// `pendingProfileImport` intent and extracts name + photo + headline, writes
// `profileImportResult` to storage, and lets background close the tab. We
// dedupe via a once-per-load flag because analyze() ticks fire continuously.
let _profileImportRanThisLoad = false;
async function runProfileImport() {
  if (!isTopFrame || !isProfilePage()) return false;
  if (_profileImportRanThisLoad) return false;
  const { pendingProfileImport: intent } = await new Promise(r =>
    chrome.storage.local.get({ pendingProfileImport: null }, r));
  if (!intent || !intent.profileUrl) return false;
  if (Date.now() - (intent.ts || 0) > 60_000) {
    await new Promise(r => chrome.storage.local.set({ pendingProfileImport: null }, r));
    return false;
  }
  // Verify URL matches — extract slug from both and compare.
  const intentSlug = (intent.profileUrl.match(/\/in\/([^/?#]+)/i) || [])[1];
  const hereSlug = (location.pathname.match(/\/in\/([^/?#]+)/i) || [])[1];
  if (!intentSlug || !hereSlug || intentSlug.toLowerCase() !== hereSlug.toLowerCase()) {
    return false; // different profile; ignore
  }
  _profileImportRanThisLoad = true;
  console.log('[LJM] runProfileImport for slug=' + intentSlug);

  // Give LinkedIn a beat to render the top card (lazy-loaded).
  await new Promise(r => setTimeout(r, 800));

  // Name — try several selectors; the H1 is the most reliable.
  let name = '';
  const nameSelectors = [
    'h1.text-heading-xlarge',
    '.pv-text-details__left-panel h1',
    'main h1',
    'h1'
  ];
  for (const sel of nameSelectors) {
    try {
      const el = document.querySelector(sel);
      if (el && el.innerText) {
        name = el.innerText.trim().split('\n')[0].trim();
        if (name) break;
      }
    } catch (_) {}
  }

  // Headline — short professional summary right under the name.
  let headline = '';
  const headlineSelectors = [
    '.text-body-medium.break-words',
    '.pv-text-details__left-panel .text-body-medium',
    '.top-card-layout__headline',
    '[class*="top-card__subline"]',
    '.text-body-medium'
  ];
  for (const sel of headlineSelectors) {
    try {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        const txt = (el.innerText || '').trim();
        if (txt && txt.length > 5 && txt.length < 250 && !/\d+\s+(connection|follower|חיבור|עוקב)/i.test(txt)) {
          headline = txt.replace(/\s+/g, ' ');
          break;
        }
      }
      if (headline) break;
    } catch (_) {}
  }

  // Photo — reuse the multi-strategy extraction from persistProfileContact.
  let photoUrl = '';
  const tryImgAttrs = (img) => {
    const attrs = [
      img.getAttribute('src'),
      img.getAttribute('data-delayed-url'),
      img.getAttribute('data-src'),
      img.getAttribute('data-li-src')
    ];
    const srcset = img.getAttribute('srcset');
    if (srcset) attrs.push(srcset.split(',')[0].trim().split(/\s+/)[0]);
    for (const src of attrs) {
      if (src && /^https?:\/\/(media|static)[-.]?licdn\.com\//i.test(src)) return src;
    }
    return '';
  };
  // Strategy 1: targeted class/alt selectors.
  const photoSels = [
    'img.pv-top-card__photo',
    'img.profile-photo-edit__preview',
    'img[class*="profile-photo" i]',
    'img[class*="presence-entity__image" i]',
    'img[class*="top-card-profile-picture" i]',
    'img[alt*="profile photo" i]',
    'img[alt*="profile picture" i]'
  ];
  for (const sel of photoSels) {
    try {
      const imgs = document.querySelectorAll(sel);
      for (const img of imgs) {
        const u = tryImgAttrs(img);
        if (u) { photoUrl = u; break; }
      }
      if (photoUrl) break;
    } catch (_) {}
  }
  // Strategy 2: any LinkedIn-CDN <img> in the top of the page at profile-photo size.
  if (!photoUrl) {
    for (let attempt = 0; attempt < 5 && !photoUrl; attempt++) {
      for (const img of document.querySelectorAll('img')) {
        const rect = img.getBoundingClientRect();
        if (rect.top < -100 || rect.top > 600) continue;
        if (rect.width < 50 || rect.width > 300) continue;
        const u = tryImgAttrs(img);
        if (u) { photoUrl = u; break; }
      }
      if (!photoUrl) await new Promise(r => setTimeout(r, 300));
    }
  }

  console.log('[LJM] profile-import →',
    'name=' + JSON.stringify(name.slice(0, 40)),
    'headline=' + JSON.stringify(headline.slice(0, 50)),
    'photo=' + (photoUrl ? 'yes' : 'no'));

  // Canonical profileUrl — strip query/hash for storage.
  let cleanUrl = location.href;
  try {
    const u = new URL(cleanUrl);
    u.search = '';
    u.hash = '';
    cleanUrl = u.href;
  } catch (_) {}

  await new Promise(r => chrome.storage.local.set({
    profileImportResult: {
      ok: true,
      name,
      headline,
      photoUrl,
      profileUrl: cleanUrl,
      ts: Date.now()
    }
  }, r));
  // Clear the intent so a future re-load of the same profile doesn't auto-process.
  await new Promise(r => chrome.storage.local.set({ pendingProfileImport: null }, r));
  return true;
}

async function runProfileCheck() {
  if (!isTopFrame || !isProfilePage()) return;
  if (_profileCheckRanThisLoad) return;
  _profileCheckRanThisLoad = true;

  // Route all log entries from this profile-check flow into the "📨 חיבורים" tab
  // AND mirror to chrome.storage.autoConnectActivity (popup activity log).
  const addScanLogEntry = (entry) => {
    globalThis.addScanLogEntry({ ...entry, category: 'connections' });
    if (entry.state && entry.state !== 'loading') {
      publishAutoConnectActivity({
        level: entry.state,
        msg: entry.reasoning || '',
        candidate: entry.title || '',
        company: entry.company || ''
      });
    }
  };

  const { pendingProfileCheck: intent } = await new Promise(r =>
    chrome.storage.local.get({ pendingProfileCheck: null }, r));
  if (!intent) { _profileCheckRanThisLoad = false; return; }

  // Loose URL-match: compare the slug portion only (LinkedIn often appends sub-paths).
  const intentSlugMatch = (intent.profileUrl || '').match(/\/in\/([^/?#]+)/);
  const currentSlugMatch = location.pathname.match(/^\/in\/([^/]+)/);
  if (!intentSlugMatch || !currentSlugMatch ||
      intentSlugMatch[1] !== currentSlugMatch[1]) {
    // Not our profile — release flag, leave intent intact for the right page.
    _profileCheckRanThisLoad = false;
    return;
  }

  const clearProfileIntent = () => new Promise(r =>
    chrome.storage.local.set({ pendingProfileCheck: null }, r));
  // After a successful auto-connect (sent invite OR confirmed already-connected) we
  // close the profile tab so the user is back on the People page automatically.
  // If window.close() is blocked (Chrome restriction when the tab wasn't opened by
  // script), fall back to navigating back to the People page so the user isn't stuck.
  const finishAndCloseTab = () => {
    try { window.close(); } catch (_) {}
    setTimeout(() => {
      if (intent.companyPeopleUrl) window.location.href = intent.companyPeopleUrl;
    }, 600);
  };

  // ===== Fast path: top-level Connect button on the profile header =====
  // Some profiles surface Connect right next to Message (no need to open More).
  // Wait up to ~6 s for the profile header to render before deciding.
  let topLevelConnect = null;
  for (let i = 0; i < 30 && !topLevelConnect; i++) {
    topLevelConnect = findTopLevelConnectButton();
    if (!topLevelConnect) await new Promise(r => setTimeout(r, 200));
  }

  if (topLevelConnect) {
    console.log('[LJM] profile-check: found top-level Connect —',
      'aria-label:', topLevelConnect.getAttribute('aria-label'),
      '· text:', (topLevelConnect.innerText || '').trim());
    addScanLogEntry({
      state: 'loading',
      title: intent.candidateName,
      company: intent.companyName,
      reasoning: 'שולח בקשת חיבור (כפתור Connect ראשי)…'
    });
    const ok = await clickConnectAndSendInvitation(intent, topLevelConnect);
    await clearProfileIntent();
    if (ok) setTimeout(finishAndCloseTab, 800);
    return;
  }

  // ===== Top-level Pending? (invite already sent — just record the relationship) =====
  const topLevelPending = findTopLevelPendingButton();
  if (topLevelPending) {
    console.log('[LJM] profile-check: found top-level Pending button —',
      'aria-label:', topLevelPending.getAttribute('aria-label'),
      '· text:', (topLevelPending.innerText || '').trim());
    await persistProfileContact(intent, { connectSent: true, connectAccepted: false });
    addScanLogEntry({
      state: 'maybe',
      title: intent.candidateName,
      company: intent.companyName,
      reasoning: '⏳ בקשת חיבור כבר נשלחה (Pending) · נוסף ל-' + intent.companyName
    });
    await publishAutoConnectResult(intent, 'pending');
    await clearProfileIntent();
    setTimeout(finishAndCloseTab, 800);
    return;
  }

  // Diagnostic — top-level Connect not found, log everything we can to see why.
  const allClickables = (typeof deepQuerySelectorAll === 'function')
    ? deepQuerySelectorAll('button, a, [role="button"]')
    : [...document.querySelectorAll('button, a, [role="button"]')];
  const visibleNonDropdown = allClickables.filter(b => {
    if (b.closest && (b.closest('[role="menu"]') || b.closest('.artdeco-dropdown__content'))) return false;
    const r = b.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.top < 600;
  });
  const headerSample = visibleNonDropdown.slice(0, 15).map(b => ({
    tag: b.tagName,
    al: b.getAttribute('aria-label'),
    txt: (b.innerText || '').trim().slice(0, 50)
  }));
  const connectish = visibleNonDropdown.filter(b => {
    const al = (b.getAttribute('aria-label') || '').toLowerCase();
    const t = (b.innerText || b.textContent || '').toLowerCase();
    return al.includes('connect') || t.includes('connect');
  }).map(b => ({
    tag: b.tagName,
    al: b.getAttribute('aria-label'),
    txt: (b.innerText || '').trim().slice(0, 50)
  }));
  console.log('[LJM] profile-check: no top-level Connect found.');
  console.log('[LJM] header sample (top-600px, not-in-dropdown):', headerSample);
  console.log('[LJM] elements containing "connect" (text or aria):', connectish);

  // ===== Fallback: open the "More" menu and look for Connect / Remove connection =====
  addScanLogEntry({
    state: 'loading',
    title: intent.candidateName,
    company: intent.companyName,
    reasoning: 'פותח תפריט More…'
  });

  // Find the "More" button on the profile header. Poll up to ~6 s — the profile header
  // renders late, especially on first load.
  let moreBtn = null;
  for (let i = 0; i < 30 && !moreBtn; i++) {
    moreBtn = document.querySelector(
      'button[aria-label*="More actions" i], ' +
      'button[aria-label^="More" i]'
    ) || [...document.querySelectorAll('button')].find(b => {
      const t = (b.innerText || b.textContent || '').trim().toLowerCase();
      return t === 'more' && b.offsetParent !== null;
    });
    if (!moreBtn) await new Promise(r => setTimeout(r, 200));
  }
  if (!moreBtn) {
    addScanLogEntry({
      state: 'error', title: intent.candidateName,
      company: intent.companyName,
      reasoning: '⚠ לא נמצא כפתור More בפרופיל'
    });
    await clearProfileIntent();
    return;
  }
  console.log('[LJM] profile-check: clicking More for', intent.candidateName);
  fakeClick(moreBtn);

  const menu = await waitForElement(
    '[role="menu"], .artdeco-dropdown__content--is-open',
    2500
  );
  if (!menu) {
    addScanLogEntry({
      state: 'error', title: intent.candidateName,
      company: intent.companyName,
      reasoning: '⚠ תפריט More לא נפתח'
    });
    await clearProfileIntent();
    return;
  }

  const menuItems = [...menu.querySelectorAll('button, a, [role="menuitem"], [role="button"]')];
  const findItem = (matcher) => menuItems.find(el => {
    const al = (el.getAttribute('aria-label') || '').toLowerCase();
    const t = (el.innerText || el.textContent || '').trim().toLowerCase();
    return matcher(al, t);
  });
  const removeItem = findItem((al, t) =>
    al.includes('remove connection') || t.includes('remove connection') ||
    t === 'מחק חיבור' || t === 'הסר חיבור');
  const connectItem = findItem((al, t) =>
    al.includes('connect') || t === 'connect' || t === 'התחבר' || t === 'להתחבר');

  console.log('[LJM] profile-check: menu items —',
    'remove:', !!removeItem, '· connect:', !!connectItem,
    '· total items:', menuItems.length);

  if (removeItem) {
    // 1st-degree connected. Close menu and save as connected.
    try {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    } catch (_) {}
    await persistProfileContact(intent, { connectSent: true, connectAccepted: true });
    addScanLogEntry({
      state: 'match', title: intent.candidateName,
      company: intent.companyName,
      reasoning: '✓ כבר מחובר/ת (אומת בפרופיל) · נוסף ל-' + intent.companyName
    });
    await publishAutoConnectResult(intent, 'connected');
    await clearProfileIntent();
    setTimeout(finishAndCloseTab, 800);
    return;
  }

  if (connectItem) {
    const ok = await clickConnectAndSendInvitation(intent, connectItem);
    await clearProfileIntent();
    if (ok) setTimeout(finishAndCloseTab, 800);
    return;
  }

  // Neither found — bail out without modifying storage.
  addScanLogEntry({
    state: 'error', title: intent.candidateName,
    company: intent.companyName,
    reasoning: '⚠ לא נמצאו Connect / Remove connection בתפריט More'
  });
  await clearProfileIntent();
}

function decorateDevCards() {
  if (!isTopFrame) return; // popovers belong to top frame only
  const cards = extractPeopleCards();
  if (!cards.length) return;

  chrome.storage.local.get({ companyContacts: {} }, ({ companyContacts }) => {
    for (const card of cards) {
      const el = card.cardEl;
      if (!el || el.dataset.ljmDecorated === '1') continue;
      const { isDev } = scorePersonRole(card.headline);
      if (!isDev) continue;

      el.classList.add('ljm-dev-card');
      el.dataset.ljmDecorated = '1';
      // Ensure positioning context for our absolutely-positioned button
      try {
        const cs = getComputedStyle(el);
        if (cs.position === 'static') el.style.position = 'relative';
      } catch (_) {}

      const btn = document.createElement('button');
      btn.className = 'ljm-add-contact-btn';
      btn.dataset.name = card.name;
      btn.dataset.profile = card.profileUrl;

      const already = isAlreadySavedContact(card.name, companyContacts);
      if (already) {
        btn.textContent = '✓ נוסף';
        btn.setAttribute('data-saved', '1');
        btn.title = 'כבר שמור ב: ' + already.join(', ');
      } else {
        btn.textContent = '+ הוסף';
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          // Re-check existence at click time in case storage changed
          chrome.storage.local.get({ companyContacts: {} }, ({ companyContacts: cc }) => {
            const found = isAlreadySavedContact(card.name, cc);
            if (found) {
              btn.textContent = '✓ נוסף';
              btn.setAttribute('data-saved', '1');
              btn.title = 'כבר שמור ב: ' + found.join(', ');
              return;
            }
            showCompanyPicker(btn, card);
          });
        });
      }
      el.appendChild(btn);
    }
  });
}

// ============================================================
// Bulk job-list scan: badge every visible job card on a search page
// and auto-save matches + maybes without requiring per-card clicks (iteration 4)
// ============================================================

function isJobListPage() {
  return /^\/jobs\/(search|search-results|collections)/.test(location.pathname);
}

// Lines on a job-list card that should be skipped when looking for the actual title/company.
// The ✓/?/✗ prefixed entries cover our own injected verdict badges — they're rendered inside
// the card so they leak into innerText; without this filter they'd be picked up as "company".
const JOB_LIST_NOISE_LINE = /^(✓\s*מתאים|✗\s*לא\s*מתאים|\?\s*אולי|promoted|verified|easy apply|posted|actively reviewing(?:\s+applicants?)?|viewed|new|early applicant|be an early applicant|company alumni|reposted|hybrid|on[-\s]?site|remote|\d+\s+\w+\s+ago|\d+(st|nd|rd|th)\+?\s*(degree)?(\s*connection)?|save|saved|with verification)$/i;

// Strip LinkedIn accessibility prefixes that appear on the currently-selected card
// ("Selected, Software Engineer"). Without this the same card extracted on consecutive
// runs would produce different titles → different aggressiveDedupKeys → the selected
// card would always be treated as "new" by isCardAlreadyAiEvaluated.
function stripA11yPrefix(s) {
  return String(s || '')
    .replace(/^\s*Selected\s*[,:]\s*/i, '')
    .replace(/^\s*Promoted\s*[,:]\s*/i, '')
    .trim();
}

function pickJobTitleAndCompany(cardEl, knownTitle) {
  const text = (cardEl.innerText || '').trim();
  if (!text) return { title: stripA11yPrefix(knownTitle || ''), company: '' };
  const lines = text.split('\n').map(l => stripA11yPrefix(l.trim())).filter(Boolean);
  let title = stripA11yPrefix(knownTitle || '');
  let titleIdx = -1;
  if (title) {
    titleIdx = lines.findIndex(l => l.includes(title));
  }
  if (!title) {
    // First non-noise line is the title
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (JOB_LIST_NOISE_LINE.test(line)) continue;
      if (line.length < 3 || line.length > 200) continue;
      title = line;
      titleIdx = i;
      break;
    }
  }
  // Strip parenthetical suffixes like "(Verified job)" / "(Promoted)" from the title.
  const cleanTitle = stripA11yPrefix(title).replace(/\s*\((Verified job|Promoted|Sponsored)\)\s*$/i, '').trim();
  let company = '';
  let companyLink = '';
  // Deep search inside the card — the company link may live behind a shadow root or
  // inside a nested wrapper in LinkedIn's redesigned UI.
  const cAnchor =
    deepQuerySelectorAll('a[href*="/company/"]', cardEl)[0] ||
    deepQuerySelectorAll('a[href*="/showcase/"]', cardEl)[0] ||
    null;
  if (cAnchor) {
    const rawAnchor = (cAnchor.innerText || '').trim();
    // Route through _cleanCompanyName so we strip recruiter ATS suffixes
    // ("WorldQuant, LLC-newtonsoftware" → "WorldQuant") — without this the
    // in-list card's dedup key diverges from the saved record's key (which
    // was built from extractJob → _findCompanyFromAnchor → _cleanCompanyName).
    company = _cleanCompanyName(rawAnchor) || rawAnchor;
    try { companyLink = new URL(cAnchor.getAttribute('href'), location.origin).href; }
    catch (_) { companyLink = cAnchor.getAttribute('href') || ''; }
    // Strip query/tracking params so the same company yields the same canonical URL
    try {
      const u = new URL(companyLink);
      u.search = '';
      u.hash = '';
      companyLink = u.href;
    } catch (_) {}
  }
  if (!company && titleIdx >= 0) {
    for (let j = titleIdx + 1; j < lines.length && j < titleIdx + 8; j++) {
      const cand = lines[j];
      if (!cand) continue;
      if (cand === title || cand === cleanTitle) continue;
      if (cand.includes(cleanTitle) && cand.length < cleanTitle.length + 25) continue;
      if (JOB_LIST_NOISE_LINE.test(cand)) continue;
      if (cand.length < 2 || cand.length > 80) continue;
      company = cand;
      break;
    }
  }
  // Normalize: strip trailing location/format suffixes so the same company yields the same
  // string regardless of which extraction path found it ("Flytrex • Tel Aviv ..." → "Flytrex").
  if (company) {
    company = company
      .split(/\s*[•·]\s*/)[0]                              // drop " • Tel Aviv-Yafo, ..." tail
      .replace(/\s*\(\s*(hybrid|remote|on[-\s]?site)\s*\)\s*$/i, '') // drop "(Hybrid)" suffix
      .replace(/\s*\((on[-\s]?site|hybrid|remote)\)\s*/gi, ' ')      // mid-string parenthetical
      .replace(/\s+/g, ' ')
      .trim();
    // Final ATS-suffix pass — covers the fallback-line case where the company
    // came from innerText line rather than the anchor.
    const reCleaned = _cleanCompanyName(company);
    if (reCleaned) company = reCleaned;
  }
  // If no canonical company link was found in the DOM, fall back to a LinkedIn company-search URL.
  // The search top result is virtually always the company itself, so clicking takes the user one
  // click closer than nothing. This will be upgraded to the canonical /company/{slug}/ URL later
  // when the user clicks the job and the right-panel extractor finds a real link.
  if (!companyLink && company) {
    companyLink = 'https://www.linkedin.com/search/results/companies/?keywords=' + encodeURIComponent(company);
  }
  return { title: cleanTitle, company, companyLink };
}

function extractJobListCards() {
  const byJobId = new Map();

  // Probe whether we're on the redesigned UI (cards are <div role="button" componentkey>).
  // If we are, skip Strategies 1+2 — they would only contribute the currently-selected
  // card and duplicate something Strategy 3 already covers (with subtle title/company
  // differences that defeat fingerprint dedup).
  const redesignedCardCount = deepQuerySelectorAll('div[role="button"][componentkey]').filter(el => {
    const r = el.getBoundingClientRect();
    if (r.width < 200 || r.width > 900 || r.height < 60 || r.height > 400) return false;
    const txt = (el.innerText || '').trim();
    return /Easy Apply|Posted\b|Promoted|Actively reviewing|Verified job|applicants\b/i.test(txt);
  }).length;
  const skipLegacyStrategies = redesignedCardCount >= 3;

  // Strategy 1: anchor links to /jobs/view/{id} (the currently-selected job has one of these).
  const anchors = skipLegacyStrategies ? [] : deepQuerySelectorAll('a[href*="/jobs/view/"]');
  for (const a of anchors) {
    const href = a.getAttribute('href') || '';
    const m = href.match(/\/jobs\/view\/(\d+)/);
    if (!m) continue;
    const jobId = m[1];
    if (byJobId.has(jobId)) continue;

    const anchorTitle = stripA11yPrefix((a.innerText || a.textContent || '').split('\n')[0].trim().replace(/\s+/g, ' '));
    if (!anchorTitle || anchorTitle.length < 3 || anchorTitle.length > 200) continue;

    let card = a.parentElement;
    let chosen = null;
    for (let d = 0; card && d < 8 && card !== document.body; d++) {
      const r = card.getBoundingClientRect();
      if (r.width >= 200 && r.width <= 900 && r.height >= 60 && r.height <= 400) {
        chosen = card;
        break;
      }
      card = card.parentElement;
    }
    if (!chosen) continue;

    const { title, company, companyLink } = pickJobTitleAndCompany(chosen, anchorTitle);
    byJobId.set(jobId, {
      jobId,
      title: title || anchorTitle,
      company,
      companyLink,
      cardEl: chosen,
      link: `https://www.linkedin.com/jobs/view/${jobId}/`
    });
  }

  // Strategy 2: cards with data-job-id / data-occludable-job-id (legacy LinkedIn list pages).
  const dataCards = skipLegacyStrategies ? [] : deepQuerySelectorAll('[data-job-id], [data-occludable-job-id]');
  for (const el of dataCards) {
    const jobId = el.getAttribute('data-job-id') || el.getAttribute('data-occludable-job-id');
    if (!jobId || !/^\d+$/.test(jobId)) continue;
    if (byJobId.has(jobId)) continue;

    const r = el.getBoundingClientRect();
    if (r.width < 200 || r.height < 60) continue;

    const { title, company, companyLink } = pickJobTitleAndCompany(el, '');
    if (!title) continue;

    byJobId.set(jobId, {
      jobId,
      title,
      company,
      companyLink,
      cardEl: el,
      link: `https://www.linkedin.com/jobs/view/${jobId}/`
    });
  }

  // Strategy 3: redesigned LinkedIn — cards are <div role="button" componentkey="...">.
  // No data-job-id is exposed, so we synthesise an id from title+company (saveJob will
  // upgrade the record to the real jobId once the user clicks into the job).
  const buttonCards = deepQuerySelectorAll('div[role="button"][componentkey]');
  const seenByText = new Set();
  // Pre-populate the textual fingerprint set + collect Strategy-1 card elements so we can
  // skip overlapping DOM regions (Strategy 1's chosen ancestor and Strategy 3's componentkey
  // div may be different elements but live on the same job card).
  const strategy1Cards = [];
  for (const v of byJobId.values()) {
    const fp = ((v.title || '') + '|' + (v.company || '')).toLowerCase();
    seenByText.add(fp);
    if (v.cardEl) strategy1Cards.push(v.cardEl);
  }
  // Track elements already accepted in Strategy 3 to skip nested componentkey divs.
  const acceptedS3 = [];
  for (const el of buttonCards) {
    const r = el.getBoundingClientRect();
    if (r.width < 200 || r.width > 900 || r.height < 60 || r.height > 400) continue;
    const rawText = (el.innerText || '').trim();
    if (!rawText) continue;
    if (!/Easy Apply|Posted\b|Promoted|Actively reviewing|Verified job|applicants\b/i.test(rawText)) continue;

    // DOM-relationship dedup against Strategy-1 cards (selected card).
    let domDup = false;
    for (const s1 of strategy1Cards) {
      if (s1 === el || s1.contains(el) || el.contains(s1)) { domDup = true; break; }
    }
    if (domDup) continue;

    // DOM-relationship dedup against already-accepted Strategy-3 cards — handles nested
    // componentkey divs (outer card wraps an inner clickable button).
    for (const prior of acceptedS3) {
      if (prior === el || prior.contains(el) || el.contains(prior)) { domDup = true; break; }
    }
    if (domDup) continue;

    const { title, company, companyLink } = pickJobTitleAndCompany(el, '');
    if (!title) continue;

    const syntheticId = 'syn:' + normalizeName(title) + '|' + normalizeName(company || '');
    if (byJobId.has(syntheticId)) continue;
    const fp = (title + '|' + company).toLowerCase();
    if (seenByText.has(fp)) continue;
    seenByText.add(fp);

    byJobId.set(syntheticId, {
      jobId: syntheticId,
      title,
      company,
      companyLink,
      cardEl: el,
      link: ''
    });
    acceptedS3.push(el);
  }

  return [...byJobId.values()];
}

function decorateJobList() {
  if (!isTopFrame || !isJobListPage()) return;
  const cards = extractJobListCards();
  if (!cards.length) return;

  // Visual-only pass: badge ONLY cards that have already been AI-evaluated in the past
  // (present in savedJobs or rejectedJobsCache). Title-only scoring is NOT used —
  // unscanned cards are left untouched so the page looks like vanilla LinkedIn.
  chrome.storage.local.get({ savedJobs: [], rejectedJobsCache: [] }, ({ savedJobs, rejectedJobsCache }) => {
    // Build fast lookup maps keyed by both jobId and the aggressive title+company key.
    const savedById = new Map();
    const savedByKey = new Map();
    for (const j of (savedJobs || [])) {
      if (j.id) savedById.set(String(j.id), j);
      if (j.title && j.company) savedByKey.set(aggressiveDedupKey(j.title, j.company), j);
    }
    const rejectedById = new Map();
    const rejectedByKey = new Map();
    for (const r of (rejectedJobsCache || [])) {
      if (r.jobId) rejectedById.set(String(r.jobId), r);
      const key = r.aggKey || ((r.title && r.company) ? aggressiveDedupKey(r.title, r.company) : '');
      if (key) rejectedByKey.set(key, r);
    }

    for (const card of cards) {
      const el = card.cardEl;
      if (!el) continue;

      const cardKey = (card.title && card.company) ? aggressiveDedupKey(card.title, card.company) : '';

      // Lookup order: jobId → aggressive key. Saved beats rejected (if somehow both).
      const savedHit = (card.jobId && savedById.get(String(card.jobId))) || (cardKey && savedByKey.get(cardKey));
      const rejectedHit = !savedHit && (
        (card.jobId && rejectedById.get(String(card.jobId))) ||
        (cardKey && rejectedByKey.get(cardKey))
      );

      let verdict = null;
      let titleText = '';
      let badgeText = '';
      if (savedHit) {
        const v = String(savedHit.verdict || 'match').toLowerCase();
        verdict = (v === 'maybe') ? 'maybe' : 'match';
        badgeText = verdict === 'match' ? '✓ מתאים' : '? אולי';
        titleText = `נסרק בעבר · ${verdict}` + (savedHit.aiSummary && savedHit.aiSummary.personalNotes ? ' · ' + savedHit.aiSummary.personalNotes : '');
      } else if (rejectedHit) {
        verdict = 'no-match';
        badgeText = '✗ נדחה';
        titleText = 'נדחה ע"י AI · ' + (rejectedHit.reasoning || '');
      }

      // Card not yet scanned — make sure no previous decoration sticks (e.g. from before
      // this code change). Strip all our classes/badges/markers so the card looks vanilla.
      if (!verdict) {
        if (el.dataset.ljmJobDecorated === '1' || el.classList.contains('ljm-job-card')) {
          el.classList.remove('ljm-job-card', 'ljm-job-match', 'ljm-job-maybe', 'ljm-job-no-match');
          el.querySelectorAll(':scope > .ljm-job-verdict-badge').forEach(n => n.remove());
          delete el.dataset.ljmJobDecorated;
        }
        continue;
      }

      // If already correctly decorated for THIS verdict AND the badge child still exists,
      // skip — idempotent re-runs. LinkedIn often re-renders a card's inner DOM when it
      // becomes "selected" (the user clicked it), which strips our appended badge but
      // leaves our outer classes intact. In that case we re-append the badge below.
      const existingBadge = el.querySelector(':scope > .ljm-job-verdict-badge');
      if (el.dataset.ljmJobVerdict === verdict && existingBadge) continue;

      // Refresh decoration: clear stale classes + badges, then apply new ones.
      el.classList.remove('ljm-job-card', 'ljm-job-match', 'ljm-job-maybe', 'ljm-job-no-match');
      el.querySelectorAll(':scope > .ljm-job-verdict-badge').forEach(n => n.remove());

      el.classList.add('ljm-job-card', 'ljm-job-' + verdict);
      el.dataset.ljmJobDecorated = '1';
      el.dataset.ljmJobVerdict = verdict;

      try {
        const cs = getComputedStyle(el);
        if (cs.position === 'static') el.style.position = 'relative';
      } catch (_) {}

      const badge = document.createElement('div');
      badge.className = 'ljm-job-verdict-badge ljm-' + verdict;
      badge.textContent = badgeText;
      badge.title = titleText;
      el.appendChild(badge);
    }
  });
}

// ============================================================
// Deep scan: programmatically click each job card to load its full description
// and refine the saved record beyond title-only scoring (iteration 5)
// ============================================================

let deepScanInProgress = false;
let deepScanShouldStop = false;

function injectDeepScanButton() {
  if (!isTopFrame) return;
  const existing = document.getElementById('ljm-deep-scan-btn');
  // If we're NOT on a job list page, remove a stale button (SPA navigation case).
  if (!isJobListPage()) {
    if (existing) existing.remove();
    return;
  }
  if (existing) return;
  // Attach inside the floating scan-log panel's header (next to the toggle).
  const panel = (typeof ensureScanLogPanel === 'function') ? ensureScanLogPanel() : null;
  const header = panel && panel.querySelector('.ljm-sl-header');
  const btn = document.createElement('button');
  btn.id = 'ljm-deep-scan-btn';
  btn.className = 'ljm-deep-scan-btn ljm-deep-scan-btn-inline';
  btn.textContent = '🔍 סרוק עמוק';
  btn.title = 'לוחץ על כל כרטיס וטוען תיאור מלא — לציון מדויק יותר';
  btn.addEventListener('click', startDeepScan);
  if (header) {
    const toggle = header.querySelector('.ljm-sl-toggle');
    if (toggle && toggle.nextSibling) header.insertBefore(btn, toggle.nextSibling);
    else header.appendChild(btn);
  } else {
    document.body.appendChild(btn);
  }
}

function clickAndWaitForJob(cardEl, previousDescription, maxMs) {
  return new Promise(resolve => {
    try { cardEl.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (_) {}
    try { cardEl.click(); } catch (_) {}
    try { cardEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); } catch (_) {}

    const start = Date.now();
    // Require the description fingerprint to (a) differ from previous, (b) be substantial,
    // AND (c) remain stable for two consecutive ticks — guards against LinkedIn rendering
    // a partial DOM mid-fetch where we'd otherwise grab the wrong job's content.
    let lastFp = '';
    let stableCount = 0;
    const tick = () => {
      const job = extractJob();
      const descFp = (job.description || '').slice(0, 120);
      const isFresh = descFp && descFp !== previousDescription && descFp.length > 150;
      if (isFresh) {
        if (descFp === lastFp) {
          stableCount++;
          if (stableCount >= 2) { resolve(job); return; }
        } else {
          stableCount = 1;
          lastFp = descFp;
        }
      }
      if (Date.now() - start > maxMs) {
        resolve(job);
        return;
      }
      setTimeout(tick, 250);
    };
    tick();
  });
}

function aggressiveDedupKey(title, company) {
  // Strip ONLY LinkedIn UI markers from parens — keep informative content like
  // "(Mobile Fraud Engine)" that distinguishes between different jobs at the same company.
  // Also strip the "Selected," / "Promoted," a11y prefixes that appear on the currently-
  // selected card — without this, the same card extracted with vs without the prefix
  // would produce different keys, breaking dedup.
  const norm = (s) => (s || '')
    .toLowerCase()
    .replace(/^\s*selected\s*[,:]\s*/i, '')
    .replace(/^\s*promoted\s*[,:]\s*/i, '')
    .replace(/\s*\((verified job|promoted|sponsored|re[-\s]?posted|new)\)\s*/gi, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, '')   // drop punctuation/symbols; keep letters (any script) + digits + space
    .replace(/\s+/g, ' ')                // collapse whitespace
    .trim();
  return norm(title) + '|' + norm(company);
}

// Persisted cache of jobs the AI has rejected, so we don't pay to re-evaluate the same
// posting (and don't redundantly log it to the floating panel) every time the user clicks.
function getRejectedCache() {
  return new Promise(r => chrome.storage.local.get({ rejectedJobsCache: [] }, d => r(d.rejectedJobsCache || [])));
}

async function addToRejectedCache({ jobId, title, company, reasoning, model, description, link, companyLink, postedAt, postedAtTs, postedAtReposted }) {
  const cache = await getRejectedCache();
  const aggKey = (typeof aggressiveDedupKey === 'function') ? aggressiveDedupKey(title || '', company || '') : '';
  if (cache.some(r => (jobId && r.jobId === jobId) || (aggKey && r.aggKey === aggKey))) return;
  cache.unshift({
    jobId, title, company, reasoning, model,
    description: (description || '').slice(0, 5000),
    link: link || '',
    companyLink: companyLink || '',
    postedAt: postedAt || '',
    postedAtTs: (typeof postedAtTs === 'number') ? postedAtTs : null,
    postedAtReposted: !!postedAtReposted,
    generatedAt: new Date().toISOString(),
    aggKey
  });
  cache.splice(300); // keep last 300
  await new Promise(r => chrome.storage.local.set({ rejectedJobsCache: cache }, r));
}

async function findInRejectedCache({ jobId, title, company }) {
  const cache = await getRejectedCache();
  if (jobId) {
    const byId = cache.find(r => r.jobId === jobId);
    if (byId) return byId;
  }
  if (title && company && typeof aggressiveDedupKey === 'function') {
    const aggKey = aggressiveDedupKey(title, company);
    return cache.find(r => r.aggKey === aggKey) || null;
  }
  return null;
}

// Return { state, score, reasoning } for a card whose verdict is already in storage.
// Used by deep-scan's "already evaluated" branch to surface the cached verdict in the
// unified panel instead of a misleading no-match placeholder.
function lookupCardVerdict(card) {
  return new Promise(resolve => {
    chrome.storage.local.get({ savedJobs: [], rejectedJobsCache: [] }, ({ savedJobs, rejectedJobsCache }) => {
      const aggKey = (card.title && card.company && typeof aggressiveDedupKey === 'function')
        ? aggressiveDedupKey(card.title, card.company) : null;

      // Saved jobs — match by id OR normalised title+company (same as isCardAlreadyAiEvaluated).
      const saved = savedJobs.find(j =>
        (card.jobId && j.id === card.jobId) ||
        (aggKey && j.title && j.company && aggressiveDedupKey(j.title, j.company) === aggKey)
      );
      if (saved) {
        const verdict = String(saved.verdict || 'match').toLowerCase();
        const v = (verdict === 'match' || verdict === 'maybe') ? verdict : 'match';
        return resolve({
          state: v,
          score: saved.score,
          reasoning: (saved.aiSummary && saved.aiSummary.personalNotes) || ''
        });
      }

      const rejected = (rejectedJobsCache || []).find(r =>
        (card.jobId && r.jobId === card.jobId) ||
        (aggKey && r.aggKey === aggKey)
      );
      if (rejected) {
        return resolve({
          state: 'no-match',
          score: null,
          reasoning: rejected.reasoning || ''
        });
      }

      resolve({ state: 'no-match', score: null, reasoning: '' });
    });
  });
}

// Check whether a card already has a record in storage (saved OR rejected) — regardless
// of whether AI ran on it. Used by deep-scan to skip jobs we've ALREADY scanned, so
// the user only pays for genuinely new postings. To force re-evaluation, use the per-row
// 🤖🔄 button in the popup instead.
function isCardAlreadyAiEvaluated(card) {
  return new Promise(resolve => {
    chrome.storage.local.get({ savedJobs: [], rejectedJobsCache: [] }, ({ savedJobs, rejectedJobsCache }) => {
      // Saved jobs — match by id OR by normalised title+company.
      if (card.jobId && savedJobs.some(j => j.id === card.jobId)) return resolve(true);
      const aggKey = (card.title && card.company && typeof aggressiveDedupKey === 'function')
        ? aggressiveDedupKey(card.title, card.company) : null;
      if (aggKey && savedJobs.some(j =>
        j.title && j.company && aggressiveDedupKey(j.title, j.company) === aggKey
      )) return resolve(true);

      // Rejected cache — match by jobId or stored aggKey.
      const rejected = rejectedJobsCache || [];
      if (card.jobId && rejected.some(r => r.jobId === card.jobId)) return resolve(true);
      if (aggKey && rejected.some(r => r.aggKey === aggKey)) return resolve(true);

      resolve(false);
    });
  });
}

function updateScannedJob(card, job, result, aiSummary) {
  return new Promise(resolve => {
    chrome.storage.local.get({ savedJobs: [] }, ({ savedJobs }) => {
      let idx = savedJobs.findIndex(j => j.id === card.jobId);
      // Try lookup by both the right-panel title/company AND the card list title/company.
      // The two extraction paths can yield slightly different strings for the same job
      // (e.g., the card shows "Software Engineer" but the right panel header shows
      // "Software Engineer - Senior"). Either match means it's the same job.
      if (idx === -1) {
        const candidates = [];
        if (job.title && job.company) {
          candidates.push(aggressiveDedupKey(job.title, job.company));
        }
        if (card.title && card.company) {
          const cKey = aggressiveDedupKey(card.title, card.company);
          if (!candidates.includes(cKey)) candidates.push(cKey);
        }
        for (const key of candidates) {
          idx = savedJobs.findIndex(j => aggressiveDedupKey(j.title, j.company) === key);
          if (idx !== -1) break;
        }
      }

      const newIsMatchOrMaybe = result.verdict === 'match' || result.verdict === 'maybe';
      const realId = getJobId();

      if (idx === -1) {
        if (!newIsMatchOrMaybe) { resolve(false); return; }
        const desc = (job.description || '').slice(0, 2000);
        const newRec = {
          id: realId || card.jobId,
          title: job.title || card.title,
          company: job.company || card.company,
          companyLink: job.companyLink || card.companyLink || '',
          description: desc,
          link: getJobLink(),
          score: result.score,
          verdict: result.verdict,
          savedAt: new Date().toISOString()
        };
        if (aiSummary) newRec.aiSummary = aiSummary;
        savedJobs.unshift(newRec);
        chrome.storage.local.set({ savedJobs }, () => resolve(true));
        return;
      }

      const existing = savedJobs[idx];

      // If this job was already deep-scanned (has a real description stored), the user
      // explicitly wants the original scan results preserved. Don't touch verdict/score/
      // description on re-scans. We still allow upgrading a synthetic id to a real one
      // since that's a pure improvement.
      const wasAlreadyDeepScanned = !!(existing.description && existing.description.length > 50);

      let changed = false;

      if (realId && String(existing.id || '').startsWith('syn:')) {
        existing.id = realId;
        existing.link = `https://www.linkedin.com/jobs/view/${realId}/`;
        changed = true;
      }

      if (wasAlreadyDeepScanned) {
        if (changed) {
          chrome.storage.local.set({ savedJobs }, () => resolve(true));
        } else {
          resolve(false);
        }
        return;
      }

      const patchable = {
        title: job.title || card.title,
        company: job.company || card.company,
        companyLink: job.companyLink,
        description: (job.description || '').slice(0, 2000),
        link: getJobLink()
      };
      for (const k of Object.keys(patchable)) {
        const v = patchable[k];
        if (!v) continue;
        if (!existing[k]) {
          existing[k] = v;
          changed = true;
        } else if (k === 'companyLink' &&
                   /\/search\/results\/companies\//.test(existing[k]) &&
                   !/\/search\/results\/companies\//.test(v)) {
          existing[k] = v;
          changed = true;
        }
      }

      // Set verdict/score only on the first deep-scan (when description was empty).
      // After that, the user's first-scan result stays — no flip-flopping between runs.
      if (existing.verdict !== result.verdict || existing.score !== result.score) {
        existing.verdict = result.verdict;
        existing.score = result.score;
        changed = true;
      }

      // Attach AI summary if provided (from agent.evaluateAndSummarizeJob) and not already set
      if (aiSummary && !existing.aiSummary) {
        existing.aiSummary = aiSummary;
        changed = true;
      }

      if (changed) {
        chrome.storage.local.set({ savedJobs }, () => resolve(true));
      } else {
        resolve(false);
      }
    });
  });
}

// Legacy aliases — both surfaces (deep-scan loop and AI-eval flow) now write into the
// unified scan-log panel. Kept as thin wrappers so older call sites still work.
function ensureRejectedLogPanel() { return ensureScanLogPanel(); }
function logRejectedJob(title, company, reason) {
  console.log('[LJM] logRejectedJob:', title, '|', reason);
  addScanLogEntry({
    state: 'no-match',
    title: title || '',
    company: company || '',
    reasoning: reason || ''
  });
}

// Expose for manual testing from the page console
if (typeof window !== 'undefined') {
  window.LJM_testRejectedLog = logRejectedJob;
}

function loadAiSettingsFromContent() {
  return new Promise(resolve => {
    chrome.storage.local.get({
      aiSettings: { apiKey: '', model: 'claude-haiku-4-5' },
      userProfile: '',
      agentMemory: { chatHistory: [] }
    }, d => resolve({
      apiKey: (d.aiSettings && d.aiSettings.apiKey) || '',
      model: (d.aiSettings && d.aiSettings.model) || 'claude-haiku-4-5',
      userProfile: d.userProfile || '',
      agentMemory: d.agentMemory || { chatHistory: [] }
    }));
  });
}

// Read the "N results" / "N משרות" / "N תוצאות" header LinkedIn renders at
// the top of the jobs-search panel — gives us a concrete target so the
// lazy-load loop knows when to stop. Returns null if not found.
function _getExpectedJobCount() {
  const els = deepQuerySelectorAll('h1, h2, h3, h4, div, span, small, p');
  for (const el of els) {
    const text = ((el.innerText || el.textContent) || '').trim();
    if (!text || text.length > 40) continue;
    const m = text.match(/^([\d,]+)\s*(results?|משרות|תוצאות|jobs?)\b/i);
    if (m) {
      const n = parseInt(m[1].replace(/[,٬]/g, ''), 10);
      // Sanity: extension-related counts are usually <500 jobs at one company.
      if (n > 0 && n < 5000) return n;
    }
  }
  return null;
}

// Walk up from a card element to find the first scrollable ancestor —
// LinkedIn renders the jobs list inside a fixed-height panel with its own
// internal scroll, so window-level scroll doesn't trigger virtualised
// load-more. We need the actual scroll container.
function _findJobListScrollContainer() {
  const cards = extractJobListCards();
  if (cards.length === 0) return null;
  let el = cards[0].cardEl;
  while (el && el !== document.body) {
    const cs = getComputedStyle(el);
    if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll' || cs.overflowY === 'overlay') &&
        el.scrollHeight > el.clientHeight + 10) {
      return el;
    }
    el = el.parentElement;
  }
  return null;
}

// LinkedIn's job-list panel is a virtualised infinite-scroll container — only
// ~7-10 cards are rendered until the user scrolls. This helper forces every
// card to render by repeatedly scrolling the LIST CONTAINER (NOT the window
// or scrollIntoView — those don't trigger LinkedIn's virtual loader) to its
// scrollHeight, waiting briefly, and re-counting. Exits when the count is
// stable across 2 ticks (list fully materialised) or after MAX_LOOPS.
async function _ensureAllJobListCardsLoaded(maxLoops = 20, waitMs = 700) {
  let prevCount = -1;
  let stableTicks = 0;
  // Quick raw-DOM diagnostic so we can tell whether the gap is scroll-load
  // vs filter-rejection.
  const rawIdCount = (() => {
    try {
      return deepQuerySelectorAll('[data-job-id], [data-occludable-job-id]').length;
    } catch (_) { return -1; }
  })();
  console.log('[LJM] _ensureAllJobListCardsLoaded · start · raw data-job-id elements in DOM: ' + rawIdCount);

  const container = _findJobListScrollContainer();
  console.log('[LJM] _ensureAllJobListCardsLoaded · scroll container: ' +
    (container ? container.tagName + '.' + (container.className || '').slice(0, 60) : '(none — falling back to window scroll)'));

  // Phase 1: walk the container's full scrollable height in half-viewport
  // increments. This is what triggers LinkedIn's IntersectionObserver for
  // every card position — just scrolling to scrollHeight only loads the FEW
  // cards near the bottom, leaving virtualised placeholders elsewhere.
  if (container) {
    const step = Math.max(200, container.clientHeight * 0.5);
    const totalHeight = container.scrollHeight;
    console.log('[LJM] _ensureAllJobListCardsLoaded · walking container height=' +
      totalHeight + ' in steps of ' + Math.round(step));
    for (let pos = 0; pos < totalHeight + step; pos += step) {
      try { container.scrollTop = pos; } catch (_) {}
      // Also dispatch a wheel event — some LinkedIn loaders only react to
      // user-like wheel deltas, not programmatic scrollTop changes.
      try {
        container.dispatchEvent(new WheelEvent('wheel', { deltaY: step, bubbles: true }));
      } catch (_) {}
      await new Promise(r => setTimeout(r, 300));
    }
  }

  // Phase 2: now that the height has been walked, keep poking the bottom
  // until we either hit the expected count from the page header, or the
  // card count stabilises (when no expected count is available).
  const expected = _getExpectedJobCount();
  console.log('[LJM] _ensureAllJobListCardsLoaded · expected from header: ' +
    (expected != null ? expected : '(not found)'));
  for (let i = 0; i < maxLoops; i++) {
    const cards = extractJobListCards();
    // Success: reached the expected count (with a small slack for race
    // conditions between extract + scroll).
    if (expected && cards.length >= expected) {
      console.log('[LJM] _ensureAllJobListCardsLoaded · reached expected ' + expected +
        ' after ' + (i + 1) + ' ticks');
      break;
    }
    if (cards.length === prevCount && cards.length > 0) {
      stableTicks++;
      // Without an expected count we trust stability. WITH an expected count,
      // we keep pushing harder because LinkedIn's virtualiser can hold cards
      // in placeholders longer than 2 ticks.
      const stabilityBail = expected ? 5 : 2;
      if (stableTicks >= stabilityBail) {
        console.log('[LJM] _ensureAllJobListCardsLoaded · stable at ' + cards.length +
          ' cards after ' + (i + 1) + ' ticks' +
          (expected ? ' (expected ' + expected + ' — giving up)' : ''));
        break;
      }
    } else {
      stableTicks = 0;
    }
    prevCount = cards.length;
    console.log('[LJM] lazy-load tick ' + i + ': ' + cards.length + ' cards' +
      (expected ? ' / ' + expected + ' expected' : ''));

    if (container) {
      try {
        container.scrollTo({ top: container.scrollHeight, behavior: 'instant' });
      } catch (_) {
        container.scrollTop = container.scrollHeight;
      }
      try {
        container.dispatchEvent(new WheelEvent('wheel', { deltaY: 600, bubbles: true }));
      } catch (_) {}
    } else if (cards.length) {
      const last = cards[cards.length - 1];
      if (last && last.cardEl) {
        try { last.cardEl.scrollIntoView({ block: 'end', behavior: 'instant' }); } catch (_) {}
      }
      try { window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }); } catch (_) {}
    }
    await new Promise(r => setTimeout(r, waitMs));
  }

  // Reset scroll position so the deep-scan loop starts from the top.
  if (container) {
    try { container.scrollTo({ top: 0, behavior: 'instant' }); } catch (_) { container.scrollTop = 0; }
  }
  const finalCards = extractJobListCards();
  if (finalCards.length && finalCards[0].cardEl) {
    try { finalCards[0].cardEl.scrollIntoView({ block: 'start', behavior: 'instant' }); } catch (_) {}
    await new Promise(r => setTimeout(r, 300));
  }
  console.log('[LJM] _ensureAllJobListCardsLoaded · final card count=' + finalCards.length);
}

async function startDeepScan() {
  const btn = document.getElementById('ljm-deep-scan-btn');
  if (deepScanInProgress) {
    deepScanShouldStop = true;
    if (btn) btn.textContent = '⏹ עוצר…';
    return;
  }

  // Require an API key before starting — the new flow uses AI for every job.
  const aiSettings = await loadAiSettingsFromContent();
  if (!aiSettings.apiKey) {
    alert('פתח את הפופאפ → ⚙️ הגדרות AI → הזן Anthropic API key ושמור.');
    return;
  }
  if (typeof window.LJM_agent === 'undefined' || !window.LJM_agent.evaluateAndSummarizeJob) {
    alert('agent.js לא טעון — רענן את התוסף ב-chrome://extensions/');
    return;
  }

  deepScanInProgress = true;
  deepScanShouldStop = false;

  const originalJobId = getJobId();

  // Scroll the first card to the top so the scan starts at a consistent position
  // (otherwise the previous scan's end position leaks into the next run).
  {
    const initialCards = extractJobListCards();
    if (initialCards.length && initialCards[0].cardEl) {
      try { initialCards[0].cardEl.scrollIntoView({ block: 'start', behavior: 'instant' }); } catch (_) {}
      await new Promise(r => setTimeout(r, 500));
    }
  }

  // LinkedIn's job-list is a virtualised infinite-scroll container: only the
  // first ~7-10 cards are rendered until you scroll. Without this pre-step,
  // `extractJobListCards()` only sees the initial batch and the deep scan
  // misses everything below the fold (e.g. company-filtered searches with
  // 15+ results report "7 cards scanned" and stop). Loop: read current
  // count, scroll the LAST card into view to force the next batch, wait,
  // re-read. Stop when count stops growing.
  await _ensureAllJobListCardsLoaded();

  // Single pass: extract once, process each card in order. Avoids re-extraction races
  // caused by LinkedIn's virtualised list + post-click "Viewed" badges that subtly change
  // the card's text fingerprint between passes.
  let cards = extractJobListCards();

  // Iteration 26: when a company-jobs scrape is active, /jobs/search/?f_C=<id>
  // shows N company cards followed by "Top job picks for you" recommendations
  // (jobs from OTHER companies). Without this filter, the deep scan happily
  // walks the recommendations too — polluting savedJobs with non-target-
  // company jobs. Match against BOTH the URL slug (canonical) AND the company
  // name (user-visible) — normalized to lowercase a-z0-9 — so we tolerate
  // "DealHub.ai" vs "dealhub-ai" vs "dealhubai" variations.
  if (_activeCompanyJobsScrapeFilter) {
    const filter = _activeCompanyJobsScrapeFilter;
    const before = cards.length;
    // Log first 3 cards' company info so we can debug if filter rejects all.
    const sample = cards.slice(0, 3).map(c => ({
      title: c.title, company: c.company, companyLink: c.companyLink
    }));
    console.log('[LJM] deep-scan · filter keys=' + JSON.stringify(filter.normalizedKeys) +
      ' · first 3 cards: ' + JSON.stringify(sample));
    cards = cards.filter(c => _cardMatchesCompanyFilter(c, filter));
    console.log('[LJM] deep-scan · company filter active (' + filter.name + ') · kept ' +
      cards.length + ' / ' + before + ' cards');
  }

  let previousDesc = (extractJob().description || '').slice(0, 120);

  console.log('[LJM] deep-scan starting on', cards.length, 'cards (single pass)');

  // Stats tracked across the loop — used to render a summary card at the end.
  const stats = {
    total: cards.length,
    newScanned: 0,
    skipped: 0,
    newMatch: 0,
    newMaybe: 0,
    newNoMatch: 0,
    newError: 0,
    startTs: Date.now()
  };

  for (let i = 0; i < cards.length; i++) {
    if (deepScanShouldStop) break;
    const card = cards[i];
    if (btn) btn.textContent = `סורק ${i + 1}/${cards.length} · לחץ לעצירה`;

    if (!card.cardEl || !card.cardEl.isConnected) {
      console.log('[LJM] card no longer in DOM, skipping:', card.title);
      continue;
    }

    // Skip cards we've already scanned (present in savedJobs OR rejectedJobsCache).
    // Surface the cached verdict in the unified panel so the user sees the outcome
    // without paying for a re-evaluation. Storage is NOT touched for these cards.
    const alreadyEvaluated = await isCardAlreadyAiEvaluated(card);
    if (alreadyEvaluated) {
      console.log('[LJM] skipping — already scanned:', card.title);
      stats.skipped++;
      const cached = await lookupCardVerdict(card);
      addScanLogEntry({
        state: cached.state,
        jobId: card.jobId || '',
        title: card.title || '',
        company: card.company || '',
        score: cached.score,
        reasoning: '(נסרקה בעבר)' + (cached.reasoning ? ' · ' + cached.reasoning : '')
      });
      continue;
    }

    // Show a loading row in the unified panel for this card while AI thinks.
    addScanLogEntry({
      state: 'loading',
      jobId: card.jobId || '',
      title: card.title || '',
      company: card.company || ''
    });

    const job = await clickAndWaitForJob(card.cardEl, previousDesc, 3500);
    if (!job || !job.description) {
      // No description loaded — mark as error so the loading row doesn't stay stuck.
      stats.newError++;
      addScanLogEntry({
        state: 'error',
        jobId: card.jobId || '',
        title: card.title || '',
        company: card.company || '',
        reasoning: '⚠ לא הצלחתי לטעון את תיאור המשרה'
      });
      await new Promise(r => setTimeout(r, 600));
      continue;
    }
    previousDesc = (job.description || '').slice(0, 120);

    if (btn) btn.textContent = `מנתח ${i + 1}/${cards.length} · לחץ לעצירה`;
    const aiStartTs = Date.now();
    try {
      const aiResult = await window.LJM_agent.evaluateAndSummarizeJob({
        description: job.description,
        userProfile: aiSettings.userProfile,
        apiKey: aiSettings.apiKey,
        model: aiSettings.model,
        agentMemory: aiSettings.agentMemory
      });
      const aiElapsedMs = Date.now() - aiStartTs;

      const verdictNorm = String(aiResult.verdict || '').toLowerCase().replace(/_/g, '-').trim();
      console.log('[LJM] AI verdict:', verdictNorm, '|', card.title, '— reason:', aiResult.reasoning || '(none)', '· took', aiElapsedMs + 'ms');

      stats.newScanned++;
      if (verdictNorm === 'match') stats.newMatch++;
      else if (verdictNorm === 'maybe') stats.newMaybe++;
      else stats.newNoMatch++;

      // Final verdict — replaces the loading row in place (same key dedup).
      // Pass job+result so save/block buttons work on match/maybe rows.
      const finalResult = {
        verdict: (verdictNorm === 'match' || verdictNorm === 'maybe' || verdictNorm === 'no-match') ? verdictNorm : 'maybe',
        score: aiResult.score,
        reasons: [aiResult.reasoning || '']
      };
      addScanLogEntry({
        state: finalResult.verdict,
        jobId: card.jobId || '',
        title: card.title || '',
        company: card.company || '',
        score: aiResult.score,
        reasoning: aiResult.reasoning || aiResult.personalNotes || '',
        elapsedMs: aiElapsedMs,
        job: { title: card.title, company: card.company, companyLink: job.companyLink || card.companyLink, description: job.description },
        result: finalResult,
        idHint: card.jobId,
        linkHint: card.link
      });

      if (verdictNorm !== 'match' && verdictNorm !== 'maybe') {
        // Upgrade synthetic id + missing link by reading the URL — after clickAndWaitForJob
        // succeeded, location has ?currentJobId={realId} so we can construct the canonical link.
        const realJobId = (typeof getJobId === 'function' ? getJobId() : null) || card.jobId;
        const canonicalLink = (typeof getJobLink === 'function' && getJobLink()) || card.link
          || (realJobId && /^\d+$/.test(String(realJobId)) ? `https://www.linkedin.com/jobs/view/${realJobId}/` : '');
        // Persist to rejected cache so we don't re-query AI next time.
        await addToRejectedCache({
          jobId: realJobId,
          title: card.title,
          company: card.company,
          reasoning: aiResult.reasoning,
          model: aiSettings.model,
          description: job.description,
          link: canonicalLink,
          companyLink: job.companyLink || card.companyLink
        });
      } else {
        // Save to savedJobs so it appears in the popup table.
        const aiSummary = {
          yearsRequired: aiResult.yearsRequired || null,
          technologies: aiResult.technologies || [],
          roleSummary: aiResult.roleSummary || '',
          personalNotes: aiResult.personalNotes || '',
          generatedAt: new Date().toISOString(),
          model: aiSettings.model
        };
        await updateScannedJob(card, job, finalResult, aiSummary);
      }
    } catch (e) {
      console.warn('[LJM] AI evaluation failed for', card.title, e);
      stats.newError++;
      addScanLogEntry({
        state: 'error',
        jobId: card.jobId || '',
        title: card.title || '',
        company: card.company || '',
        reasoning: '⚠ שגיאת AI: ' + e.message
      });
    }
    await new Promise(r => setTimeout(r, 600));
  }

  // Persist a summary card to the "summaries" tab of the floating panel.
  stats.durationMs = Date.now() - stats.startTs;
  await addScanSummary(stats);

  // Restore the originally-selected card. Re-extract because the cardEl reference may be
  // stale after the scroll/click sequence.
  if (originalJobId) {
    const restored = extractJobListCards().find(c => c.jobId === originalJobId);
    if (restored && restored.cardEl) {
      try { restored.cardEl.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (_) {}
      try { restored.cardEl.click(); } catch (_) {}
    }
  }

  deepScanInProgress = false;
  deepScanShouldStop = false;
  if (btn) btn.textContent = '🔍 סרוק עמוק';
  console.log('[LJM] deep-scan finished');
}

function analyze() {
  // theworker.co.il is a separate host with its own scrape pipeline. Detect
  // and short-circuit any LinkedIn-specific work that would no-op there.
  if (location.hostname.endsWith('theworker.co.il')) {
    runTheWorkerScrape();
    return;
  }
  // ⭐ Selected-companies tab (Iteration 26) — if a `pendingCompanyJobsScrape`
  // intent is active, the state machine runs on every tick. It drives the tab
  // through /company/<slug>/jobs/ → each /jobs/view/<id>/. We still let the
  // rest of analyze() run normally so extractJob()/handleJob() saves each job.
  runCompanyJobsScrape();
  // Always check for messaging activity — covers /messaging/ inbox AND the floating overlay on any page
  analyzeMessaging();
  // Always check for connection-acceptance notifications — covers /notifications/ AND the dropdown popup
  analyzeNotifications();
  // Per-/refresh batch verification on the connections page: types each
  // pending contact's name into the search box and checks if a match appears.
  // Has its own once-per-load guard; safe to call on every analyze tick.
  runBatchConnectionVerifyOnConnectionsPage();
  // Also check the My Network connections list page where each card has "Connected on <date>"
  analyzeConnections();
  // Highlight software-dev profiles in people lists and inject a one-click "+ הוסף" button
  decorateDevCards();
  // Bulk-scan job cards on search results pages — badge each card + auto-save match/maybe.
  // Honors the user's global pause switch from the scan-log panel.
  if (!_scanPaused) decorateJobList();
  // Inject the "deep scan" button on job list pages for manual click-through of all cards
  injectDeepScanButton();
  // Profile-page actions — verify-degree intent first (read-only, fastest),
  // then message-open intent (just clicks Message), then the full profile-check
  // disambiguation flow. Each returns whether it consumed its intent.
  if (isProfilePage()) {
    runConnectionVerifyCheck(); // per-contact /refresh verification
    runMessageOpenCheck();
    runProfileImport();         // popup paste-URL flow: extract name/photo/headline
    runProfileCheck();
    return;
  }
  // Mutual-connections capture — two-phase flow:
  //   Phase 1 on /company/{slug}/ → extract company ID → navigate to search
  //   Phase 2 on /search/results/people/?currentCompany=... → extract list
  if (isCompanyMainPage() || isMutualConnsSearchPage()) {
    runMutualConnsCheck();
    return;
  }
  // Auto-connect on a company People page — fires only if a pending intent is stored.
  if (isCompanyPeoplePage()) {
    runAutoConnect();
    return;
  }
  if (isMessagingPage() || isNotificationsPage() || isMyNetworkPage()) return; // skip job extraction on dedicated pages
  // Global pause: when the user clicked ⏸ in the scan-log header, stop scanning
  // jobs on every page. Other periodic checks (messaging, notifications)
  // already ran above and remain active.
  if (_scanPaused) {
    if (isTopFrame) ensureScanLogPanel(); // keep panel visible so user can resume
    return;
  }
  const job = extractJob();
  if (!job || (!job.title && !job.description)) {
    if (isTopFrame) showLoadingBadge();
    return;
  }
  const result = scoreJob(job);
  console.log('[LJM] scored in', isTopFrame ? 'top' : 'iframe', result);

  if (isTopFrame) {
    handleJob(job, result);
  } else {
    try {
      window.top.postMessage({
        type: 'LJM_JOB_FOUND',
        payload: {
          job,
          result,
          jobId: getJobId(),
          link: getJobLink()
        }
      }, '*');
    } catch (e) {
      console.warn('[LJM] failed to postMessage to top', e);
    }
  }
}

let debounceTimer = null;
function scheduleAnalyze() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(analyze, 500);
}

console.log('[LJM] content script loaded in', isTopFrame ? 'top' : 'iframe', 'on', location.href);

if (isTopFrame) {
  showLoadingBadge();
  window.addEventListener('message', (e) => {
    if (!e.data || e.data.type !== 'LJM_JOB_FOUND') return;
    const { job, result, jobId, link } = e.data.payload || {};
    if (!job || !result) return;
    console.log('[LJM] received job from iframe');
    handleJob(job, result, jobId, link);
  });
}

const observer = new MutationObserver(scheduleAnalyze);
observer.observe(document.body, { childList: true, subtree: true });

window.addEventListener('popstate', scheduleAnalyze);
window.addEventListener('hashchange', scheduleAnalyze);
setInterval(scheduleAnalyze, 2000); // fallback poll for SPA navigations
scheduleAnalyze();

// ============================================================
// In-place messaging-widget opener — popup sends OPEN_MESSAGING_WIDGET, we
// programmatically interact with LinkedIn's floating bottom-right widget so
// the user can send a message without leaving their current page.
// ============================================================

// Attach a one-time click listener to LinkedIn's Send button so that when the
// user clicks it manually, we flip contact.status.messageSent + statusDates.
// Used by the popup's "💬 הודעה" button (which pre-fills the body but leaves
// the Send click to the user).
//
// LinkedIn re-renders the messaging widget frequently, so we use a delegated
// click listener at document level — survives DOM swaps and shadow-root
// boundaries. We auto-detach the listener after 5 minutes to avoid leaks.
function attachSendClickListener(markOnSend, bodyEl) {
  const { company, contactIndex } = markOnSend;
  if (!company || contactIndex == null || contactIndex < 0) {
    console.log('[LJM] attachSendClickListener: skipped (invalid markOnSend)', markOnSend);
    return;
  }
  console.log('[LJM] ✅ Send-click listener attached for', company + '[' + contactIndex + ']');
  let fired = false;
  const handler = (ev) => {
    if (fired) return;
    // Walk up from the event target — find the closest button/role-button
    // matching a Send label. Click events on the SVG/text inside the button
    // bubble up via the button.
    const path = (ev.composedPath && ev.composedPath()) || [ev.target];
    for (const el of path) {
      if (!el || el.nodeType !== 1) continue;
      const tag = (el.tagName || '').toLowerCase();
      if (tag !== 'button' && (!el.getAttribute || el.getAttribute('role') !== 'button')) continue;
      const al = ((el.getAttribute && el.getAttribute('aria-label')) || '').toLowerCase();
      const t = ((el.innerText || el.textContent || '') + '').trim().toLowerCase();
      const isSend =
        al === 'send' || al === 'send message' ||
        al.startsWith('send ') || al.includes('send message') ||
        t === 'send' || t === 'שלח' || t === 'שליחה' ||
        // Some LinkedIn variants render Send as an icon button — match the
        // `data-control-name` attribute that LinkedIn historically used.
        ((el.getAttribute && el.getAttribute('data-control-name') || '').toLowerCase().includes('send'));
      if (!isSend) continue;
      // Diagnostic: log the matched button BEFORE applying region constraint.
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight, vw = window.innerWidth;
      console.log('[LJM] click on Send-like button:',
        'tag=' + tag, 'al=' + JSON.stringify(al.slice(0, 30)),
        'text=' + JSON.stringify(t.slice(0, 30)),
        'rect=', { bottom: Math.round(r.bottom), right: Math.round(r.right) },
        'viewport=', { vh, vw });
      // Loose region constraint — must be in the lower-right HALF of the
      // viewport (was: lower 600px + right 30%, which excluded small browser
      // windows). Loose constraint avoids hitting the page-level "Send" button
      // (e.g. invitation note modal) which is typically centered.
      if (r.bottom < vh * 0.5 || r.right < vw * 0.4) {
        console.log('[LJM] Send button outside expected widget region, ignoring');
        continue;
      }
      fired = true;
      console.log('[LJM] ✅ user clicked Send — marking messageSent for',
        company + '[' + contactIndex + ']');
      // Defer the storage write a tick so LinkedIn's own click handler runs first.
      setTimeout(() => {
        chrome.storage.local.get({ companyContacts: {}, savedJobs: [] }, ({ companyContacts, savedJobs }) => {
          const list = companyContacts[company] || [];
          const contact = list[contactIndex];
          if (!contact) {
            console.warn('[LJM] markOnSend: contact not found at', company, contactIndex);
            return;
          }
          if (!contact.status) contact.status = {};
          if (!contact.statusDates) contact.statusDates = {};
          // Append a 'sent' entry to messageHistory (Iteration 17). Job context
          // comes from markOnSend.jobId (popup passes it when the user clicked
          // 💬 הודעה under a specific job row) — fall back to the company's
          // most-relevant job if not specified.
          const explicitJob = markOnSend.jobId
            ? (savedJobs.find(j => j.id === markOnSend.jobId) || null)
            : null;
          const job = explicitJob || _pickRelevantJob(company, savedJobs);
          _appendMessageHistory(contact, 'sent', job, company);
          chrome.storage.local.set({ companyContacts }, () => {
            console.log('[LJM] ✅ appended sent history entry for', contact.name);
          });
        });
      }, 60);
      document.removeEventListener('click', handler, true);
      return;
    }
  };
  document.addEventListener('click', handler, true);
  // Safety: auto-detach after 5 minutes so closed-and-forgotten dialogs don't
  // leave a stale listener hanging around.
  setTimeout(() => {
    if (!fired) {
      document.removeEventListener('click', handler, true);
      console.log('[LJM] markOnSend listener timed out (no Send click within 5min)');
    }
  }, 5 * 60 * 1000);
}

// Use React's native input setter — directly assigning input.value doesn't
// trigger React's onChange; this dispatches a proper change event.
function setReactInputValue(input, value) {
  const proto = window.HTMLInputElement && window.HTMLInputElement.prototype;
  const desc = proto && Object.getOwnPropertyDescriptor(proto, 'value');
  if (desc && desc.set) desc.set.call(input, value);
  else input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function openMessagingWidgetInPlace(contactName, profileUrl, opts = {}) {
  if (!isTopFrame) return { ok: false, error: 'not-top-frame' };
  const messageBody = (opts && typeof opts.messageBody === 'string')
    ? opts.messageBody.trim() : '';
  const skipComposeClick = !!(opts && opts._skipComposeClick);
  // When true: type the body into the compose pane but DO NOT click Send.
  // Used by the popup's "💬 הודעה" button so the user reviews the message
  // before sending — only the Send click is left to them.
  const skipSendClick = !!(opts && opts.skipSendClick);
  // When set ({company, contactIndex}): attach a click listener to the Send
  // button after typing the body. When the user clicks Send, we flip
  // status.messageSent on that contact in storage.
  const markOnSend = (opts && opts.markOnSend && typeof opts.markOnSend === 'object')
    ? opts.markOnSend : null;
  console.log('[LJM] in-place messaging — for', contactName, '·', profileUrl,
    messageBody ? '· with body (' + messageBody.length + ' chars)' : '',
    skipComposeClick ? '· skipCompose=true' : '',
    skipSendClick ? '· skipSend=true' : '',
    markOnSend ? '· markOnSend=' + (markOnSend.company || '?') + '[' + markOnSend.contactIndex + ']' : '');

  // 1. Find the floating messaging widget container at bottom-right.
  // Reuses findFloatingMessagingWidget (already used by analyzeMessaging) which
  // detects the widget by POSITION (fixed/sticky/absolute, bottom-right) rather
  // than fragile class names. Most reliable across LinkedIn experiments.
  // Retry for up to ~6 seconds — the widget may load asynchronously after a
  // SPA navigation, or the user may have just opened LinkedIn in this tab.
  let widget = null;
  for (let i = 0; i < 30 && !widget; i++) {
    widget = (typeof findFloatingMessagingWidget === 'function')
      ? findFloatingMessagingWidget()
      : null;
    if (!widget) await new Promise(r => setTimeout(r, 200));
  }
  if (!widget) {
    // Diagnostic: are we on a page where the widget is intentionally hidden
    // (the user is using the full /messaging/ inbox view, or /notifications/)?
    const path = location.pathname || '';
    const onFullInbox = /^\/messaging(\/|$)/.test(path);
    console.log('[LJM] messaging widget container not found · path=' + path,
      onFullInbox ? '(on full inbox — widget intentionally hidden)' : '');
    return { ok: false, error: onFullInbox ? 'on-full-inbox-page' : 'widget-not-found' };
  }
  console.log('[LJM] found widget container:', widget.tagName,
    'class=' + ((widget.className || '').toString().slice(0, 80)),
    'id=' + widget.id);

  // Profile-Message-button arrival path: the widget is already open with this
  // contact's conversation. Skip compose/recipient and go straight to body+send.
  if (skipComposeClick) {
    if (!messageBody) {
      // Same as the recipient-selected branch above — still hook the Send
      // listener so the user's manual click marks status.messageSent.
      if (markOnSend && markOnSend.company && markOnSend.contactIndex >= 0) {
        attachSendClickListener(markOnSend, null);
      }
      return { ok: true };
    }
    return await typeBodyAndSend(messageBody, contactName, { skipSendClick, markOnSend });
  }

  // 2. Walk up to find the full bubble container.
  let bubble = widget;
  for (let i = 0; i < 8 && bubble.parentElement; i++) {
    const r = bubble.parentElement.getBoundingClientRect();
    if (r.height >= window.innerHeight - 100) break; // walked too far
    bubble = bubble.parentElement;
  }
  console.log('[LJM] expanded bubble:', bubble.tagName,
    'class=' + ((bubble.className || '').toString().slice(0, 80)),
    'rect=', JSON.stringify({
      w: Math.round(bubble.getBoundingClientRect().width),
      h: Math.round(bubble.getBoundingClientRect().height),
      bottom: Math.round(bubble.getBoundingClientRect().bottom),
      right: Math.round(bubble.getBoundingClientRect().right)
    }));

  // Helper: count ALL visible recipient inputs (i.e. open compose dialogs).
  const findRecipientInputs = () => {
    const inputs = (typeof deepQuerySelectorAll === 'function')
      ? deepQuerySelectorAll('input[placeholder*="Type a name" i], input[placeholder*="name or multiple" i]')
      : [...document.querySelectorAll('input[placeholder*="Type a name" i], input[placeholder*="name or multiple" i]')];
    return inputs.filter(inp => {
      const r = inp.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
  };
  const findExistingRecipientInput = () => findRecipientInputs()[0] || null;

  // Diagnostic: how many compose dialogs are open right now (before we do anything)?
  console.log('[LJM] compose dialogs open BEFORE expand:', findRecipientInputs().length);

  // DO NOT click the widget here — empirically that's what causes a second compose
  // to open later (LinkedIn already has the widget expanded when a compose is in
  // flight, and clicking the badge area can toggle / spawn a fresh compose).
  // Just check if a compose dialog is already up. If yes, type into it.
  // If no, click Compose ONCE.

  // 3. Find the "Compose message" pencil/edit button. LinkedIn renders it as a
  // <button> whose visible label is the screen-reader text "Compose message"
  // (no aria-label, no title attribute — just the text content next to an SVG).
  const findCompose = () => {
    const scope = (typeof deepQuerySelectorAll === 'function')
      ? deepQuerySelectorAll('button, [role="button"], a')
      : [...document.querySelectorAll('button, [role="button"], a')];
    // Combined pass — check aria-label AND text content.
    for (const b of scope) {
      const r = b.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const al = (b.getAttribute('aria-label') || '').toLowerCase();
      const t = (b.innerText || b.textContent || '').trim().toLowerCase();
      const matches =
        // aria-label variants
        (al && (al.includes('compose a new message') ||
                al.includes('compose new message') ||
                al.includes('compose message') ||
                al === 'compose' ||
                al.includes('new message') ||
                al.includes('start a new conversation') ||
                al.includes('start a conversation'))) ||
        // Text-content variants (LinkedIn's bottom-right widget uses these)
        t === 'compose message' ||
        t === 'compose a new message' ||
        t === 'compose new message' ||
        t === 'compose' ||
        t === 'new message' ||
        t === 'הודעה חדשה' ||
        t === 'כתיבת הודעה' ||
        t.startsWith('compose message');
      if (matches) return b;
    }
    return null;
  };
  // If a compose dialog with the recipient input is ALREADY visible (e.g. user
  // had it open, or our widget-expand click already triggered it), skip clicking
  // Compose — otherwise we open a second empty compose on top.
  if (findExistingRecipientInput()) {
    console.log('[LJM] compose dialog already open — skipping Compose click');
  }
  let composeBtn = findExistingRecipientInput() ? { _skip: true } : findCompose();
  // Retry shortly — header expand may have just kicked in async.
  if (!composeBtn) {
    await new Promise(r => setTimeout(r, 500));
    composeBtn = findExistingRecipientInput() ? { _skip: true } : findCompose();
  }
  if (!composeBtn) {
    // Diagnostic dump — focus tightly on the widget bubble + its immediate neighbors
    // (LinkedIn now obfuscates class names so we need to identify the compose button
    // by SVG icon name / aria-label).
    const dumpBtn = (b, i) => {
      const svg = b.querySelector('svg, li-icon, use');
      const svgName = svg ? (svg.getAttribute('data-icon-name') || svg.getAttribute('type') ||
                             svg.getAttribute('href') || '(svg)') : '';
      console.log(
        `  [${i}] tag=${b.tagName}`,
        'al=' + JSON.stringify((b.getAttribute('aria-label') || '').slice(0, 60)),
        'title=' + JSON.stringify((b.getAttribute('title') || '').slice(0, 40)),
        'text=' + JSON.stringify((b.innerText || '').trim().slice(0, 40)),
        'svg=' + svgName
      );
    };

    // 1) Buttons INSIDE the bubble we identified.
    const inBubble = [...bubble.querySelectorAll('button, [role="button"], a')];
    console.log('[LJM] compose not found — buttons INSIDE bubble (' + inBubble.length + '):');
    inBubble.slice(0, 20).forEach(dumpBtn);

    // 2) Buttons in the bubble's parent (sometimes widget action buttons sit just outside).
    const parent = bubble.parentElement;
    if (parent) {
      const inParent = [...parent.querySelectorAll('button, [role="button"], a')]
        .filter(b => !inBubble.includes(b));
      console.log('[LJM] buttons in bubble PARENT (' + inParent.length + '):');
      inParent.slice(0, 15).forEach(dumpBtn);
    }

    // 3) Tight bottom-right corner — only the messaging widget's narrow strip.
    const vh = window.innerHeight, vw = window.innerWidth;
    const allBtns = (typeof deepQuerySelectorAll === 'function')
      ? deepQuerySelectorAll('button, [role="button"]')
      : [...document.querySelectorAll('button, [role="button"]')];
    const cornerBtns = allBtns.filter(b => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0 &&
             r.bottom > vh - 60 && r.right > vw - 450 && r.width < 60;
    });
    console.log('[LJM] tight bottom-right corner buttons (' + cornerBtns.length + '):');
    cornerBtns.slice(0, 15).forEach(dumpBtn);
    return { ok: false, error: 'compose-not-found' };
  }
  if (composeBtn._skip) {
    console.log('[LJM] skipping Compose click — dialog already open');
  } else {
    console.log('[LJM] compose button:', composeBtn.tagName,
      'aria-label=' + (composeBtn.getAttribute('aria-label') || '').slice(0, 80),
      '· dialogs BEFORE click:', findRecipientInputs().length);
    // Use plain .click() (no fakeClick) — fakeClick's mousedown/mouseup can
    // trigger LinkedIn's UI to open a SECOND compose for some reason.
    try { composeBtn.click(); } catch (_) {}
    await new Promise(r => setTimeout(r, 800));
    console.log('[LJM] dialogs AFTER compose click:', findRecipientInputs().length);
  }

  // 4. Find the recipient typeahead input and type the contact name. LinkedIn
  // obfuscates classes — combine attribute selectors AND a positional search
  // (the recipient input sits inside the compose view in the bottom-right widget).
  const findRecipientInput = () => {
    const deepInputs = (typeof deepQuerySelectorAll === 'function')
      ? deepQuerySelectorAll('input, textarea, [contenteditable="true"]')
      : [...document.querySelectorAll('input, textarea, [contenteditable="true"]')];
    // First: try targeted attribute matches.
    for (const el of deepInputs) {
      const al = (el.getAttribute('aria-label') || '').toLowerCase();
      const ph = (el.getAttribute('placeholder') || '').toLowerCase();
      const id = (el.id || '').toLowerCase();
      if (al.includes('recipient') || al.includes('to:') || al.includes('search for messaging') ||
          ph.includes('type a name') || ph.includes('add recipient') || ph.includes('name or') ||
          id.includes('msg-compose-recipients') || id.includes('recipient')) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return el;
      }
    }
    // Fallback: any focusable text input in the bottom portion of the page (the
    // compose view is rendered as part of the widget at the bottom-right).
    const vh = window.innerHeight, vw = window.innerWidth;
    for (const el of deepInputs) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.bottom < vh - 400 || r.right < vw * 0.4) continue;
      if (r.width > 500) continue;
      const tag = el.tagName.toLowerCase();
      if (tag === 'input') {
        const type = (el.getAttribute('type') || 'text').toLowerCase();
        if (type !== 'text' && type !== 'search' && type !== '') continue;
      }
      return el;
    }
    return null;
  };

  let recipientInput = null;
  for (let i = 0; i < 20 && !recipientInput; i++) {
    recipientInput = findRecipientInput();
    if (!recipientInput) await new Promise(r => setTimeout(r, 150));
  }
  if (!recipientInput) {
    // Diagnostic dump — show ALL inputs in the bottom-right area so we can pick
    // the right selector. Inputs may be contenteditable divs (LinkedIn uses both).
    const vh = window.innerHeight, vw = window.innerWidth;
    const deepInputs = (typeof deepQuerySelectorAll === 'function')
      ? deepQuerySelectorAll('input, textarea, [contenteditable="true"]')
      : [...document.querySelectorAll('input, textarea, [contenteditable="true"]')];
    const visibleInputs = deepInputs.filter(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    console.log('[LJM] recipient input not found — dumping', visibleInputs.length, 'visible inputs:');
    visibleInputs.slice(0, 15).forEach((el, i) => {
      const r = el.getBoundingClientRect();
      console.log(
        `  [${i}] tag=${el.tagName}`,
        'type=' + (el.getAttribute('type') || ''),
        'id=' + JSON.stringify((el.id || '').slice(0, 50)),
        'al=' + JSON.stringify((el.getAttribute('aria-label') || '').slice(0, 50)),
        'ph=' + JSON.stringify((el.getAttribute('placeholder') || '').slice(0, 50)),
        'rect=' + JSON.stringify({ w: Math.round(r.width), h: Math.round(r.height),
                                    bottom: Math.round(r.bottom), right: Math.round(r.right) })
      );
    });
    return { ok: false, error: 'recipient-input-not-found' };
  }
  console.log('[LJM] recipient input found:', recipientInput.tagName,
    'id=' + (recipientInput.id || ''),
    'al=' + (recipientInput.getAttribute('aria-label') || '').slice(0, 60),
    'ph=' + (recipientInput.getAttribute('placeholder') || '').slice(0, 60));

  // Focus + simulate real typing. LinkedIn's recipient field rejects naïve
  // value-setters — it needs proper InputEvent with inputType='insertText' so
  // its React state actually updates. Try multiple strategies and verify the
  // value actually landed.
  const typeCharByChar = (input, text) => {
    const proto = window.HTMLInputElement && window.HTMLInputElement.prototype;
    const nativeSetter = proto && Object.getOwnPropertyDescriptor(proto, 'value').set;
    for (const ch of text) {
      const newValue = (input.value || '') + ch;
      if (nativeSetter) nativeSetter.call(input, newValue);
      else input.value = newValue;
      // Modern React typically listens to InputEvent with inputType='insertText'.
      input.dispatchEvent(new InputEvent('input', {
        bubbles: true, cancelable: true, inputType: 'insertText', data: ch
      }));
      input.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true }));
    }
  };

  recipientInput.focus();
  await new Promise(r => setTimeout(r, 150));
  // Clear: select all, dispatch backspace
  try { recipientInput.select(); } catch (_) {}
  setReactInputValue(recipientInput, '');
  await new Promise(r => setTimeout(r, 50));

  typeCharByChar(recipientInput, contactName);
  await new Promise(r => setTimeout(r, 300));

  // Verify the value actually landed in the input. If not, try execCommand as a
  // backup (works for legacy React inputs) and re-verify.
  if ((recipientInput.value || '').trim() !== contactName.trim()) {
    console.log('[LJM] first typing pass left value as', JSON.stringify(recipientInput.value),
      '— retrying via execCommand');
    try { recipientInput.select(); } catch (_) {}
    try { document.execCommand('delete', false); } catch (_) {}
    recipientInput.focus();
    try { document.execCommand('insertText', false, contactName); } catch (_) {}
    await new Promise(r => setTimeout(r, 300));
  }

  console.log('[LJM] input value after typing:', JSON.stringify(recipientInput.value));
  await new Promise(r => setTimeout(r, 2500)); // wait for typeahead to populate

  // 5. Click the first autocomplete suggestion that matches.
  const findOptions = () => {
    const sel = (typeof deepQuerySelectorAll === 'function')
      ? deepQuerySelectorAll(
          'li[role="option"], [role="option"], ' +
          '[class*="typeahead"] li, [class*="typeahead"] [role="button"], ' +
          '[class*="suggestion"], [class*="autocomplete"] li'
        )
      : [...document.querySelectorAll(
          'li[role="option"], [role="option"], [class*="typeahead"] li'
        )];
    return sel.filter(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
  };
  const options = findOptions();
  const targetLower = (contactName || '').toLowerCase().trim();
  const firstMatches = options.length && (() => {
    const txt = (options[0].innerText || options[0].textContent || '').toLowerCase();
    return txt.includes(targetLower);
  })();

  let recipientSelected = false;
  if (firstMatches) {
    // The first option is the right person — and LinkedIn already highlights it
    // by default. Simulate Enter on the input (cleaner than clicking — fakeClick
    // dispatches mousedown which can close the dropdown before the actual click).
    console.log('[LJM] first option matches — pressing Enter to select:',
      (options[0].innerText || '').trim().slice(0, 60));
    recipientInput.focus();
    for (const type of ['keydown', 'keypress', 'keyup']) {
      recipientInput.dispatchEvent(new KeyboardEvent(type, {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true
      }));
    }
    await new Promise(r => setTimeout(r, 400));
    // If Enter didn't work (still see typeahead), fall back to simple .click() on the option.
    const stillOpen = findOptions().length > 0;
    if (stillOpen) {
      console.log('[LJM] Enter did not select — falling back to direct .click()');
      try { options[0].click(); } catch (_) {}
    }
    recipientSelected = true;
  } else {
    // Walk the list looking for a non-first matching option (rare).
    let chosen = null;
    for (const opt of options) {
      const txt = (opt.innerText || opt.textContent || '').toLowerCase();
      if (txt.includes(targetLower)) { chosen = opt; break; }
    }
    if (chosen) {
      try { chosen.click(); } catch (_) {}
      console.log('[LJM] recipient selected via click:',
        (chosen.innerText || '').trim().slice(0, 60));
      recipientSelected = true;
    }
  }

  // If recipient is selected, optionally type the body + click Send.
  if (recipientSelected) {
    if (!messageBody) {
      // No body to type but we may still want to mark the contact when the
      // user clicks Send manually — that's the user-typed-the-message-themselves
      // case.
      if (markOnSend && markOnSend.company && markOnSend.contactIndex >= 0) {
        attachSendClickListener(markOnSend, null);
      }
      return { ok: true };
    }
    const sendResult = await typeBodyAndSend(messageBody, contactName, { skipSendClick, markOnSend });
    return sendResult;
  }

  // Diagnostic dump — show all option-like elements + nearby ul/li so we can
  // figure out the right typeahead selector.
  console.log('[LJM] no typeahead suggestion appeared for', contactName);
  console.log('[LJM] options sample (visible):',
    options.slice(0, 8).map(o => ({
      tag: o.tagName,
      role: o.getAttribute('role'),
      cls: (o.className || '').toString().slice(0, 60),
      txt: (o.innerText || '').trim().slice(0, 50)
    }))
  );
  // Dump <li>/<ul> elements that appeared anywhere near the recipient input —
  // helps identify what typeahead container LinkedIn rendered.
  const inputRect = recipientInput.getBoundingClientRect();
  const nearbyLis = [...document.querySelectorAll('li, [role="listbox"] > *, [role="menuitem"]')]
    .filter(el => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      // Within 400px below the input
      return r.top >= inputRect.top - 20 && r.top <= inputRect.bottom + 400;
    });
  console.log('[LJM] nearby li/listbox items (' + nearbyLis.length + '):');
  nearbyLis.slice(0, 10).forEach((el, i) => {
    console.log(`  [${i}] tag=${el.tagName}`,
      'role=' + JSON.stringify(el.getAttribute('role') || ''),
      'cls=' + JSON.stringify((el.className || '').toString().slice(0, 60)),
      'txt=' + JSON.stringify((el.innerText || '').trim().slice(0, 50))
    );
  });
  return { ok: false, error: 'recipient-typeahead-empty' };

  // ----------------------------------------------------------
  // Body typing + Send-click helper (hoisted function declaration
  // so the earlier recipient-selection branch can reference it).
  // ----------------------------------------------------------
  async function typeBodyAndSend(text, contactName, sendOpts = {}) {
    const skipSend = !!sendOpts.skipSendClick;
    const markOnSend = sendOpts.markOnSend || null;
    console.log('[LJM] typing body for', contactName, '·', text.length, 'chars',
      skipSend ? '· skipSend=true (user will click Send)' : '',
      markOnSend ? '· markOnSend=' + (markOnSend.company || '?') + '[' + markOnSend.contactIndex + ']' : '');

    // Wait for the contenteditable message-body field to appear. After the
    // recipient is selected LinkedIn replaces the typeahead with a normal
    // message-compose pane containing a [contenteditable="true"] div whose
    // aria-label / placeholder is "Write a message…".
    const findBodyEditable = () => {
      const candidates = (typeof deepQuerySelectorAll === 'function')
        ? deepQuerySelectorAll('[contenteditable="true"], [role="textbox"]')
        : [...document.querySelectorAll('[contenteditable="true"], [role="textbox"]')];
      // Filter to visible. Prefer the one with a "Write a message" label/placeholder.
      const visible = candidates.filter(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      // Heuristic-1: aria-label / placeholder match
      for (const el of visible) {
        const al = (el.getAttribute('aria-label') || '').toLowerCase();
        const ph = (el.getAttribute('data-placeholder') || el.getAttribute('placeholder') || '').toLowerCase();
        if (al.includes('write a message') || al.includes('type a message') ||
            al.includes('message body') || al.includes('compose message') ||
            ph.includes('write a message') || ph.includes('type a message') ||
            al.includes('כתוב הודעה') || ph.includes('כתוב הודעה')) {
          return el;
        }
      }
      // Heuristic-2: contenteditable in the bottom-right (widget area), larger
      // than the recipient input (which is a small ~40px input row).
      const vh = window.innerHeight, vw = window.innerWidth;
      for (const el of visible) {
        if (el.tagName.toLowerCase() === 'input') continue;
        const r = el.getBoundingClientRect();
        if (r.bottom < vh - 200 || r.right < vw * 0.4) continue;
        if (r.height < 30) continue; // skip the recipient-name chip area
        return el;
      }
      return null;
    };

    let bodyEl = null;
    for (let i = 0; i < 30 && !bodyEl; i++) {
      bodyEl = findBodyEditable();
      if (!bodyEl) await new Promise(r => setTimeout(r, 200));
    }
    if (!bodyEl) {
      console.log('[LJM] message body editable not found');
      return { ok: false, error: 'body-editable-not-found' };
    }
    console.log('[LJM] body editable:', bodyEl.tagName,
      'al=' + (bodyEl.getAttribute('aria-label') || '').slice(0, 60));

    bodyEl.focus();
    await new Promise(r => setTimeout(r, 150));

    // Strategy 1: execCommand('insertText') — works in most contenteditable
    // setups and dispatches a proper InputEvent so React/LinkedIn picks it up.
    let inserted = false;
    try {
      // Clear any existing content first.
      const sel = window.getSelection();
      sel.removeAllRanges();
      const range = document.createRange();
      range.selectNodeContents(bodyEl);
      sel.addRange(range);
      document.execCommand('delete', false);
      bodyEl.focus();
      inserted = document.execCommand('insertText', false, text);
    } catch (e) {
      console.log('[LJM] execCommand insertText failed:', e && e.message);
    }

    // Strategy 2 fallback — dispatch InputEvent with `beforeinput` + `input`,
    // setting textContent directly. Some LinkedIn experiments listen here.
    if (!inserted || !(bodyEl.innerText || '').trim()) {
      console.log('[LJM] falling back to InputEvent strategy');
      try {
        bodyEl.innerHTML = '';
        const before = new InputEvent('beforeinput', {
          bubbles: true, cancelable: true, inputType: 'insertText', data: text
        });
        bodyEl.dispatchEvent(before);
        bodyEl.textContent = text;
        const after = new InputEvent('input', {
          bubbles: true, cancelable: false, inputType: 'insertText', data: text
        });
        bodyEl.dispatchEvent(after);
      } catch (e) {
        console.warn('[LJM] InputEvent fallback failed:', e);
      }
    }

    await new Promise(r => setTimeout(r, 400));
    const actual = (bodyEl.innerText || bodyEl.textContent || '').trim();
    console.log('[LJM] body after typing:', JSON.stringify(actual.slice(0, 80)));
    if (!actual) return { ok: false, error: 'body-typing-failed' };

    // If caller requested skipSendClick, we're done — the body is pre-filled
    // and the user will review + click Send themselves.
    if (skipSend) {
      console.log('[LJM] body filled, leaving Send to the user');
      // If markOnSend is configured, watch for the Send click via a MutationObserver
      // on the messaging widget area. When the user clicks Send LinkedIn replaces
      // the body editable's content with empty / clears it, so we listen for a
      // direct click on a Send button instead.
      if (markOnSend && markOnSend.company && markOnSend.contactIndex >= 0) {
        attachSendClickListener(markOnSend, bodyEl);
      }
      return { ok: true, skipped: 'send' };
    }

    // Find and click the Send button. The bottom-right messaging widget renders
    // a Send button at the bottom-right of the compose pane. LinkedIn versions
    // use varied aria-labels — match generously.
    const findSendBtn = () => {
      const buttons = (typeof deepQuerySelectorAll === 'function')
        ? deepQuerySelectorAll('button, [role="button"]')
        : [...document.querySelectorAll('button, [role="button"]')];
      const vh = window.innerHeight, vw = window.innerWidth;
      const candidates = [];
      for (const b of buttons) {
        const r = b.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (b.disabled || b.getAttribute('aria-disabled') === 'true') continue;
        const al = (b.getAttribute('aria-label') || '').toLowerCase();
        const t = (b.innerText || b.textContent || '').trim().toLowerCase();
        const type = (b.getAttribute('type') || '').toLowerCase();
        const labelMatches =
          al === 'send' || al === 'send message' ||
          al.startsWith('send ') || al.includes('send message') ||
          t === 'send' || t === 'שלח' || t === 'שליחה' ||
          (type === 'submit' && (t === 'send' || t === 'שלח'));
        if (!labelMatches) continue;
        // Constrain to bottom-right widget area to avoid hitting unrelated Send buttons
        if (r.bottom < vh - 600 || r.right < vw * 0.3) continue;
        candidates.push(b);
      }
      // Prefer the bottom-most candidate.
      candidates.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom);
      return candidates[0] || null;
    };

    // Sometimes the Send button only becomes enabled a tick after typing.
    let sendBtn = null;
    for (let i = 0; i < 20 && !sendBtn; i++) {
      sendBtn = findSendBtn();
      if (!sendBtn) await new Promise(r => setTimeout(r, 200));
    }
    if (!sendBtn) {
      // Diagnostic dump
      const buttons = (typeof deepQuerySelectorAll === 'function')
        ? deepQuerySelectorAll('button, [role="button"]')
        : [...document.querySelectorAll('button, [role="button"]')];
      const vh = window.innerHeight, vw = window.innerWidth;
      const cornerBtns = buttons.filter(b => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0 &&
               r.bottom > vh - 200 && r.right > vw - 500;
      });
      console.log('[LJM] send not found — bottom-right buttons (' + cornerBtns.length + '):');
      cornerBtns.slice(0, 15).forEach((b, i) => console.log(
        `  [${i}] tag=${b.tagName}`,
        'al=' + JSON.stringify((b.getAttribute('aria-label') || '').slice(0, 40)),
        'text=' + JSON.stringify((b.innerText || '').trim().slice(0, 30)),
        'disabled=' + (b.disabled ? 'y' : 'n')
      ));
      return { ok: false, error: 'send-button-not-found' };
    }

    console.log('[LJM] clicking send button:',
      'al=' + (sendBtn.getAttribute('aria-label') || '').slice(0, 50),
      'text=' + (sendBtn.innerText || '').trim().slice(0, 30));
    try { sendBtn.click(); } catch (e) {
      console.warn('[LJM] send click threw:', e);
      return { ok: false, error: 'send-click-threw' };
    }
    // Give LinkedIn a moment to confirm the send.
    await new Promise(r => setTimeout(r, 600));
    return { ok: true };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'OPEN_MESSAGING_WIDGET') return false;
  // Sub-frames must NOT respond — otherwise their (always-failing) response
  // races the top-frame's real response and the popup wrongly falls back.
  if (!isTopFrame) return false;
  // Forward optional messageBody (the AI-drafted text we want pre-filled in
  // the compose pane), skipSendClick (when true, we type the body but
  // leave the Send click to the user — used by the "💬 הודעה" button), and
  // markOnSend (when set, observe the user's Send click and mark
  // contact.status.messageSent in storage).
  const opts = {
    messageBody: typeof msg.messageBody === 'string' ? msg.messageBody : '',
    skipSendClick: !!msg.skipSendClick,
    markOnSend: (msg.markOnSend && typeof msg.markOnSend === 'object')
      ? msg.markOnSend : null
  };
  openMessagingWidgetInPlace(msg.contactName, msg.profileUrl, opts).then(result => {
    // Old envelope: popup only checks response.ok. Function now returns {ok, error?}.
    const ok = !!(result && (result.ok === true || result === true));
    sendResponse({ ok, error: result && result.error });
  }).catch(err => {
    console.warn('[LJM] openMessagingWidgetInPlace error:', err);
    sendResponse({ ok: false, reason: String(err) });
  });
  return true; // async response
});

// Cross-tab auto-connect result relay — the profile tab writes lastAutoConnectResult
// to chrome.storage when it successfully sends an invite OR confirms 1st-degree.
// EVERY tab's content script listens; the one on the matching company People page
// renders the success entry in its scan-log panel (replacing the earlier "loading"
// entry via the same title+company dedup key).
const _seenAutoConnectResults = new Set();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.lastAutoConnectResult) return;
  const result = changes.lastAutoConnectResult.newValue;
  if (!result || !result.timestamp) return;
  if (_seenAutoConnectResults.has(result.timestamp)) return;
  _seenAutoConnectResults.add(result.timestamp);

  if (!isTopFrame || !isCompanyPeoplePage()) return;
  // Only render on the People page that originated this auto-connect attempt.
  if (result.companyPeopleUrl &&
      !location.href.startsWith(result.companyPeopleUrl.replace(/[?#].*$/, ''))) {
    return;
  }
  const reasoning =
    result.mode === 'connected'
      ? '✓ כבר מחובר/ת (אומת בפרופיל) · נוסף ל-' + result.companyName
      : result.mode === 'pending'
        ? '⏳ בקשת חיבור כבר נשלחה (Pending) · נוסף ל-' + result.companyName
        : '✓ נשלחה בקשת חיבור (מתוך פרופיל) · נשמר ב-' + result.companyName;
  addScanLogEntry({
    state: result.mode === 'pending' ? 'maybe' : 'match',
    title: result.candidateName,
    company: result.companyName,
    reasoning,
    category: 'connections'
  });
  // Also mirror to the popup's activity log so the user sees this success even after
  // the originating tab(s) have closed.
  publishAutoConnectActivity({
    level: result.mode === 'pending' ? 'maybe' : 'match',
    msg: reasoning,
    candidate: result.candidateName || '',
    company: result.companyName || ''
  });
});

// Cross-tab activity broadcast — listens for autoConnectActivity changes from ANY
// LinkedIn tab (typically the auto-opened People page that self-closes when done).
// Adds each new entry to THIS tab's floating scan-log panel (חלון סריקה → חיבורים).
// Lets the user continue on their main page and watch the auto-connect flow.
const _seenLjmActivityTs = new Set();
if (isTopFrame) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.autoConnectActivity) return;
    const newList = Array.isArray(changes.autoConnectActivity.newValue) ? changes.autoConnectActivity.newValue : [];
    const oldList = Array.isArray(changes.autoConnectActivity.oldValue) ? changes.autoConnectActivity.oldValue : [];
    const oldTs = new Set(oldList.map(e => e.ts));
    for (const entry of newList) {
      if (oldTs.has(entry.ts)) continue;          // existed before — not new
      if (_seenLjmActivityTs.has(entry.ts)) continue; // already rendered here
      _seenLjmActivityTs.add(entry.ts);
      // Only render meaningful states (matches the publish filter).
      if (!entry.level || entry.level === 'loading') continue;
      ensureScanLogPanel();
      // Use the global addScanLogEntry so the entry tagged 'connections' goes to that tab.
      globalThis.addScanLogEntry({
        state: entry.level,
        title: entry.candidate || entry.company || '',
        company: entry.company || '',
        reasoning: entry.msg || '',
        category: 'connections'
      });
    }
  });
}

// ============================================================
// Telegram approval poller — every 30s in any LinkedIn tab.
// Picks up callback_query updates from Telegram (taps on
// ✓/✗ in the proposal bubble) and dispatches each to
// handleTelegramCallback() which executes the action on
// THIS tab's DOM (since we're the one with the messaging
// widget). The popup also polls every 10s while open and
// forwards callbacks to a LinkedIn tab via runtime message.
// ============================================================

// Per-tab dedup so a popup-dispatched callback and a poll-loop callback
// with the same callback_query.id don't both execute. (Acked taps come
// off the server queue once advanced, but it's still safer to dedup.)
const _processedTelegramCallbacks = new Set();

// Single source of truth for the 4-button approval keyboard. The ✏️ button
// uses Telegram's `copy_text` API so tapping it copies the proposed message to
// the user's clipboard (Telegram shows a native "Copied" toast). Telegram caps
// copy_text payload at 256 chars — for longer messages we fall back to a
// `callback_data` button that surfaces a prompt toast instead.
//
// Used by enqueueTelegramApproval (initial send) AND by the 're' (regenerate)
// and reply-edit handlers that rebuild the bubble.
const TELEGRAM_COPY_TEXT_MAX = 256;

function buildApprovalKeyboard(pendingId, messageText) {
  const msg = String(messageText || '');
  // copy_text path: ALWAYS prefer the copy button so the user has a one-tap
  // shortcut. If the message exceeds Telegram's 256-char cap we truncate the
  // copy payload (the full message is still readable in the bubble text — the
  // user can continue typing the tail after pasting). Only fall back to the
  // legacy callback button when the draft is completely empty (shouldn't
  // happen, but guarded for safety).
  let editButton;
  if (msg.length === 0) {
    editButton = { text: '✏️ ערוך', callback_data: 'ed:' + pendingId };
  } else if (msg.length <= TELEGRAM_COPY_TEXT_MAX) {
    editButton = { text: '✏️ העתק לעריכה', copy_text: { text: msg } };
  } else {
    editButton = {
      text: '✏️ העתק לעריכה (חלקי)',
      copy_text: { text: msg.slice(0, TELEGRAM_COPY_TEXT_MAX - 1) + '…' }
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

// Minimal HTML escaper for Telegram HTML parse_mode. Only <, >, & are special.
function htmlEscape(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Compose the bubble TEXT (everything above the buttons). Shared so edit/regen
// produce a bubble identical in shape to the initial proposal.
//
// Uses HTML parse_mode + wraps the draft in <pre>: Telegram renders this as a
// code block with a built-in one-tap COPY icon (⎘) at the top — works for any
// length, bypassing the 256-char cap of inline keyboard `copy_text` buttons.
//
// Header style varies by pickType so the user can tell at a glance whether
// the bubble is for a fresh acceptance or a long-pending follow-up.
function buildApprovalBubbleText(entry) {
  const name = htmlEscape(entry.contactName);
  const company = htmlEscape(entry.companyName);
  const jobLine = entry.jobId && entry.jobTitle
    ? `\nמשרה: ${htmlEscape(entry.jobTitle)}` : '';
  let header;
  if (entry.kind === 'reply') {
    header = `💬 ${name} מ-${company} הגיב/ה להודעה שלך!\nהנה תגובה מוצעת:`;
  } else if (entry.pickType === 'followup') {
    const dateStr = entry.acceptedAt ? formatHebDate(entry.acceptedAt) : '';
    const dateLine = dateStr ? ` (אישר/ה ב-${dateStr})` : '';
    header = `📨 תזכורת: ${name} מ-${company} כבר אישר/ה את החיבור${dateLine}\nאבל עדיין לא נשלחה לו/ה הודעה.${jobLine}\n\nהנה הודעה מוצעת:`;
  } else {
    header = `🤝 ${name} מ-${company} החזיר/ה לך חיבור!${jobLine}\n\nהנה הודעה מוצעת:`;
  }
  const editHint = '💡 להעתקה מלאה: סמל ⎘ בפינת הקוד למטה. לעריכה: ענה (Reply) להודעה זאת והדבק.';
  const remainingHint = (entry.remainingCount && entry.remainingCount > 0)
    ? `\n\n⏭ נותרו ${entry.remainingCount} מועמדים נוספים. שלח /refresh אחרי שתחליט.`
    : '';
  return `${header}\n\n<pre>${htmlEscape(entry.message)}</pre>\n\n${editHint}${remainingHint}`;
}

async function handleTelegramCallback(cb) {
  if (!cb || !cb.id || !cb.data) return;
  if (_processedTelegramCallbacks.has(cb.id)) return;
  _processedTelegramCallbacks.add(cb.id);

  const m = String(cb.data).match(/^(ok|no|rt|ed):(.+)$/);
  if (!m) return;
  let action = m[1];
  const pendingId = m[2];
  // 'rt' (retry) behaves exactly like 'ok' but bypasses the "already sent/sending"
  // guard so a previously-failed approval can be re-attempted.
  const isRetry = (action === 'rt');
  if (isRetry) action = 'ok';

  const settings = await new Promise(r => chrome.storage.local.get({
    telegramSettings: { botToken: '', chatId: '', enabled: false }
  }, r));
  const ts = settings.telegramSettings || {};
  if (!ts.botToken || !ts.chatId) return;

  const { pendingTelegramApprovals = {} } = await new Promise(r =>
    chrome.storage.local.get({ pendingTelegramApprovals: {} }, r));
  const entry = pendingTelegramApprovals[pendingId];
  if (!entry) {
    console.log('[LJM] telegram: callback for unknown pendingId', pendingId);
    // Still ack so phone clears spinner.
    try {
      await window.LJM_agent.telegramAnswerCallback({
        botToken: ts.botToken, callbackQueryId: cb.id, text: 'נמחק או פג תוקף'
      });
    } catch (_) {}
    return;
  }

  if (action === 'no') {
    console.log('[LJM] telegram: dismissed (permanent reject)', pendingId);
    entry.status = 'dismissed';
    await new Promise(r => chrome.storage.local.set({ pendingTelegramApprovals }, r));
    // Persist as a permanent draftRejected flag on the contact — future
    // /refresh runs skip them. Surfaced in the popup contacts panel with a
    // "↶ שחזר" button to undo.
    await markContactDraftRejected(entry.contactName, entry.companyName, true);
    try {
      await window.LJM_agent.telegramEditMessage({
        botToken: ts.botToken,
        chatId: ts.chatId,
        messageId: entry.telegramMessageId,
        text: `✗ נדחה — לא יוצע שוב.\n\n👤 ${entry.contactName} מ-${entry.companyName}\n(תוכל לשחזר מהפופאפ → "↶ שחזר" ליד שמו)`,
        inlineKeyboard: []
      });
    } catch (e) { console.warn('[LJM] telegram editMessage failed:', e.message); }
    try {
      await window.LJM_agent.telegramAnswerCallback({
        botToken: ts.botToken, callbackQueryId: cb.id, text: 'נדחה לצמיתות'
      });
    } catch (_) {}
    return;
  }

  // ✏️ edit — surface a toast on the user's phone telling them HOW to edit:
  // reply to this bubble in Telegram with the new text. handleTelegramMessage
  // detects the reply_to_message and updates the entry. Bubble stays unchanged
  // (still has all 4 buttons) so the user can also tap ✓ if they change their
  // mind and want to send the original.
  if (action === 'ed') {
    console.log('[LJM] telegram: edit prompt requested for', pendingId);
    if (entry.status !== 'awaiting') {
      try {
        await window.LJM_agent.telegramAnswerCallback({
          botToken: ts.botToken, callbackQueryId: cb.id,
          text: 'אי אפשר לערוך — ההצעה כבר טופלה', showAlert: true
        });
      } catch (_) {}
      return;
    }
    try {
      await window.LJM_agent.telegramAnswerCallback({
        botToken: ts.botToken, callbackQueryId: cb.id,
        text: 'ענה (Reply) להודעה זאת בטקסט החדש כדי לערוך 📝',
        showAlert: true
      });
    } catch (_) {}
    return;
  }

  // action === 'ok' — send the message.
  // Retry bypasses the already-sent/sending guard; non-retry honors it.
  if (!isRetry && (entry.status === 'sent' || entry.status === 'sending')) {
    console.log('[LJM] telegram: pendingId already', entry.status, '— skipping re-send', pendingId);
    try {
      await window.LJM_agent.telegramAnswerCallback({
        botToken: ts.botToken, callbackQueryId: cb.id, text: 'כבר טופל'
      });
    } catch (_) {}
    return;
  }

  // Cross-bubble guard: if the user has multiple bubbles for the same contact
  // (because /refresh keeps proposing the same person until decided), only
  // the FIRST ✓ tap should send the LinkedIn message. Subsequent taps on
  // stale bubbles should mark themselves "sent" silently — no duplicate
  // LinkedIn message.
  if (!isRetry) {
    const { companyContacts = {} } = await new Promise(r =>
      chrome.storage.local.get({ companyContacts: {} }, r));
    const list = companyContacts[entry.companyName] || [];
    const live = list.find(c =>
      c && c.name && c.name.toLowerCase().trim() === entry.contactName.toLowerCase().trim()
    );
    // Iteration 17 — check messageHistory (canonical) instead of the legacy
    // `status.messageSent` flag for the cross-bubble duplicate-send guard.
    const alreadyMessagedLive = live && Array.isArray(live.messageHistory)
      && live.messageHistory.some(e => e && e.type === 'sent');
    if (alreadyMessagedLive) {
      console.log('[LJM] telegram: contact already messaged — closing this stale bubble silently', pendingId);
      entry.status = 'sent';
      await new Promise(r => chrome.storage.local.set({ pendingTelegramApprovals }, r));
      try {
        await window.LJM_agent.telegramEditMessage({
          botToken: ts.botToken,
          chatId: ts.chatId,
          messageId: entry.telegramMessageId,
          text: `✓ נשלח בעבר ל-${entry.contactName} (${entry.companyName}).\n(זוהי בועה כפולה — ההודעה כבר נשלחה.)`,
          inlineKeyboard: []
        });
      } catch (_) {}
      try {
        await window.LJM_agent.telegramAnswerCallback({
          botToken: ts.botToken, callbackQueryId: cb.id, text: 'כבר נשלח'
        });
      } catch (_) {}
      return;
    }
  }

  console.log('[LJM] telegram: approving + sending', pendingId, '→', entry.contactName);
  entry.status = 'sending';
  await new Promise(r => chrome.storage.local.set({ pendingTelegramApprovals }, r));

  // Edit Telegram bubble to "sending" + remove buttons so the user doesn't tap twice.
  try {
    await window.LJM_agent.telegramEditMessage({
      botToken: ts.botToken,
      chatId: ts.chatId,
      messageId: entry.telegramMessageId,
      text: `⏳ שולח הודעה ל-${entry.contactName} (${entry.companyName})…\n\n${entry.message}`,
      inlineKeyboard: []
    });
  } catch (_) {}
  try {
    await window.LJM_agent.telegramAnswerCallback({
      botToken: ts.botToken, callbackQueryId: cb.id, text: 'שולח…'
    });
  } catch (_) {}

  // Execute the send on this tab's DOM.
  let result;
  try {
    result = await openMessagingWidgetInPlace(entry.contactName, entry.profileUrl, {
      messageBody: entry.message
    });
  } catch (e) {
    result = { ok: false, error: 'exception:' + (e && e.message) };
  }

  if (result && result.ok) {
    entry.status = 'sent';
    await new Promise(r => chrome.storage.local.set({ pendingTelegramApprovals }, r));
    // Mark the contact's messageSent flag — same as analyzeMessaging would when
    // the user types it manually. Update EVERY matching contact across companies.
    const { companyContacts = {} } = await new Promise(r =>
      chrome.storage.local.get({ companyContacts: {}, savedJobs: [] }, r));
    const approvalJob2 = entry.jobId
      ? (savedJobs.find(j => j.id === entry.jobId) || null)
      : null;
    const target = (typeof normalizeName === 'function') ? normalizeName(entry.contactName) : entry.contactName.toLowerCase();
    let touched = false;
    for (const [company, list] of Object.entries(companyContacts)) {
      for (const c of (list || [])) {
        if (!c || !c.name) continue;
        const cn = (typeof normalizeName === 'function') ? normalizeName(c.name) : c.name.toLowerCase();
        const match = (typeof fuzzyMatchName === 'function')
          ? fuzzyMatchName(target, cn) : (cn === target);
        if (!match) continue;
        if (!c.status) c.status = {};
        if (!c.statusDates) c.statusDates = {};
        const job = approvalJob2 || _pickRelevantJob(company, savedJobs);
        _appendMessageHistory(c, 'sent', job, company);
        touched = true;
      }
    }
    if (touched) await new Promise(r => chrome.storage.local.set({ companyContacts }, r));

    try {
      await window.LJM_agent.telegramEditMessage({
        botToken: ts.botToken,
        chatId: ts.chatId,
        messageId: entry.telegramMessageId,
        text: `✓ נשלח ל-${entry.contactName} (${entry.companyName}).\n\n${entry.message}`,
        inlineKeyboard: []
      });
    } catch (_) {}
  } else {
    // The in-place attempt failed. If it's because the floating widget isn't
    // available on this page (user is on /messaging/, /notifications/, or a
    // login screen), try the FALLBACK: navigate this tab to the contact's
    // profile, set a pendingMessageOpen intent with the body + this approval
    // id, and let runMessageOpenCheck finish the job once the profile loads.
    const isWidgetUnavailable = result && (
      result.error === 'widget-not-found' ||
      result.error === 'on-full-inbox-page' ||
      result.error === 'compose-not-found' ||
      result.error === 'recipient-input-not-found' ||
      result.error === 'recipient-typeahead-empty'
    );
    if (isWidgetUnavailable && entry.profileUrl) {
      console.log('[LJM] telegram: in-place failed (' + result.error +
        ') — falling back to profile navigation for', entry.contactName);
      // Set pendingMessageOpen with the body + approval id. The profile-side
      // handler will call openMessagingWidgetInPlace with _skipComposeClick
      // after the Message button on the profile opens the widget, then report
      // the final outcome back to Telegram.
      await new Promise(r => chrome.storage.local.set({
        pendingMessageOpen: {
          profileUrl: entry.profileUrl,
          contactName: entry.contactName,
          messageBody: entry.message,
          telegramApprovalId: pendingId,
          ts: Date.now()
        }
      }, r));
      // Edit the Telegram bubble to show we're trying the fallback.
      try {
        await window.LJM_agent.telegramEditMessage({
          botToken: ts.botToken,
          chatId: ts.chatId,
          messageId: entry.telegramMessageId,
          text: `⏳ פותח את הפרופיל של ${entry.contactName} ושולח משם…\n\n${entry.message}`,
          inlineKeyboard: []
        });
      } catch (_) {}
      // Navigate THIS tab to the profile (don't open a new tab — we want the
      // intent to be consumed by the profile page's runMessageOpenCheck).
      try { location.assign(entry.profileUrl); } catch (e) {
        console.warn('[LJM] navigation to profile failed:', e);
      }
      return;
    }

    // Genuine failure (not a missing widget) — give up + offer a retry button.
    entry.status = 'failed';
    entry.lastError = (result && result.error) || 'unknown';
    await new Promise(r => chrome.storage.local.set({ pendingTelegramApprovals }, r));
    const reasonHe = (result && result.error) ? ` (${result.error})` : '';
    try {
      await window.LJM_agent.telegramEditMessage({
        botToken: ts.botToken,
        chatId: ts.chatId,
        messageId: entry.telegramMessageId,
        text:
          `⚠ שליחה אוטומטית נכשלה${reasonHe}.\n` +
          `שלח ידנית: ${entry.profileUrl || ''}\n\n${entry.message}`,
        inlineKeyboard: [[{ text: '🔁 נסה שוב', callback_data: 'rt:' + pendingId }]]
      });
    } catch (_) {}
  }
}

async function pollTelegramApprovals() {
  if (!isTopFrame) return; // one poller per tab
  if (!window.LJM_agent || !window.LJM_agent.telegramGetUpdates) return;
  let settings;
  try {
    settings = await new Promise(r => chrome.storage.local.get({
      telegramSettings: { botToken: '', chatId: '', enabled: false }
    }, r));
  } catch (_) { return; }
  const ts = settings.telegramSettings || {};
  if (!ts.enabled || !ts.botToken || !ts.chatId) return;

  const { lastTelegramUpdateId = 0 } = await new Promise(r =>
    chrome.storage.local.get({ lastTelegramUpdateId: 0 }, r));

  let updates;
  try {
    updates = await window.LJM_agent.telegramGetUpdates({
      botToken: ts.botToken,
      offset: lastTelegramUpdateId + 1,
      timeout: 0,
      // Listen for BOTH inline-button taps AND plain text commands the user
      // might type to the bot (e.g. "/refresh", "רענן").
      allowedUpdates: ['callback_query', 'message']
    });
  } catch (e) {
    // Don't spam — log once per minute.
    if (!pollTelegramApprovals._lastErrLog || Date.now() - pollTelegramApprovals._lastErrLog > 60_000) {
      console.warn('[LJM] telegram poll failed:', e.message);
      pollTelegramApprovals._lastErrLog = Date.now();
    }
    return;
  }
  if (!updates.length) return;

  let maxId = lastTelegramUpdateId;
  for (const u of updates) {
    if (typeof u.update_id === 'number' && u.update_id > maxId) maxId = u.update_id;
    if (u.callback_query) {
      try { await handleTelegramCallback(u.callback_query); }
      catch (e) { console.warn('[LJM] handleTelegramCallback threw:', e); }
    } else if (u.message && typeof u.message.text === 'string') {
      try { await handleTelegramMessage(u.message); }
      catch (e) { console.warn('[LJM] handleTelegramMessage threw:', e); }
    }
  }
  // Advance offset so we don't reprocess these next tick.
  await new Promise(r => chrome.storage.local.set({ lastTelegramUpdateId: maxId }, r));
}

// Build the Hebrew Telegram reply text from a connectionRefreshResult.
// Shared between content.js (own poller) and popup.js (popup poller).
function buildRefreshReplyText(result) {
  if (!result || !result.ok) {
    return '⚠ הסריקה נכשלה: ' + ((result && result.error) || 'unknown');
  }
  // Phase-1 summary line — surfaces "checked N profiles, X newly accepted"
  // even when nothing's picked in phase 2.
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
      ? ` (אישר/ה ב-${formatHebDate(result.picked.acceptedAt)})`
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

function formatHebDate(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return `${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}`;
}

// Expose so popup.js (separate execution context) can reuse the formatter
// by reading from window. We can't share modules between content + popup so
// the popup re-declares its own copy below — this is just for in-content use.

// Dedup so popup poller + content-script poller don't both run a command twice.
const _processedTelegramMessages = new Set();

// Storage-backed cross-tab dedup. The in-memory `_processedTelegramMessages`
// resets when a content script reloads (new tab opens) — so the same /refresh
// can be processed in two different LinkedIn tabs that polled before either
// had time to advance the Telegram offset. This helper tries to claim a
// message_id atomically (read + write) and returns true if WE were first.
// (There's a small race window between read and write, but storage-set is
// fast enough that in practice it collapses duplicates to one.)
async function tryClaimTelegramMessage(messageId) {
  if (!messageId) return true;
  const { processedTelegramMessageIds = {} } = await new Promise(r =>
    chrome.storage.local.get({ processedTelegramMessageIds: {} }, r));
  if (processedTelegramMessageIds[messageId]) return false;
  processedTelegramMessageIds[messageId] = Date.now();
  // Trim to most-recent 200 to keep storage bounded.
  const entries = Object.entries(processedTelegramMessageIds);
  if (entries.length > 200) {
    entries.sort((a, b) => b[1] - a[1]);
    const trimmed = {};
    for (let i = 0; i < 200; i++) trimmed[entries[i][0]] = entries[i][1];
    await new Promise(r => chrome.storage.local.set({ processedTelegramMessageIds: trimmed }, r));
  } else {
    await new Promise(r => chrome.storage.local.set({ processedTelegramMessageIds }, r));
  }
  return true;
}

async function handleTelegramMessage(message) {
  if (!message || !message.message_id) return;
  // Per-tab in-memory dedup (fast path)
  if (_processedTelegramMessages.has(message.message_id)) return;
  _processedTelegramMessages.add(message.message_id);
  // Cross-tab storage-backed dedup — see tryClaimTelegramMessage for why.
  if (!(await tryClaimTelegramMessage(message.message_id))) {
    console.log('[LJM] telegram-msg: already claimed by another tab, skipping', message.message_id);
    return;
  }

  const settings = await new Promise(r => chrome.storage.local.get({
    telegramSettings: { botToken: '', chatId: '', enabled: false }
  }, r));
  const ts = settings.telegramSettings || {};
  if (!ts.botToken || !ts.chatId) return;
  // Sanity: ignore messages from chats other than the configured chat_id
  // (someone else might have found the bot username).
  const fromChatId = message.chat && message.chat.id;
  if (fromChatId != null && String(fromChatId) !== String(ts.chatId)) {
    console.log('[LJM] telegram-msg: ignoring message from foreign chat', fromChatId);
    return;
  }

  const text = String(message.text || '').trim();
  const lower = text.toLowerCase();

  // Reply-to-bubble handling: if this message is a reply to a Telegram
  // approval bubble we sent earlier, treat the reply TEXT as an edit to the
  // proposed message — overwrite entry.message + redraw the bubble.
  const repliedTo = message.reply_to_message && message.reply_to_message.message_id;
  if (repliedTo) {
    const { pendingTelegramApprovals = {} } = await new Promise(r =>
      chrome.storage.local.get({ pendingTelegramApprovals: {} }, r));
    const [pendingId, entry] = Object.entries(pendingTelegramApprovals)
      .find(([, e]) => e && e.telegramMessageId === repliedTo) || [];
    if (entry) {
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
      if (!text) return; // empty edit, ignore
      console.log('[LJM] telegram: reply-edit for', pendingId, '·', text.length, 'chars');

      // 1. Defuse the OLD bubble — strip its buttons and mark it superseded
      //    so the user doesn't tap ✓ on a stale draft.
      try {
        await window.LJM_agent.telegramEditMessage({
          botToken: ts.botToken, chatId: ts.chatId,
          messageId: entry.telegramMessageId,
          text: `↪️ ההצעה הזאת עודכנה — ראה הצעה חדשה למטה.\n\n👤 ${entry.contactName} מ-${entry.companyName}`,
          inlineKeyboard: []
        });
      } catch (e) { console.warn('[LJM] telegram defuse-old-bubble failed:', e.message); }

      // 2. Update entry.message with the new text + persist to the contact
      //    (so the popup's draft panel sees the same edited version).
      entry.message = text;
      entry.editedAt = Date.now();
      await updateContactDraftMessage(entry.contactName, entry.companyName, text);

      // 3. Send a NEW bubble with the updated message + same 4 buttons.
      let newBubble;
      try {
        newBubble = await window.LJM_agent.telegramSend({
          botToken: ts.botToken, chatId: ts.chatId,
          text: buildApprovalBubbleText(entry),
          inlineKeyboard: buildApprovalKeyboard(pendingId, entry.message),
          parseMode: 'HTML'
        });
      } catch (e) { console.warn('[LJM] telegram send-new-bubble failed:', e.message); }

      // 4. Update the entry's telegramMessageId so future ✓/✗/edit interactions
      //    target the NEW bubble (the old one no longer has buttons).
      if (newBubble && newBubble.message_id) {
        entry.telegramMessageId = newBubble.message_id;
      }
      await new Promise(r => chrome.storage.local.set({ pendingTelegramApprovals }, r));
      return;
    }
    // Replied to a Telegram message that isn't a known approval bubble — let
    // it fall through to the normal command handling (probably won't match anything).
  }

  // Match common refresh aliases — Hebrew + English + slash command.
  // We strip an optional @botname suffix that Telegram appends in groups.
  const isRefresh = /^\/refresh(?:@\w+)?$/i.test(lower) ||
                    lower === 'refresh' || lower === 'רענן' ||
                    lower === '/start refresh';
  const isHelp = lower === '/start' || lower === '/help' || lower === 'help' || lower === '?';

  if (isHelp) {
    try {
      await window.LJM_agent.telegramSend({
        botToken: ts.botToken,
        chatId: ts.chatId,
        text:
          '🤖 LinkedIn Junior Dev Job Matcher\n\n' +
          'פקודות זמינות:\n' +
          '/refresh — סרוק את עמוד החיבורים. תקבל הצעת הודעה ל-(1) מי שאישר חיבור מחדש או (2) למי שאישר בעבר ולא קיבל הודעה.\n' +
          '/help — תפריט זה\n\n' +
          'בכל בועת הצעה יש 3 כפתורים:\n' +
          '✓ אשר ושלח · ✗ דחה · ✏️ העתק לעריכה\n\n' +
          'לעריכה: לחץ ✏️ להעתיק את הטיוטה, ענה (Reply) לבועה והדבק את הגרסה שלך.'
      });
    } catch (e) { console.warn('[LJM] telegram help send failed:', e.message); }
    return;
  }

  if (isRefresh) {
    console.log('[LJM] telegram: /refresh received');
    try {
      await window.LJM_agent.telegramSend({
        botToken: ts.botToken,
        chatId: ts.chatId,
        text: '⏳ סורק את עמוד החיבורים שלך…'
      });
    } catch (_) {}
    // Background service worker owns the tab-open/wait/close cycle.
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
    // Skip the standalone summary message when a bubble was already sent —
    // the bubble itself now carries the "pickType + remaining count" context
    // in its header (see buildApprovalBubbleText), so a second message is
    // redundant noise. Only send a summary when there's NO bubble (errors,
    // or "nothing to propose" outcomes).
    if (result && result.ok && result.picked) {
      console.log('[LJM] /refresh complete — bubble sent, no separate summary');
      return;
    }
    const replyText = buildRefreshReplyText(result);
    try {
      await window.LJM_agent.telegramSend({
        botToken: ts.botToken, chatId: ts.chatId, text: replyText
      });
    } catch (e) { console.warn('[LJM] telegram refresh-reply send failed:', e.message); }
    return;
  }

  // Unknown command — silent (don't spam the user for their own messages).
  console.log('[LJM] telegram-msg: unknown text, ignoring:', text.slice(0, 80));
}

if (isTopFrame) {
  setInterval(pollTelegramApprovals, 30_000);
  // Also fire once shortly after the script loads so a freshly-opened tab
  // immediately drains any pending approvals (rather than waiting 30s).
  setTimeout(pollTelegramApprovals, 4000);
}

// Runtime listener for callbacks dispatched FROM the popup (it polls every
// 10s while open and sends approvals to a LinkedIn tab here).
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'TELEGRAM_CALLBACK') return false;
  if (!isTopFrame) return false; // top-frame handles it
  handleTelegramCallback(msg.callbackQuery).then(() => {
    sendResponse({ ok: true });
  }).catch(err => {
    console.warn('[LJM] handleTelegramCallback error:', err);
    sendResponse({ ok: false, error: String(err) });
  });
  return true; // async
});

// Test hook — the popup's "🧪 בדיקה" button sends FAKE_CONNECT_ACCEPTED
// with {contactName, companyName} to trigger the FULL real flow against an
// existing contact (so the user can verify the Telegram push end-to-end
// without waiting for someone to actually accept a connection invite).
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'FAKE_CONNECT_ACCEPTED') return false;
  if (!isTopFrame) return false;
  (async () => {
    try {
      const { contactName, companyName } = msg;
      const { companyContacts = {} } = await new Promise(r =>
        chrome.storage.local.get({ companyContacts: {} }, r));
      const list = companyContacts[companyName] || [];
      const contact = list.find(c => c && c.name === contactName);
      if (!contact) {
        sendResponse({ ok: false, error: 'contact-not-found' });
        return;
      }
      // Bypass the 60s in-memory dedup so repeated tests work — clear any
      // previous entry for this (name|company) key.
      const dupKey = (contactName || '').toLowerCase().trim() + '|' +
                     (companyName || '').toLowerCase().trim();
      _enqueueTelegramSeen.delete(dupKey);

      await enqueueTelegramApproval(contact, companyName);
      sendResponse({ ok: true });
    } catch (e) {
      console.warn('[LJM] FAKE_CONNECT_ACCEPTED error:', e);
      sendResponse({ ok: false, error: String(e && e.message || e) });
    }
  })();
  return true; // async
});
