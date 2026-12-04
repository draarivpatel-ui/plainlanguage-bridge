// PlainLanguage Bridge page logic. Builds every node with createElement and textContent: no HTML
// strings, so pasted notice text can never become markup.

import { t, plural, STRINGS, LANG_NAMES } from './i18n.mjs';
import { SAMPLES, PRIVACY_DEMO_HEADER, getSample } from './samples.mjs';
import { scanPII, redactPII, maskValue } from './pii-guard.mjs';
import { instructionPolarity } from './grounding.mjs';
import { analyzeNotice, detectBrowserAI, listOllamaModels, validateOllamaUrl, MODES, MAX_INPUT_CHARS } from './ai-adapter.mjs';
import { verifyOllamaBinding } from './ollama-binding.mjs';
import { smartClip } from './text-clip.mjs';
import { runSelfTests } from './selftest.mjs';

const $ = (id) => document.getElementById(id);
const PRINT_CAPS = { summary: 3, actions: 4, cautions: 2, deadlines: 3, documents: 3, contacts: 3, unverified: 2, cited: 5 };
const PRINT_TEXT_MAX = 130;
const JUDGE_EXPECTED_MISSING = ['cost'];
const JUDGE_DEMO_NOTICE = `Brindlewood Independent School District Health Services
Student Vision and Hearing Screening Clinic

The district will provide a vision and hearing screening clinic program for students in grades 1, 3, 5, and 7 on Tuesday, October 14 in the school health room.
A parent or guardian who does not want a student screened must submit a written opt-out note to the school nurse by Friday, October 10.
Students who wear glasses or hearing aids should bring them on the screening day.
Screening results will be sent home with students after review by the campus nurse.
Questions may be directed to the Health Services Office at 555-555-0188.`;

const state = {
  lang: 'en',
  mode: MODES.BASELINE,
  sampleId: null,
  pii: { findings: [], checked: new Set(), unchecked: new Set() },
  redactedCount: null,
  result: null,
  error: null,
  busy: false,
  browserState: 'unsupported',
  ollama: { status: 'idle', models: [], base: null, error: null },
  selftest: null,
  highlighted: null,
  scanTimer: null,
  runs: 0,
  requestSeq: 0,
  ollamaSeq: 0,
  judgeSeq: 0,
  judge: { status: 'idle', running: false, result: null }
};

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

const tr = (key, vars) => t(state.lang, key, vars);
const pl = (key, n, vars) => plural(state.lang, key, n, vars);

function announce(msg) {
  const a = $('announce');
  a.textContent = '';
  requestAnimationFrame(() => { a.textContent = msg; });
}

// ---------- static strings ----------

function renderStatic() {
  document.documentElement.lang = state.lang;
  document.title = tr('app.title');
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = tr(node.dataset.i18n);
  for (const b of document.querySelectorAll('.lang-switch .seg')) b.setAttribute('aria-pressed', String(b.dataset.lang === state.lang));
  $('print-sheet').setAttribute('aria-label', tr('print'));
  const select = $('sample-select');
  const current = select.value;
  select.replaceChildren(el('option', { value: '', text: tr('input.sample.none') }), ...SAMPLES.map((s) => el('option', { value: s.id, text: s.title[state.lang] })));
  select.value = current;
  renderCharCount();
  renderBrowserStatus();
  renderOllama();
  renderJudge();
}

function renderCharCount() {
  const n = $('notice-input').value.length;
  $('char-count').textContent = pl('input.chars', n);
}

// ---------- privacy gate ----------

function findingKey(f) {
  return `${f.type}:${String(f.value).normalize('NFKC')}`;
}

function rescanPII() {
  const text = $('notice-input').value;
  if (text.length > MAX_INPUT_CHARS) {
    state.pii = { findings: [], checked: new Set(), unchecked: new Set() };
    state.error = { code: 'too-long' };
    renderPII();
    renderResults();
    return;
  }
  if (state.error && state.error.code === 'too-long') state.error = null;
  const scan = scanPII(text);
  const prev = state.pii;
  const checked = new Set();
  // Consent belongs to the exact value and type, never to a position. A same-length replacement
  // therefore has a different key and returns to the default review state.
  for (const f of scan.findings) {
    const key = findingKey(f);
    if (prev.checked.has(key)) checked.add(key);
    else if (!(prev.unchecked && prev.unchecked.has(key)) && f.context === 'personal') checked.add(key);
  }
  state.pii = { findings: scan.findings, checked, unchecked: prev.unchecked || new Set() };
  renderPII();
}

