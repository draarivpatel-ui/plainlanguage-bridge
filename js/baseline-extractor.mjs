// Offline Rule-Based Baseline. No AI model is involved here.
//
// This module reads a notice with fixed keyword and pattern rules so the page works with nothing
// installed. It finds actions, dates, documents and contacts, rewrites a short list of formal phrases
// into plainer words, and builds a summary from the notice's own sentences. It cannot translate free
// text: in Spanish it writes Spanish labels around the original-language quotes and says so.
// Its output uses the same schema as a model and goes through the same grounding verifier.

import { splitSentences, splitClauses, MONTHS_EN, MONTHS_ES, WEEKDAYS_EN, instructionPolarity, negativePolarityMention } from './grounding.mjs';

const WEEKDAYS_ES_DISPLAY = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MONTH_ALT = '(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec)';
const WEEKDAY_ALT = '(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)';
const DATE_RE = new RegExp(String.raw`\b(?:${WEEKDAY_ALT},?\s+)?${MONTH_ALT}\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,\s*(\d{4}))?`, 'g');
const NUMERIC_DATE_RE = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/g;
const TIME_RE = /\b\d{1,2}(?::\d{2})?\s*(?:a\.m\.|p\.m\.|am\b|pm\b)/i;
const DEADLINE_CUE = /\b(due|before|no later than|deadline|prior to|last day|closes?|expires?)\b/i;
const DEADLINE_BY_RE = /\b(?:by|until)\b/i;
const DEADLINE_ACTION_RE = /\b(submit|return|due|deadline|register|registration|apply|application|sign up|enroll\w*|form|permission|accept\w*)\b/i;
const EXPLICIT_SUBMISSION_DEADLINE_RE = /\b(?:submit|return|register|apply|sign up|enroll\w*)\b[^.]{0,50}\b(?:by|before|no later than|prior to)\b|\b(?:by|before|no later than|prior to)\b[^.]{0,50}\b(?:submit|return|register|apply|sign up|enroll\w*)\b|\b(?:is|are)\s+due\b|\bdue\s+(?:by|on|before)\b|\bdeadline\b/i;
const SUBMISSION_CLOSING_DEADLINE_RE = /\b(?:registration|applications?|enrollment|sign[- ]ups?|submissions?|forms?)\b[^.]{0,40}\b(?:closes?|ends?|expires?)\b/i;
const OFFICE_CONTEXT_RE = /\b(?:office|help desk|front desk|services)\b/i;
const OFFICE_TIME_CUE_RE = /\b(?:open|opens|opened|closes?|closing|hours|available)\b/i;
const EVENT_CONTEXT_RE = /\b(?:workshop|session|event|clinic|meeting|class|program|fair|conference|open house)\b/i;
const EVENT_END_CUE_RE = /\b(?:runs?|lasts?|ends?|ending|finishes?|closes?|until)\b/i;

// A date is a deadline only when a submission-oriented cue supports it. Office or help-desk
// opening and closing hours, and event or workshop end times, remain dates rather than deadlines.
export function isDeadlineSentence(sentence) {
  const s = String(sentence || '');
  if (!findDates(s).length) return false;
  if (EXPLICIT_SUBMISSION_DEADLINE_RE.test(s) || SUBMISSION_CLOSING_DEADLINE_RE.test(s)) return true;
  const officeTime = OFFICE_CONTEXT_RE.test(s) && OFFICE_TIME_CUE_RE.test(s);
  const eventEndTime = EVENT_CONTEXT_RE.test(s) && EVENT_END_CUE_RE.test(s);
  if (officeTime || eventEndTime) return false;
  if (DEADLINE_CUE.test(s)) return true;
  return DEADLINE_BY_RE.test(s) && DEADLINE_ACTION_RE.test(s);
}

function dateKeyText(value) {
  return String(value || '').toLowerCase().replace(/[.,]/g, '').replace(/\s+/g, ' ').trim();
}

