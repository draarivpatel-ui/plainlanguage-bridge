// Source grounding for PlainLanguage Bridge.
//
// Every claim shown to a reader (summary line, action, deadline, document, contact) must point at a
// numbered source sentence and quote it. This module splits the notice into numbered sentences and then
// checks each claim against the exact text it cites. A claim that cannot be checked is moved into an
// "unverified" list with a reason code instead of being shown as fact. The same verifier runs on model
// output and on the offline rule-based baseline.

const ABBREVIATIONS = new Set([
  'dr', 'st', 'mr', 'mrs', 'ms', 'rm', 'no', 'ave', 'blvd', 'rd', 'ln', 'e.g', 'i.e', 'etc', 'vs', 'jr', 'sr',
  'approx', 'inc', 'u.s', 'ph.d', 'dept', 'bldg', 'ste', 'apt', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug',
  'sep', 'sept', 'oct', 'nov', 'dec', 'mon', 'tue', 'tues', 'wed', 'thu', 'thur', 'thurs', 'fri', 'sat', 'sun', 'gr'
]);
const TIME_ABBR = new Set(['a.m', 'p.m']);

export const MONTHS_EN = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
export const MONTHS_ES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const MONTH_ABBR = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export const WEEKDAYS_EN = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
export const WEEKDAYS_ES = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];

const CONTINUATION_AFTER_TIME = new Set([...MONTHS_EN, ...WEEKDAYS_EN, 'on', 'in', 'at', 'to', 'and', 'or', 'until', 'through']);

export const MIN_QUOTE_WORDS = 3;
export const MIN_QUOTE_CHARS = 12;
export const SECTIONS = ['actions', 'deadlines', 'documents', 'contacts'];