function renderPII() {
  const { findings, checked } = state.pii;
  const panel = $('pii-panel');
  const clean = $('pii-clean');
  const hasText = $('notice-input').value.trim().length > 0;
  const personal = findings.filter((f) => f.context === 'personal').length;
  const publicOnly = findings.length - personal;
  const showPanel = personal > 0 || checked.size > 0;
  const parts = [];
  if (state.redactedCount) parts.push(pl('pii.redacted', state.redactedCount));
  if (!showPanel) {
    parts.push(tr('pii.clean'));
    if (publicOnly) parts.push(pl('pii.publicKept', publicOnly));
  }
  clean.hidden = !hasText || parts.length === 0 || (showPanel && !state.redactedCount);
  clean.textContent = parts.join(' ');
  panel.hidden = !showPanel;
  if (showPanel) {
    $('pii-heading').textContent = `${tr('pii.heading')} (${findings.length})`;
    $('pii-list').replaceChildren(...findings.map((f) => {
      const id = `pii-${f.id}`;
      return el('li', { class: `pii-item is-${f.context}` },
        el('input', { type: 'checkbox', id, checked: checked.has(findingKey(f)), onchange: (e) => {
          const key = findingKey(f);
          if (e.target.checked) { state.pii.checked.add(key); state.pii.unchecked.delete(key); }
          else { state.pii.checked.delete(key); state.pii.unchecked.add(key); }
          if (state.error && state.error.code === 'pii-unresolved') state.error = null;
          renderAnalyzeGate();
        } }),
        el('label', { for: id },
          el('span', { class: 'pii-type', text: tr(`pii.type.${f.type}`) }),
          el('span', { class: 'pii-mask', text: maskValue(f) }),
          el('span', { class: 'pii-ctx', text: tr(f.context === 'public' ? 'pii.public' : 'pii.personal') })));
    }));
  }
  renderAnalyzeGate();
}

function renderAnalyzeGate() {
  const blocked = state.pii.checked.size > 0;
  $('redact-btn').disabled = !blocked;
  if (blocked && !state.error) $('input-error').textContent = tr('pii.blocked');
  else if (!state.error) $('input-error').textContent = '';
}

function redactChecked() {
  const input = $('notice-input');
  // Redaction rescans the exact text being edited so stale positions can never survive an edit.
  const scan = scanPII(input.value);
  const keys = new Set([...state.pii.checked]);
  const freshChecked = new Set(scan.findings.filter((f) => keys.has(findingKey(f))).map((f) => findingKey(f)));
  const r = redactPII(input.value, scan.findings, (f) => freshChecked.has(findingKey(f)));
  input.value = r.text;
  state.redactedCount = r.redacted;
  state.pii = { findings: [], checked: new Set(), unchecked: new Set() };
  invalidateResult();
  rescanPII();
  renderCharCount();
  announce(pl('pii.redacted', r.redacted));
}

// ---------- engines ----------

function renderBrowserStatus() {
  $('browser-status').textContent = tr(`browser.${state.browserState}`);
  const usable = ['available', 'downloadable', 'downloading'].includes(state.browserState);
  $('mode-browser').disabled = !usable;
  $('choice-browser').classList.toggle('is-disabled', !usable);
}

function renderOllama() {
  const o = state.ollama;
  const status = $('ollama-status');
  if (o.status === 'checking') status.textContent = tr('ollama.status.checking');
  else if (o.status === 'ok') status.textContent = pl('ollama.status.ok', o.models.length);
  else if (o.status === 'fail') status.textContent = o.error && o.error !== 'unreachable' ? tr(`error.${o.error}`) : tr('ollama.status.fail');
  else status.textContent = tr('ollama.status.idle');
  const select = $('ollama-model');
  const current = select.value;
  select.replaceChildren(...(o.models.length ? o.models.map((m) => el('option', { value: m, text: m })) : [el('option', { value: '', text: tr('engine.ollama.none') })]));
  if (o.models.includes(current)) select.value = current;
  $('ollama-fields').classList.toggle('is-active', state.mode === MODES.OLLAMA);
}

