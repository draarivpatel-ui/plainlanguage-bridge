import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateInput, validateOllamaUrl, validateModelName, parseModelOutput, buildPrompt, analyzeNotice,
  listOllamaModels, detectBrowserAI, MODES, MAX_INPUT_CHARS, OLLAMA_DEFAULT_URL, LOOPBACK_HOSTS, MAX_RESPONSE_BYTES
} from '../js/ai-adapter.mjs';
import { splitSentences } from '../js/grounding.mjs';
import { normalizedOllamaEndpoint, verifyOllamaBinding } from '../js/ollama-binding.mjs';
import { scanPII, redactAllPersonal } from '../js/pii-guard.mjs';
import { SAMPLES, PRIVACY_DEMO_HEADER } from '../js/samples.mjs';
import fs from 'node:fs';

const NOTICE = SAMPLES[5].text;
const S = splitSentences(NOTICE);
const sentenceWith = (frag) => S.find((s) => s.text.includes(frag)).n;

function goodModelJSON() {
  return JSON.stringify({
    summary: [{ text: 'A free vaccine clinic is coming on Wednesday, August 4.', sources: [sentenceWith('free immunization clinic')] }],
    actions: [{ text: 'Sign the consent form.', source: sentenceWith('must sign the vaccine consent form'), quote: 'must sign the vaccine consent form' }],
    deadlines: [{ text: 'Return the form by Friday, July 30.', date: 'July 30', source: sentenceWith('July 30'), quote: 'Return the signed consent form to the school nurse by Friday, July 30' }],
    documents: [{ text: 'Immunization record', source: sentenceWith('current immunization record'), quote: 'current immunization record and health insurance card' }],
    contacts: [{ text: 'Nurse office 555-555-0168', source: sentenceWith('0168'), quote: "call the school nurse's office" }],
    notes: ['The notice does not give a backup date.']
  });
}

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  fn.calls = calls;
  return fn;
}
const jsonResponse = (obj, ok = true, status = 200) => { const text = JSON.stringify(obj); return { ok, status, text: async () => text, json: async () => obj }; };

// ---------- input ----------

test('empty, whitespace and non-string input is refused', () => {
  for (const v of ['', '   ', '\n\t\n', null, undefined, 12]) assert.equal(validateInput(v).code, 'empty');
});
test('text with no words is refused', () => assert.equal(validateInput('12345 !!! ...').code, 'no-words'));
test('over-long input is refused', () => assert.equal(validateInput('a'.repeat(MAX_INPUT_CHARS + 1)).code, 'too-long'));
test('normal input is accepted', () => assert.equal(validateInput('Bring the form.').ok, true));

test('analyzeNotice never fabricates a result for empty input', async () => {
  for (const lang of ['en', 'es']) {
    const r = await analyzeNotice('   ', { lang });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'empty');
    assert.equal(r.verified, undefined);
  }
});

test('hostile markup in a notice stays plain text in the result', async () => {
  const r = await analyzeNotice('Please bring the <img src=x onerror=alert(1)> form by March 3.', { lang: 'en' });
  assert.equal(r.ok, true);
  assert.ok(r.sentences[0].text.includes('<img'));
});

// ---------- loopback ----------

test('default Ollama URL is loopback and valid', () => {
  assert.deepEqual(validateOllamaUrl(OLLAMA_DEFAULT_URL), { ok: true, base: 'http://127.0.0.1:11434' });
  assert.deepEqual(LOOPBACK_HOSTS, ['127.0.0.1', 'localhost']);
});
test('localhost and an /api/generate path are accepted and rebuilt', () => {
  assert.equal(validateOllamaUrl('http://localhost:11434/').base, 'http://localhost:11434');
  assert.equal(validateOllamaUrl('http://127.0.0.1:11434/api/generate').base, 'http://127.0.0.1:11434');
});

