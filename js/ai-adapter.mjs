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
import { extractBaseline, detectMissingInfo, isDeadlineForDate } from './baseline-extractor.mjs';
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
export const MAX_RESPONSE_BYTES = 512 * 1024;

const MODEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
const CLOUD_TAG_RE = /(?:^|[-_.])cloud(?:[-_.]|$)/i;
const HOST_IN_MODEL_RE = /(?:^|\/)[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|ai|dev|cloud)(?=\/|:|$)/i;
const DIGEST_IN_MODEL_RE = /(?:@sha256:|^sha256:)[a-f0-9]{4,128}$/i;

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

export function isCloudModelName(name) {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  const tag = trimmed.includes(':') ? trimmed.slice(trimmed.lastIndexOf(':') + 1) : '';
  return CLOUD_TAG_RE.test(tag);
}

export function hasRemoteModelNameIndicator(name) {
  if (typeof name !== 'string') return false;
  const n = name.trim();
  return isCloudModelName(n) || HOST_IN_MODEL_RE.test(n) || DIGEST_IN_MODEL_RE.test(n) || n.includes('://');
}

// A model name is accepted only when it is a plain local Ollama name. Loopback transport alone is
// not proof of local inference: Ollama can proxy names tagged as cloud models, and host or digest
// forms are not verifiable local names.
export function validateModelName(name) {
  return typeof name === 'string' && MODEL_NAME_RE.test(name.trim()) && !hasRemoteModelNameIndicator(name);
}

function metadataLooksRemote(value, depth = 0) {
  if (!value || depth > 4) return false;
  if (Array.isArray(value)) return value.some((v) => metadataLooksRemote(v, depth + 1));
  if (typeof value !== 'object') return false;
  for (const [keyRaw, v] of Object.entries(value)) {
    const key = keyRaw.toLowerCase();
    if ((key.includes('remote') || key.includes('cloud') || key === 'endpoint' || key === 'base_url' || key === 'api_base') && v) return true;
    if (key.includes('host') && typeof v === 'string' && v.trim() && !/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(v.trim())) return true;
    if (typeof v === 'string' && /(?:ollama\.com|ollama\.ai|https?:\/\/(?!(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)))/i.test(v)) return true;
    if ((typeof v === 'object' || Array.isArray(v)) && metadataLooksRemote(v, depth + 1)) return true;
  }
  return false;
}

export function isRemoteOllamaModel(entry) {
  if (typeof entry === 'string') return hasRemoteModelNameIndicator(entry);
  if (!entry || typeof entry !== 'object') return true;
  const names = [entry.name, entry.model, entry.remote_model, entry.remoteModel].filter((v) => typeof v === 'string');
  return names.some(hasRemoteModelNameIndicator) || metadataLooksRemote(entry);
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
  let s = raw.trim();
  if (s.startsWith('```')) {
    const fenced = /^```(?:json)?[ \t]*\r?\n?([\s\S]*?)\r?\n?```$/i.exec(s);
    if (!fenced) return { ok: false, code: 'malformed-output', detail: 'invalid code fence' };
    s = fenced[1].trim();
  }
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
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesOfChunk(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return encoder.encode(String(value ?? ''));
}

// Read a response as bytes before any JSON parse. The byte cap is enforced while streaming, and an
// oversize body is cancelled instead of being accumulated in memory.
async function readResponseTextCapped(res, maxBytes = MAX_RESPONSE_BYTES) {
  if (res?.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const bytes = bytesOfChunk(value);
      total += bytes.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel('response-too-large'); } catch { /* already closed */ }
        throw new AnalysisError('response-too-large', `more than ${maxBytes} bytes`);
      }
      chunks.push(bytes);
    }
    const all = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) { all.set(chunk, at); at += chunk.byteLength; }
    return decoder.decode(all);
  }
  if (typeof res?.text === 'function') {
    const text = await res.text();
    if (encoder.encode(text).byteLength > maxBytes) throw new AnalysisError('response-too-large', `more than ${maxBytes} bytes`);
    return text;
  }
  throw new AnalysisError('malformed-output', 'unreadable response body');
}

// The abort timer covers the whole exchange, including the response body. It is cleared only in
// finally after the body has been consumed or the exchange has failed.
async function fetchTextWithTimeout(fetchImpl, url, init, timeoutMs, maxBytes = MAX_RESPONSE_BYTES) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new AnalysisError('timeout', `no complete response within ${timeoutMs} ms`));
    }, timeoutMs);
  });
  const work = (async () => {
    const res = await fetchImpl(url, { ...init, signal: controller.signal });
    if (!res) return { res, text: '' };
    const text = await readResponseTextCapped(res, maxBytes);
    return { res, text };
  })();
  // The race keeps a stalled, non-abort-aware body reader from holding the operation open forever.
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
    work.catch(() => {});
  }
}

function transportError(e, code) {
  if (e instanceof AnalysisError && (e.code === 'timeout' || e.code === 'response-too-large')) return e;
  return new AnalysisError(code, String(e && e.message || e));
}

export async function listOllamaModels(url, { fetchImpl = globalThis.fetch, timeoutMs = 5000 } = {}) {
  const v = validateOllamaUrl(url);
  if (!v.ok) throw new AnalysisError(v.code);
  let out;
  try {
    out = await fetchTextWithTimeout(fetchImpl, `${v.base}/api/tags`, { ...FETCH_OPTIONS, method: 'GET' }, timeoutMs);
  } catch (e) {
    throw transportError(e, 'unreachable');
  }
  if (!out.res || !out.res.ok) throw new AnalysisError('unreachable', `status ${out.res && out.res.status}`);
  let data;
  try { data = JSON.parse(out.text); } catch { data = null; }
  const entries = Array.isArray(data?.models) ? data.models : [];
  const names = entries.filter((m) => !isRemoteOllamaModel(m)).map((m) => (typeof m === 'string' ? m : m && m.name)).filter((n) => validateModelName(n));
  return { base: v.base, models: names };
}

export async function runOllama({ sentences, lang, url, model, fetchImpl = globalThis.fetch, timeoutMs = MODEL_TIMEOUT_MS }) {
  const v = validateOllamaUrl(url);
  if (!v.ok) throw new AnalysisError(v.code);
  if (!validateModelName(model)) throw new AnalysisError('bad-model');
  const body = JSON.stringify({ model: model.trim(), prompt: buildPrompt(sentences, lang), stream: false, format: RESPONSE_SCHEMA, options: { temperature: 0 } });
  let out;
  try {
    out = await fetchTextWithTimeout(fetchImpl, `${v.base}/api/generate`, {
      ...FETCH_OPTIONS, method: 'POST', headers: { 'Content-Type': 'application/json' }, body
    }, timeoutMs);
  } catch (e) {
    throw transportError(e, 'unreachable');
  }
  if (!out.res || !out.res.ok) throw new AnalysisError('model-error', `status ${out.res && out.res.status}`);
  let data;
  try { data = JSON.parse(out.text); } catch { data = null; }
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
  for (const d of verified.deadlines) {
    if (d.kind !== 'deadline' && d.kind !== 'date') {
      const src = sentences.find((s) => s.n === d.source);
      d.kind = src && isDeadlineForDate(src.text, d.date || d.text) ? 'deadline' : 'date';
    }
  }
  const missing = detectMissingInfo(text, sentences);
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
    grade: { source: readingGrade(text) },
    counts: counts(verified, unverified, missing)
  };
}