function clearOllamaVerification() {
  state.ollamaSeq += 1;
  state.ollama = { status: 'idle', models: [], base: null, error: null };
  if (state.result?.mode === MODES.OLLAMA) invalidateResult();
  renderOllama();
}

async function connectOllama() {
  const url = $('ollama-url').value;
  const seq = ++state.ollamaSeq;
  const v = validateOllamaUrl(url);
  if (!v.ok) {
    state.ollama = { status: 'fail', models: [], base: null, error: v.code };
    renderOllama();
    return;
  }
  state.ollama = { status: 'checking', models: [], base: null, error: null };
  renderOllama();
  try {
    const r = await listOllamaModels(url);
    if (seq !== state.ollamaSeq) return;
    state.ollama = { status: 'ok', models: r.models, base: r.base, error: null };
  } catch (e) {
    if (seq !== state.ollamaSeq) return;
    state.ollama = { status: 'fail', models: [], base: null, error: e.code || 'unreachable' };
  }
  renderOllama();
}

// ---------- analysis ----------

function invalidateResult() {
  state.result = null;
  state.error = null;
  state.highlighted = null;
  renderResults();
}

function inputHash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `${text.length}:${h.toString(16)}`;
}

async function runAnalysis() {
  if (state.busy) return;
  clearTimeout(state.scanTimer);
  rescanPII(); // the gate never relies on the debounced scan having run
  const text = $('notice-input').value;
  state.error = null;
  if (text.length > MAX_INPUT_CHARS) {
    state.error = { code: 'too-long' };
    renderResults();
    return;
  }
  if (state.pii.checked.size > 0) {
    state.error = { code: 'pii-unresolved' };
    renderResults();
    state.runs += 1;
    document.documentElement.dataset.runs = String(state.runs);
    return;
  }
  const acknowledgedPII = state.pii.findings.some((f) => f.context === 'personal');
  state.pii = { findings: scanPII(text).findings, checked: state.pii.checked, unchecked: state.pii.unchecked };
  let endpointCheck = null;
  if (state.mode === MODES.OLLAMA) {
    endpointCheck = verifyOllamaBinding($('ollama-url').value, state.ollama, $('ollama-model').value);
    if (!endpointCheck.ok) {
      state.error = { code: endpointCheck.code };
      renderResults();
      state.runs += 1;
      document.documentElement.dataset.runs = String(state.runs);
      return;
    }
  }
  const requestSeq = ++state.requestSeq;
  const binding = {
    inputHash: inputHash(text),
    sampleId: state.sampleId,
    lang: state.lang,
    mode: state.mode,
    endpoint: endpointCheck ? endpointCheck.base : null,
    ollamaModel: endpointCheck ? endpointCheck.model : null
  };
  state.busy = true;
  $('analyze-btn').disabled = true;
  $('analyze-btn').textContent = tr('analyzing');
  try {
    const r = await analyzeNotice(text, {
      mode: state.mode,
      lang: state.lang,
      ollamaUrl: endpointCheck ? endpointCheck.base : $('ollama-url').value,
      model: endpointCheck ? endpointCheck.model : $('ollama-model').value,
      acknowledgedPII,
      allowDownload: state.mode === MODES.BROWSER
    });
    const endpointCurrent = binding.mode !== MODES.OLLAMA || (() => {
      const c = verifyOllamaBinding($('ollama-url').value, state.ollama, $('ollama-model').value);
      return c.ok && c.base === binding.endpoint && c.model === binding.ollamaModel;
    })();
    const current = inputHash($('notice-input').value) === binding.inputHash && state.sampleId === binding.sampleId && state.lang === binding.lang && state.mode === binding.mode && state.requestSeq === requestSeq && endpointCurrent;
    if (r.ok && current) {
      state.result = { ...r, sampleId: binding.sampleId, binding, requestSeq };
      state.highlighted = null;
    } else if (!r.ok && current) {
      state.result = null;
      state.error = { code: r.code };
    }
  } finally {
    state.busy = false;
    $('analyze-btn').disabled = false;
    $('analyze-btn').textContent = tr('analyze');
  }
  renderResults();
  state.runs += 1;
  document.documentElement.dataset.runs = String(state.runs);
  if (state.result) announce(`${tr('results.heading')}: ${pl('results.grounded', groundedCount(state.result))}`);
}

