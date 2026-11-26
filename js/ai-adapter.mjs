// Analysis adapter. Three runtimes, one result shape, one verifier.
//
//   browser   Chrome's built-in on-device model (the Prompt API, `LanguageModel`), only when the browser
//             reports it is available.
//   ollama    A model running on this computer through Ollama, reached only on a loopback address.
//   baseline  The Offline Rule-Based Baseline. No AI model. Always labelled as such.
//
// The mode shown to the reader comes from the result object, never from the control the reader picked.
// A failed or malformed model run returns an error and nothing else: no silent fallback to the baseline.

import { splitSentences, verifyAnalysis, SECTIONS } from './grounding.mjs';
import { extractBaseline, detectMissingInfo } from './baseline-extractor.mjs';
import { scanPII } from './pii-guard.mjs';
import { readingGrade } from './readability.mjs';

export const MODES = Object.freeze({ BROWSER: 'browser', OLLAMA: 'ollama', BASELINE: 'baseline' });
export const OLLAMA_PORT = '11434';
export const OLLAMA_DEFAULT_URL = 'http://127.0.0.1:11434';
export const LOOPBACK_HOSTS = Object.freeze(['127.0.0.1', 'localhost']);
export const MAX_INPUT_CHARS = 20000;
export const MAX_ITEMS_PER_SECTION = 25;
export const MAX_ITEM_CHARS = 700;
export const MODEL_TIMEOUT_MS = 120000;

const MODEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;

export class AnalysisError extends Error {
  constructor(code, detail = '') {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
    this.detail = detail;
  }
}

// ---------- input ----------

export function validateInput(text) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, code: 'empty' };
  if (text.length > MAX_INPUT_CHARS) return { ok: false, code: 'too-long' };
  if (!/[A-Za-zÀ-ɏ]{2}/.test(text)) return { ok: false, code: 'no-words' };
  return { ok: true };
}

// ---------- loopback-only Ollama address ----------

// Accepts only http on 127.0.0.1 or localhost, port 11434 (the same two hosts the page CSP allows), with no credentials, query or
// fragment. Returns the rebuilt base URL so nothing from the raw input reaches fetch.
export function validateOllamaUrl(input) {
  if (typeof input !== 'string') return { ok: false, code: 'bad-url' };
  const raw = input.trim();
  if (!raw || raw.length > 200 || /[\s\\]/.test(raw)) return { ok: false, code: 'bad-url' };
  let u;
  try { u = new URL(raw); } catch { return { ok: false, code: 'bad-url' }; }
  if (u.protocol !== 'http:') return { ok: false, code: 'not-http' };
  if (u.username || u.password) return { ok: false, code: 'credentials' };
  if (!LOOPBACK_HOSTS.includes(u.hostname)) return { ok: false, code: 'not-loopback' };
  if (u.port !== OLLAMA_PORT) return { ok: false, code: 'bad-port' };
  if (u.search || u.hash || !['', '/', '/api', '/api/', '/api/generate'].includes(u.pathname)) return { ok: false, code: 'bad-path' };
  return { ok: true, base: `http://${u.hostname}:${OLLAMA_PORT}` };
}

export function validateModelName(name) {
  return typeof name === 'string' && MODEL_NAME_RE.test(name.trim());
}

// ---------- prompt and schema ----------

const ITEM_SCHEMA = {
  type: 'object',
  properties: { text: { type: 'string' }, source: { type: 'integer' }, quote: { type: 'string' } },
  required: ['text', 'source', 'quote']
};
export const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, sources: { type: 'array', items: { type: 'integer' } } }, required: ['text', 'sources'] } },
    actions: { type: 'array', items: ITEM_SCHEMA },
    deadlines: { type: 'array', items: { ...ITEM_SCHEMA, properties: { ...ITEM_SCHEMA.properties, date: { type: 'string' } } } },
    documents: { type: 'array', items: ITEM_SCHEMA },
    contacts: { type: 'array', items: ITEM_SCHEMA },
    notes: { type: 'array', items: { type: 'string' } }
  },
  required: ['summary', 'actions', 'deadlines', 'documents', 'contacts', 'notes']
};

export function buildPrompt(sentences, lang) {
  const target = lang === 'es' ? 'clear, simple Spanish' : 'plain English';
  const lines = sentences.map((s) => `S${s.n}: ${s.text}`).join('\n');
  return [
    'You help families understand a public notice. Read the numbered sentences below.',
    'Reply with one JSON object only, with these keys:',
    '"summary": 2 to 4 items {"text", "sources": [sentence numbers]};',
    '"actions": things the reader must do {"text", "source", "quote"};',
    '"deadlines": dates and deadlines {"text", "date", "source", "quote"};',
    '"documents": papers or forms to bring or turn in {"text", "source", "quote"};',
    '"contacts": phone numbers, emails, websites or offices {"text", "source", "quote"};',
    '"notes": short strings naming anything the notice does not say (deadline, cost, contact, who can take part, location).',
    `Write every "text" in ${target} at about a grade 6 reading level.`,
    '"source" is one sentence number. "quote" must be copied word for word from that sentence, at least 3 words.',
    'Use only facts in the sentences. Never guess a date, cost, phone number, email or place. If something is missing, put it in "notes".',
    '',
    'Sentences:',
    lines
  ].join('\n');
}

