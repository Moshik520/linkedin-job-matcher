// ============================================================
// User profile questionnaire — 16 multi-choice questions whose answers
// are compiled into a structured Hebrew profile string and injected
// into the AI agent's userProfile (so every evaluation respects them).
// ============================================================

const QUESTIONNAIRE_SECTIONS = [
  {
    id: 'about',
    title: 'א · עליך',
    questions: [
      {
        id: 'experience',
        label: 'כמה שנות ניסיון בפיתוח יש לך (כולל סטאז\' / צבאי)?',
        type: 'radio',
        options: [
          'אין ניסיון מקצועי / רק לימודים',
          '0–1 שנים',
          '1–2 שנים',
          '2–3 שנים',
          '3+ שנים'
        ]
      },
      {
        id: 'education',
        label: 'סטטוס לימודים',
        type: 'radio',
        options: [
          'סטודנט/ית פעיל/ה',
          'בוגר/ת תואר ראשון (B.Sc / B.A)',
          'תואר שני',
          'בוטקאמפ / לימוד עצמי',
          'אחר'
        ]
      },
      {
        id: 'military',
        label: 'רקע צבאי טכנולוגי (משפיע על משרות בטחוניות / שב"כ / אלביט)',
        type: 'radio',
        options: [
          '8200 / ממר"ם / לוטם / יחידה טכנולוגית אחרת',
          'סיווג בטחוני קיים',
          'אין רקע צבאי טכנולוגי',
          'לא רלוונטי'
        ]
      }
    ]
  },
  {
    id: 'roles',
    title: 'ב · תפקידים — מה לחפש ומה לדחות',
    questions: [
      {
        id: 'roleTypes',
        label: 'סוגי תפקידים שמעניינים אותך',
        type: 'checkbox',
        options: [
          'Full Stack',
          'Backend',
          'Frontend',
          'Mobile (iOS / Android / React Native)',
          'DevOps / SRE / Cloud Engineer',
          'Data / ML / AI Engineer',
          'Embedded / Low-level / Systems',
          'QA / Automation',
          'Security Engineer',
          'Game Developer'
        ]
      },
      {
        id: 'maxYears',
        label: 'מקסימום שנות ניסיון נדרשות שאתה מוכן לראות במשרה',
        type: 'radio',
        options: [
          'עד שנה (Junior strict)',
          'עד 2 שנים',
          'עד 3 שנים',
          'עד 5 שנים (אהיה חצוף ואגיש)',
          'ללא הגבלה (תן ל-AI להחליט)'
        ]
      },
      {
        id: 'rejectSeniority',
        label: 'תפקידי-על שלעולם לא תרצה לראות (דחייה אוטומטית)',
        type: 'checkbox',
        options: [
          'Senior / Lead / Principal / Staff',
          'Manager / Director / Head of',
          'Architect',
          'Tech Lead',
          'VP / CTO',
          'אף אחד — כל המשרות יוצגו'
        ]
      }
    ]
  },
  {
    id: 'tech',
    title: 'ג · טכנולוגיות',
    questions: [
      {
        id: 'languages',
        label: 'שפות תכנות שאתה מרגיש בנוח לכתוב משרה עליהן',
        type: 'checkbox',
        options: [
          'JavaScript / TypeScript',
          'Python',
          'Java',
          'C# / .NET',
          'Go',
          'Rust',
          'C / C++',
          'Kotlin / Swift',
          'Ruby / PHP',
          'SQL'
        ]
      },
      {
        id: 'frontend',
        label: 'Frontend frameworks שמתאימים לך',
        type: 'checkbox',
        options: [
          'React (כולל Next.js)',
          'Angular',
          'Vue / Svelte',
          'React Native / Flutter (mobile)',
          'לא רלוונטי לי — לא frontend'
        ]
      },
      {
        id: 'backend',
        label: 'Backend / infra שאתה מכיר',
        type: 'checkbox',
        options: [
          'Node.js / Express / NestJS',
          'Django / Flask / FastAPI (Python)',
          'Spring / Spring Boot (Java)',
          '.NET / ASP.NET',
          'Go (Gin / Fiber / std lib)',
          'GraphQL / gRPC',
          'Microservices / Event-driven (Kafka / RabbitMQ)',
          'לא רלוונטי לי'
        ]
      },
      {
        id: 'cloud',
        label: 'Cloud / DevOps',
        type: 'checkbox',
        options: [
          'AWS',
          'GCP',
          'Azure',
          'Docker / Kubernetes',
          'CI/CD (Jenkins / GitHub Actions / ArgoCD)',
          'Terraform / IaC',
          'אף אחד — לא מומחיות שלי'
        ]
      },
      {
        id: 'ai',
        label: 'AI / ML — רוב המשרות החדשות מציינות זאת',
        type: 'checkbox',
        options: [
          'ניסיון עם LLMs / GPT / Claude API',
          'RAG / Vector DBs (Pinecone / Weaviate / Qdrant)',
          'LangChain / LangGraph / MCP',
          'PyTorch / TensorFlow (ML קלאסי)',
          'MLOps / Databricks / model deployment',
          'AI-savvy — משתמש Copilot / Cursor / Claude Code יומיומית',
          'אין לי ניסיון AI — דחה משרות שדורשות זאת'
        ]
      }
    ]
  },
  {
    id: 'company',
    title: 'ד · חברה ותחום',
    questions: [
      {
        id: 'companySize',
        label: 'גודל חברה מועדף',
        type: 'radio',
        options: [
          'סטארטאפ קטן (1–50 עובדים)',
          'סטארטאפ בוגר (50–200)',
          'Scale-up (200–1000)',
          'Enterprise / Big Tech (1000+) — Google/AWS/NVIDIA/Cisco/Meta',
          'לא משנה לי'
        ]
      },
      {
        id: 'rejectIndustries',
        label: 'תחומים שתרצה לדחות (דחייה אוטומטית)',
        type: 'checkbox',
        options: [
          'AdTech / Marketing tech (Nexxen / Publicis)',
          'Gambling / Gaming מבוסס כסף',
          'Defense / בטחוני (אלביט / שב"כ / רפאל)',
          'Crypto / Web3 / Blockchain',
          'Insurance / Fintech שמרני',
          'Recruiting agencies / חברות השמה (Experis / Gotfriends / WeDev)',
          'אף אחד — פתוח לכל תחום'
        ]
      },
      {
        id: 'language',
        label: 'שפת המשרה / סביבת העבודה',
        type: 'radio',
        options: [
          'מעדיף משרות בעברית (סביבה ישראלית)',
          'מעדיף משרות באנגלית (סביבה גלובלית)',
          'לא משנה — שתי השפות מקובלות'
        ]
      }
    ]
  },
  {
    id: 'location',
    title: 'ה · מודל עבודה ואזור',
    questions: [
      {
        id: 'workModel',
        label: 'מודל עבודה מקובל',
        type: 'checkbox',
        options: [
          'On-site בלבד',
          'Hybrid (יום-יומיים מהבית)',
          'Remote בלבד',
          'הכל מקובל'
        ]
      },
      {
        id: 'region',
        label: 'אזור גאוגרפי (משרות במיקום שלא נבחר ידחו)',
        type: 'checkbox',
        options: [
          'ת"א / מרכז',
          'הרצליה / רעננה / כפ"ס',
          'חיפה / צפון',
          'באר שבע / דרום',
          'ירושלים',
          'לא חשוב לי (כולל full-remote)'
        ]
      }
    ]
  }
];