function groundedCount(r) {
  return r.counts.summary + r.counts.actions + r.counts.deadlines + r.counts.documents + r.counts.contacts;
}

function modeLabel(mode) {
  if (mode === MODES.OLLAMA) return tr('engine.ollama');
  if (mode === MODES.BROWSER) return tr('engine.browser');
  return tr('engine.baseline');
}

function citeButton(n) {
  return el('button', {
    type: 'button', class: 'cite', dataset: { s: String(n) }, 'aria-label': tr('cite.aria', { n }),
    onclick: () => highlightSentence(n, true)
  }, tr('cite', { n }));
}

function highlightSentence(n, focus) {
  state.highlighted = n;
  for (const li of document.querySelectorAll('#source-list li')) {
    const on = li.dataset.s === String(n);
    li.classList.toggle('is-highlighted', on);
    if (on) li.setAttribute('aria-current', 'true'); else li.removeAttribute('aria-current');
  }
  for (const b of document.querySelectorAll('.cite')) b.classList.toggle('is-active', b.dataset.s === String(n));
  if (focus) {
    const target = document.querySelector(`#source-list li[data-s="${n}"]`);
    if (target) {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      target.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
      target.focus({ preventScroll: true });
    }
  }
}

function section(titleKey, items, renderItem, headingTag = 'h4') {
  return el('div', { class: 'out-section' },
    el(headingTag, { text: tr(titleKey) }),
    items.length ? el('ul', { class: 'out-list' }, items.map(renderItem)) : el('p', { class: 'meta', text: tr('none') }));
}