// Classify one date in a sentence against its own clause. This keeps a nearby office closing or
// event end date from inheriting the deadline cue that belongs to a different date in the sentence.
export function isDeadlineForDate(sentence, dateLike) {
  const s = String(sentence || '');
  const dates = findDates(s);
  if (!dates.length) return false;
  let target = null;
  if (dateLike && typeof dateLike === 'object' && Number.isInteger(dateLike.index)) {
    target = dates.find((d) => d.index === dateLike.index) || null;
  } else if (typeof dateLike === 'string' && dateLike.trim()) {
    const wantedDates = findDates(dateLike);
    let matches = [];
    if (wantedDates.length) {
      const wantedKeys = new Set(wantedDates.map((d) => `${d.month}-${d.day}`));
      matches = dates.filter((d) => wantedKeys.has(`${d.month}-${d.day}`));
    } else {
      const wanted = dateKeyText(dateLike);
      matches = dates.filter((d) => {
        const raw = dateKeyText(d.raw);
        return raw === wanted || raw.endsWith(wanted);
      });
    }
    if (matches.length === 1) target = matches[0];
  }
  if (!target && dates.length === 1) target = dates[0];
  if (!target) return isDeadlineSentence(s);
  const clause = splitClauses(s).find((c) => target.index >= c.start && target.index < c.end);
  return clause ? isDeadlineSentence(clause.text) : isDeadlineSentence(s);
}