// Build a structured Hebrew profile string from answers, suitable for injection
// into the AI agent's `userProfile`. Groups by section and only includes
// questions the user answered.
function buildProfileFromAnswers(answers) {
  if (!answers || typeof answers !== 'object') return '';
  const lines = ['פרופיל המשתמש (נוצר משאלון):', ''];

  for (const section of QUESTIONNAIRE_SECTIONS) {
    const sectionLines = [];
    for (const q of section.questions) {
      const a = answers[q.id];
      if (a == null) continue;
      if (Array.isArray(a)) {
        if (a.length === 0) continue;
        sectionLines.push(`- ${q.label}: ${a.join(', ')}`);
      } else {
        const s = String(a).trim();
        if (!s) continue;
        sectionLines.push(`- ${q.label}: ${s}`);
      }
    }
    if (sectionLines.length) {
      lines.push(`【${section.title}】`);
      lines.push(...sectionLines);
      lines.push('');
    }
  }

  return lines.join('\n').trim();
}

function loadQuestionnaire() {
  return new Promise(resolve => {
    chrome.storage.local.get({ userQuestionnaire: { answers: {}, generatedAt: null } }, d => {
      const q = d.userQuestionnaire || { answers: {}, generatedAt: null };
      if (!q.answers || typeof q.answers !== 'object') q.answers = {};
      resolve(q);
    });
  });
}

function saveQuestionnaire(questionnaire) {
  return new Promise(resolve => chrome.storage.local.set({ userQuestionnaire: questionnaire }, resolve));
}

// Renders the form HTML for one section.
function renderSectionHTML(section, answers) {
  const questionsHTML = section.questions.map(q => {
    const current = answers[q.id];
    const optionsHTML = q.options.map((opt, i) => {
      const inputId = `q-${q.id}-${i}`;
      const inputName = `q-${q.id}`;
      const isChecked = q.type === 'checkbox'
        ? (Array.isArray(current) && current.includes(opt))
        : (current === opt);
      return `
        <label class="q-option" for="${inputId}">
          <input type="${q.type}"
                 id="${inputId}"
                 name="${inputName}"
                 value="${escapeHtmlQ(opt)}"
                 data-qid="${q.id}"
                 data-qtype="${q.type}"
                 ${isChecked ? 'checked' : ''}>
          <span>${escapeHtmlQ(opt)}</span>
        </label>
      `;
    }).join('');
    return `
      <div class="q-block">
        <div class="q-label">${escapeHtmlQ(q.label)}</div>
        <div class="q-options ${q.type === 'checkbox' ? 'multi' : 'single'}">${optionsHTML}</div>
      </div>
    `;
  }).join('');

  return `
    <div class="q-section">
      <h3 class="q-section-title">${escapeHtmlQ(section.title)}</h3>
      ${questionsHTML}
    </div>
  `;
}

// Local escape (popup.js has its own escapeHtml — we don't depend on script order).
function escapeHtmlQ(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

window.LJM_questionnaire = {
  SECTIONS: QUESTIONNAIRE_SECTIONS,
  buildProfile: buildProfileFromAnswers,
  load: loadQuestionnaire,
  save: saveQuestionnaire,
  renderSectionHTML
};