function renderResults() {
  const body = $('results-body');
  const r = state.result;
  const errorBox = $('input-error');
  errorBox.textContent = state.error ? tr(`error.${state.error.code}`, { max: MAX_INPUT_CHARS }) : '';
  if (!state.error) renderAnalyzeGate();
  if (!r) {
    body.replaceChildren(el('p', { class: 'empty', text: tr('results.empty') }));
    $('source-panel').hidden = true;
    $('print-sheet').replaceChildren();
    return;
  }
  const v = r.verified;
  const isAI = r.mode !== MODES.BASELINE;
  const head = el('div', { class: 'result-head' },
    el('p', { class: `mode-badge ${isAI ? 'is-ai' : 'is-baseline'}`, id: 'mode-badge', dataset: { mode: r.mode } },
      el('span', { class: 'mode-key', text: `${tr('results.mode')}: ` }), modeLabel(r.mode)),
    r.model ? el('p', { class: 'meta', text: tr('results.model', { model: r.model }) }) : null,
    isAI && r.lang !== state.lang ? el('p', { class: 'stale', text: tr('results.stale', { lang: LANG_NAMES[state.lang][r.lang] }) }) : null,
    !isAI && r.lang === 'es' ? el('p', { class: 'meta', text: tr('results.baselineEs') }) : null,
    el('p', { class: 'counts tabular', id: 'result-counts' },
      el('span', { text: pl('results.grounded', groundedCount(r)) }),
      el('span', { class: r.counts.unverified ? 'count-warn' : '', text: pl('results.unverified', r.counts.unverified) }),
      el('span', { class: r.counts.missing ? 'count-warn' : '', text: pl('results.missing', r.counts.missing) })),
    r.grade.source !== null ? el('p', { class: 'meta tabular', text: tr('results.gradeSourceOnly', r.grade) }) : null);

  const summary = el('section', { class: 'out-block', 'aria-labelledby': 'summary-heading' },
    el('h3', { id: 'summary-heading', text: tr('summary.heading') }),
    v.summary.length ? el('ul', { class: 'out-list summary-list' }, v.summary.map((line) =>
      el('li', {}, el('span', { class: 'out-text', text: line.text }), el('span', { class: 'cites' }, line.sources.map(citeButton)))))
      : el('p', { class: 'meta', text: tr('none') }));

  const itemRow = (item, prefix) => el('li', {},
    prefix || null,
    el('span', { class: 'out-text', text: item.text }),
    el('span', { class: 'cites' }, citeButton(item.source), item.corrected ? el('span', { class: 'meta', text: ` (${tr('corrected')})` }) : null));

  let checkId = 0;
  const affirmativeActions = [];
  const cautionActions = [];
  for (const a of v.actions) {
    if (a.negative === true || instructionPolarity(a.text).negative) cautionActions.push(a);
    else affirmativeActions.push(a);
  }
  const checklist = el('section', { class: 'out-block', 'aria-labelledby': 'checklist-heading' },
    el('h3', { id: 'checklist-heading', text: tr('checklist.heading') }),
    section('actions.heading', affirmativeActions, (a) => {
      const id = `act-${checkId += 1}`;
      return el('li', { class: 'check-item' },
        el('input', { type: 'checkbox', id }),
        el('label', { for: id, text: a.text }),
        el('span', { class: 'cites' }, citeButton(a.source)));
    }),
    ...(cautionActions.length ? [section('avoid.heading', cautionActions, (a) => {
      const row = itemRow(a, el('span', { class: 'kind kind-caution', text: tr('kind.caution') }));
      row.classList.add('caution-item');
      row.dataset.caution = 'true';
      return row;
    })] : []),
    section('deadlines.heading', v.deadlines, (d) => itemRow(d, el('span', { class: `kind kind-${d.kind === 'date' ? 'date' : 'deadline'}`, text: tr(d.kind === 'date' ? 'kind.date' : 'kind.deadline') }))),
    section('documents.heading', v.documents, (d) => itemRow(d)),
    section('contacts.heading', v.contacts, (c) => itemRow(c)));

  const missingItems = r.missing.map((k) => el('li', { class: 'missing-item', dataset: { missing: k }, text: tr(`missing.${k}`) }));
  const missing = el('section', { class: 'out-block block-missing', 'aria-labelledby': 'missing-heading', id: 'missing-panel' },
    el('h3', { id: 'missing-heading', text: tr('missing.heading') }),
    missingItems.length ? el('ul', { class: 'out-list' }, missingItems) : el('p', { class: 'meta', text: tr('missing.none') }),
    r.unverified.length ? el('div', { class: 'unverified', id: 'unverified-panel' },
      el('h4', { text: tr('unverified.heading') }),
      el('p', { class: 'meta', text: pl('unverified.lead', r.unverified.length) }),
      el('ul', { class: 'out-list' }, r.unverified.map((u) => el('li', {},
        el('span', { class: 'kind kind-unverified', text: tr(`section.${u.section}`) }),
        el('q', { class: 'out-text', text: u.text || '…' }),
        el('span', { class: 'reason', text: tr(`reason.${u.reason}`, { token: u.token ? u.token.value : '' }) }))))) : null,
    r.modelNotes.length ? el('div', { class: 'notes' },
      el('h4', { text: tr('notes.heading') }),
      el('ul', { class: 'out-list' }, r.modelNotes.map((n) => el('li', { text: n })))) : null);

  const printBtn = el('button', { type: 'button', class: 'btn', id: 'print-btn', onclick: () => window.print() }, tr('print'));
  body.replaceChildren(head, summary, checklist, missing, printBtn);

  $('source-panel').hidden = false;
  $('source-heading').textContent = `${tr('source.heading')} (${pl('source.count', r.sentences.length)})`;
  $('source-list').replaceChildren(...r.sentences.map((s) => el('li', { dataset: { s: String(s.n) }, tabindex: '-1', id: `src-${s.n}` },
    el('span', { class: 'sn tabular', text: `S${s.n}` }), el('span', { class: 'st', text: s.text }))));
  if (state.highlighted) highlightSentence(state.highlighted, false);
  renderPrint();
}

// ---------- judge proof demo ----------