const REJECTS = [
  ['http://127.0.0.1.evil.com:11434', 'not-loopback'],
  ['http://127.0.0.1@evil.com:11434', 'credentials'],
  ['http://evil.com:11434#127.0.0.1', 'not-loopback'],
  ['http://evil.com:11434/?h=127.0.0.1', 'not-loopback'],
  ['http://localhost.evil.com:11434', 'not-loopback'],
  ['https://127.0.0.1:11434', 'not-http'],
  ['http://0.0.0.0:11434', 'not-loopback'],
  ['http://10.0.0.5:11434', 'not-loopback'],
  ['http://203.0.113.9:11434', 'not-loopback'],
  ['http://api.example.org:11434', 'not-loopback'],
  ['http://user:pw@127.0.0.1:11434', 'credentials'],
  ['http://127.0.0.1:8080', 'bad-port'],
  ['http://127.0.0.1', 'bad-port'],
  ['http://127.0.0.1:11434/../admin', 'bad-path'],
  ['http://127.0.0.1:11434/api/pull', 'bad-path'],
  ['http://127.0.0.1:11434/?x=1', 'bad-path'],
  ['http://127.0.0.1:11434/#frag', 'bad-path'],
  ['file:///etc/passwd', 'not-http'],
  ['javascript:alert(1)', 'not-http'],
  ['127.0.0.1:11434', 'bad-url'],
  ['', 'bad-url'],
  ['http://127.0.0.1:11434 http://evil.com', 'bad-url']
];
for (const [url, code] of REJECTS) {
  test(`refuses ${JSON.stringify(url)} as ${code}`, () => {
    const r = validateOllamaUrl(url);
    assert.equal(r.ok, false);
    assert.equal(r.code, code);
  });
}

test('IPv6 loopback is refused because the page CSP does not allow it', () => {
  assert.equal(validateOllamaUrl('http://[::1]:11434').ok, false);
});

test('CSP connect-src lists exactly the accepted Ollama origins', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
  const connect = /connect-src ([^;]+)/.exec(csp)[1].trim().split(/\s+/);
  assert.deepEqual(connect, ["'self'", ...LOOPBACK_HOSTS.map((h) => `http://${h}:11434`)]);
});

test('model names are validated', () => {
  assert.ok(validateModelName('llama3.2:3b'));
  assert.ok(validateModelName('qwen2.5:7b-instruct'));
  assert.ok(!validateModelName(''));
  assert.ok(!validateModelName('a b'));
  assert.ok(!validateModelName('../x'.replace('..', ' ')));
});

test('a non-loopback URL never reaches fetch', async () => {
  const f = fakeFetch(() => jsonResponse({ response: goodModelJSON() }));
  const r = await analyzeNotice(NOTICE, { mode: MODES.OLLAMA, ollamaUrl: 'http://evil.example.org:11434', model: 'llama3.2', fetchImpl: f });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'not-loopback');
  assert.equal(f.calls.length, 0);
});

// ---------- parser ----------