function cleanString(v, max = MAX_ITEM_CHARS) {
  return typeof v === 'string' ? v.slice(0, max) : v;
}

// Strictly parse model output. Not JSON, not an object, a section that is not a list, or no content at
// all: the whole output is refused. Single items with a bad shape are kept so the verifier can
// quarantine them with a visible reason.
export function parseModelOutput(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, code: 'malformed-output', detail: 'empty response' };
  let s = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first === -1 || last <= first) return { ok: false, code: 'malformed-output', detail: 'no JSON object' };
  s = s.slice(first, last + 1);
  let data;
  try { data = JSON.parse(s); } catch { return { ok: false, code: 'malformed-output', detail: 'invalid JSON' }; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, code: 'malformed-output', detail: 'not an object' };
  const analysis = { summary: [], actions: [], deadlines: [], documents: [], contacts: [], modelNotes: [] };
  for (const key of ['summary', ...SECTIONS]) {
    const v = Object.prototype.hasOwnProperty.call(data, key) ? data[key] : [];
    if (!Array.isArray(v)) return { ok: false, code: 'malformed-output', detail: `${key} is not a list` };
    if (v.length > MAX_ITEMS_PER_SECTION) return { ok: false, code: 'malformed-output', detail: `${key} has too many items` };
    analysis[key] = v.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return { text: '' };
      const out = { text: cleanString(item.text) };
      if (key === 'summary') out.sources = Array.isArray(item.sources) ? item.sources.slice(0, 8) : item.sources;
      else { out.source = item.source; out.quote = cleanString(item.quote, 1200); }
      if (key === 'deadlines' && typeof item.date === 'string') out.date = cleanString(item.date, 80);
      return out;
    });
  }
  const notes = Object.prototype.hasOwnProperty.call(data, 'notes') ? data.notes : [];
  if (Array.isArray(notes)) analysis.modelNotes = notes.filter((n) => typeof n === 'string' && n.trim()).slice(0, 8).map((n) => n.trim().slice(0, 240));
  const total = ['summary', ...SECTIONS].reduce((n, k) => n + analysis[k].length, 0);
  if (!total) return { ok: false, code: 'malformed-output', detail: 'no content' };
  return { ok: true, analysis };
}

// ---------- runtimes ----------