function stripAccents(s) {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

// Lowercase, unify quotes and dash characters, collapse whitespace, trim edge punctuation.
export function normalizeForMatch(input) {
  if (typeof input !== 'string') return '';
  let s = input.normalize('NFKC').toLowerCase();
  s = s.replace(/[‘’‚‛′]/g, "'").replace(/[“”„‟″«»]/g, '"');
  s = s.replace(/[‐-―−]/g, '-');
  s = s.replace(/\s+/g, ' ');
  s = s.replace(/^[\s"'([{.,;:!?-]+|[\s"')\]}.,;:!?-]+$/g, '');
  return s;
}

function wordBefore(text, dotIndex) {
  let i = dotIndex - 1;
  while (i >= 0 && /[A-Za-z.]/.test(text[i])) i -= 1;
  return text.slice(i + 1, dotIndex).toLowerCase();
}

function nextWord(text, from) {
  const m = /^[\s"'(]*([A-Za-z]+)/.exec(text.slice(from, from + 40));
  return m ? m[1].toLowerCase() : '';
}

const BULLET = /^(\s*)((?:[-*•▪●]|\(?\d{1,2}[.)]|\(?[a-z][.)])\s+)/;

// Split a notice into numbered sentences with character offsets into the original string.
// Each non-empty line is at least one sentence, so bulleted lists keep one item per sentence.
export function splitSentences(text) {
  if (typeof text !== 'string') return [];
  const out = [];
  let lineStart = 0;
  const pushRange = (start, end) => {
    let s = start;
    let e = end;
    while (s < e && /\s/.test(text[s])) s += 1;
    while (e > s && /\s/.test(text[e - 1])) e -= 1;
    if (e <= s) return;
    const piece = text.slice(s, e);
    if (!/[A-Za-z0-9À-ɏ]/.test(piece)) return;
    out.push({ n: out.length + 1, text: piece, start: s, end: e });
  };
  while (lineStart <= text.length) {
    let lineEnd = text.indexOf('\n', lineStart);
    if (lineEnd === -1) lineEnd = text.length;
    let segStart = lineStart;
    const bullet = BULLET.exec(text.slice(lineStart, lineEnd));
    if (bullet) segStart = lineStart + bullet[0].length;
    for (let i = segStart; i < lineEnd; i += 1) {
      const ch = text[i];
      if (ch !== '.' && ch !== '!' && ch !== '?') continue;
      let j = i + 1;
      while (j < lineEnd && /["')\]”’]/.test(text[j])) j += 1;
      if (j < lineEnd && !/\s/.test(text[j])) continue; // e.g. decimals, URLs, a.m. mid-token
      if (j >= lineEnd) continue; // end of line closes the sentence anyway
      let k = j;
      while (k < lineEnd && /\s/.test(text[k])) k += 1;
      if (k >= lineEnd) continue;
      const startsUpper = /[A-Z0-9"'(À-Þ¿¡]/.test(text[k]);
      if (!startsUpper) continue;
      if (ch === '.') {
        const w = wordBefore(text, i);
        if (TIME_ABBR.has(w)) {
          if (CONTINUATION_AFTER_TIME.has(nextWord(text, k))) continue;
        } else if (ABBREVIATIONS.has(w) || /^[a-z]$/.test(w)) {
          continue;
        }
      }
      pushRange(segStart, j);
      segStart = j;
    }
    pushRange(segStart, lineEnd);
    lineStart = lineEnd + 1;
  }
  return out;
}

// ---------- critical tokens ----------

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const URL_RE = /\b(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}(?:\/[^\s"'<>)]*|[?#][^\s"'<>)]*)?/gi;
const CURRENCY_RE = /\$\s?\d[\d,]*(?:\.\d{1,2})?/g;

function normalizeUrl(value) {
  let s = String(value || '').trim()
    .replace(/[.,;:!?\]\}]+$/g, '')
    .replace(/\/+$/g, '')
    .replace(/^https?:\/\//i, '');
  const splitAt = s.search(/[/?#]/);
  const host = (splitAt === -1 ? s : s.slice(0, splitAt)).toLowerCase().replace(/^www\./, '');
  const rest = splitAt === -1 ? '' : s.slice(splitAt);
  return host + rest;
}

function normalizeAmount(value) {
  return String(value || '').replace(/\s/g, '').replace(/,/g, '').toLowerCase();
}

function monthIndexOf(word) {
  const w = stripAccents(word.toLowerCase());
  let i = MONTHS_EN.indexOf(w);
  if (i >= 0) return i;
  i = MONTHS_ES.indexOf(w);
  if (i >= 0) return i;
  if (w === 'setiembre') return 8;
  return -1;
}

function weekdayIndexOf(word) {
  const w = stripAccents(word.toLowerCase());
  let i = WEEKDAYS_EN.indexOf(w);
  if (i >= 0) return i;
  return WEEKDAYS_ES.indexOf(w);
}

// Tokens a claim may not invent: digit runs, complete currency amounts, month names, weekday
// names, exact emails, and exact web addresses including their paths.
export function extractCriticalTokens(text) {
  const tokens = { numbers: [], months: [], weekdays: [], emails: [], urls: [], amounts: [] };
  if (typeof text !== 'string' || !text) return tokens;
  const emails = text.match(EMAIL_RE) || [];
  tokens.emails = [...new Set(emails.map((e) => e.toLowerCase()))];
  const withoutEmails = text.replace(EMAIL_RE, ' ');
  const urls = withoutEmails.match(URL_RE) || [];
  tokens.urls = [...new Set(urls.map(normalizeUrl))];
  const withoutUrls = withoutEmails.replace(URL_RE, ' ');
  const amounts = withoutUrls.match(CURRENCY_RE) || [];
  tokens.amounts = [...new Set(amounts.map(normalizeAmount))];
  const plain = withoutUrls.replace(CURRENCY_RE, ' ').replace(/\[REDACTED_[A-Z]+\]/g, ' ');
  const nums = plain.match(/\d+/g) || [];
  tokens.numbers = [...new Set(nums.map((d) => String(Number.parseInt(d, 10))))];
  const words = stripAccents(plain).toLowerCase().match(/[a-z]+/g) || [];
  for (const w of words) {
    const m = monthIndexOf(w);
    // "may" is also an English helper verb; only count it as a month when a digit sits nearby.
    if (m >= 0 && !(w === 'may' && !/\bmay\s+\d|\d\s+(?:de\s+)?mayo?\b/i.test(plain))) tokens.months.push(m);
    const d = weekdayIndexOf(w);
    if (d >= 0) tokens.weekdays.push(d);
  }
  tokens.months = [...new Set(tokens.months)];
  tokens.weekdays = [...new Set(tokens.weekdays)];
  return tokens;
}

function sourceProfile(text) {
  const t = extractCriticalTokens(text);
  const low = stripAccents(text.toLowerCase());
  const months = new Set(t.months);
  const words = low.match(/[a-z]+/g) || [];
  for (const w of words) {
    const ab = MONTH_ABBR.indexOf(w.slice(0, 3));
    if (ab >= 0 && (w.length === 3 || w === 'sept')) months.add(ab);
    if (w === 'may') months.add(4);
  }
  for (const m of low.matchAll(/\b(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\b/g)) {
    const mo = Number(m[1]);
    if (mo >= 1 && mo <= 12) months.add(mo - 1);
  }
  const weekdays = new Set(t.weekdays);
  for (const w of words) {
    const ab = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(w.slice(0, 3));
    if (ab >= 0 && (w.length <= 5)) weekdays.add(ab);
  }
  return {
    numbers: new Set(t.numbers),
    months,
    weekdays,
    emails: new Set(t.emails),
    urls: new Set(t.urls),
    amounts: new Set(t.amounts),
    fullDates: extractFullDateKeys(text),
    low
  };
}

const EMAIL_INQUIRY_RE = /\b(?:for\s+questions|with\s+questions|questions?|help(?:\s+desk)?|inquir(?:y|ies)|information|info|para\s+preguntas|preguntas?|ayuda)\b/;
const EMAIL_STRONG_SUBMISSION_RE = /\b(?:submit|turn\s+in|return|deliver|apply|register|entregar|enviar|envie|registrar|inscribirse)\b/;
const EMAIL_SEND_RE = /\b(?:send|email|mail)\b/;
const EMAIL_SUBMISSION_OBJECT_RE = /\b(?:applications?|registrations?|forms?|documents?|paperwork|permission|solicitud|solicitudes|formularios?|documentos?|registros?)\b/;

function emailContext(text, email) {
  const low = stripAccents(String(text).toLowerCase());
  const at = low.indexOf(String(email).toLowerCase());
  const before = at >= 0 ? low.slice(Math.max(0, at - 160), at) : low;
  const strong = EMAIL_STRONG_SUBMISSION_RE.test(before);
  const sendWithObject = EMAIL_SEND_RE.test(before) && EMAIL_SUBMISSION_OBJECT_RE.test(before);
  return {
    submission: strong || sendWithObject,
    inquiry: EMAIL_INQUIRY_RE.test(low)
  };
}

// Month and day pairs, so "August 12" cannot borrow its 12 out of "grades 6 through 12" and the
// month from "August 4". Reads "August 4", "Aug. 4", "4 de agosto" and "8/4".
const MONTH_WORD = '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)';
const PAIR_EN = new RegExp(String.raw`\b${MONTH_WORD}\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b`, 'g');
const PAIR_ES = new RegExp(String.raw`\b(\d{1,2})\s+de\s+${MONTH_WORD}\b`, 'g');
const PAIR_NUM = /\b(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\b/g;

function monthOfWord(word) {
  const w = word.toLowerCase();
  const full = monthIndexOf(w);
  if (full >= 0) return full;
  if (w === 'sept') return 8;
  return MONTH_ABBR.indexOf(w.slice(0, 3));
}

export function extractDatePairs(text) {
  const pairs = new Set();
  if (typeof text !== 'string') return pairs;
  const low = stripAccents(text.toLowerCase());
  for (const m of low.matchAll(PAIR_EN)) {
    pairs.add(`${monthOfWord(m[1])}-${Number(m[2])}`);
  }
  for (const m of low.matchAll(PAIR_ES)) pairs.add(`${monthOfWord(m[2])}-${Number(m[1])}`);
  for (const m of low.matchAll(PAIR_NUM)) {
    const mo = Number(m[1]);
    const d = Number(m[2]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) pairs.add(`${mo - 1}-${d}`);
  }
  return pairs;
}

const FULL_PAIR_EN = new RegExp(String.raw`\b${MONTH_WORD}\.?\s+(\d{1,2})(?:st|nd|rd|th)?\s*,?\s+(\d{4})\b`, 'g');
const FULL_PAIR_ES = new RegExp(String.raw`\b(\d{1,2})\s+de\s+${MONTH_WORD}\s+de\s+(\d{4})\b`, 'g');
const FULL_PAIR_NUM = /\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/g;
const FULL_PAIR_ISO = /\b(\d{4})-(\d{2})-(\d{2})\b/g;

function fullYear(y) {
  const n = Number(y);
  return n < 100 ? 2000 + n : n;
}

// Complete month, day and year triples. A year may not be borrowed from elsewhere in the passage.
export function extractFullDateKeys(text) {
  const out = new Set();
  if (typeof text !== 'string') return out;
  const low = stripAccents(text.toLowerCase());
  const add = (mo, day, year) => {
    if (mo >= 0 && mo <= 11 && day >= 1 && day <= 31) out.add(`${fullYear(year)}-${mo + 1}-${day}`);
  };
  for (const m of low.matchAll(FULL_PAIR_EN)) add(monthOfWord(m[1]), Number(m[2]), m[3]);
  for (const m of low.matchAll(FULL_PAIR_ES)) add(monthOfWord(m[2]), Number(m[1]), m[3]);
  for (const m of low.matchAll(FULL_PAIR_NUM)) add(Number(m[1]) - 1, Number(m[2]), m[3]);
  for (const m of low.matchAll(FULL_PAIR_ISO)) add(Number(m[2]) - 1, Number(m[3]), m[1]);
  return out;
}

// Returns the first claim token missing from the cited source text, or null when all are present.
export function findUnsupportedToken(claimText, citedText) {
  const claim = extractCriticalTokens(claimText);
  const src = sourceProfile(citedText);
  for (const a of claim.amounts) if (!src.amounts.has(a)) return { kind: 'amount', value: a };
  for (const e of claim.emails) {
    if (!src.emails.has(e)) return { kind: 'email', value: e };
    const claimUse = emailContext(claimText, e);
    const sourceUse = emailContext(citedText, e);
    if (claimUse.submission && !sourceUse.submission) return { kind: 'email-context', value: e };
  }
  for (const u of claim.urls) if (!src.urls.has(u)) return { kind: 'url', value: u };
  const srcFullDates = src.fullDates;
  for (const key of extractFullDateKeys(claimText)) {
    if (!srcFullDates.has(key)) return { kind: 'date', value: key };
  }
  for (const n of claim.numbers) if (!src.numbers.has(n)) return { kind: 'number', value: n };
  for (const m of claim.months) if (!src.months.has(m)) return { kind: 'month', value: MONTHS_EN[m] };
  for (const d of claim.weekdays) if (!src.weekdays.has(d)) return { kind: 'weekday', value: WEEKDAYS_EN[d] };
  const srcPairs = extractDatePairs(citedText);
  for (const pair of extractDatePairs(claimText)) {
    if (!srcPairs.has(pair)) {
      const [mo, day] = pair.split('-').map(Number);
      return { kind: 'date', value: `${MONTHS_EN[mo].charAt(0).toUpperCase()}${MONTHS_EN[mo].slice(1)} ${day}` };
    }
  }
  return null;
}

// ---------- negation and prohibition polarity ----------

const ACTION_WORDS = new Set(['bring', 'turn', 'submit', 'return', 'sign', 'complete', 'fill', 'pick', 'register', 'apply', 'attend', 'call', 'email',
  'visit', 'review', 'discuss', 'check', 'ensure', 'provide', 'include', 'prepare', 'contact', 'send', 'show', 'deliver', 'read', 'keep', 'drive', 'use',
  'wear', 'pay', 'carry', 'open', 'close', 'enter', 'leave', 'report', 'print', 'upload', 'arrive', 'take', 'make', 'receive', 'accept',
  'traiga', 'traer', 'llevar', 'lleve', 'entregar', 'entregue', 'firmar', 'firme', 'enviar', 'envie', 'asistir', 'registrar', 'registrese', 'inscribirse']);
const NEGATIVE_STATE = new Set(['prohibited', 'forbidden', 'optional', 'prohibido', 'prohibida', 'prohibidos', 'prohibidas', 'opcional']);
const POSITIVE_STATE = new Set(['allowed', 'permitted', 'required', 'needed', 'necessary', 'permitido', 'permitida', 'requerido', 'requerida', 'requiere', 'requieren', 'necesario', 'necesaria', 'obligatorio', 'obligatoria']);
const EXEMPTION_PHRASE_RE = /(?:^|\s)(?:do not need to|does not need to|don't need to|dont need to|need not|no hace falta|no se requiere|no es necesario)(?:\s|$)/;

function wordsOf(text) {
  return stripAccents(String(text || '').toLowerCase()).replace(/[‘’]/g, "'").match(/[a-z]+(?:'[a-z]+)?/g) || [];
}

function negatedBefore(words, index, stateWord = false) {
  const prev = words.slice(Math.max(0, index - 6), index);
  const tail = prev.join(' ');
  if (!tail) return false;
  if (/\bnot(?:\s+[a-z]+){0,4}$/.test(tail)) return true;
  if (/(?:don't|dont|never|cannot|can't)(?:\s+[a-z]+){0,3}$/.test(tail)) return true;
  if (/(?:^|\s)no(?:\s+[a-z]+){0,1}$/.test(tail)) return true;
  if (/(?:^|\s)no\s+hace\s+falta(?:\s+[a-z]+){0,2}$/.test(tail)) return true;
  if (/(?:^|\s)no\s+es\s+necesario(?:\s+[a-z]+){0,2}$/.test(tail)) return true;
  if (/(?:^|\s)no\s+se\s+requiere(?:\s+[a-z]+){0,2}$/.test(tail)) return true;
  if (stateWord && /(?:^|\s)no(?:\s+(?!later\b)[a-z]+){0,3}\s+(?:is|are|was|were)$/.test(tail)) return true;
  if (stateWord && /(?:^|\s)no(?:\s+(?!later\b)[a-z]+){0,3}$/.test(tail)) return true;
  return prev.lastIndexOf('avoid') >= Math.max(0, prev.length - 4) || prev.lastIndexOf('evitar') >= Math.max(0, prev.length - 4)
    || prev.lastIndexOf('optional') >= Math.max(0, prev.length - 4) || prev.lastIndexOf('opcional') >= Math.max(0, prev.length - 4);
}

export function instructionPolarity(text) {
  const words = wordsOf(text);
  const out = { positive: false, negative: false };
  words.forEach((w, i) => {
    if (ACTION_WORDS.has(w)) {
      if (negatedBefore(words, i)) out.negative = true;
      else out.positive = true;
    }
    if (NEGATIVE_STATE.has(w)) out.negative = true;
    if (POSITIVE_STATE.has(w)) {
      if (negatedBefore(words, i, true)) out.negative = true;
      else out.positive = true;
    }
  });
  if (EXEMPTION_PHRASE_RE.test(words.join(' '))) out.negative = true;
  return out;
}

export function polarityConflict(claimText, citedText) {
  const claim = instructionPolarity(claimText);
  const source = instructionPolarity(citedText);
  return (source.negative && !source.positive && claim.positive && !claim.negative)
    || (source.positive && !source.negative && claim.negative && !claim.positive);
}

// ---------- claim verification ----------

function quoteProblem(quote) {
  if (typeof quote !== 'string' || !quote.trim()) return 'quote-missing';
  const q = normalizeForMatch(quote);
  const words = q.split(' ').filter(Boolean);
  if (words.length < MIN_QUOTE_WORDS || q.length < MIN_QUOTE_CHARS) return 'quote-too-short';
  return null;
}

function toIndex(source) {
  if (typeof source === 'number' && Number.isInteger(source)) return source;
  if (typeof source === 'string') {
    const m = /^\s*S?\s*(\d{1,4})\s*$/i.exec(source);
    if (m) return Number(m[1]);
  }
  return NaN;
}

// Verify one cited claim (action, deadline, document or contact).
export function verifyClaim(claim, sentences) {
  if (!claim || typeof claim !== 'object') return { ok: false, reason: 'malformed' };
  const text = typeof claim.text === 'string' ? claim.text.trim() : '';
  if (!text) return { ok: false, reason: 'empty-text' };
  const qp = quoteProblem(claim.quote);
  if (qp) return { ok: false, reason: qp };
  const nq = normalizeForMatch(claim.quote);
  let idx = toIndex(claim.source);
  // Missing, malformed and nonexistent citations are invalid before any quote repair is attempted.
  // Only a real in-range sentence number can be re-anchored when its quote belongs elsewhere.
  if (!Number.isInteger(idx)) return { ok: false, reason: 'bad-source-index' };
  let cited = sentences.find((s) => s.n === idx);
  if (!cited) return { ok: false, reason: 'bad-source-index' };
  let corrected = false;
  if (!normalizeForMatch(cited.text).includes(nq)) {
    const hits = sentences.filter((s) => normalizeForMatch(s.text).includes(nq));
    if (hits.length !== 1) return { ok: false, reason: 'quote-not-in-source' };
    corrected = true;
    idx = hits[0].n;
    cited = hits[0];
  }
  const sentence = cited;
  const extra = typeof claim.date === 'string' ? ` ${claim.date}` : '';
  const missing = findUnsupportedToken(text + extra, sentence.text);
  if (missing) return { ok: false, reason: 'token-not-in-source', token: missing, source: idx };
  if (polarityConflict(text, sentence.text)) return { ok: false, reason: 'polarity-conflict', source: idx };
  return { ok: true, source: idx, corrected };
}

// Verify one summary line: it must cite at least one real sentence, and every critical token in it
// must appear in the cited sentences.
export function verifySummaryLine(line, sentences) {
  if (!line || typeof line !== 'object') return { ok: false, reason: 'malformed' };
  const text = typeof line.text === 'string' ? line.text.trim() : '';
  if (!text) return { ok: false, reason: 'empty-text' };
  const raw = Array.isArray(line.sources) ? line.sources : line.sources === undefined ? [] : [line.sources];
  const idxs = [...new Set(raw.map(toIndex))];
  if (!idxs.length) return { ok: false, reason: 'no-source' };
  const cited = [];
  for (const i of idxs) {
    const s = sentences.find((x) => x.n === i);
    if (!s) return { ok: false, reason: 'bad-source-index' };
    cited.push(s);
  }
  const sourceText = cited.map((s) => s.text).join(' ');
  const missing = findUnsupportedToken(text, sourceText);
  if (missing) return { ok: false, reason: 'token-not-in-source', token: missing, sources: idxs };
  if (polarityConflict(text, sourceText)) return { ok: false, reason: 'polarity-conflict', sources: idxs };
  return { ok: true, sources: idxs.sort((a, b) => a - b) };
}

// Verify a whole analysis object. Grounded items pass through with a checked source; everything else
// is quarantined into `unverified` with its reason.
export function verifyAnalysis(analysis, sentences) {
  const verified = { summary: [], actions: [], deadlines: [], documents: [], contacts: [] };
  const unverified = [];
  const a = analysis && typeof analysis === 'object' ? analysis : {};
  const summary = Array.isArray(a.summary) ? a.summary : [];
  for (const line of summary) {
    const r = verifySummaryLine(line, sentences);
    if (r.ok) verified.summary.push({ ...line, text: line.text.trim(), sources: r.sources });
    else unverified.push({ section: 'summary', text: typeof line?.text === 'string' ? line.text : '', reason: r.reason, token: r.token });
  }
  for (const section of SECTIONS) {
    const list = Array.isArray(a[section]) ? a[section] : [];
    for (const item of list) {
      const r = verifyClaim(item, sentences);
      if (r.ok) verified[section].push({ ...item, text: item.text.trim(), source: r.source, corrected: r.corrected });
      else unverified.push({ section, text: typeof item?.text === 'string' ? item.text : '', reason: r.reason, token: r.token });
    }
  }
  return { verified, unverified };
}

export const GROUNDING_REASONS = [
  'malformed', 'empty-text', 'quote-missing', 'quote-too-short', 'quote-not-in-source', 'bad-source-index', 'no-source', 'token-not-in-source', 'polarity-conflict'
];