test('parses valid model JSON', () => {
  const p = parseModelOutput(goodModelJSON());
  assert.equal(p.ok, true);
  assert.equal(p.analysis.actions.length, 1);
  assert.deepEqual(p.analysis.modelNotes, ['The notice does not give a backup date.']);
});
test('parses JSON wrapped in a code fence', () => assert.equal(parseModelOutput('```json\n' + goodModelJSON() + '\n```').ok, true));
test('refuses truncated JSON', () => assert.equal(parseModelOutput(goodModelJSON().slice(0, 80)).code, 'malformed-output'));
test('refuses prose with no JSON', () => assert.equal(parseModelOutput('Sure! The notice says to bring a form.').ok, false));
test('refuses an empty response', () => assert.equal(parseModelOutput('   ').ok, false));
test('refuses a JSON array', () => assert.equal(parseModelOutput('[1,2,3]').ok, false));
test('refuses a section that is not a list', () => assert.equal(parseModelOutput('{"actions": "bring a form"}').detail, 'actions is not a list'));
test('refuses an object with no content', () => assert.equal(parseModelOutput('{"summary": [], "actions": []}').detail, 'no content'));
test('refuses runaway item counts', () => {
  const many = JSON.stringify({ actions: Array.from({ length: 40 }, () => ({ text: 'x', source: 1, quote: 'abc def ghi' })) });
  assert.equal(parseModelOutput(many).ok, false);
});
test('keeps only known fields and ignores __proto__ keys', () => {
  const p = parseModelOutput('{"actions":[{"text":"Sign it","source":1,"quote":"abc def ghi","__proto__":{"polluted":true},"extra":1}]}');
  assert.equal(p.ok, true);
  assert.deepEqual(Object.keys(p.analysis.actions[0]).sort(), ['quote', 'source', 'text']);
  assert.equal({}.polluted, undefined);
});
test('bad-shaped single items are kept for the verifier to quarantine', () => {
  const p = parseModelOutput('{"actions":[42, {"text":"Sign","source":1,"quote":"abc def ghi"}]}');
  assert.equal(p.ok, true);
  assert.equal(p.analysis.actions.length, 2);
});

test('prompt numbers every sentence and asks for quotes', () => {
  const p = buildPrompt(S, 'es');
  for (const s of S) assert.ok(p.includes(`S${s.n}: ${s.text}`));
  assert.match(p, /Spanish/);
  assert.match(p, /word for word/);
});

// ---------- Ollama path with a mocked server ----------

test('Ollama path sends one loopback POST with safe fetch options', async () => {
  const f = fakeFetch(() => jsonResponse({ response: goodModelJSON() }));
  const r = await analyzeNotice(NOTICE, { mode: MODES.OLLAMA, ollamaUrl: 'http://127.0.0.1:11434', model: 'llama3.2', fetchImpl: f });
  assert.equal(r.ok, true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, 'http://127.0.0.1:11434/api/generate');
  assert.equal(f.calls[0].init.redirect, 'error');
  assert.equal(f.calls[0].init.credentials, 'omit');
  const body = JSON.parse(f.calls[0].init.body);
  assert.equal(body.stream, false);
  assert.equal(body.model, 'llama3.2');
});

test('Ollama result is labelled with its real mode and model', async () => {
  const f = fakeFetch(() => jsonResponse({ response: goodModelJSON() }));
  const r = await analyzeNotice(NOTICE, { mode: MODES.OLLAMA, model: 'llama3.2', fetchImpl: f });
  assert.equal(r.mode, 'ollama');
  assert.equal(r.model, 'llama3.2');
  assert.equal(r.unverified.length, 0, JSON.stringify(r.unverified));
  assert.equal(r.verified.deadlines.length, 1);
});

test('hallucinated model claims are quarantined, not shown', async () => {
  const bad = JSON.parse(goodModelJSON());
  bad.deadlines.push({ text: 'Late forms accepted until August 20.', date: 'August 20', source: sentenceWith('July 30'), quote: 'Return the signed consent form' });
  bad.contacts.push({ text: 'Text 555-555-0999 for help', source: sentenceWith('0168'), quote: "call the school nurse's office" });
  bad.actions.push({ text: 'Pay the $15 clinic fee.', source: 2, quote: 'pay the clinic fee at the door' });
  bad.summary.push({ text: 'Vaccines cost $40.', sources: [1] });
  const f = fakeFetch(() => jsonResponse({ response: JSON.stringify(bad) }));
  const r = await analyzeNotice(NOTICE, { mode: MODES.OLLAMA, model: 'llama3.2', fetchImpl: f });
  assert.equal(r.ok, true);
  assert.equal(r.unverified.length, 4);
  const shown = JSON.stringify(r.verified);
  for (const fake of ['August 20', '0999', '$15', '$40']) assert.ok(!shown.includes(fake), `${fake} leaked into verified output`);
});