function sameStringList(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function judgeMetricText(key, vars) {
  return tr(key, vars);
}

function renderJudge() {
  const card = $('judge-card');
  if (!card) return;
  const j = state.judge;
  card.classList.toggle('is-pass', j.status === 'pass');
  card.classList.toggle('is-running', j.status === 'running');
  card.classList.toggle('is-fail', j.status === 'fail');
  $('judge-status').textContent = tr(`judge.status.${j.status}`);
  $('judge-demo').textContent = j.running ? tr('judge.running') : tr('judge.run');
  $('judge-demo').disabled = j.running;
  const r = j.result;
  if (!r) {
    $('judge-summary').textContent = tr(j.status === 'running' ? 'judge.summary.running' : 'judge.summary.idle');
    for (const id of ['notice', 'engine', 'grounding', 'missing', 'selftest']) $(`judge-metric-${id}`).textContent = tr('judge.value.pending');
    $('judge-checks').replaceChildren();
    return;
  }
  $('judge-summary').textContent = tr(j.status === 'pass' ? 'judge.summary.pass' : 'judge.summary.fail', {
    items: r.groundedTotal,
    unverified: r.unverifiedTotal,
    selftest: r.selftestPassed
  });
  $('judge-metric-notice').textContent = judgeMetricText('judge.value.notice');
  $('judge-metric-engine').textContent = judgeMetricText('judge.value.engine');
  $('judge-metric-grounding').textContent = judgeMetricText('judge.value.grounding', { items: r.groundedTotal, unverified: r.unverifiedTotal });
  $('judge-metric-missing').textContent = judgeMetricText('judge.value.missing', { missing: r.missingCount });
  $('judge-metric-selftest').textContent = judgeMetricText('judge.value.selftest', { passed: r.selftestPassed, total: r.selftestTotal });
  $('judge-checks').replaceChildren(...r.checks.map((check) => el('li', { class: check.ok ? 'is-pass' : 'is-fail', dataset: { judgeCheck: check.id } },
    el('span', { class: 'judge-check-mark', text: tr(check.ok ? 'judge.check.pass' : 'judge.check.fail') }),
    el('span', { text: tr(`judge.check.${check.id}`) }))));
}

async function runJudgeDemo() {
  if (state.busy || state.judge.running) return;
  const seq = ++state.judgeSeq;
  state.judge = { status: 'running', running: true, result: null };
  renderJudge();
  let result = null;
  try {
    for (const radio of document.querySelectorAll('input[name="mode"]')) radio.checked = radio.value === MODES.BASELINE;
    state.mode = MODES.BASELINE;
    renderOllama();
    loadText(JUDGE_DEMO_NOTICE, null);
    await runAnalysis();
    const analyses = {};
    for (const lang of ['en', 'es']) analyses[lang] = await analyzeNotice(JUDGE_DEMO_NOTICE, { mode: MODES.BASELINE, lang });
    const selftest = await runSelfTests();
    if (seq !== state.judgeSeq) return;
    const en = analyses.en;
    const es = analyses.es;
    const groundedTotal = (en.ok ? groundedCount(en) : 0) + (es.ok ? groundedCount(es) : 0);
    const unverifiedTotal = (en.ok ? en.unverified.length : 1) + (es.ok ? es.unverified.length : 1);
    const missingCount = en.ok ? en.missing.length : 0;
    const selftestPassed = selftest.filter((x) => x.ok).length;
    const checks = [
      { id: 'notice', ok: $('notice-input').value === JUDGE_DEMO_NOTICE && JUDGE_DEMO_NOTICE.length > 500 },
      { id: 'analyzer', ok: Boolean(en.ok && es.ok && state.result && state.result.mode === MODES.BASELINE) },
      { id: 'grounding', ok: Boolean(en.ok && es.ok && groundedTotal > 0 && unverifiedTotal === 0) },
      { id: 'missing', ok: Boolean(en.ok && es.ok && sameStringList(en.missing, JUDGE_EXPECTED_MISSING) && sameStringList(es.missing, JUDGE_EXPECTED_MISSING)) },
      { id: 'selftest', ok: selftest.length === 8 && selftestPassed === selftest.length }
    ];
    const ok = checks.every((check) => check.ok);
    result = {
      groundedTotal,
      unverifiedTotal,
      missingCount,
      selftestPassed,
      selftestTotal: selftest.length,
      checks
    };
    state.judge = { status: ok ? 'pass' : 'fail', running: false, result };
  } catch (error) {
    if (seq !== state.judgeSeq) return;
    result = {
      groundedTotal: 0,
      unverifiedTotal: 1,
      missingCount: 0,
      selftestPassed: 0,
      selftestTotal: 8,
      checks: [
        { id: 'notice', ok: false },
        { id: 'analyzer', ok: false },
        { id: 'grounding', ok: false },
        { id: 'missing', ok: false },
        { id: 'selftest', ok: false }
      ]
    };
    state.judge = { status: 'fail', running: false, result };
  }
  renderJudge();
  announce(tr(`judge.status.${state.judge.status}`));
}

// ---------- one-page print sheet ----------

function clip(text) {
  return smartClip(text, PRINT_TEXT_MAX);
}

function renderPrint() {
  const r = state.result;
  const sheet = $('print-sheet');
  if (!r) { sheet.replaceChildren(); return; }
  const v = r.verified;
  const cited = new Set();
  const cite = (n) => { cited.add(n); return el('span', { class: 'p-cite tabular', text: `[S${n}]` }); };
  const more = (total, cap) => (total > cap ? el('li', { class: 'p-more', text: pl('print.more', total - cap) }) : null);
  const list = (items, cap, row) => el('ul', { class: 'p-list' }, items.slice(0, cap).map(row), more(items.length, cap));
  const sample = getSample(r.sampleId);
  const block = (key, items, cap, row) => el('div', { class: 'p-block' }, el('h3', { text: tr(key) }),
    items.length ? list(items, cap, row) : el('p', { class: 'p-none', text: tr('none') }));
  const box = (text, n) => el('li', { class: 'p-check' }, clip(text), ' ', cite(n));
  const printAffirmativeActions = [];
  const printCautionActions = [];
  for (const a of v.actions) {
    if (a.negative === true || instructionPolarity(a.text).negative) printCautionActions.push(a);
    else printAffirmativeActions.push(a);
  }

  const printed = el('div', { class: 'p-grid' },
    block('actions.heading', printAffirmativeActions, PRINT_CAPS.actions, (a) => box(a.text, a.source)),
    ...(printCautionActions.length ? [block('avoid.heading', printCautionActions, PRINT_CAPS.cautions, (a) => el('li', { class: 'p-caution' }, clip(a.text), ' ', cite(a.source)))] : []),
    block('deadlines.heading', v.deadlines, PRINT_CAPS.deadlines, (d) => el('li', {}, el('strong', { text: `${tr(d.kind === 'date' ? 'kind.date' : 'kind.deadline')}: ` }), d.text, ' ', cite(d.source))),
    block('documents.heading', v.documents, PRINT_CAPS.documents, (d) => box(d.text, d.source)),
    block('contacts.heading', v.contacts, PRINT_CAPS.contacts, (c) => el('li', {}, clip(c.text), ' ', cite(c.source))));

  const summary = el('div', { class: 'p-block p-summary' }, el('h3', { text: tr('summary.heading') }),
    v.summary.length ? list(v.summary, PRINT_CAPS.summary, (l) => el('li', {}, clip(l.text), ' ', ...l.sources.map(cite))) : el('p', { class: 'p-none', text: tr('none') }));

  const missing = el('div', { class: 'p-block p-missing' }, el('h3', { text: tr('missing.heading') }),
    r.missing.length ? el('ul', { class: 'p-list' }, r.missing.map((k) => el('li', { text: tr(`missing.${k}`) }))) : el('p', { class: 'p-none', text: tr('missing.none') }),
    r.unverified.length ? el('p', { class: 'p-unverified' }, el('strong', { text: `${tr('unverified.heading')}: ` }), pl('results.unverified', r.unverified.length),
      '. ', r.unverified.slice(0, PRINT_CAPS.unverified).map((u) => `“${clip(u.text || '…')}”`).join(' ')) : null);

  const citedList = [...cited].sort((a, b) => a - b);
  const sources = el('div', { class: 'p-block p-sources' }, el('h3', { text: tr('print.cited') }),
    el('ul', { class: 'p-list' }, citedList.slice(0, PRINT_CAPS.cited).map((n) => {
      const s = r.sentences.find((x) => x.n === n);
      return el('li', {}, el('span', { class: 'p-cite tabular', text: `S${n} ` }), clip(s ? s.text : ''));
    }), more(citedList.length, PRINT_CAPS.cited)));

  sheet.replaceChildren(...[
    el('header', { class: 'p-head' },
      el('h1', { text: `${tr('app.title')}: ${tr('print.title')}` }),
      el('p', { class: 'p-notice', text: sample ? sample.title[state.lang] : tr('print.pasted') })),
    el('p', { class: 'p-authority', text: tr('authority') }),
    el('p', { class: 'p-mode' }, el('strong', { text: `${tr('results.mode')}: ` }), modeLabel(r.mode), r.model ? ` (${r.model})` : ''),
    r.mode === MODES.BASELINE && r.lang === 'es' ? el('p', { class: 'p-lang meta', text: tr('results.baselineEs') }) : null,
    summary, printed, missing, sources,
    el('p', { class: 'p-foot', text: tr('print.footer') })
  ].filter(Boolean));
}

// ---------- self-test ----------

function renderSelfTest() {
  const results = state.selftest;
  if (!results) { $('selftest-summary').textContent = ''; $('selftest-list').replaceChildren(); return; }
  const passed = results.filter((x) => x.ok).length;
  $('selftest-summary').textContent = pl('selftest.result', results.length, { passed });
  $('selftest-list').replaceChildren(...results.map((x) => el('li', { class: x.ok ? 'is-pass' : 'is-fail', dataset: { id: x.id } },
    el('span', { class: 'st-mark', text: tr(x.ok ? 'selftest.pass' : 'selftest.fail') }), el('span', { text: tr(`selftest.${x.id}`) }))));
}

// ---------- language ----------

async function setLang(lang) {
  if (!STRINGS[lang] || lang === state.lang) return;
  state.lang = lang;
  renderStatic();
  renderPII();
  if (state.result && state.result.mode === MODES.BASELINE) {
    const prior = state.result;
    const r = await analyzeNotice(prior.text, { mode: MODES.BASELINE, lang });
    if (r.ok) state.result = { ...r, sampleId: prior.sampleId, binding: { ...prior.binding, lang }, requestSeq: prior.requestSeq };
  }
  renderResults();
  renderSelfTest();
  try { localStorage.setItem('plb-lang', lang); } catch { /* storage blocked */ }
}

// ---------- boot ----------

function loadText(text, sampleId) {
  $('notice-input').value = text;
  state.sampleId = sampleId;
  state.redactedCount = null;
  state.pii = { findings: [], checked: new Set(), unchecked: new Set() };
  invalidateResult();
  rescanPII();
  renderCharCount();
}

function boot() {
  $('boot-notice').hidden = true;
  let saved = null;
  try { saved = localStorage.getItem('plb-lang'); } catch { /* storage blocked */ }
  if (saved === 'es') state.lang = 'es';
  renderStatic();
  renderResults();

  for (const b of document.querySelectorAll('.lang-switch .seg')) b.addEventListener('click', () => setLang(b.dataset.lang));
  $('load-sample').addEventListener('click', () => {
    const s = getSample($('sample-select').value);
    if (s) loadText(s.text, s.id);
  });
  $('privacy-demo').addEventListener('click', () => {
    loadText(PRIVACY_DEMO_HEADER + SAMPLES[0].text, SAMPLES[0].id);
    $('pii-panel').scrollIntoView({ block: 'nearest' });
  });
  $('clear-input').addEventListener('click', () => { loadText('', null); $('notice-input').focus(); });
  $('notice-input').addEventListener('input', () => {
    state.sampleId = null;
    state.redactedCount = null;
    renderCharCount();
    if (state.result || state.error) invalidateResult();
    clearTimeout(state.scanTimer);
    state.scanTimer = setTimeout(rescanPII, 150);
  });
  $('redact-btn').addEventListener('click', redactChecked);
  $('analyze-btn').addEventListener('click', runAnalysis);
  $('judge-demo').addEventListener('click', runJudgeDemo);
  $('ollama-connect').addEventListener('click', connectOllama);
  for (const eventName of ['input', 'change']) $('ollama-url').addEventListener(eventName, clearOllamaVerification);
  for (const radio of document.querySelectorAll('input[name="mode"]')) {
    radio.addEventListener('change', () => { if (radio.checked) { state.mode = radio.value; renderOllama(); } });
  }
  $('selftest-run').addEventListener('click', async () => {
    $('selftest-run').disabled = true;
    try { state.selftest = await runSelfTests(); } finally { $('selftest-run').disabled = false; }
    renderSelfTest();
  });
  window.addEventListener('beforeprint', () => {
    const current = state.result && inputHash($('notice-input').value) === state.result.binding?.inputHash && state.sampleId === state.result.binding?.sampleId && state.lang === state.result.binding?.lang;
    if (state.result && !current) {
      state.result = null;
      state.error = { code: 'stale-print' };
      renderResults();
    } else renderPrint();
  });

  detectBrowserAI(state.lang).then((s) => { state.browserState = s; renderBrowserStatus(); });
  document.documentElement.classList.add('is-ready');
}

boot();
