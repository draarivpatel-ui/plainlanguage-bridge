// Client-side personal-detail scan and redaction gate.
//
// Runs before any analysis. It finds emails, phone numbers, dates of birth, student or account IDs,
// street addresses and labelled names, and sorts each finding into "personal" (redact by default) or
// "public" (an office phone, a clinic address or a help-desk email that the reader needs to act).
// Every pattern is bounded so a very long or hostile paste finishes in linear time.

export const REDACTION_TOKENS = Object.freeze({
  email: '[REDACTED_EMAIL]',
  phone: '[REDACTED_PHONE]',
  id: '[REDACTED_ID]',
  address: '[REDACTED_ADDRESS]',
  dob: '[REDACTED_DOB]',
  name: '[REDACTED_NAME]'
});

export const PII_TYPES = Object.freeze(Object.keys(REDACTION_TOKENS));

const PRIORITY = { dob: 6, id: 5, name: 4, email: 3, address: 2, phone: 1 };

const ci = (word) => word.replace(/[a-z]/g, (c) => `[${c.toUpperCase()}${c}]`);

const EMAIL_RE = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,4}\.[A-Za-z]{2,24}/g;
const PHONE_RE = /(?<![\d/-])(?:\+?1[\s.-]?)?(?:\(\d{3}\)\s?|\d{3}[\s.-])\d{3}[\s.-]\d{4}(?![\d/-])/g;
const SSN_RE = /(?<![\d-])\d{3}-\d{2}-\d{4}(?![\d-])/g;
const LABELLED_ID_RE = /\b(?:student\s+(?:id|number|no\.?)|id\s*(?:#|number|no\.?)?|account\s*(?:#|number|no\.?)?|case\s*(?:#|number|no\.?)|lunch\s*(?:pin|number|account)|pin|member\s*(?:#|number|id))\s*[:#]?\s*([A-Za-z]{0,3}\d[0-9A-Za-z-]{3,19})\b/gi;
const LONG_DIGITS_RE = /(?<![\d/.:$-])\d{7,12}(?![\d/:-])/g;
const DATE_PART = String.raw`(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]{0,6}\.?\s+\d{1,2},?\s+\d{4})`;
const DOB_RE = new RegExp(String.raw`\b(?:dob|d\.o\.b\.?|date\s+of\s+birth|birth\s*date|born(?:\s+on)?|fecha\s+de\s+nacimiento)\s*[:-]?\s*(${DATE_PART})`, 'gi');
const STREET_SUFFIX = 'Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Parkway|Pkwy|Circle|Cir|Trail|Trl|Terrace|Highway|Hwy|Loop';
const ADDRESS_RE = new RegExp(String.raw`\b\d{1,6}\s+(?:[A-Z][A-Za-z'-]{0,20}\.?\s+){1,4}(?:${STREET_SUFFIX})\b\.?(?:,?\s+(?:Apt|Apartment|Unit|Suite|Ste|#)\.?\s*[A-Za-z0-9-]{1,6})?`, 'g');
const NAME_LABEL = [`${ci('student')}(?:'s)?\\s+${ci('name')}\\s*:`, `${ci('child')}(?:'s)?\\s+${ci('name')}\\s*:`, `${ci('parent')}(?:/${ci('guardian')})?\\s+${ci('name')}\\s*:`,
  `${ci('guardian')}\\s+${ci('name')}\\s*:`, `${ci('name')}\\s*:`, `${ci('student')}\\s*:`, `${ci('parent')}\\s*:`, `${ci('guardian')}\\s*:`, 'Dear', `${ci('nombre')}\\s*:`].join('|');
const NAME_RE = new RegExp(String.raw`(?:^|[^A-Za-z])(?:${NAME_LABEL})[ \t]+([A-Z][a-z'-]{1,20}(?:[ \t]+[A-Z]\.)?[ \t]+[A-Z][a-z'-]{1,24})`, 'g');
const GENERIC_NAME_WORDS = new Set(['parent', 'parents', 'guardian', 'guardians', 'families', 'family', 'student', 'students', 'neighbor', 'neighbors',
  'resident', 'residents', 'community', 'members', 'member', 'friends', 'teen', 'teens', 'applicant', 'applicants', 'office', 'center', 'services',
  'department', 'district', 'library', 'clinic', 'school', 'staff', 'team', 'committee', 'coordinator', 'nurse', 'counselor', 'principal', 'all', 'valued']);

const PUBLIC_CONTEXT = /\b(office|desk|line|hotline|helpline|clinic|library|department|district|center|centre|counsel(?:or|ing)|nurse|registrar|front|main|help|questions?|contact|information|info|enrollment|transportation|nutrition|services|program|coordinator|branch|hall|campus|gym|cafeteria|auditorium|site|location|held|takes place|pick up|picked up|pickup|drop off|yard|works|public|visit|call the|email the|text the)\b/i;
const PERSONAL_CONTEXT = /\b(my|mine|cell|home|mobile|personal|mom|dad|mother|father|son|daughter|child'?s|student'?s|his|her|parent\/guardian name|guardian name|emergency contact|dob|born|lives at|resides)\b/i;
const PUBLIC_EMAIL_LOCAL = /^(info|office|help|helpdesk|support|registrar|nurse|library|frontdesk|front\.desk|transportation|nutrition|meals|enroll|enrollment|counseling|counselor|admin|contact|questions|events|programs|clinic|scifair|science|courses|registration|teen|youth|resources|prep|ready|safety|health|attendance|noreply|no-reply)[a-z0-9._-]*$/i;

function windowAround(text, start, end, radius = 90) {
  let s = Math.max(0, start - radius);
  let e = Math.min(text.length, end + radius);
  const before = text.lastIndexOf('\n', start - 1);
  if (before >= s) s = before + 1;
  const after = text.indexOf('\n', end);
  if (after !== -1 && after < e) e = after;
  return text.slice(s, start) + ' ' + text.slice(end, e);
}

const FORM_FIELD = /^\s*(?:[A-Za-z]+\s+){0,2}(?:phone|telephone|cell|mobile|email|e-mail|address|contact)(?:\s+(?:number|no\.?))?\s*:/i;
const OFFICE_WORDS = /\b(office|desk|clinic|library|department|district|center|centre|services|counsel\w*|nurse|registrar|hotline|helpline)\b/i;

function lineOf(text, start) {
  const s = text.lastIndexOf('\n', start - 1) + 1;
  const e = text.indexOf('\n', start);
  return text.slice(s, e === -1 ? text.length : e);
}

function classify(text, type, start, end, value) {
  if (type === 'dob' || type === 'id' || type === 'name') return 'personal';
  const line = lineOf(text, start);
  // A filled-in form field ("Contact phone: ...") is personal unless the line names an office.
  if (FORM_FIELD.test(line) && !OFFICE_WORDS.test(line)) return 'personal';
  const ctx = windowAround(text, start, end);
  if (PERSONAL_CONTEXT.test(ctx)) return 'personal';
  if (type === 'email') {
    const local = value.split('@')[0];
    if (PUBLIC_EMAIL_LOCAL.test(local)) return 'public';
    return PUBLIC_CONTEXT.test(ctx) && !/[._]/.test(local) ? 'public' : 'personal';
  }
  return PUBLIC_CONTEXT.test(ctx) ? 'public' : 'personal';
}

function collect(re, text, type, group = 0, out = []) {
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) { re.lastIndex += 1; continue; }
    const value = m[group];
    const start = group === 0 ? m.index : m.index + m[0].lastIndexOf(value);
    out.push({ type, start, end: start + value.length, value });
  }
  return out;
}