test('malformed model JSON is refused with no fallback result', async () => {
  const f = fakeFetch(() => jsonResponse({ response: '{"summary": [ {"text": "unfinished' }));
  const r = await analyzeNotice(NOTICE, { mode: MODES.OLLAMA, model: 'llama3.2', fetchImpl: f });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'malformed-output');
  assert.equal(r.verified, undefined);
  assert.notEqual(r.mode, 'baseline');
});

test('a missing response field is refused', async () => {
  const f = fakeFetch(() => jsonResponse({ done: true }));
  assert.equal((await analyzeNotice(NOTICE, { mode: MODES.OLLAMA, model: 'm', fetchImpl: f })).code, 'malformed-output');
});

test('a server error is reported, not hidden', async () => {
  const f = fakeFetch(() => jsonResponse({}, false, 500));
  assert.equal((await analyzeNotice(NOTICE, { mode: MODES.OLLAMA, model: 'm', fetchImpl: f })).code, 'model-error');
});

test('an unreachable server is reported', async () => {
  const f = fakeFetch(() => { throw new TypeError('Failed to fetch'); });
  assert.equal((await analyzeNotice(NOTICE, { mode: MODES.OLLAMA, model: 'm', fetchImpl: f })).code, 'unreachable');
});

test('a missing model name is refused before any request', async () => {
  const f = fakeFetch(() => jsonResponse({ response: goodModelJSON() }));
  assert.equal((await analyzeNotice(NOTICE, { mode: MODES.OLLAMA, model: '', fetchImpl: f })).code, 'bad-model');
  assert.equal(f.calls.length, 0);
});

test('model modes refuse text with unresolved personal details', async () => {
  const f = fakeFetch(() => jsonResponse({ response: goodModelJSON() }));
  const r = await analyzeNotice(PRIVACY_DEMO_HEADER + NOTICE, { mode: MODES.OLLAMA, model: 'm', fetchImpl: f });
  assert.equal(r.code, 'pii-unresolved');
  assert.equal(f.calls.length, 0);
});

test('after redaction the outgoing prompt holds no personal details', async () => {
  const f = fakeFetch(() => jsonResponse({ response: goodModelJSON() }));
  const clean = redactAllPersonal(PRIVACY_DEMO_HEADER + NOTICE).text;
  const r = await analyzeNotice(clean, { mode: MODES.OLLAMA, model: 'm', fetchImpl: f });
  assert.equal(r.ok, true);
  const body = f.calls[0].init.body;
  for (const leak of ['Jordan Sample', '00123456', '01/01/2012', '100 Example Lane', '555-555-0199', 'jordan.parent@example.org']) assert.ok(!body.includes(leak), leak);
  assert.equal(scanPII(JSON.parse(body).prompt).personalCount, 0);
});

test('listOllamaModels reads tag names and drops odd ones', async () => {
  const f = fakeFetch(() => jsonResponse({ models: [{ name: 'llama3.2:3b' }, { name: 'bad name' }, null] }));
  const r = await listOllamaModels('http://localhost:11434', { fetchImpl: f });
  assert.deepEqual(r.models, ['llama3.2:3b']);
  assert.equal(f.calls[0].url, 'http://localhost:11434/api/tags');
});

test('listOllamaModels refuses a remote address', async () => {
  const f = fakeFetch(() => jsonResponse({ models: [] }));
  await assert.rejects(listOllamaModels('http://evil.example.org:11434', { fetchImpl: f }), { code: 'not-loopback' });
  assert.equal(f.calls.length, 0);
});

test('Ollama endpoint normalization binds to the exact rebuilt loopback base', () => {
  assert.deepEqual(normalizedOllamaEndpoint('http://127.0.0.1:11434/api/generate'), { ok: true, base: 'http://127.0.0.1:11434' });
  assert.equal(normalizedOllamaEndpoint('http://evil.example.org:11434').code, 'not-loopback');
});