async function withTimeout(promiseFactory, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await promiseFactory(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

const FETCH_OPTIONS = { redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', mode: 'cors' };

export async function listOllamaModels(url, { fetchImpl = globalThis.fetch, timeoutMs = 5000 } = {}) {
  const v = validateOllamaUrl(url);
  if (!v.ok) throw new AnalysisError(v.code);
  let res;
  try {
    res = await withTimeout((signal) => fetchImpl(`${v.base}/api/tags`, { ...FETCH_OPTIONS, method: 'GET', signal }), timeoutMs);
  } catch (e) {
    throw new AnalysisError('unreachable', String(e && e.message || e));
  }
  if (!res || !res.ok) throw new AnalysisError('unreachable', `status ${res && res.status}`);
  const data = await res.json().catch(() => null);
  const names = Array.isArray(data?.models) ? data.models.map((m) => m && m.name).filter((n) => validateModelName(n)) : [];
  return { base: v.base, models: names };
}

export async function runOllama({ sentences, lang, url, model, fetchImpl = globalThis.fetch, timeoutMs = MODEL_TIMEOUT_MS }) {
  const v = validateOllamaUrl(url);
  if (!v.ok) throw new AnalysisError(v.code);
  if (!validateModelName(model)) throw new AnalysisError('bad-model');
  const body = JSON.stringify({ model: model.trim(), prompt: buildPrompt(sentences, lang), stream: false, format: RESPONSE_SCHEMA, options: { temperature: 0 } });
  let res;
  try {
    res = await withTimeout((signal) => fetchImpl(`${v.base}/api/generate`, {
      ...FETCH_OPTIONS, method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal
    }), timeoutMs);
  } catch (e) {
    throw new AnalysisError('unreachable', String(e && e.message || e));
  }
  if (!res || !res.ok) throw new AnalysisError('model-error', `status ${res && res.status}`);
  const data = await res.json().catch(() => null);
  if (!data || typeof data.response !== 'string') throw new AnalysisError('malformed-output', 'no response field');
  return { raw: data.response, model: model.trim(), base: v.base };
}

// Returns 'available', 'downloadable', 'downloading', 'unavailable' or 'unsupported'.
export async function detectBrowserAI(lang = 'en', LanguageModelImpl = globalThis.LanguageModel) {
  if (!LanguageModelImpl || typeof LanguageModelImpl.availability !== 'function' || typeof LanguageModelImpl.create !== 'function') return 'unsupported';
  try {
    const a = await LanguageModelImpl.availability({
      expectedInputs: [{ type: 'text', languages: ['en'] }],
      expectedOutputs: [{ type: 'text', languages: [lang === 'es' ? 'es' : 'en'] }]
    });
    return ['available', 'downloadable', 'downloading', 'unavailable'].includes(a) ? a : 'unsupported';
  } catch {
    return 'unsupported';
  }
}

export async function runBrowserAI({ sentences, lang, LanguageModelImpl = globalThis.LanguageModel, allowDownload = false, timeoutMs = MODEL_TIMEOUT_MS }) {
  const state = await detectBrowserAI(lang, LanguageModelImpl);
  if (state !== 'available' && !(allowDownload && (state === 'downloadable' || state === 'downloading'))) throw new AnalysisError('unavailable', state);
  let session;
  try {
    return await withTimeout(async (signal) => {
      session = await LanguageModelImpl.create({
        signal,
        expectedInputs: [{ type: 'text', languages: ['en'] }],
        expectedOutputs: [{ type: 'text', languages: [lang === 'es' ? 'es' : 'en'] }]
      });
      const raw = await session.prompt(buildPrompt(sentences, lang), { responseConstraint: RESPONSE_SCHEMA, signal });
      return { raw: typeof raw === 'string' ? raw : '', model: 'Chrome built-in model' };
    }, timeoutMs);
  } catch (e) {
    if (e instanceof AnalysisError) throw e;
    throw new AnalysisError('model-error', String(e && e.message || e));
  } finally {
    try { session?.destroy?.(); } catch { /* already gone */ }
  }
}

// ---------- the one pipeline ----------

function counts(verified, unverified, missing) {
  return {
    summary: verified.summary.length,
    actions: verified.actions.length,
    deadlines: verified.deadlines.length,
    documents: verified.documents.length,
    contacts: verified.contacts.length,
    unverified: unverified.length,
    missing: missing.length
  };
}

// Analyze the canonical notice text (already redacted if the reader chose to). Every mode's output goes
// through the same grounding verifier and missing-information rules.
export async function analyzeNotice(text, opts = {}) {
  const lang = opts.lang === 'es' ? 'es' : 'en';
  const mode = Object.values(MODES).includes(opts.mode) ? opts.mode : MODES.BASELINE;
  const input = validateInput(text);
  if (!input.ok) return { ok: false, mode, lang, code: input.code };
  if (mode !== MODES.BASELINE) {
    const pii = scanPII(text);
    if (pii.personalCount > 0 && opts.acknowledgedPII !== true) return { ok: false, mode, lang, code: 'pii-unresolved' };
  }
  const sentences = splitSentences(text);
  if (!sentences.length) return { ok: false, mode, lang, code: 'no-words' };
  let analysis;
  let engine = { mode, model: null };
  try {
    if (mode === MODES.BASELINE) {
      analysis = extractBaseline(text, lang, sentences);
    } else {
      const run = mode === MODES.OLLAMA
        ? await runOllama({ sentences, lang, url: opts.ollamaUrl ?? OLLAMA_DEFAULT_URL, model: opts.model, fetchImpl: opts.fetchImpl, timeoutMs: opts.timeoutMs })
        : await runBrowserAI({ sentences, lang, LanguageModelImpl: opts.LanguageModelImpl, allowDownload: opts.allowDownload === true, timeoutMs: opts.timeoutMs });
      const parsed = parseModelOutput(run.raw);
      if (!parsed.ok) return { ok: false, mode, lang, code: parsed.code, detail: parsed.detail };
      analysis = parsed.analysis;
      engine = { mode, model: run.model };
    }
  } catch (e) {
    return { ok: false, mode, lang, code: e instanceof AnalysisError ? e.code : 'model-error', detail: e instanceof AnalysisError ? e.detail : String(e) };
  }
  const { verified, unverified } = verifyAnalysis(analysis, sentences);
  const missing = detectMissingInfo(text, sentences);
  const summaryText = verified.summary.map((l) => l.text).join(' ');
  return {
    ok: true,
    mode: engine.mode,
    model: engine.model,
    lang,
    text,
    sentences,
    verified,
    unverified,
    missing,
    modelNotes: analysis.modelNotes || [],
    grade: { source: readingGrade(text), summary: lang === 'en' ? readingGrade(summaryText) : null },
    counts: counts(verified, unverified, missing)
  };
}