function nameIsGeneric(value) {
  return value.split(/\s+/).some((w) => GENERIC_NAME_WORDS.has(w.replace(/[^A-Za-z]/g, '').toLowerCase()));
}

// Find personal details. Overlapping matches keep the higher-priority type, then the longer span.
export function scanPII(text) {
  const empty = { findings: [], counts: Object.fromEntries(PII_TYPES.map((t) => [t, 0])), personalCount: 0, publicCount: 0 };
  if (typeof text !== 'string' || !text) return empty;
  const raw = [];
  collect(EMAIL_RE, text, 'email', 0, raw);
  collect(DOB_RE, text, 'dob', 1, raw);
  collect(SSN_RE, text, 'id', 0, raw);
  collect(LABELLED_ID_RE, text, 'id', 1, raw);
  collect(PHONE_RE, text, 'phone', 0, raw);
  collect(LONG_DIGITS_RE, text, 'id', 0, raw);
  collect(ADDRESS_RE, text, 'address', 0, raw);
  for (const f of collect(NAME_RE, text, 'name', 1)) if (!nameIsGeneric(f.value)) raw.push(f);
  raw.sort((a, b) => (PRIORITY[b.type] - PRIORITY[a.type]) || ((b.end - b.start) - (a.end - a.start)) || (a.start - b.start));
  const kept = [];
  for (const f of raw) {
    if (kept.some((k) => f.start < k.end && k.start < f.end)) continue;
    kept.push(f);
  }
  kept.sort((a, b) => a.start - b.start);
  const findings = kept.map((f, i) => ({ id: i, type: f.type, start: f.start, end: f.end, value: f.value, context: classify(text, f.type, f.start, f.end, f.value) }));
  const counts = Object.fromEntries(PII_TYPES.map((t) => [t, findings.filter((f) => f.type === t).length]));
  return {
    findings,
    counts,
    personalCount: findings.filter((f) => f.context === 'personal').length,
    publicCount: findings.filter((f) => f.context === 'public').length
  };
}

// Replace selected findings with their redaction token. By default only "personal" findings are
// replaced; pass a predicate to choose (the page passes the reader's checkbox choices).
export function redactPII(text, findings, select = (f) => f.context === 'personal') {
  if (typeof text !== 'string') return { text: '', redacted: 0, byType: {} };
  const list = (Array.isArray(findings) ? findings : scanPII(text).findings).filter(select).sort((a, b) => b.start - a.start);
  let out = text;
  const byType = {};
  let last = Infinity;
  let redacted = 0;
  for (const f of list) {
    if (f.end > last || f.start < 0 || f.end > text.length || f.start >= f.end) continue;
    out = out.slice(0, f.start) + REDACTION_TOKENS[f.type] + out.slice(f.end);
    byType[f.type] = (byType[f.type] || 0) + 1;
    redacted += 1;
    last = f.start;
  }
  return { text: out, redacted, byType };
}

// Convenience: redact everything personal in one call.
export function redactAllPersonal(text) {
  return redactPII(text, scanPII(text).findings);
}

// A short masked preview so the warning banner can show what was found without repeating it in full.
export function maskValue(finding) {
  const v = String(finding?.value ?? '');
  if (finding?.type === 'email') {
    const [local, domain = ''] = v.split('@');
    return `${local.slice(0, 1)}***@${domain}`;
  }
  if (finding?.type === 'phone' || finding?.type === 'id' || finding?.type === 'dob') {
    const digits = v.replace(/\D/g, '');
    return `***${digits.slice(-2)}`;
  }
  if (finding?.type === 'name') return v.split(/\s+/).map((w) => `${w.slice(0, 1)}.`).join(' ');
  if (finding?.type === 'address') return `${v.split(/\s+/)[0].replace(/\d/g, '#')} ***`;
  return '***';
}