test('Ollama binding refuses a different loopback spelling until discovery runs again', () => {
  const connection = { status: 'ok', base: 'http://127.0.0.1:11434', models: ['llama3.2'] };
  const changed = verifyOllamaBinding('http://localhost:11434', connection, 'llama3.2');
  assert.equal(changed.ok, false);
  assert.equal(changed.code, 'endpoint-unverified');
  assert.equal(verifyOllamaBinding('http://127.0.0.1:11434/', connection, 'llama3.2').ok, true);
});

test('Ollama binding requires a discovered local model at the verified endpoint', () => {
  const connection = { status: 'ok', base: 'http://127.0.0.1:11434', models: ['llama3.2'] };
  assert.equal(verifyOllamaBinding('http://127.0.0.1:11434', connection, '').code, 'bad-model');
  assert.equal(verifyOllamaBinding('http://127.0.0.1:11434', connection, 'other-model').code, 'bad-model');
  assert.equal(verifyOllamaBinding('http://127.0.0.1:11434', { ...connection, status: 'idle' }, 'llama3.2').code, 'endpoint-unverified');
});

// ---------- browser on-device path with a mocked LanguageModel ----------

function fakeLM(availability, output) {
  const created = [];
  return {
    created,
    availability: async () => availability,
    create: async (opts) => {
      const session = { destroyed: false, prompt: async () => (typeof output === 'function' ? output() : output), destroy() { this.destroyed = true; } };
      created.push({ opts, session });
      return session;
    }
  };
}

test('browser AI is unsupported when LanguageModel is missing or broken', async () => {
  assert.equal(await detectBrowserAI('en', undefined), 'unsupported');
  assert.equal(await detectBrowserAI('en', {}), 'unsupported');
  assert.equal(await detectBrowserAI('en', { availability: async () => { throw new Error('x'); }, create() {} }), 'unsupported');
  assert.equal(await detectBrowserAI('en', { availability: async () => 'weird', create() {} }), 'unsupported');
});

test('browser AI reports each real availability state', async () => {
  for (const s of ['available', 'downloadable', 'downloading', 'unavailable']) assert.equal(await detectBrowserAI('en', fakeLM(s, '')), s);
});

test('browser AI result is verified and labelled browser', async () => {
  const lm = fakeLM('available', goodModelJSON());
  const r = await analyzeNotice(NOTICE, { mode: MODES.BROWSER, LanguageModelImpl: lm });
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'browser');
  assert.equal(r.unverified.length, 0);
  assert.equal(lm.created[0].session.destroyed, true);
});

test('browser AI does not download a model without an explicit choice', async () => {
  const lm = fakeLM('downloadable', goodModelJSON());
  const r = await analyzeNotice(NOTICE, { mode: MODES.BROWSER, LanguageModelImpl: lm });
  assert.equal(r.code, 'unavailable');
  assert.equal(lm.created.length, 0);
  const r2 = await analyzeNotice(NOTICE, { mode: MODES.BROWSER, LanguageModelImpl: lm, allowDownload: true });
  assert.equal(r2.ok, true);
});

test('browser AI unavailable state never falls back to the baseline', async () => {
  const r = await analyzeNotice(NOTICE, { mode: MODES.BROWSER, LanguageModelImpl: fakeLM('unavailable', '') });
  assert.equal(r.ok, false);
  assert.equal(r.mode, 'browser');
});

test('browser AI malformed output is refused', async () => {
  const r = await analyzeNotice(NOTICE, { mode: MODES.BROWSER, LanguageModelImpl: fakeLM('available', 'not json at all') });
  assert.equal(r.code, 'malformed-output');
});

test('browser AI prompt errors are reported', async () => {
  const r = await analyzeNotice(NOTICE, { mode: MODES.BROWSER, LanguageModelImpl: fakeLM('available', () => { throw new Error('quota'); }) });
  assert.equal(r.code, 'model-error');
});

// ---------- baseline through the same pipeline ----------

test('unknown mode values fall back to the labelled baseline, not a model', async () => {
  const r = await analyzeNotice(NOTICE, { mode: 'gpt-cloud' });
  assert.equal(r.mode, 'baseline');
  assert.equal(r.model, null);
});

