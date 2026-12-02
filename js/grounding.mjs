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

// Normalized substring matching for citations, with word edges. Without the edge check a quote
// such as "sign the form" can be fabricated from the middle of "design the format".
function includesNormalizedQuote(haystack, needle) {
  if (!needle) return false;
  let at = 0;
  while (at <= haystack.length) {
    const index = haystack.indexOf(needle, at);
    if (index === -1) return false;
    const before = index === 0 ? '' : haystack[index - 1];
    const afterIndex = index + needle.length;
    const after = afterIndex >= haystack.length ? '' : haystack[afterIndex];
    const edge = (ch) => ch === '' || !/[\p{L}\p{N}_]/u.test(ch);
    if (edge(before) && edge(after)) return true;
    at = index + 1;
  }
  return false;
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

const CLAUSE_UNLESS = String.raw`(?:unless|a\s+menos\s+que|salvo\s+que)`;
const CLAUSE_CONTRAST = String.raw`(?:but|however|while|although|though|except|pero|sin\s+embargo|aunque)`;
const CLAUSE_YET = String.raw`[,;]?\s*\byet\b`;
const CLAUSE_IF = String.raw`if`;
const CLAUSE_BOUNDARY_RE = new RegExp(String.raw`${CLAUSE_YET}|;|,|\b(?:and|${CLAUSE_IF}|${CLAUSE_UNLESS}|${CLAUSE_CONTRAST})\b`, 'i');
const CLAUSE_FINITE_RE = /\b(?:is|are|was|were|be|been|being|do|does|did|have|has|had|must|should|shall|may|might|can|could|will|would|due|required|prohibited|closes?|opens?|ends?|starts?|begins?)\b/i;
const YET_NEGATION_BEFORE_RE = /(?:\b(?:not|never|no|hardly|scarcely)|n't)\b(?:\s+(?:quite|really|still|even|just|fully|truly|already|officially|actually|currently|strictly|necessarily))*\s*$/i;
const YET_AUXILIARY_BEFORE_RE = /(?:\b(?:is|are|was|were|be|been|being|do|does|did|have|has|had|must|should|shall|may|might|can|could|will|would)|n't)(?:\s+(?:quite|really|still|even|just|fully|truly|already|officially|actually|currently|strictly|necessarily))*\s*$/i;
const YET_COMPLETED_PREDICATE_BEFORE_RE = /\b(?:required|needed|necessary|due|mandatory|allowed|submitted|open|ready|available|accepted)\s*$/i;
const YET_INFINITIVE_PREDICATE_BEFORE_RE = /\b(?:required|needed|expected|asked|supposed|allowed|permitted|obligated|ready|able|eligible|scheduled)\s*$/i;
const YET_COMPLEMENT_ACTIONS = '(?:bring|submit|pay|show|carry|provide|present|send|mail|email|return|complete|sign|attend|register|apply|upload|file|deliver|obtain|get|wear|have|use|turn|fill|schedule|call|visit|pick|drop|leave|keep|attach|enclose|include|make|take|hand|give|post|print|read|check|verify|confirm|update|renew|request|report|declare|disclose|list|enter)';
const YET_COMPLEMENT_ACTION_RE = new RegExp(String.raw`^\s+to\s+(?:[a-z]+ly\s+)?${YET_COMPLEMENT_ACTIONS}\b`, 'i');
const YET_COMPLEMENT_SEQUENCE_RE = new RegExp(String.raw`\byet\s+to\s+(?:[a-z]+ly\s+)?${YET_COMPLEMENT_ACTIONS}\b`, 'gi');
const YET_TO_FRONTED_PURPOSE_RE = /^\s+to\s+(?:[a-z]+ly\s+)?[a-z]+(?:\s+(?:online|early|now|today|here|first))?\s+(?:(?:you|we|they|everyone|anyone|applicants?|students?|families|parents?|guardians?|volunteers?|members?|visitors?|staff)\s+(?:must|should|shall|need|needs|have\s+to|has\s+to|will\s+need|are\s+required|is\s+required)|(?:a|an|the)\s+[a-z]+(?:\s+[a-z]+){0,2}\s+(?:is|are)\s+(?:required|needed|mandatory))\b/i;
const YET_ADVERBIAL_PREDICATE_RE = /^\s+(?:required|needed|necessary|due|mandatory|allowed|submitted|open|ready|available|accepted|been|to\b)/i;

function looksLikeClause(fragment) {
  const cleaned = String(fragment || '').replace(/\bdue\s+to\b/ig, ' ').replace(/\bopen flames\b/ig, ' ');
  const words = wordsOf(cleaned);
  return CLAUSE_FINITE_RE.test(cleaned) || words.some((w) => ACTION_WORDS.has(w) || NEGATIVE_STATE.has(w) || POSITIVE_STATE.has(w));
}

function clauseBoundaryKind(token) {
  const t = token.toLowerCase().replace(/\s+/g, ' ');
  if (t === ';' || t === ',') return t;
  if (/\byet\b/.test(t)) return 'yet';
  if (t === 'and') return 'and';
  if (t === 'if') return 'if';
  return /^(?:unless|a menos que|salvo que)$/.test(t) ? 'unless' : 'contrast';
}

function isAdverbialYet(text, segmentStart, matchStart, matchEnd, token) {
  if (/^[,;]/.test(token)) return false;
  const before = text.slice(segmentStart, matchStart);
  const after = text.slice(matchEnd);
  const rightSegment = after.split(/[;,]/)[0];
  if (!/\w/.test(after)) return true;
  if (YET_NEGATION_BEFORE_RE.test(before)) return true;
  if (/^\s+to\b/i.test(rightSegment)) {
    if (YET_INFINITIVE_PREDICATE_BEFORE_RE.test(before) && YET_COMPLEMENT_ACTION_RE.test(rightSegment)) {
      const rightWithoutRelative = rightSegment.replace(/\b(?:that|which|who|whom|whose)\b.*$/i, '');
      return !YET_TO_FRONTED_PURPOSE_RE.test(rightWithoutRelative);
    }
    return false;
  }
  if (!YET_ADVERBIAL_PREDICATE_RE.test(after)) return false;
  if (YET_COMPLETED_PREDICATE_BEFORE_RE.test(before)) return false;
  return YET_AUXILIARY_BEFORE_RE.test(before);
}

function protectedTokenSpans(text) {
  const value = String(text || '');
  const spans = [];
  for (const m of value.matchAll(EMAIL_RE)) spans.push([m.index, m.index + m[0].length]);
  const withoutEmails = value.replace(EMAIL_RE, (m) => ' '.repeat(m.length));
  for (const m of withoutEmails.matchAll(URL_RE)) spans.push([m.index, m.index + m[0].length]);
  return spans.sort((a, b) => a[0] - b[0]);
}

function boundaryCoreRange(text, index, end, kind) {
  if (kind !== 'yet') return [index, end];
  const offset = text.slice(index, end).search(/yet/i);
  return offset < 0 ? [index, end] : [index + offset, index + offset + 3];
}

function protectedClauseBoundary(text, index, end, kind) {
  const [coreStart, coreEnd] = boundaryCoreRange(text, index, end, kind);
  const spans = protectedTokenSpans(text);
  if (spans.some(([start, stop]) => coreStart < stop && coreEnd > start)) return true;
  if (kind === ';' && insideQuotedText(text, coreStart)) return true;
  if (kind === ',' || kind === ';') return false;
  const before = coreStart > 0 ? text[coreStart - 1] : '';
  const after = coreEnd < text.length ? text[coreEnd] : '';
  return Boolean((before && '-_@./'.includes(before)) || (after && '-_@./'.includes(after)));
}

function nextClauseBoundary(text, from, segmentStart) {
  let scan = from;
  while (scan < text.length) {
    const m = CLAUSE_BOUNDARY_RE.exec(text.slice(scan));
    if (!m) return null;
    const index = scan + m.index;
    const end = index + m[0].length;
    const kind = clauseBoundaryKind(m[0]);
    if (!protectedClauseBoundary(text, index, end, kind) && (kind !== 'yet' || !isAdverbialYet(text, segmentStart, index, end, m[0]))) {
      return { index, end, kind: kind === 'yet' ? 'contrast' : kind };
    }
    scan = end;
  }
  return null;
}

function rightClauseFragment(text, from, segmentStart) {
  const next = nextClauseBoundary(text, from, segmentStart);
  return text.slice(from, next ? next.index : text.length);
}

function isAndClauseBoundary(text, segmentStart, matchStart, matchEnd) {
  const left = text.slice(segmentStart, matchStart);
  const right = rightClauseFragment(text, matchEnd, segmentStart);
  return looksLikeClause(left) && looksLikeClause(right);
}

function isCommaClauseBoundary(text, segmentStart, matchStart, matchEnd) {
  const left = text.slice(segmentStart, matchStart);
  const right = rightClauseFragment(text, matchEnd, segmentStart);
  return looksLikeClause(left) && looksLikeClause(right);
}

function clauseBoundaryEnd(text, from) {
  let end = from;
  while (end < text.length && /\s/.test(text[end])) end += 1;
  if (text[end] === ',') {
    end += 1;
    while (end < text.length && /\s/.test(text[end])) end += 1;
  }
  return end;
}

function clauseBoundaryStart(text, segmentStart, matchStart, tokenKind) {
  if (tokenKind !== 'and' && tokenKind !== 'contrast' && tokenKind !== 'unless' && tokenKind !== 'if') return matchStart;
  let i = matchStart - 1;
  while (i >= segmentStart && /\s/.test(text[i])) i -= 1;
  return i >= segmentStart && (text[i] === ',' || text[i] === ';') ? i : matchStart;
}

// Split one sentence into local instruction clauses, keeping offsets into the original text. The
// boundary list is deliberately small: these are the places where a prohibition or contact purpose
// may not borrow meaning from the neighbouring clause. Contrastive connectors count with or without
// a comma. A bare "and" or comma is a boundary only when both sides are clause-like, so coordinated
// objects such as "a research plan and a signed checklist" remain governed by the same verb.
function splitConnectorClauses(text) {
  const out = [];
  const pushRange = (start, end, boundary = null) => {
    let s = start;
    let e = end;
    while (s < e && /\s/.test(text[s])) s += 1;
    while (e > s && /\s/.test(text[e - 1])) e -= 1;
    if (e > s) out.push({ text: text.slice(s, e), start: s, end: e, boundary });
  };
  let start = 0;
  let scan = 0;
  let boundary = null;
  while (scan < text.length) {
    const m = nextClauseBoundary(text, scan, start);
    if (!m) break;
    const end = clauseBoundaryEnd(text, m.end);
    if (m.kind === 'and' && !isAndClauseBoundary(text, start, m.index, end)) {
      scan = m.end;
      continue;
    }
    if (m.kind === ',' && !isCommaClauseBoundary(text, start, m.index, end)) {
      scan = m.end;
      continue;
    }
    if ((m.kind === 'and' || m.kind === 'contrast') && !text.slice(start, m.index).trim()) {
      start = end;
      scan = end;
      continue;
    }
    pushRange(start, clauseBoundaryStart(text, start, m.index, m.kind), boundary);
    boundary = m.kind;
    start = end;
    scan = end;
  }
  pushRange(start, text.length, boundary);
  return out;
}

function closingQuoteFor(ch) {
  if (ch === '“') return '”';
  if (ch === '‘') return '’';
  if (ch === '"' || ch === "'") return ch;
  return null;
}

function apostropheInsideWord(text, index) {
  return text[index] === "'" && /[A-Za-z0-9]/.test(text[index - 1] || '') && /[A-Za-z0-9]/.test(text[index + 1] || '');
}

function straightSingleQuoteClosing(text, index) {
  return text[index] === "'" && !apostropheInsideWord(text, index);
}

function hasStraightSingleQuoteClosing(text, from) {
  for (let i = from; i < text.length; i += 1) {
    if (straightSingleQuoteClosing(text, i)) return true;
  }
  return false;
}

function openingQuoteAt(text, index) {
  const ch = text[index];
  if (ch === "'") {
    if (/[A-Za-z0-9]/.test(text[index - 1] || '')) return null;
    if (!/\S/.test(text[index + 1] || '')) return null;
    return hasStraightSingleQuoteClosing(text, index + 1) ? "'" : null;
  }
  if (ch === '‘' && !text.includes('’', index + 1)) return null;
  return closingQuoteFor(ch);
}

function quoteClosesAt(text, index, closing) {
  if (text[index] !== closing) return false;
  return closing !== "'" || !apostropheInsideWord(text, index);
}

function insideQuotedText(text, index) {
  let closing = null;
  for (let i = 0; i < index; i += 1) {
    if (closing) {
      if (quoteClosesAt(text, i, closing)) closing = null;
      continue;
    }
    closing = openingQuoteAt(text, i);
  }
  return Boolean(closing);
}

function indexInsideSpans(index, spans) {
  return spans.some(([start, end]) => index >= start && index < end);
}

function topLevelSemicolonIndexes(text) {
  const spans = protectedTokenSpans(text);
  const out = [];
  let closing = null;
  for (let i = 0; i < text.length; i += 1) {
    if (indexInsideSpans(i, spans)) continue;
    const ch = text[i];
    if (closing) {
      if (quoteClosesAt(text, i, closing)) closing = null;
      continue;
    }
    closing = openingQuoteAt(text, i);
    if (!closing && ch === ';') out.push(i);
  }
  return out;
}

export function splitClauses(text) {
  if (typeof text !== 'string' || !text) return [];
  const breaks = topLevelSemicolonIndexes(text);
  const ranges = [];
  let rangeStart = 0;
  for (const index of breaks) {
    ranges.push([rangeStart, index]);
    rangeStart = index + 1;
  }
  ranges.push([rangeStart, text.length]);
  const out = [];
  ranges.forEach(([start, end], segmentId) => {
    const segmentText = text.slice(start, end);
    splitConnectorClauses(segmentText).forEach((clause, clauseIndex) => {
      const segmentBoundary = segmentId > 0 && clauseIndex === 0 ? ';' : null;
      out.push({
        ...clause,
        start: start + clause.start,
        end: start + clause.end,
        boundary: clause.boundary || segmentBoundary,
        segmentId,
        segmentBoundary
      });
    });
  });
  return out;
}

function clauseAt(text, index) {
  const clauses = splitClauses(text);
  return clauses.find((c) => index >= c.start && index < c.end) || clauses[0] || { text: String(text || ''), start: 0, end: String(text || '').length };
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
    isoDateParts: extractIsoDatePartKeys(text),
    low
  };
}

const EMAIL_INQUIRY_RE = /\b(?:for\s+questions|with\s+questions|questions?|help(?:\s+desk)?|inquir(?:y|ies)|information|info|para\s+preguntas|preguntas?|ayuda)\b/;
const EMAIL_STRONG_SUBMISSION_RE = /\b(?:submit|turn\s+in|return|deliver|apply|register|entregar|enviar|envie|registrar|inscribirse)\b/;
const EMAIL_SEND_RE = /\b(?:send|email|mail)\b/;
const EMAIL_SUBMISSION_OBJECT_RE = /\b(?:applications?|registrations?|forms?|submissions?|documents?|paperwork|permission|transcripts?|solicitud|solicitudes|formularios?|documentos?|registros?)\b/;
const EMAIL_ATTACHMENT_OBJECT = String.raw`(?:applications?|registrations?|forms?|submissions?|documents?|paperwork|files?|pdfs?|cop(?:y|ies)|records?)`;
const EMAIL_ATTACHMENT_DIRECTIVE_RE = new RegExp(
  String.raw`\b(?:attach(?:ing)?|enclos(?:e|ing))\s+(?:the\s+|your\s+|completed\s+|signed\s+)?${EMAIL_ATTACHMENT_OBJECT}\b` +
  String.raw`|\b${EMAIL_ATTACHMENT_OBJECT}\s+(?:attached|enclosed)\b` +
  String.raw`|\b(?:attached|enclosed)\s+as\s+a?\s*pdfs?\b` +
  String.raw`|\bas\s+a?\s*pdfs?\b`,
  'i'
);
const EMAIL_QUESTION_TOPIC_FIRST_NOUNS = String.raw`(?:applications?|registrations?|enrollments?|submissions?|permits?|clinics?|forms?|documents?|packets?|paperwork|solicitud|solicitudes|formularios?|documentos?)`;
const EMAIL_QUESTION_TOPIC_SECOND_NOUNS = String.raw`(?:forms?|documents?|packets?|paperwork|process(?:es)?|requirements?|formularios?|documentos?)`;
const EMAIL_QUESTION_TOPIC_EXTRA_NOUNS = String.raw`(?:schedules?|calendar|fees?|payments?|billing|dates?|deadlines?|transcripts?)`;
const EMAIL_QUESTION_TOPIC_NOUNS = String.raw`(?:${EMAIL_QUESTION_TOPIC_FIRST_NOUNS}|${EMAIL_QUESTION_TOPIC_SECOND_NOUNS}|${EMAIL_QUESTION_TOPIC_EXTRA_NOUNS})`;
const EMAIL_QUESTION_TOPIC_MODIFIERS = String.raw`(?:(?:the|your|this|these|attached|enclosed|updated|new|la|las|el|los)\s+)*`;
const EMAIL_QUESTION_COORDINATED_TOPIC = String.raw`(?:\s+(?:and|or|y|o)\s+(?:(?:the|your|this|these|attached|enclosed)\s+)?${EMAIL_QUESTION_TOPIC_NOUNS}\b(?:\s+${EMAIL_QUESTION_TOPIC_SECOND_NOUNS}\b)?)`;
const EMAIL_QUESTION_TOPIC_STRIP_RE = new RegExp(
  String.raw`\b(?:questions?|inquir(?:y|ies)|preguntas?|help|info(?:rmation)?)\s+` +
  String.raw`(?:about|regarding|concerning|sobre|on)\s+` +
  EMAIL_QUESTION_TOPIC_MODIFIERS +
  String.raw`${EMAIL_QUESTION_TOPIC_NOUNS}\b(?:\s+${EMAIL_QUESTION_TOPIC_SECOND_NOUNS}\b|(?:${EMAIL_QUESTION_COORDINATED_TOPIC}(?!\s+(?:attached|enclosed|as\s+a?\s*pdfs?)\b)))?(?:\s+as\s+a?\s*pdfs?)?`,
  'gi'
);

function emailContextAt(text, at) {
  const piece = clauseAt(String(text || ''), at).text;
  const low = stripAccents(piece.toLowerCase());
  const withoutQuestionTopics = low.replace(EMAIL_QUESTION_TOPIC_STRIP_RE, ' ');
  const strong = EMAIL_STRONG_SUBMISSION_RE.test(low);
  const sendWithObject = EMAIL_SEND_RE.test(withoutQuestionTopics) && EMAIL_SUBMISSION_OBJECT_RE.test(withoutQuestionTopics);
  const attachment = EMAIL_ATTACHMENT_DIRECTIVE_RE.test(withoutQuestionTopics);
  return {
    submission: strong || sendWithObject || attachment,
    inquiry: EMAIL_INQUIRY_RE.test(low)
  };
}

function emailContext(text, email) {
  const at = String(text || '').toLowerCase().indexOf(String(email).toLowerCase());
  return emailContextAt(text, at >= 0 ? at : 0);
}

function emailSubmissionUse(use) {
  return use.submission;
}

const EMAIL_WORD_RE = /\b(?:e-?mail)\b/gi;

function emailMentionContexts(text) {
  const raw = String(text || '');
  const out = [];
  for (const email of extractCriticalTokens(raw).emails) out.push(emailContext(raw, email));
  EMAIL_WORD_RE.lastIndex = 0;
  let m;
  while ((m = EMAIL_WORD_RE.exec(raw)) !== null) out.push(emailContextAt(raw, m.index));
  return out;
}

function usesEmailForSubmission(text) {
  return emailMentionContexts(text).some(emailSubmissionUse);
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
const FULL_PAIR_ISO = /\b(\d{4})-(\d{2})-(\d{2})\b(?![tT:\w-])/g;
const FULL_ISO_DATETIME = /\b(\d{4})-(\d{2})-(\d{2})[tT](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?([zZ]|[+-]\d{2}(?::?\d{2})?)?\b(?![:\w+-]|\.(?=\d))/g;
const ISO_DATETIME_DATE_RE = /\b(\d{4})-(\d{2})-(\d{2})(?=[tT]\d{2}:\d{2})/g;

function fullYear(y) {
  const n = Number(y);
  return n < 100 ? 2000 + n : n;
}

function validIsoZone(zone) {
  if (!zone) return true;
  if (/^[zZ]$/.test(zone)) return true;
  const compact = zone.replace(':', '');
  const hour = Number(compact.slice(1, 3));
  const minute = Number(compact.length > 3 ? compact.slice(3, 5) : '00');
  return hour <= 14 && minute <= 59 && (hour < 14 || minute === 0);
}

function isoZoneKey(zone) {
  if (!zone) return '';
  if (/^[zZ]$/.test(zone)) return 'Z';
  const compact = zone.replace(':', '');
  const minute = compact.length > 3 ? compact.slice(3, 5) : '00';
  return `${compact.slice(0, 3)}:${minute}`;
}

function isoDateTimeKey(match) {
  const [, year, month, day, hour, minute, second, fraction, zone] = match;
  const valid = Number(month) >= 1 && Number(month) <= 12 && Number(day) >= 1 && Number(day) <= 31
    && Number(hour) <= 23 && Number(minute) <= 59 && (second === undefined || Number(second) <= 59) && validIsoZone(zone);
  if (!valid) return null;
  return `${year}-${month}-${day}T${hour}:${minute}${second === undefined ? '' : `:${second}`}${fraction || ''}${isoZoneKey(zone)}`;
}

function extractIsoDatePartKeys(text) {
  const out = new Set();
  if (typeof text !== 'string') return out;
  const low = stripAccents(text.toLowerCase());
  for (const m of low.matchAll(FULL_PAIR_ISO)) out.add(`${m[1]}-${m[2]}-${m[3]}`);
  for (const m of low.matchAll(ISO_DATETIME_DATE_RE)) {
    if (Number(m[2]) >= 1 && Number(m[2]) <= 12 && Number(m[3]) >= 1 && Number(m[3]) <= 31) out.add(`${m[1]}-${m[2]}-${m[3]}`);
  }
  return out;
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
  for (const m of low.matchAll(FULL_ISO_DATETIME)) {
    const key = isoDateTimeKey(m);
    if (key) out.add(key);
  }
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
    if (emailSubmissionUse(claimUse) && !emailSubmissionUse(sourceUse)) return { kind: 'email-context', value: e };
  }
  if (usesEmailForSubmission(claimText) && !usesEmailForSubmission(citedText)) return { kind: 'email-context', value: 'email' };
  for (const u of claim.urls) if (!src.urls.has(u)) return { kind: 'url', value: u };
  const srcFullDates = src.fullDates;
  for (const key of extractFullDateKeys(claimText)) {
    if (!srcFullDates.has(key)) return { kind: 'date', value: key };
  }
  for (const key of extractIsoDatePartKeys(claimText)) {
    if (!src.isoDateParts.has(key)) return { kind: 'date', value: key };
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
const POSITIVE_STATE = new Set(['allowed', 'permitted', 'required', 'require', 'requires', 'needed', 'necessary', 'permitido', 'permitida', 'requerido', 'requerida', 'requiere', 'requieren', 'necesario', 'necesaria', 'obligatorio', 'obligatoria']);
const EXEMPTION_PHRASE_RE = /(?:^|\s)(?:do not need to|does not need to|don't need to|dont need to|need not|no hace falta|no se requiere|no es necesario)(?:\s|$)/;

function wordSurfacesOf(text) {
  return stripAccents(String(text || '')).replace(/[‘’]/g, "'").match(/[A-Za-z]+(?:'[A-Za-z]+)?/g) || [];
}

function wordsOf(text) {
  return wordSurfacesOf(text).map((w) => w.toLowerCase());
}

const NEGATIVE_CONTRACTION_TAIL_RE = new RegExp(String.raw`(?:^|\s)(?:isn'?t|aren'?t|wasn'?t|weren'?t|doesn'?t|don'?t|didn'?t|haven'?t|hasn'?t|hadn'?t|won'?t|wouldn'?t|shouldn'?t|couldn'?t|can'?t|cannot|mustn'?t|needn'?t|shan'?t|ain'?t)(?:\s+[a-z]+){0,4}$`);

function negatedBefore(words, index, stateWord = false) {
  const prev = words.slice(Math.max(0, index - 6), index);
  const tail = prev.join(' ');
  if (!tail) return false;
  if (/\bnot(?:\s+[a-z]+){0,4}$/.test(tail)) return true;
  if (NEGATIVE_CONTRACTION_TAIL_RE.test(tail)) return true;
  if (/(?:don't|dont|doesn't|doesnt|never|cannot|can't)(?:\s+[a-z]+){0,3}$/.test(tail)) return true;
  if (/(?:^|\s)no(?:\s+[a-z]+){0,1}$/.test(tail)) return true;
  if (/(?:^|\s)no\s+hace\s+falta(?:\s+[a-z]+){0,2}$/.test(tail)) return true;
  if (/(?:^|\s)no\s+es\s+necesario(?:\s+[a-z]+){0,2}$/.test(tail)) return true;
  if (/(?:^|\s)no\s+se\s+requiere(?:\s+[a-z]+){0,2}$/.test(tail)) return true;
  if (stateWord && /(?:^|\s)no(?:\s+(?!later\b)[a-z]+){0,3}\s+(?:is|are|was|were)$/.test(tail)) return true;
  if (stateWord && /(?:^|\s)no(?:\s+(?!later\b)[a-z]+){0,3}$/.test(tail)) return true;
  return prev.lastIndexOf('avoid') >= Math.max(0, prev.length - 4) || prev.lastIndexOf('evitar') >= Math.max(0, prev.length - 4)
    || prev.lastIndexOf('optional') >= Math.max(0, prev.length - 4) || prev.lastIndexOf('opcional') >= Math.max(0, prev.length - 4);
}

const INSTRUCTION_NEED_WORDS = new Set(['need', 'needs']);
const INSTRUCTION_NEED_SUBJECT_WORDS = new Set([
  'you', 'we', 'they', 'he', 'she', 'i', 'student', 'students', 'applicant', 'applicants', 'family', 'families', 'parent', 'parents',
  'guardian', 'guardians', 'child', 'children', 'member', 'members', 'volunteer', 'volunteers', 'visitor', 'visitors', 'staff',
  'everyone', 'anyone', 'people', 'person', 'who', 'that', 'also', 'still', 'will', 'may', 'might', 'nurse', 'nurses', 'teacher',
  'teachers', 'counselor', 'counselors', 'office', 'school', 'schools', 'district', 'districts', 'program', 'programs', 'clinic',
  'clinics', 'coach', 'coaches', 'sponsor', 'sponsors', 'administrator', 'administrators', 'someone', 'somebody', 'anybody', 'everybody'
]);
const INSTRUCTION_NEED_OBJECT_STARTERS = new Set(['to', 'a', 'an', 'the', 'your', 'this', 'these', 'one', 'two', 'both', 'all']);
const NEED_INTERVENING_ADVERBS = new Set(['also', 'still', 'just', 'only', 'now', 'always', 'often', 'even', 'definitely', 'really', 'truly', 'actually', 'certainly', 'clearly', 'probably', 'currently', 'usually', 'absolutely']);
const INSTRUCTION_NEED_INTRANSITIVE_COMPLEMENTS = new Set(['arise', 'arises', 'exist', 'exists', 'occur', 'occurs', 'grow', 'grows', 'change', 'changes']);
const INSTRUCTION_NEED_FUNCTION_WORDS = new Set([
  'about', 'after', 'although', 'also', 'and', 'are', 'as', 'at', 'be', 'because', 'been', 'before', 'being', 'but', 'by', 'can',
  'could', 'did', 'do', 'does', 'even', 'except', 'for', 'from', 'had', 'has', 'have', 'he', 'her', 'here', 'him', 'his', 'however',
  'i', 'if', 'in', 'into', 'is', 'it', 'its', 'just', 'me', 'might', 'must', 'never', 'no', 'not', 'of', 'on', 'only', 'or',
  'please', 'quite', 'really', 'shall', 'she', 'should', 'since', 'so', 'still', 'than', 'that', 'their', 'them', 'then', 'there',
  'these', 'they', 'this', 'those', 'through', 'to', 'unless', 'until', 'us', 'was', 'we', 'were', 'when', 'while', 'who', 'whom',
  'whose', 'will', 'with', 'without', 'would', 'yet', 'you', 'your'
]);

function instructionNeedHasObjectComplement(next) {
  if (!next) return false;
  if (INSTRUCTION_NEED_OBJECT_STARTERS.has(next)) return true;
  if (INSTRUCTION_NEED_INTRANSITIVE_COMPLEMENTS.has(next)) return false;
  if (ACTION_WORDS.has(next) || INSTRUCTION_NEED_FUNCTION_WORDS.has(next)) return false;
  return true;
}

function instructionPolarityAt(words, index) {
  const w = words[index];
  if (INSTRUCTION_NEED_WORDS.has(w)) {
    const needNegatedAfter = ['not', 'no', 'never'].includes(words[index + 1]);
    if (negatedBefore(words, index) || needNegatedAfter) return 'negative';
    let subjIdx = index - 1;
    while (subjIdx >= 0 && !INSTRUCTION_NEED_SUBJECT_WORDS.has(words[subjIdx]) && (NEED_INTERVENING_ADVERBS.has(words[subjIdx]) || words[subjIdx].endsWith('ly'))) {
      subjIdx--;
    }
    if (subjIdx < 0 || !INSTRUCTION_NEED_SUBJECT_WORDS.has(words[subjIdx])) return null;
    return instructionNeedHasObjectComplement(words[index + 1]) ? 'positive' : null;
  }
  if (ACTION_WORDS.has(w)) return negatedBefore(words, index) ? 'negative' : 'positive';
  if (NEGATIVE_STATE.has(w)) return 'negative';
  if (POSITIVE_STATE.has(w)) return negatedBefore(words, index, true) ? 'negative' : 'positive';
  return null;
}

const RELATIVE_CLAUSE_MARKER_RE = /\b(?:that|which|who|whom|whose)\b/i;
const RELATIVE_CLAUSE_SPAN_RE = /\b(?:that|which|who|whom|whose)\b[^.!?\n;,]*/gi;

function instructionPolarityCore(text) {
  const words = wordsOf(text);
  const out = { positive: false, negative: false };
  words.forEach((w, i) => {
    const polarity = instructionPolarityAt(words, i);
    if (polarity) out[polarity] = true;
  });
  if (EXEMPTION_PHRASE_RE.test(words.join(' '))) out.negative = true;
  return out;
}

export function instructionPolarity(text) {
  const source = String(text || '');
  const sentences = splitSentences(source);
  const out = { positive: false, negative: false };
  for (const sentence of (sentences.length ? sentences.map((s) => s.text) : [source])) {
    let scoped = sentence;
    const relMatch = RELATIVE_CLAUSE_MARKER_RE.exec(scoped);
    if (relMatch && relMatch.index > 0) {
      const mainPol = instructionPolarityCore(scoped.slice(0, relMatch.index));
      if (mainPol.negative && !mainPol.positive) scoped = scoped.replace(RELATIVE_CLAUSE_SPAN_RE, '');
    }
    const polarity = instructionPolarityCore(scoped);
    if (polarity.positive) out.positive = true;
    if (polarity.negative) out.negative = true;
  }
  return out;
}

const EMBEDDED_ZERO_SUBJECTS = new Set(['you', 'we', 'they', 'he', 'she', 'i']);
const EMBEDDED_FINITE_WORDS = new Set([
  'am', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'do', 'does', 'did', 'have', 'has', 'had', 'must', 'should', 'shall',
  'may', 'might', 'can', 'could', 'will', 'would', "don't", 'dont', "doesn't", 'doesnt', "didn't", 'didnt', "isn't", 'isnt',
  "aren't", 'arent', "wasn't", 'wasnt', "weren't", 'werent', "haven't", 'havent', "hasn't", 'hasnt', "hadn't", 'hadnt', "won't", 'wont',
  "wouldn't", 'wouldnt', "shouldn't", 'shouldnt', "couldn't", 'couldnt', "can't", 'cant', 'cannot', "mustn't", 'mustnt', "needn't", 'neednt'
]);
const EMBEDDED_PAST_PARTICIPLES = new Set(['signed', 'issued', 'dated', 'completed', 'submitted', 'uploaded', 'received', 'printed', 'filled']);

function polarityTokensWithOffsets(text) {
  const normalized = stripAccents(String(text || '')).replace(/[‘’]/g, "'");
  const tokens = [];
  for (const m of normalized.matchAll(/[A-Za-z]+(?:'[A-Za-z]+)?/g)) {
    tokens.push({ w: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length });
  }
  return { normalized, tokens };
}

function polarityGovernorWord(w) {
  return ACTION_WORDS.has(w) || POSITIVE_STATE.has(w) || NEGATIVE_STATE.has(w) || INSTRUCTION_NEED_WORDS.has(w);
}

function embeddedPredicateAt(tokens, subjectIndex) {
  for (let i = subjectIndex + 1; i < Math.min(tokens.length, subjectIndex + 6); i += 1) {
    const w = tokens[i].w;
    if (EMBEDDED_FINITE_WORDS.has(w) || polarityGovernorWord(w) || EMBEDDED_PAST_PARTICIPLES.has(w)) return true;
  }
  return false;
}

const COMPLEMENT_DIRECTIVE_WORDS = new Set([
  'ensure', 'ensures', 'ensured', 'confirm', 'confirms', 'confirmed', 'verify', 'verifies', 'verified', 'remember', 'remembers',
  'remembered', 'note', 'notes', 'noted', 'check', 'checks', 'checked', 'know', 'knows', 'knew', 'understand', 'understands',
  'understood', 'see', 'sees', 'saw'
]);
const COMPLEMENT_REPORTING_WORDS = new Set([
  'state', 'states', 'stated', 'indicate', 'indicates', 'indicated', 'show', 'shows', 'showed', 'say', 'says', 'said', 'tell', 'tells', 'told'
]);
const COMPLEMENT_DETERMINER_WORDS = new Set(['a', 'an', 'the', 'this', 'that', 'these', 'those', 'your', 'my', 'our', 'their', 'his', 'her', 'its']);
const COMPLEMENT_NOUN_CAPABLE_WORDS = new Set(['note', 'notes', 'check', 'checks', 'show', 'shows', 'state', 'states']);
const RELATIVE_MARKERS = new Set(['that', 'which', 'who', 'whom', 'whose']);

function complementLexicalPredicate(tokens, end, words) {
  if (end < 0 || !words.has(tokens[end].w)) return false;
  const before = tokens[end - 1]?.w;
  if (before && COMPLEMENT_DETERMINER_WORDS.has(before)) return false;
  if (COMPLEMENT_NOUN_CAPABLE_WORDS.has(tokens[end].w)) {
    for (let i = end - 1; i >= Math.max(0, end - 4); i -= 1) {
      if (COMPLEMENT_DETERMINER_WORDS.has(tokens[i].w)) return false;
    }
  }
  return true;
}

function complementPredicateBefore(tokens, index) {
  const end = index - 1;
  if (end < 0) return null;
  const w = tokens[end].w;
  const one = tokens[end - 1]?.w;
  const two = tokens[end - 2]?.w;
  if (w === 'sure' && one === 'make') return { directive: true, start: end - 1 };
  if (w === 'sure' && ['be', 'am', 'is', 'are', 'was', 'were'].includes(one)) return { directive: true, start: end - 1 };
  if (w === 'mind' && one === 'in' && two === 'keep') return { directive: true, start: end - 2 };
  if (w === 'note' && one === 'please') return { directive: true, start: end };
  if (complementLexicalPredicate(tokens, end, COMPLEMENT_DIRECTIVE_WORDS)) return { directive: true, start: end };
  if (complementLexicalPredicate(tokens, end, COMPLEMENT_REPORTING_WORDS)) return { directive: false, start: end };
  return null;
}

function finiteClauseStartAt(tokens, start, zeroComplement = false) {
  const first = tokens[start]?.w;
  if (!first || EMBEDDED_FINITE_WORDS.has(first) || ACTION_WORDS.has(first) || POSITIVE_STATE.has(first) || NEGATIVE_STATE.has(first)
    || RELATIVE_MARKERS.has(first) || ['not', 'never', 'no'].includes(first)) return false;
  for (let i = start + 1; i < Math.min(tokens.length, start + 7); i += 1) {
    const w = tokens[i].w;
    if (RELATIVE_MARKERS.has(w)) return false;
    if (EMBEDDED_FINITE_WORDS.has(w) || polarityGovernorWord(w) || EMBEDDED_PAST_PARTICIPLES.has(w)) return true;
    if (zeroComplement && i > start + 1 && EMBEDDED_ZERO_SUBJECTS.has(w)) return false;
  }
  return false;
}

const COMPLEMENT_INTRO_PATTERNS = [
  ['you', 'should'],
  ['you', 'must'],
  ['you', 'need', 'to'],
  ['you', 'have', 'to'],
  ['you', 'will', 'need', 'to'],
  ['we', 'should'],
  ['we', 'must'],
  ['we', 'need', 'to'],
  ['we', 'have', 'to']
];

function complementPrefixAllowed(tokens, predicateStart) {
  let prefix = tokens.slice(0, predicateStart).map((t) => t.w);
  if (!prefix.length) return true;
  if (prefix[0] === 'please') prefix = prefix.slice(1);
  if (!prefix.length) return true;
  return COMPLEMENT_INTRO_PATTERNS.some((pattern) => pattern.length === prefix.length
    && pattern.every((w, index) => prefix[index] === w));
}

function directiveComplementStart(tokens) {
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i].w === 'that') {
      const predicate = complementPredicateBefore(tokens, i);
      if (predicate?.directive && complementPrefixAllowed(tokens, predicate.start)
        && finiteClauseStartAt(tokens, i + 1)) return tokens[i + 1].start;
    }
    const predicate = complementPredicateBefore(tokens, i);
    if (predicate?.directive && complementPrefixAllowed(tokens, predicate.start)
      && finiteClauseStartAt(tokens, i, true)) return tokens[i].start;
  }
  return -1;
}

function complementThatAt(tokens, markerIndex) {
  if (tokens[markerIndex]?.w !== 'that') return false;
  return Boolean(complementPredicateBefore(tokens, markerIndex) && finiteClauseStartAt(tokens, markerIndex + 1));
}

function explicitRelativeHasPredicate(tokens, markerIndex) {
  if (!tokens[markerIndex + 1]) return false;
  for (let i = markerIndex + 1; i < Math.min(tokens.length, markerIndex + 7); i += 1) {
    const w = tokens[i].w;
    if (EMBEDDED_FINITE_WORDS.has(w) || polarityGovernorWord(w) || EMBEDDED_PAST_PARTICIPLES.has(w)) return true;
    if (EMBEDDED_ZERO_SUBJECTS.has(w) && embeddedPredicateAt(tokens, i)) return true;
  }
  return false;
}

function governorBefore(tokens, index) {
  for (let i = index - 1; i >= 0; i -= 1) if (polarityGovernorWord(tokens[i].w)) return i;
  return -1;
}

function governedObjectBetween(tokens, governor, subject) {
  const emptyWords = new Set([...INSTRUCTION_NEED_FUNCTION_WORDS, 'a', 'an', 'the', 'your', 'yours', 'my', 'our', 'their', 'his', 'her', 'its']);
  for (let i = governor + 1; i < subject; i += 1) if (!emptyWords.has(tokens[i].w)) return true;
  return false;
}

function matrixStateTokenAfter(tokens, start) {
  let sawEmbeddedPredicate = false;
  for (let i = start + 1; i < tokens.length; i += 1) {
    const w = tokens[i].w;
    if ((POSITIVE_STATE.has(w) || NEGATIVE_STATE.has(w)) && sawEmbeddedPredicate) {
      let groupStart = i;
      while (groupStart - 1 > start) {
        const before = tokens[groupStart - 1].w;
        if (!EMBEDDED_FINITE_WORDS.has(before) && !['not', 'never', 'no', ...NEED_INTERVENING_ADVERBS].includes(before)) break;
        groupStart -= 1;
      }
      return groupStart;
    }
    if (EMBEDDED_FINITE_WORDS.has(w) || ACTION_WORDS.has(w) || EMBEDDED_PAST_PARTICIPLES.has(w)) sawEmbeddedPredicate = true;
  }
  return -1;
}

function plausibleRelativeAntecedent(tokens, markerIndex) {
  if (markerIndex <= 0) return false;
  const previous = tokens[markerIndex - 1].w;
  return !EMBEDDED_FINITE_WORDS.has(previous)
    && !polarityGovernorWord(previous)
    && !INSTRUCTION_NEED_FUNCTION_WORDS.has(previous)
    && !COMPLEMENT_DETERMINER_WORDS.has(previous);
}

function conditionalRelativeSpan(tokens, normalized) {
  for (let i = 0; i < tokens.length; i += 1) {
    if (!RELATIVE_MARKERS.has(tokens[i].w) || complementThatAt(tokens, i) || !explicitRelativeHasPredicate(tokens, i)
      || !plausibleRelativeAntecedent(tokens, i)) continue;
    return [tokens[i].start, normalized.length];
  }
  return null;
}

function matrixClauseParts(text, { conditional = false } = {}) {
  const { normalized, tokens } = polarityTokensWithOffsets(text);
  const complementStart = directiveComplementStart(tokens);
  if (complementStart >= 0) return { matrixText: normalized.slice(complementStart), embeddedText: '', complement: true };
  let span = null;
  for (let i = 0; i < tokens.length; i += 1) {
    const w = tokens[i].w;
    if (RELATIVE_MARKERS.has(w) && !complementThatAt(tokens, i) && explicitRelativeHasPredicate(tokens, i)) {
      if (governorBefore(tokens, i) >= 0) span = [tokens[i].start, normalized.length];
      else {
        const matrixStart = matrixStateTokenAfter(tokens, i);
        if (matrixStart >= 0) span = [tokens[i].start, tokens[matrixStart].start];
      }
      if (span) break;
    }
    if (EMBEDDED_ZERO_SUBJECTS.has(w) && embeddedPredicateAt(tokens, i)) {
      const governor = governorBefore(tokens, i);
      if (governor >= 0 && governedObjectBetween(tokens, governor, i)) {
        span = [tokens[i].start, normalized.length];
        break;
      }
      if (i > 0 && !INSTRUCTION_NEED_FUNCTION_WORDS.has(tokens[i - 1].w)) {
        const matrixStart = matrixStateTokenAfter(tokens, i);
        if (matrixStart >= 0) {
          span = [tokens[i].start, tokens[matrixStart].start];
          break;
        }
      }
    }
  }
  if (!span && conditional) span = conditionalRelativeSpan(tokens, normalized);
  return {
    matrixText: span ? `${normalized.slice(0, span[0])} ${normalized.slice(span[1])}` : normalized,
    embeddedText: span ? normalized.slice(span[0], span[1]) : ''
  };
}

function matrixInstructionPolarityFromParts(parts) {
  let matrix = instructionPolarityCore(parts.matrixText);
  if (parts.complement && !matrix.positive && !matrix.negative) {
    matrix = conditionalFiniteNegative(parts.matrixText) ? { positive: false, negative: true } : { positive: true, negative: false };
  }
  return {
    matrix,
    embedded: instructionPolarityCore(parts.embeddedText)
  };
}

function singlePolarityValue(polarity) {
  if (!polarity) return null;
  if (polarity.negative && !polarity.positive) return 'negative';
  if (polarity.positive && !polarity.negative) return 'positive';
  return null;
}

function controlledYetPolarity(text) {
  YET_COMPLEMENT_SEQUENCE_RE.lastIndex = 0;
  let m;
  while ((m = YET_COMPLEMENT_SEQUENCE_RE.exec(text)) !== null) {
    const before = text.slice(0, m.index);
    if (!YET_INFINITIVE_PREDICATE_BEFORE_RE.test(before)) continue;
    const matrix = instructionPolarity(before);
    if (matrix.negative && !matrix.positive) return 'negative';
    if (matrix.positive && !matrix.negative) return 'positive';
  }
  return null;
}

const EMBEDDED_NEGATION_COPULAS = new Set(['is', 'are', 'was', 'were', 'be', 'been', 'being']);
const EMBEDDED_NEGATION_COPULA_CONTRACTIONS = new Set(["isn't", 'isnt', "aren't", 'arent', "wasn't", 'wasnt', "weren't", 'werent']);
const EMBEDDED_NEGATION_ADVERBS = new Set([...NEED_INTERVENING_ADVERBS, 'fully', 'officially', 'strictly', 'necessarily', 'yet']);
const EMBEDDED_ATTRIBUTE_DETERMINERS = new Set(['a', 'an', 'the', 'this', 'that', 'these', 'those']);
const EMBEDDED_ATTRIBUTE_SCAN_STOP = new Set([
  'about', 'after', 'at', 'because', 'before', 'by', 'for', 'from', 'in', 'into', 'of', 'on', 'through', 'to', 'under', 'until', 'with', 'without',
  'am', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'do', 'does', 'did', 'have', 'has', 'had', 'must', 'should', 'shall', 'may', 'might',
  'can', 'could', 'will', 'would'
]);

function embeddedAttributeCandidate(w) {
  return POLARITY_PURE_ADJECTIVES.has(w) || EMBEDDED_PAST_PARTICIPLES.has(w)
    || /(?:ed|en|able|ible|al|ic|ive|ous|ary|ory|ate|ile)$/.test(w);
}

function embeddedCopulaNegationEnd(words, index) {
  if (EMBEDDED_NEGATION_COPULA_CONTRACTIONS.has(words[index])) return index + 1;
  if (!EMBEDDED_NEGATION_COPULAS.has(words[index])) return -1;
  let end = index + 1;
  while (EMBEDDED_NEGATION_ADVERBS.has(words[end])) end += 1;
  return ['not', 'never'].includes(words[end]) ? end + 1 : -1;
}

function embeddedAttributeHasFollowingContent(words, index, end) {
  for (let i = index + 1; i < end; i += 1) {
    const w = words[i];
    if (EMBEDDED_NEGATION_ADVERBS.has(w) || EMBEDDED_ATTRIBUTE_DETERMINERS.has(w) || w === 'and' || w === 'or') continue;
    if (EMBEDDED_ATTRIBUTE_SCAN_STOP.has(w)) return false;
    return true;
  }
  return false;
}

function embeddedNegatedAttributeKeys(text) {
  const surfaces = wordSurfacesOf(text);
  const words = surfaces.map((w) => w.toLowerCase());
  const out = new Set();
  for (let i = 0; i < words.length; i += 1) {
    let start = embeddedCopulaNegationEnd(words, i);
    if (start < 0) continue;
    while (EMBEDDED_NEGATION_ADVERBS.has(words[start])) start += 1;
    const end = Math.min(words.length, start + 6);
    let sawDeterminer = false;
    for (let j = start; j < end; j += 1) {
      const w = words[j];
      if (EMBEDDED_ATTRIBUTE_DETERMINERS.has(w)) {
        sawDeterminer = true;
        continue;
      }
      if (EMBEDDED_NEGATION_ADVERBS.has(w) || w === 'and' || w === 'or') continue;
      if (EMBEDDED_ATTRIBUTE_SCAN_STOP.has(w)) break;
      if (!embeddedAttributeCandidate(w)) break;
      if (!sawDeterminer || embeddedAttributeHasFollowingContent(words, j, end)) out.add(polarityWordKey(w, surfaces[j]));
    }
  }
  return out;
}

function matrixTokenLocallyNegated(words, index) {
  const prev = words[index - 1];
  const before = words[index - 2];
  if (['not', 'never', 'no', 'non'].includes(prev) || EMBEDDED_NEGATION_COPULA_CONTRACTIONS.has(prev)) return true;
  return EMBEDDED_NEGATION_ADVERBS.has(prev)
    && (['not', 'never', 'no', 'non'].includes(before) || EMBEDDED_NEGATION_COPULA_CONTRACTIONS.has(before));
}

function matrixAffirmativeTokenKeys(text) {
  const surfaces = wordSurfacesOf(text);
  const words = surfaces.map((w) => w.toLowerCase());
  const affirmative = new Set();
  for (let i = 0; i < words.length; i += 1) {
    if (!matrixTokenLocallyNegated(words, i)) affirmative.add(polarityWordKey(words[i], surfaces[i]));
  }
  return affirmative;
}

const POLARITY_MATCH_STOP = new Set([
  ...ACTION_WORDS, ...NEGATIVE_STATE, ...POSITIVE_STATE,
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'but', 'by', 'can', 'cannot', "can't", 'cant', 'could', 'did', 'do', 'does', "don't", 'dont',
  "isn't", 'isnt', "aren't", 'arent', "wasn't", 'wasnt', "weren't", 'werent', "doesn't", 'doesnt', "didn't", 'didnt', "haven't", 'havent',
  "hasn't", 'hasnt', "hadn't", 'hadnt', "won't", 'wont', "wouldn't", 'wouldnt', "shouldn't", 'shouldnt', "couldn't", 'couldnt', "mustn't", 'mustnt',
  "needn't", 'neednt', "shan't", 'shant', "ain't", 'aint',
  'for', 'from', 'had', 'has', 'have', 'here', 'if', 'in', 'into', 'is', 'it', 'its', 'may', 'must', 'never', 'no', 'not', 'of', 'on', 'or',
  'please', 'shall', 'should', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'to', 'until',
  'was', 'we', 'were', 'will', 'with', 'would', 'you', 'your', 'yours', 'student', 'students', 'family', 'families', 'parent', 'parents', 'guardian',
  'guardians', 'child', 'children', 'people', 'person', 'staff', 'online', 'today', 'need', 'needs',
  'yet', 'really', 'quite', 'still', 'even', 'just', 'already', 'currently', 'officially', 'actually', 'truly', 'fully',
  'any', 'all', 'every', 'each', 'either', 'neither',
  'cualquier', 'cualesquiera', 'ningun', 'ninguno', 'ninguna', 'todo', 'todos', 'toda', 'todas',
  'al', 'con', 'de', 'del', 'el', 'en', 'es', 'esta', 'estan', 'este', 'hacer', 'hasta', 'la', 'las', 'los', 'mi', 'no', 'o', 'para', 'pero',
  'por', 'que', 'se', 'sin', 'son', 'su', 'sus', 'tu', 'tus', 'un', 'una', 'usted', 'ustedes', 'y'
]);
const POLARITY_GENERIC_OBJECT_WORDS = new Set(['application', 'card', 'copy', 'document', 'form', 'id', 'identification', 'paper', 'paperwork', 'record', 'slip',
  'documento', 'formulario', 'solicitud', 'tarjeta']);
const POLARITY_COMPOUND_HEAD_NOUNS = new Set(['permit', 'pass', 'receipt', 'service', 'fee', 'center', 'lab', 'booth', 'desk', 'machine', 'sheet', 'packet',
  'voucher', 'ticket', 'badge', 'label', 'tag', 'kit']);
const POLARITY_MODIFIER_WORDS = new Set(['extra', 'one', 'two', 'three', 'first', 'original', 'signed', 'completed', 'valid', 'current', 'official', 'new', 'old',
  'recent', 'blank', 'printed', 'digital', 'medical', 'federal', 'local', 'photo', 'voter', 'student', 'parent', 'guardian', 'family', 'child', 'staff',
  'school', 'state', 'government', 'paper']);
const POLARITY_PURE_ADJECTIVES = new Set(['extra', 'one', 'two', 'three', 'first', 'signed', 'completed', 'valid', 'current', 'official', 'new', 'old',
  'recent', 'blank', 'printed', 'digital', 'medical', 'federal', 'local']);
const POLARITY_CONTEXTUAL_MODIFIER_WORDS = new Set(['student', 'students', 'parent', 'parents', 'guardian', 'guardians', 'family', 'families', 'child', 'children', 'staff']);
const POLARITY_POST_NOMINAL_WORDS = new Set([
  'taken', 'made', 'issued', 'dated', 'sent', 'given', 'received', 'attached', 'enclosed', 'uploaded', 'submitted', 'printed', 'signed',
  'showing', 'with', 'from', 'without', 'before', 'after', 'that', 'which'
]);
const POLARITY_POST_NOMINAL_PARTICIPLES = new Set(['showing', 'containing', 'displaying', 'including', 'listing', 'bearing', 'matching', 'lacking', 'missing', 'depicting', 'featuring', 'revealing', 'having', 'carrying', 'holding', 'wearing', 'using', 'stating', 'confirming', 'proving']);
const POLARITY_SYNONYM_MAP = new Map([
  ['additional', 'extra'],
  ['spare', 'extra'],
  ['duplicate', 'extra'],
  ['second', 'extra'],
  ['backup', 'extra'],
  ['supplemental', 'extra'],
  ['supplementary', 'extra'],
  ['excess', 'extra'],
  ['adicional', 'extra'],
  ['adicionale', 'extra'],
  ['duplicado', 'extra'],
  ['duplicada', 'extra'],
  ['repuesto', 'extra'],
  ['picture', 'photo'],
  ['photographic', 'photo'],
  ['foto', 'photo'],
  ['fotografica', 'photo'],
  ['identificacion', 'id'],
  ['identification', 'id'],
  ['electoral', 'voter'],
  ['voting', 'voter'],
  ['escolar', 'student'],
  ['estudiantil', 'student']
]);

const SHORT_FINAL_S_WORDS = new Set(['is', 'as', 'us', 'his', 'was', 'has', 'yes', 'its', 'bus', 'gas', 'use']);

function polarityWordKey(w, surface = w) {
  let stem = w;
  const acronymPlural = surface.length > 2 && /^[A-Z]{2,}s$/.test(surface);
  if ((acronymPlural || w === 'ids') && !SHORT_FINAL_S_WORDS.has(w)) stem = w.slice(0, -1);
  else if (w.length > 4 && w.endsWith('ies')) stem = `${w.slice(0, -3)}y`;
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) stem = w.slice(0, -1);
  return POLARITY_SYNONYM_MAP.get(stem) || stem;
}

function polarityWordEntries(text) {
  const surfaces = wordSurfacesOf(text);
  const rawWords = surfaces.map((w) => w.toLowerCase());
  const words = rawWords.map((w, index) => polarityWordKey(w, surfaces[index]));
  const entries = words.map((w, index) => ({
    w, rawW: rawWords[index], index, next: words[index + 1], rawNext: rawWords[index + 1], nextNext: words[index + 2], rawNextNext: rawWords[index + 2]
  }));
  return entries.filter(({ w, index }) => {
    if ((w.length > 2 || w === 'id' || w === 'po') && !POLARITY_MATCH_STOP.has(w)) return true;
    if (!POLARITY_CONTEXTUAL_MODIFIER_WORDS.has(w)) return false;
    return Boolean(words[index + 1] && POLARITY_GENERIC_OBJECT_WORDS.has(words[index + 1]));
  });
}

function polarityContentWords(text) {
  return new Set(polarityWordEntries(text).map(({ w }) => w));
}

function polarityFollowingWordCanBeNoun(next, rawNext = next, nextNext, rawNextNext, rawW, w) {
  if (!next || POLARITY_MATCH_STOP.has(next)) return false;
  const raw = rawNext || next;
  if (POLARITY_POST_NOMINAL_WORDS.has(raw) || POLARITY_POST_NOMINAL_PARTICIPLES.has(raw)) return false;
  if (raw.endsWith('ing')) {
    const isPlural = rawW.length > 3 && rawW.endsWith('s') && !rawW.endsWith('ss');
    if (isPlural) return false;
    return Boolean(nextNext && !POLARITY_MATCH_STOP.has(nextNext) && !POLARITY_POST_NOMINAL_WORDS.has(rawNextNext) && !POLARITY_POST_NOMINAL_PARTICIPLES.has(rawNextNext)
      && (POLARITY_GENERIC_OBJECT_WORDS.has(nextNext) || POLARITY_COMPOUND_HEAD_NOUNS.has(nextNext)));
  }
  return true;
}

function polarityHeadWords(text) {
  const out = new Set();
  for (const { w, rawW, next, rawNext, nextNext, rawNextNext } of polarityWordEntries(text)) {
    if (!POLARITY_MODIFIER_WORDS.has(w)) {
      out.add(w);
      continue;
    }
    if (!POLARITY_PURE_ADJECTIVES.has(w) && !polarityFollowingWordCanBeNoun(next, rawNext, nextNext, rawNextNext, rawW, w)) out.add(w);
  }
  return out;
}

function polarityRelated(claimText, clauseText) {
  const claimWords = polarityContentWords(claimText);
  const clauseWords = polarityContentWords(clauseText);
  const overlap = [...claimWords].filter((w) => clauseWords.has(w));
  const claimHeads = polarityHeadWords(claimText);
  const clauseHeads = polarityHeadWords(clauseText);
  const objectOverlap = overlap.filter((w) => claimHeads.has(w) && clauseHeads.has(w));
  if (!objectOverlap.length) return false;
  const specificObjectOverlap = objectOverlap.filter((w) => !POLARITY_GENERIC_OBJECT_WORDS.has(w));
  if (specificObjectOverlap.length > 0) return true;
  const claimQualifiers = [...claimWords].filter((w) => !POLARITY_GENERIC_OBJECT_WORDS.has(w));
  const clauseQualifiers = [...clauseWords].filter((w) => !POLARITY_GENERIC_OBJECT_WORDS.has(w));
  if (claimQualifiers.length > 0 && clauseQualifiers.length > 0) {
    return claimQualifiers.some((w) => clauseQualifiers.includes(w));
  }
  return overlap.length > 1 || (claimWords.size === 1 && clauseWords.size === 1) || clauseQualifiers.length === 0;
}

const CONDITIONAL_NEGATIVE_CONTRACTIONS = new Set([
  "don't", 'dont', "doesn't", 'doesnt', "didn't", 'didnt', "isn't", 'isnt', "aren't", 'arent', "wasn't", 'wasnt', "weren't", 'werent',
  "haven't", 'havent', "hasn't", 'hasnt', "hadn't", 'hadnt', "won't", 'wont', "wouldn't", 'wouldnt', "shouldn't", 'shouldnt',
  "couldn't", 'couldnt', "can't", 'cant', 'cannot', "mustn't", 'mustnt', "needn't", 'neednt', "shan't", 'shant', "ain't", 'aint'
]);
const CONDITIONAL_CONTENT_STOP = new Set([
  ...CONDITIONAL_NEGATIVE_CONTRACTIONS,
  'a', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'been', 'being', 'but', 'by', 'can', 'could', 'did', 'do', 'does', 'for', 'from',
  'had', 'has', 'have', 'he', 'her', 'here', 'hers', 'him', 'his', 'i', 'if', 'in', 'into', 'is', 'it', 'its', 'may', 'me', 'might',
  'must', 'my', 'never', 'no', 'not', 'of', 'on', 'or', 'our', 'ours', 'shall', 'she', 'should', 'so', 'than', 'that', 'the', 'their',
  'theirs', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'to', 'unless', 'until', 'us', 'was', 'we', 'were',
  'which', 'while', 'who', 'whom', 'whose', 'will', 'with', 'without', 'would', 'yet', 'you', 'your', 'yours'
]);

function conditionalFiniteNegative(text) {
  const words = wordsOf(text);
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    if (CONDITIONAL_NEGATIVE_CONTRACTIONS.has(w) || w === 'not' || w === 'never') return true;
    if (w === 'no' && !['later', 'longer'].includes(words[i + 1])) return true;
  }
  return false;
}

function conditionalRawTokenList(text) {
  const surfaces = wordSurfacesOf(text);
  const tokens = surfaces.map((surface) => polarityWordKey(surface.toLowerCase(), surface));
  if (tokens[0] === 'if' || tokens[0] === 'unless') tokens.shift();
  return tokens;
}

function conditionalExactKey(text) {
  return conditionalRawTokenList(text).join(' ');
}

function conditionalContentWords(text) {
  const surfaces = wordSurfacesOf(text);
  const out = new Set();
  for (const surface of surfaces) {
    const w = surface.toLowerCase();
    if (!CONDITIONAL_CONTENT_STOP.has(w)) out.add(polarityWordKey(w, surface));
  }
  if (out.size) return out;
  return new Set(conditionalRawTokenList(text));
}

function conditionalMatchStats(claimText, sourceText) {
  const claimWords = conditionalContentWords(claimText);
  const sourceWords = conditionalContentWords(sourceText);
  const overlap = [...claimWords].filter((w) => sourceWords.has(w)).length;
  const claimKey = conditionalExactKey(claimText);
  const sourceKey = conditionalExactKey(sourceText);
  return {
    overlap,
    exact: Boolean(claimKey && claimKey === sourceKey),
    subset: claimWords.size > 0 && [...claimWords].every((w) => sourceWords.has(w))
  };
}

function conditionalConditionAligned(claimText, sourceText) {
  const stats = conditionalMatchStats(claimText, sourceText);
  return stats.exact || stats.subset;
}

function conditionalContentRelated(a, b) {
  const aWords = conditionalContentWords(a);
  const bWords = conditionalContentWords(b);
  return [...aWords].some((w) => bWords.has(w));
}

function scopedClauses(text) {
  if (typeof text !== 'string' || !text) return [];
  const sentences = splitSentences(text);
  const ranges = sentences.length ? sentences : [{ text, start: 0, end: text.length }];
  return ranges.flatMap((sentence, sentenceIndex) => {
    const clauses = splitClauses(sentence.text).map((c) => {
      const raw = instructionPolarity(c.text);
      const isCondition = c.boundary === 'if' || c.boundary === 'unless';
      const matrixParts = matrixClauseParts(c.text, { conditional: isCondition });
      const matrixPolarity = matrixInstructionPolarityFromParts(matrixParts);
      const matrixRaw = matrixPolarity.matrix;
      const embeddedRaw = matrixPolarity.embedded;
      const localPolarity = controlledYetPolarity(c.text) || singlePolarityValue(matrixRaw) || singlePolarityValue(raw);
      const embeddedText = matrixParts.embeddedText.trim();
      const localNegative = isCondition ? conditionalFiniteNegative(matrixParts.matrixText) : null;
      const matrixAffirmativeTokens = matrixAffirmativeTokenKeys(matrixParts.matrixText);
      return {
        ...c,
        start: sentence.start + c.start,
        end: sentence.start + c.end,
        raw,
        matrixRaw,
        embeddedRaw,
        embeddedText,
        embeddedNegative: isCondition && embeddedText ? conditionalFiniteNegative(embeddedText) : null,
        embeddedNegatedAttributes: embeddedNegatedAttributeKeys(matrixParts.embeddedText),
        embeddedPolarity: singlePolarityValue(embeddedRaw),
        localPolarity,
        role: isCondition ? 'condition' : 'main',
        conditionType: isCondition ? c.boundary : null,
        effectiveConditionNegative: isCondition && localNegative !== null ? (c.boundary === 'unless' ? !localNegative : localNegative) : null,
        matrixAffirmativeTokens,
        sentenceIndex
      };
    });
    const sameSegment = (a, b) => (a.segmentId ?? 0) === (b.segmentId ?? 0);
    const attachedMainPolarity = (index) => {
      const current = clauses[index];
      const before = clauses.slice(0, index).some((c) => sameSegment(c, current) && c.role === 'main');
      const indexes = [];
      if (before) {
        for (let i = index - 1; i >= 0 && sameSegment(clauses[i], current); i -= 1) indexes.push(i);
      } else {
        for (let i = index + 1; i < clauses.length && sameSegment(clauses[i], current); i += 1) indexes.push(i);
      }
      for (const i of indexes) if (clauses[i].role === 'main') return clauses[i].localPolarity;
      return null;
    };
    let inherited = null;
    return clauses.map((c, index) => {
      if (index === 0 || !sameSegment(clauses[index - 1], c)) inherited = null;
      const priorInherited = inherited;
      const own = c.localPolarity;
      const attached = c.role === 'condition' ? attachedMainPolarity(index) : null;
      if (c.boundary === 'contrast') inherited = null;
      else if (c.boundary === 'if') inherited = !own && (priorInherited === 'negative' || attached === 'negative') ? 'negative' : null;
      const negativeUnless = c.conditionType === 'unless' && (attached === 'negative' || (!attached && inherited === 'negative'));
      const polarity = negativeUnless ? 'negative' : own || inherited;
      if (!negativeUnless && own) inherited = own;
      else if (!negativeUnless && c.raw.positive && c.raw.negative) inherited = null;
      return { ...c, polarity };
    });
  });
}

// True when the words being claimed belong to a clause that prohibits or excuses them. Neutral
// continuation clauses inherit the preceding polarity, so "do not bring the form and the card"
// keeps both objects in the prohibition.
export function negativePolarityMention(mentionText, citedText) {
  return scopedClauses(citedText).some((c) => c.polarity === 'negative' && polarityRelated(mentionText, c.text));
}

function relatedPolarityConflict(polarity, related) {
  const positive = related.some((c) => c.polarity === 'positive');
  const negative = related.some((c) => c.polarity === 'negative');
  return (polarity === 'positive' && negative && !positive) || (polarity === 'negative' && positive && !negative);
}

function actionWordsOf(text) {
  return wordsOf(text).filter((w) => ACTION_WORDS.has(w));
}

function polarityValuesCompatible(a, b) {
  return !a || !b || a === b;
}

function polarityValuesOpposite(a, b) {
  return Boolean(a && b && a !== b);
}

function clausePolarityValue(clause) {
  return clause.localPolarity || clause.polarity || null;
}

function localPolarityCompatible(a, b) {
  return polarityValuesCompatible(a.localPolarity || a.polarity, b.localPolarity || b.polarity);
}

function supportingRoleMatch(cc, sc) {
  if (sc.role !== cc.role) return false;
  if (cc.role === 'condition') {
    if (cc.effectiveConditionNegative !== null && sc.effectiveConditionNegative !== null
      && cc.effectiveConditionNegative !== sc.effectiveConditionNegative) return false;
    if (!conditionalConditionAligned(cc.text, sc.text)) return false;
  }
  return localPolarityCompatible(cc, sc);
}

function embeddedNegatedMatrixConflict(a, b) {
  for (const token of a.embeddedNegatedAttributes || []) {
    if (b.matrixAffirmativeTokens?.has(token)) return true;
  }
  for (const token of b.embeddedNegatedAttributes || []) {
    if (a.matrixAffirmativeTokens?.has(token)) return true;
  }
  return false;
}

function embeddedPolarityCompatible(a, b) {
  if (embeddedNegatedMatrixConflict(a, b)) return false;
  if (a.embeddedPolarity && b.embeddedPolarity && a.embeddedPolarity !== b.embeddedPolarity) return false;
  if (a.embeddedText && b.embeddedText && a.embeddedNegative !== null && b.embeddedNegative !== null
    && a.embeddedNegative !== b.embeddedNegative) return false;
  return true;
}

function supportingStructuralMatch(cc, sc) {
  return supportingRoleMatch(cc, sc) && embeddedPolarityCompatible(cc, sc);
}

function hardConditionalBoundary(clause) {
  return clause.boundary === ';' || clause.boundary === 'contrast';
}

function andSeparatesConditionalStatements(clauses, index) {
  let leftHasCondition = false;
  for (let i = index - 1; i >= 0; i -= 1) {
    if (clauses[i].role === 'condition') leftHasCondition = true;
    if (hardConditionalBoundary(clauses[i])) break;
  }
  let rightHasCondition = false;
  for (let i = index; i < clauses.length; i += 1) {
    if (i > index && hardConditionalBoundary(clauses[i])) break;
    if (clauses[i].role === 'condition') rightHasCondition = true;
  }
  return leftHasCondition && rightHasCondition;
}

function conditionalBranchPairs(clauses) {
  const bySentence = new Map();
  for (const clause of clauses) {
    const key = `${clause.sentenceIndex ?? 0}:${clause.segmentId ?? 0}`;
    if (!bySentence.has(key)) bySentence.set(key, []);
    bySentence.get(key).push(clause);
  }
  const pairs = [];
  for (const sentenceClauses of bySentence.values()) {
    const groups = [];
    for (let i = 0; i < sentenceClauses.length; i += 1) {
      const clause = sentenceClauses[i];
      const startsGroup = i === 0 || hardConditionalBoundary(clause)
        || (clause.boundary === 'and' && andSeparatesConditionalStatements(sentenceClauses, i));
      if (startsGroup) groups.push([]);
      groups[groups.length - 1].push(clause);
    }
    for (const group of groups) {
      for (let i = 0; i < group.length; i += 1) {
        if (group[i].role !== 'condition') continue;
        let main = null;
        for (let j = i - 1; j >= 0; j -= 1) {
          if (group[j].role === 'main') {
            main = group[j];
            break;
          }
        }
        if (!main) {
          for (let j = i + 1; j < group.length; j += 1) {
            if (group[j].role === 'main') {
              main = group[j];
              break;
            }
          }
        }
        if (main) pairs.push({ main, condition: group[i] });
      }
    }
  }
  return pairs;
}

function conditionalPartRelated(cc, sc) {
  if (cc.role === 'condition' && sc.role === 'condition') {
    return polarityRelated(cc.text, sc.text) || conditionalContentRelated(cc.text, sc.text);
  }
  return polarityRelated(cc.text, sc.text);
}

function conditionalPairSupports(claimPair, sourcePair) {
  return conditionalPartRelated(claimPair.main, sourcePair.main)
    && conditionalPartRelated(claimPair.condition, sourcePair.condition)
    && supportingStructuralMatch(claimPair.main, sourcePair.main)
    && supportingStructuralMatch(claimPair.condition, sourcePair.condition);
}

function conditionalBranchConflict(claimClauses, sourceClauses) {
  const claimPairs = conditionalBranchPairs(claimClauses);
  const sourcePairs = conditionalBranchPairs(sourceClauses);
  if (!claimPairs.length || !sourcePairs.length) return false;
  for (const claimPair of claimPairs) {
    const claimMainPolarity = clausePolarityValue(claimPair.main);
    const candidates = sourcePairs.map((sourcePair) => ({
      sourcePair,
      stats: conditionalMatchStats(claimPair.condition.text, sourcePair.condition.text),
      mainRelated: conditionalPartRelated(claimPair.main, sourcePair.main),
      supported: conditionalPairSupports(claimPair, sourcePair)
    }));
    const oppositeToClaim = (candidate) => polarityValuesOpposite(claimMainPolarity, clausePolarityValue(candidate.sourcePair.main));
    const sameEffectiveCase = (candidate) => claimPair.condition.effectiveConditionNegative === candidate.sourcePair.condition.effectiveConditionNegative;
    if (candidates.some((candidate) => candidate.mainRelated && candidate.stats.exact && sameEffectiveCase(candidate) && oppositeToClaim(candidate))) return true;
    const supported = candidates.filter((candidate) => candidate.supported);
    if (supported.length) {
      const bestSupportedOverlap = Math.max(...supported.map((candidate) => candidate.stats.overlap));
      const higherOpposite = candidates.some((candidate) => candidate.mainRelated && !candidate.supported
        && candidate.stats.overlap > bestSupportedOverlap && sameEffectiveCase(candidate) && oppositeToClaim(candidate));
      if (!higherOpposite) continue;
      return true;
    }
    const partlyRelated = sourcePairs.some((sourcePair) => conditionalPartRelated(claimPair.main, sourcePair.main)
      || conditionalPartRelated(claimPair.condition, sourcePair.condition));
    if (partlyRelated) return true;
  }
  return false;
}

function structuralRoleConflict(cc, sourceClauses) {
  const related = sourceClauses.filter((sc) => polarityRelated(cc.text, sc.text)
    || (cc.role === 'condition' && sc.role === 'condition' && conditionalContentRelated(cc.text, sc.text)));
  if (!related.length) return false;
  if (cc.role === 'condition') {
    const conditions = related.filter((sc) => sc.role === 'condition');
    if (conditions.length) {
      const supported = conditions.some((sc) => supportingStructuralMatch(cc, sc));
      const mismatched = conditions.some((sc) => !supportingStructuralMatch(cc, sc));
      if (!supported && mismatched) return true;
    }
  }
  const embeddedMismatches = related.filter((sc) => sc.role === cc.role && !embeddedPolarityCompatible(cc, sc));
  if (embeddedMismatches.length && !related.some((sc) => supportingStructuralMatch(cc, sc))) return true;
  const roleMismatches = related.filter((sc) => sc.role !== cc.role && cc.localPolarity && sc.localPolarity);
  if (!roleMismatches.length) return false;
  return !related.some((sc) => supportingStructuralMatch(cc, sc));
}

export function polarityConflict(claimText, citedText) {
  const claimClauses = scopedClauses(claimText);
  const sourceClauses = scopedClauses(citedText);
  const source = instructionPolarity(citedText);
  const sourcePositive = source.positive && !source.negative;
  const sourceNegative = source.negative && !source.positive;
  if (conditionalBranchConflict(claimClauses, sourceClauses)) return true;
  for (const cc of claimClauses) {
    if (structuralRoleConflict(cc, sourceClauses)) return true;
    const polarities = cc.polarity ? [cc.polarity] : [];
    for (const polarity of polarities) {
      let related = sourceClauses.filter((sc) => polarityRelated(cc.text, sc.text));
      if (related.some((c) => c.polarity === 'positive') && related.some((c) => c.polarity === 'negative')) {
        const claimActions = new Set(actionWordsOf(cc.text));
        if (claimActions.size > 0) {
          const narrowed = related.filter((sc) => actionWordsOf(sc.text).some((a) => claimActions.has(a)));
          if (narrowed.length > 0) related = narrowed;
        }
      }
      if (related.length) {
        if (relatedPolarityConflict(polarity, related)) return true;
      } else if ((sourceNegative && polarity === 'positive') || (sourcePositive && polarity === 'negative')) {
        return true;
      }
    }
  }
  return false;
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
  if (!includesNormalizedQuote(normalizeForMatch(cited.text), nq)) {
    const hits = sentences.filter((s) => includesNormalizedQuote(normalizeForMatch(s.text), nq));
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
  const sourceText = cited.map((s) => s.text).join('\n');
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
      const cited = r.ok ? sentences.find((s) => s.n === r.source) : null;
      const prohibitedDocument = section === 'documents' && cited && negativePolarityMention(item.text, cited.text);
      if (r.ok && !prohibitedDocument) verified[section].push({ ...item, text: item.text.trim(), source: r.source, corrected: r.corrected });
      else unverified.push({ section, text: typeof item?.text === 'string' ? item.text : '', reason: prohibitedDocument ? 'polarity-conflict' : r.reason, token: r.token });
    }
  }
  return { verified, unverified };
}

export const GROUNDING_REASONS = [
  'malformed', 'empty-text', 'quote-missing', 'quote-too-short', 'quote-not-in-source', 'bad-source-index', 'no-source', 'token-not-in-source', 'polarity-conflict'
];