const ACTION_VERBS = [
  ['turn in', 'Entregar'], ['fill out', 'Llenar'], ['pick up', 'Recoger'], ['sign up', 'Inscribirse'], ['submit', 'Entregar'],
  ['return', 'Devolver'], ['bring', 'Traer'], ['register', 'Inscribirse'], ['complete', 'Completar'], ['sign', 'Firmar'],
  ['call', 'Llamar'], ['email', 'Enviar un correo'], ['visit', 'Visitar'], ['apply', 'Solicitar'], ['attend', 'Asistir'],
  ['review', 'Revisar'], ['discuss', 'Hablar'], ['check', 'Revisar'], ['ensure', 'Asegurarse'], ['provide', 'Dar'],
  ['include', 'Incluir'], ['prepare', 'Preparar'], ['contact', 'Comunicarse'], ['send', 'Enviar'], ['show', 'Mostrar'],
  ['deliver', 'Entregar'], ['read', 'Leer'], ['keep', 'Guardar'], ['show', 'Mostrar']
];
const VERB_ALT = ACTION_VERBS.map(([v]) => v.replace(' ', '\\s+')).join('|');
const IMPERATIVE_RE = new RegExp(String.raw`^(?:please\s+)?(?:also\s+)?(${VERB_ALT})\b`, 'i');
const MODAL_RE = new RegExp(String.raw`\b(?:must|should|need to|needs to|are required to|is required to|are asked to|are encouraged to|are urged to|may|can)\s+(?:also\s+)?(${VERB_ALT})\b`, 'i');
const DUE_RE = /\b(?:is|are)\s+due\b/i;
const NEGATIVE_RE = /^(?:please\s+)?(?:do not|don't|never)\s+[a-z]+/i;
const NEGATIVE_MODAL_RE = new RegExp(String.raw`\b(?:do not|don't|never|must not|should not|may not|cannot|can't)\s+(?:also\s+)?(${VERB_ALT})\b`, 'i');
const PROHIBITION_RE = /\b(?:is|are|remain|remains)\s+(?:strictly\s+)?(?:prohibited|forbidden)\b/i;

const DOC_KEYS = '(?:forms?|records?|certificates?|affidavits?|proof of (?:required\\s+)?[a-z]+|cards?|applications?|plans?|checklists?|utility bill|lease|transcripts?|permission slips?|identification number|important documents)';
const DOC_RE = new RegExp(String.raw`\b((?:[a-z]+\s){0,3}${DOC_KEYS})\b`, 'gi');
const DOC_BREAK = new Set(['a', 's', 'an', 'the', 'their', 'your', 'its', 'of', 'to', 'and', 'or', 'on', 'one', 'each', 'any', 'it', 'for', 'with', 'by', 'all',
  'final', 'must', 'also', 'copies', 'copy', 'provided', 'have', 'has', 'not', 'until', 'attend', 'show', 'may', 'will', 'be', 'is', 'are', 'was', 'were',
  'without', 'about', 'before', 'after', 'from', 'at', 'in', 'into', 'that', 'this', 'these', 'those', 'who', 'per', 'complete', 'completed', 'submit',
  'return', 'bring', 'provide', 'include', 'sign', 'review', 'prepare', 'need', 'needs', 'require', 'requires', 'receive', 'deliver', 'send', 'available', 'emergency']);
const SPECIFIC_SINGLE_DOCS = new Set(['affidavit', 'lease', 'transcript', 'checklist', 'application']);
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_RE = /(?:\(\d{3}\)\s?|\d{3}[\s.-])\d{3}[\s.-]\d{4}/g;
const URL_RE = /\b(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:org|com|net|edu|gov|us)\b(?:\/[^\s)]*)?/gi;
const OFFICE_RES = [
  /\b((?:[A-Za-z']+\s){0,3}?(?:office|department|desk|services)(?:\s(?:office|department|desk))?)\b/i,
  /\b((?:[A-Za-z']+\s){0,2}?(?:counselor|nurse|coordinator))\b/i
];
const OFFICE_LEAD = new Set(['the', 'a', 'an', 'at', 'to', 'call', 'contact', 'email', 'for', 'questions', 'may', 'be', 'directed', 'sent', 'or', 'and', 'more', 'information', 'visit', 'reach', 'ask', 'online', 'register', 'about', 'should']);

function officeName(sentence) {
  for (const re of OFFICE_RES) {
    const m = re.exec(sentence);
    if (!m) continue;
    const words = m[1].split(/\s+/);
    while (words.length > 1 && OFFICE_LEAD.has(words[0].toLowerCase())) words.shift();
    return words.join(' ');
  }
  return '';
}

const GLOSSARY = [
  [/\bpursuant to\b/gi, 'under'], [/\bno later than\b/gi, 'by'], [/\bprior to\b/gi, 'before'], [/\bin lieu of\b/gi, 'instead of'],
  [/\bin accordance with\b/gi, 'following'], [/\bregarding\b/gi, 'about'], [/\bapproximately\b/gi, 'about'], [/\bcommence\b/gi, 'start'],
  [/\butilize\b/gi, 'use'], [/\bobtain\b/gi, 'get'], [/\badditional\b/gi, 'more'],
  [/\binclement weather conditions\b/gi, 'bad weather'], [/\binclement weather\b/gi, 'bad weather'], [/\banticipated\b/gi, 'expected'],
  [/\bare encouraged to\b/gi, 'should'], [/\bare urged to\b/gi, 'should'], [/\bensure\b/gi, 'make sure'], [/\bmay be directed to\b/gi, 'can go to'],
  [/\bremain in effect\b/gi, 'still count'], [/\bpermitted\b/gi, 'allowed'], [/\bprohibited\b/gi, 'not allowed'],
  [/\bdocumentation\b/gi, 'papers'], [/\bsubmit\b/gi, 'turn in'], [/(?<!\b(?:is|are|be|was|were|being)\s)\bdue to\b/gi, 'because of'], [/\bregularly scheduled\b/gi, 'usual'],
  [/\bindividuals\b/gi, 'people'], [/\brequires\b/gi, 'needs'], [/\brequired\b/gi, 'needed'], [/\brequire\b/gi, 'need'], [/\bnotify\b/gi, 'tell'],
  [/\bdeparting for\b/gi, 'leaving for'], [/\bverify\b/gi, 'check'],
  [/\boperate on\b/gi, 'run on'], [/\bthe first day of classes\b/gi, 'the first day of school']
];

const TOPICS = [
  { key: 'immunization', re: /immuniz|vaccin/gi, en: 'vaccines (immunizations)', es: 'vacunas (inmunizaciones)' },
  { key: 'transport', re: /\bbus(?:es)?\b|transportation|delayed start/gi, en: 'school buses and schedules', es: 'autobuses escolares y horarios' },
  { key: 'meals', re: /\bmeals?\b|nutrition/gi, en: 'school meals', es: 'comidas escolares' },
  { key: 'workshop', re: /workshop|coding/gi, en: 'a workshop', es: 'un taller' },
  { key: 'sciencefair', re: /science fair/gi, en: 'the science fair', es: 'la feria de ciencias' },
  { key: 'courses', re: /course selection|course catalog|course request/gi, en: 'choosing courses', es: 'la selección de cursos' },
  { key: 'flood', re: /flood|sandbag/gi, en: 'flooding', es: 'inundaciones' },
  { key: 'enrollment', re: /enroll/gi, en: 'school enrollment', es: 'la inscripción escolar' }
];
const GENERIC_TOPIC = { key: 'general' };

function monthIndex(name) {
  const n = name.toLowerCase().replace('.', '');
  const full = MONTHS_EN.findIndex((m) => m === n || m.slice(0, 3) === n.slice(0, 3));
  return n === 'sept' ? 8 : full;
}

// All dates in one sentence, in order.
export function findDates(sentence) {
  const out = [];
  if (typeof sentence !== 'string') return out;
  DATE_RE.lastIndex = 0;
  let m;
  while ((m = DATE_RE.exec(sentence)) !== null) {
    const month = monthIndex(m[2]);
    const day = Number(m[3]);
    if (month < 0 || day < 1 || day > 31) continue;
    out.push({ raw: m[0], index: m.index, weekday: m[1] ? WEEKDAYS_EN.indexOf(m[1].toLowerCase()) : -1, month, day, year: m[4] ? Number(m[4]) : null });
  }
  NUMERIC_DATE_RE.lastIndex = 0;
  while ((m = NUMERIC_DATE_RE.exec(sentence)) !== null) {
    const month = Number(m[1]) - 1;
    const day = Number(m[2]);
    if (month < 0 || month > 11 || day < 1 || day > 31) continue;
    out.push({ raw: m[0], index: m.index, weekday: -1, month, day, year: m[3] ? Number(m[3]) : null });
  }
  out.sort((a, b) => a.index - b.index);
  const time = TIME_RE.exec(sentence);
  if (time && out.length) {
    // Attach the first clock time to the nearest date edge, never automatically to the first
    // date in the sentence. In a multi-date sentence the first date may be a deadline while the
    // time belongs to a later event date.
    let best = null;
    let bestDistance = Infinity;
    let tied = false;
    for (const d of out) {
      const dateEnd = d.index + d.raw.length;
      const timeEnd = time.index + time[0].length;
      const distance = time.index >= dateEnd ? time.index - dateEnd : timeEnd <= d.index ? d.index - timeEnd : 0;
      if (distance < bestDistance) {
        best = d;
        bestDistance = distance;
        tied = false;
      } else if (distance === bestDistance) {
        tied = true;
      }
    }
    if (best && !tied) best.time = time[0];
  }
  return out;
}

export function formatDate(d, lang) {
  if (!d) return '';
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  if (lang === 'es') {
    const wd = d.weekday >= 0 ? `${WEEKDAYS_ES_DISPLAY[d.weekday]} ` : '';
    return cap(`${wd}${d.day} de ${MONTHS_ES[d.month]}${d.year ? ` de ${d.year}` : ''}`);
  }
  const wd = d.weekday >= 0 ? `${cap(WEEKDAYS_EN[d.weekday])}, ` : '';
  return `${wd}${cap(MONTHS_EN[d.month])} ${d.day}${d.year ? `, ${d.year}` : ''}`;
}

function preserveCase(match, replacement) {
  return match.charAt(0) === match.charAt(0).toUpperCase() && /[a-z]/i.test(match.charAt(0))
    ? replacement.charAt(0).toUpperCase() + replacement.slice(1)
    : replacement;
}

// Swap formal phrases for plain ones. Never adds a number, date, email or address.
export function simplifySentence(sentence) {
  if (typeof sentence !== 'string') return '';
  let s = sentence.replace(/^please\s+/i, '');
  s = s.charAt(0).toUpperCase() + s.slice(1);
  for (const [re, plain] of GLOSSARY) s = s.replace(re, (m) => preserveCase(m, plain));
  return s.replace(/\s{2,}/g, ' ').trim();
}

export function detectAction(sentence) {
  if (typeof sentence !== 'string') return null;
  const trimmed = sentence.trim();
  if (NEGATIVE_RE.test(trimmed) || NEGATIVE_MODAL_RE.test(trimmed) || PROHIBITION_RE.test(trimmed)) return { verb: 'avoid', es: 'Evitar' };
  const m = IMPERATIVE_RE.exec(trimmed) || MODAL_RE.exec(trimmed);
  if (!m) return DUE_RE.test(trimmed) ? { verb: 'turn in', es: 'Entregar' } : null;
  const verb = m[1].toLowerCase().replace(/\s+/g, ' ');
  const found = ACTION_VERBS.find(([v]) => v === verb);
  return { verb, es: found ? found[1] : 'Hacer' };
}

export function findDocuments(sentence) {
  const out = [];
  if (typeof sentence !== 'string') return out;
  DOC_RE.lastIndex = 0;
  let m;
  while ((m = DOC_RE.exec(sentence)) !== null) {
    const words = m[1].toLowerCase().split(/\s+/);
    const keyLen = /proof of/.test(m[1].toLowerCase()) ? words.length - words.lastIndexOf('proof') : /utility bill|permission slips?|identification number|important documents/.test(m[1].toLowerCase()) ? 2 : 1;
    let first = words.length - keyLen;
    while (first > 0 && !DOC_BREAK.has(words[first - 1])) first -= 1;
    const kept = words.slice(first);
    const phrase = kept.join(' ');
    if (kept.length < 2 && !SPECIFIC_SINGLE_DOCS.has(phrase)) continue;
    if (!out.includes(phrase)) out.push(phrase);
  }
  return out;
}

export function findContacts(sentence) {
  if (typeof sentence !== 'string') return null;
  const emails = sentence.match(EMAIL_RE) || [];
  const phones = sentence.match(PHONE_RE) || [];
  const urls = (sentence.replace(EMAIL_RE, ' ').match(URL_RE) || []).filter((u) => !emails.some((e) => e.toLowerCase().endsWith(u.toLowerCase())));
  if (!emails.length && !phones.length && !urls.length) return null;
  return { emails, phones, urls, office: officeName(sentence) };
}

export function detectTopic(text) {
  let best = GENERIC_TOPIC;
  let bestCount = 0;
  for (const topic of TOPICS) {
    const count = (String(text).match(topic.re) || []).length;
    if (count > bestCount) { best = topic; bestCount = count; }
  }
  return best;
}

function rank(entry) {
  return (entry.action ? 4 : 0) + (entry.deadline ? 3 : 0) + (entry.dates.length ? 1 : 0) + (entry.docs.length ? 1 : 0);
}

// Build the structured analysis. `lang` is 'en' or 'es'.
export function extractBaseline(text, lang = 'en', sentences = splitSentences(text)) {
  const es = lang === 'es';
  const entries = sentences.map((s) => {
    const dates = findDates(s.text).map((d) => ({ ...d, deadline: isDeadlineForDate(s.text, d) }));
    return {
      s,
      dates,
      deadline: dates.some((d) => d.deadline),
      action: detectAction(s.text),
      docs: findDocuments(s.text).filter((d) => !negativePolarityMention(d, s.text)),
      contact: findContacts(s.text)
    };
  });
  const quoteOf = (e) => e.s.text;
  const q = (e) => `«${quoteOf(e)}»`;

  const actions = entries.filter((e) => e.action).map((e) => ({
    text: es ? `${e.action.es}: ${q(e)}` : simplifySentence(e.s.text),
    source: e.s.n,
    quote: quoteOf(e),
    verb: e.action.verb,
    negative: e.action.verb === 'avoid' || instructionPolarity(e.s.text).negative
  }));

  const deadlines = entries.filter((e) => e.dates.length).flatMap((e) => e.dates.map((d) => {
    const when = formatDate(d, lang) + (d.time ? (es ? `, ${d.time}` : `, ${d.time}`) : '');
    return {
      text: es ? `${when}: ${q(e)}` : `${when}: ${simplifySentence(e.s.text)}`,
      date: d.raw,
      kind: d.deadline ? 'deadline' : 'date',
      source: e.s.n,
      quote: quoteOf(e)
    };
  }));

  const documents = entries.filter((e) => e.docs.length).map((e) => ({
    text: es ? `Documentos (texto original): ${e.docs.map((d) => `«${d}»`).join(', ')}` : e.docs.map((d) => d.charAt(0).toUpperCase() + d.slice(1)).join(', '),
    source: e.s.n,
    quote: quoteOf(e)
  }));

  const contacts = entries.filter((e) => e.contact).map((e) => {
    const c = e.contact;
    const details = [...c.phones, ...c.emails, ...c.urls].join(', ');
    const office = c.office ? c.office.charAt(0).toUpperCase() + c.office.slice(1) : '';
    const label = es ? (office ? `Contacto (${office})` : 'Contacto') : (office || 'Contact');
    return { text: `${label}: ${details}`, source: e.s.n, quote: quoteOf(e) };
  });

  const topic = detectTopic(text);
  const summary = [];
  // The topic line only names a subject the cited sentence literally mentions; no topic, no line.
  if (sentences.length && topic.re) {
    const topicSentence = sentences.find((s) => { topic.re.lastIndex = 0; return topic.re.test(s.text); });
    topic.re.lastIndex = 0;
    if (topicSentence) summary.push({ text: es ? `Este aviso habla de ${topic.es}.` : `This notice talks about ${topic.en}.`, sources: [topicSentence.n] });
  }
  const firstDeadlineEntry = entries.find((e) => e.deadline) || null;
  const firstDeadlineDate = firstDeadlineEntry ? firstDeadlineEntry.dates.find((d) => d.deadline) : null;
  if (es && firstDeadlineEntry && firstDeadlineDate) {
    summary.push({ text: `Fecha clave: ${formatDate(firstDeadlineDate, 'es')}.`, sources: [firstDeadlineEntry.s.n] });
  }
  const ranked = entries.filter((e) => rank(e) > 0).sort((a, b) => rank(b) - rank(a) || a.s.n - b.s.n).slice(0, 3).sort((a, b) => a.s.n - b.s.n);
  for (const e of ranked) {
    if (es) {
      if (e.action) summary.push({ text: `${e.action.es}: ${q(e)}`, sources: [e.s.n] });
    } else {
      summary.push({ text: simplifySentence(e.s.text), sources: [e.s.n] });
    }
  }

  return { summary, actions, deadlines, documents, contacts, modelNotes: [], topic: topic.key };
}

// ---------- missing and uncertain information ----------

const COST_TRIGGER = /\b(workshops?|clinics?|camps?|trips?|events?|programs?|registration|register|fairs?|sessions?|meals?|tickets?|sign up)\b/i;
const COST_CUE = /\b(free|no cost|costs?|fees?|price|charges?|paid|pay|tuition)\b|\$\s?\d/i;
const ELIG_TRIGGER = /\b(apply|application|register|registration|sign up|enroll\w*|eligib\w*|programs?|workshops?|clinics?)\b/i;
const ELIG_CUE = /\b(eligib\w*|open to|ages?\s+\d+|grades?\s+(?:\d+|k)|students in grades|entering grades|residents of|qualif\w*|households?|who (?:have|are))\b/i;
const LOC_TRIGGER = /\b(clinics?|workshops?|meetings?|fairs?|sessions?|picked up|pick up|pickup|events?|distribution|open house|held|take place)\b/i;
const LOC_CUE = /\b(rooms?|gym\w*|library|cafeteria|auditorium|building|center|hall|campus|online|virtual|branch|floor|yard|office|desk|park|stops?|address)\b|\b\d{1,6}\s+[A-Z][a-z]+\s+(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Drive|Way)\b/;
const CONTACT_CUE = /\b(contact|call|questions?)\b[^.]{0,80}\b(office|department|desk|line|counselor|nurse|coordinator|services)\b/i;

export const MISSING_KEYS = ['deadline', 'cost', 'contact', 'eligibility', 'location'];

// Rules that run on the source notice in every mode, so a missing deadline or contact is flagged even
// when a model writes a confident summary.
export function detectMissingInfo(text, sentences = splitSentences(text)) {
  const src = typeof text === 'string' ? text : '';
  const missing = [];
  if (!src.trim()) return missing;
  const anyDate = sentences.some((s) => findDates(s.text).length > 0);
  const anyDeadline = sentences.some((s) => isDeadlineSentence(s.text));
  const needsDeadline = /\b(apply|application|register|registration|sign up|submit|return|enroll\w*|permission|form)\b/i.test(src);
  if (!anyDate || (needsDeadline && !anyDeadline)) missing.push('deadline');
  if (COST_TRIGGER.test(src) && !COST_CUE.test(src)) missing.push('cost');
  const anyContact = sentences.some((s) => findContacts(s.text)) || CONTACT_CUE.test(src);
  if (!anyContact) missing.push('contact');
  if (ELIG_TRIGGER.test(src) && !ELIG_CUE.test(src)) missing.push('eligibility');
  if (LOC_TRIGGER.test(src) && !LOC_CUE.test(src)) missing.push('location');
  return missing;
}