test('baseline mode never calls fetch', async () => {
  const f = fakeFetch(() => { throw new Error('should not be called'); });
  const r = await analyzeNotice(NOTICE, { mode: MODES.BASELINE, fetchImpl: f });
  assert.equal(r.ok, true);
  assert.equal(f.calls.length, 0);
});

test('result counts match the verified lists', async () => {
  const r = await analyzeNotice(NOTICE, { lang: 'en' });
  for (const k of ['summary', 'actions', 'deadlines', 'documents', 'contacts']) assert.equal(r.counts[k], r.verified[k].length);
  assert.equal(r.counts.missing, r.missing.length);
  assert.equal(r.counts.unverified, r.unverified.length);
});

test('results carry only the source reading grade, not a non-comparable summary grade', async () => {
  for (const lang of ['en', 'es']) {
    const r = await analyzeNotice(NOTICE, { lang });
    assert.equal(typeof r.grade.source, 'number');
    assert.deepEqual(Object.keys(r.grade), ['source']);
  }
});

// Adversarial review regressions: remote model filtering, strict JSON, timeouts and byte caps.
test('cloud-tagged and remote-looking model names are refused', async () => {
  for (const name of ['llama3.2:cloud', 'https://api.example.org/model', 'example.org/llama', 'sha256:abcdef']) {
    assert.equal(validateModelName(name), false, name);
    const f = fakeFetch(() => jsonResponse({ response: goodModelJSON() }));
    const r = await analyzeNotice(NOTICE, { mode: MODES.OLLAMA, model: name, fetchImpl: f });
    assert.equal(r.code, 'bad-model');
    assert.equal(f.calls.length, 0);
  }
});

test('model discovery filters cloud tags and remote metadata', async () => {
  const f = fakeFetch(() => jsonResponse({ models: [
    { name: 'local:7b' },
    { name: 'llama3.2:cloud' },
    { name: 'remoteproxy', remote_model: 'gpt-cloud' },
    { name: 'remotehost', details: { remote_host: 'https://api.example.org' } },
    { name: 'nested', meta: { upstream: { remote_url: 'https://api.example.org' } } }
  ] }));
  const r = await listOllamaModels('http://localhost:11434', { fetchImpl: f });
  assert.deepEqual(r.models, ['local:7b']);
});

test('strict JSON parsing rejects arrays, prose and malformed fences', () => {
  for (const bad of [
    '[{"summary":[]}]',
    'prefix {"summary":[]} suffix',
    '```json\n{"summary":[]}\n``` trailing',
    '```json\n{"summary":[]}',
    '{"summary":[]}\n```'
  ]) assert.equal(parseModelOutput(bad).code, 'malformed-output', bad.slice(0, 20));
  const good = parseModelOutput('```json\n{"summary":[{"text":"A clinic is coming.","sources":[1]}],"actions":[],"deadlines":[],"documents":[],"contacts":[],"notes":[]}\n```');
  assert.equal(good.ok, true);
});

test('a stalled response body times out instead of hanging open', async () => {
  const never = new ReadableStream({ start() {} });
  const f = fakeFetch(async () => ({ ok: true, status: 200, body: never }));
  const started = Date.now();
  const r = await analyzeNotice(NOTICE, { mode: MODES.OLLAMA, model: 'm', fetchImpl: f, timeoutMs: 30 });
  assert.equal(r.code, 'timeout');
  assert.ok(Date.now() - started < 1000);
});

test('an over-cap response body is cancelled before JSON parsing', async () => {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('{"response":"' + 'x'.repeat(600 * 1024) + '"}'));
      controller.close();
    }
  });
  const f = fakeFetch(async () => ({ ok: true, status: 200, body }));
  const r = await analyzeNotice(NOTICE, { mode: MODES.OLLAMA, model: 'm', fetchImpl: f });
  assert.equal(r.code, 'response-too-large');
});
