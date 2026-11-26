// Headless Chrome audit for PlainLanguage Bridge. Drives the real page over the DevTools protocol with
// real pointer and keyboard input and fails on any console error, page exception, failed or external
// request, layout overflow or broken flow. Also prints every sample to PDF in English and Spanish and
// requires exactly one US Letter page each.
//
//   node tests/browser-audit.mjs                      screenshots and PDFs go to a fresh temp folder
//   node tests/browser-audit.mjs --update-artifacts   also refresh the tracked evidence in docs/evidence
//
// Safety: Chrome runs with a brand-new empty profile inside a folder this script creates with
// mkdtemp, and only that folder is removed afterwards. No existing browser profile is ever used.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { createServer } from '../scripts/serve.mjs';
import { validateArtifactsDir, writeArtifactFile } from './artifact-safety.mjs';
import { SAMPLES } from '../js/samples.mjs';
import { STRINGS } from '../js/i18n.mjs';
import { splitSentences } from '../js/grounding.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromePath = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TIMEOUT = Number(process.env.CDP_TIMEOUT_MS || 45000);
const updateArtifacts = process.argv.includes('--update-artifacts');
// Validate an optional artifact destination before allocating any scratch directory or launching
// Chrome, so a rejected destination leaves nothing behind.
const extraDirArg = process.argv.find((a) => a.startsWith('--artifacts-dir='));
const extraDir = extraDirArg ? validateArtifactsDir(extraDirArg.slice('--artifacts-dir='.length), { root, cwd: process.cwd() }) : null;
const tmpRoot = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'plb-audit-'));
const profileDir = path.join(tmpRoot, 'chrome-profile');
const tmpArtifacts = path.join(tmpRoot, 'artifacts');
const evidenceDir = path.join(root, 'docs', 'evidence');
fs.mkdirSync(profileDir);
fs.mkdirSync(tmpArtifacts);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
let failures = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok) });
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
}

function saveArtifact(name, buf) {
  writeArtifactFile(tmpArtifacts, name, buf);
  if (extraDir) writeArtifactFile(extraDir, name, buf);
  if (updateArtifacts) writeArtifactFile(evidenceDir, name, buf, { overwrite: true });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

class CDP {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); this.handlers = new Map(); }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.onopen = resolve;
      this.ws.onerror = () => reject(new Error('CDP socket failed'));
      this.ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id !== undefined) {
          const p = this.pending.get(msg.id);
          if (!p) return;
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.error) p.reject(new Error(`${p.method}: ${JSON.stringify(msg.error)}`));
          else p.resolve(msg.result);
        } else {
          for (const h of this.handlers.get(msg.method) || []) h(msg.params);
        }
      };
    });
  }
  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }
  once(method) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), TIMEOUT);
      const fn = (params) => {
        clearTimeout(timer);
        const list = this.handlers.get(method);
        list.splice(list.indexOf(fn), 1);
        resolve(params);
      };
      this.on(method, fn);
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`timeout ${method}`)); }, TIMEOUT);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`eval failed: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description || ''}`.slice(0, 600));
    return r.result.value;
  }
}

// Saved only to the temp folder (and --artifacts-dir), never to tracked evidence: these show a mocked model.
function saveTempOnly(name, buf) {
  writeArtifactFile(tmpArtifacts, name, buf);
  if (extraDir) writeArtifactFile(extraDir, name, buf);
}

// A fake Chrome Prompt API for the browser check. It returns one set of grounded claims plus invented
// ones, so the real page must show the AI badge and quarantine the inventions. Clearly a mock.
function fakeLanguageModelScript() {
  const sample = SAMPLES.find((x) => x.id === 'immunization-clinic-consent');
  const S = splitSentences(sample.text);
  const n = (frag) => S.find((x) => x.text.includes(frag)).n;
  const good = {
    summary: [
      { text: 'A free vaccine clinic is on Wednesday, August 4.', sources: [n('free immunization clinic')] },
      { text: 'The clinic is on August 12.', sources: [n('free immunization clinic')] }
    ],
    actions: [
      { text: 'Sign the consent form.', source: n('must sign the vaccine'), quote: 'must sign the vaccine consent form' },
      { text: 'Pay the $15 fee at the door.', source: n('no cost'), quote: 'pay the fee at the door' }
    ],
    deadlines: [{ text: 'Return the form by Friday, July 30.', date: 'July 30', source: n('July 30'), quote: 'Return the signed consent form to the school nurse by Friday, July 30' }],
    documents: [],
    contacts: [{ text: 'Text 555-555-0999 for help.', source: n('0168'), quote: "call the school nurse's office" }],
    notes: ['The notice does not say what happens if the clinic is full.']
  };
  return `(() => {
    const GOOD = ${JSON.stringify(JSON.stringify(good))};
    window.LanguageModel = {
      availability: async () => 'available',
      create: async () => ({
        prompt: async () => (window.__fakeLM === 'hold' ? new Promise((resolve) => { window.__releaseLM = () => resolve(GOOD); }) : window.__fakeLM === 'malformed' ? '{"summary": [ {"text": "unfinished' : GOOD),
        destroy() {}
      })
    };
  })();`;
}

function fakeGroundingProbeScript() {
  const good = {
    summary: [],
    actions: [
      { text: 'Bring your passport.', source: 1, quote: 'No passport is required' },
      { text: 'Bring your student card.', source: 1, quote: 'bring your student card' },
      { text: 'Sign the consent form.', source: 2, quote: "You don't need to sign the consent form" },
      { text: 'Visit example.school/forma.', source: 4, quote: 'Register at example.school/FormA' },
      { text: 'Submit the application to office@example.org.', source: 5, quote: 'for questions, email the help desk' },
      { text: 'Submit the application by email.', source: 5, quote: 'for questions, email the help desk' },
      { text: 'Email the help desk with your questions and application.', source: 5, quote: 'for questions, email the help desk' },
      { text: 'Bring your medical card.', source: 6, quote: 'Do not bring the signed consent form and medical card' },
      { text: 'Bring your birth certificate.', source: 8, quote: 'No birth certificate is required' }
    ],
    deadlines: [
      { text: 'The session is at 2026-03-05T09:00Z.', date: '2026-03-05T09:00Z', source: 3, quote: 'The first session is 2026-03-04T09:00Z' },
      { text: 'The first session is at 2026-03-04T09:00Z.', date: '2026-03-04T09:00Z', source: 3, quote: 'The first session is 2026-03-04T09:00Z' }
    ],
    documents: [{ text: 'Signed consent form', source: 6, quote: 'Do not bring the signed consent form' }],
    contacts: [],
    notes: []
  };
  return `(() => {
    const GOOD = ${JSON.stringify(JSON.stringify(good))};
    window.LanguageModel = {
      availability: async () => 'available',
      create: async () => ({ prompt: async () => GOOD, destroy() {} })
    };
  })();`;
}

function endpointProbeModelOutput() {
  return JSON.stringify({
    summary: [{ text: 'Bring your student card.', sources: [1] }],
    actions: [{ text: 'Bring your student card.', source: 1, quote: 'Bring your student card' }],
    deadlines: [{ text: 'Return the permission form by Friday, May 1.', date: 'May 1', source: 2, quote: 'Return the permission form by Friday, May 1' }],
    documents: [],
    contacts: [{ text: 'Office 555-555-0100', source: 3, quote: 'Call the office at 555-555-0100' }],
    notes: []
  });
}

function fakeOllamaFetchScript() {
  const payload = JSON.stringify({ response: endpointProbeModelOutput() });
  const tags = JSON.stringify({ models: [{ name: 'localtest' }] });
  return `(() => {
    const originalFetch = window.fetch ? window.fetch.bind(window) : null;
    const payload = ${JSON.stringify(payload)};
    const tags = ${JSON.stringify(tags)};
    window.__ollamaCalls = [];
    window.fetch = async (input, init = {}) => {
      const url = String(input);
      if (!/^http:\\/\\/(?:127\\.0\\.0\\.1|localhost):11434\\//.test(url)) {
        return originalFetch ? originalFetch(input, init) : Promise.reject(new TypeError('fetch unavailable'));
      }
      window.__ollamaCalls.push({ url, body: typeof init.body === 'string' ? init.body : '' });
      const body = url.endsWith('/api/tags') ? tags : payload;
      return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
  })();`;
}

function stressNotice() {
  const lines = ['Example District Spring Activities Packet', ''];
  for (let i = 1; i <= 14; i += 1) {
    lines.push(`Please return the signed field trip permission form and the emergency medical information card for activity ${i} to the main office by Friday, March ${i + 1}, 2027, or call the front office at 555-555-01${10 + i} if you need help completing the long application packet.`);
  }
  return lines.join('\n');
}

function pdfPages(buf) {
  return (buf.toString('latin1').match(/\/Type\s*\/Page(?!s)/g) || []).length;
}

async function main() {
  const server = createServer(root);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let chrome = null;
  let exited = Promise.resolve();
  let cdp = null;
  const errors = { console: [], exceptions: [], failed: [], external: [], badStatus: [] };
  try {
    const port = await freePort();
    chrome = spawn(chromePath, [
      '--headless=new', '--mute-audio', '--no-first-run', '--no-default-browser-check',
      `--user-data-dir=${profileDir}`, `--remote-debugging-port=${port}`, '--remote-allow-origins=*',
      '--disable-component-update', '--disable-sync', '--disable-background-networking', '--disable-default-apps',
      '--disable-extensions', '--metrics-recording-only', '--hide-scrollbars', '--force-color-profile=srgb', 'about:blank'
    ], { stdio: ['ignore', 'ignore', 'ignore'] });
    exited = new Promise((resolve) => chrome.once('close', resolve));
    const spawnFailed = new Promise((_, reject) => chrome.once('error', (e) => reject(new Error(`Chrome failed to start: ${e.message}`))));
    spawnFailed.catch(() => {});
    const findTarget = async () => {
      for (let i = 0; i < 150; i += 1) {
        try {
          const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
          const url = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl;
          if (url) return url;
        } catch { /* still starting */ }
        if (chrome.exitCode !== null) throw new Error(`Chrome exited early with code ${chrome.exitCode}`);
        await sleep(200);
      }
      throw new Error('Chrome did not expose a page target');
    };
    const wsUrl = await Promise.race([findTarget(), spawnFailed]);
    cdp = new CDP(wsUrl);
    await cdp.connect();
    await Promise.all(['Page.enable', 'Runtime.enable', 'Network.enable', 'Log.enable'].map((m) => cdp.send(m)));
    cdp.on('Runtime.consoleAPICalled', (p) => { if (p.type === 'error' || p.type === 'assert' || p.type === 'warning') errors.console.push(p.args.map((a) => a.value ?? a.description).join(' ')); });
    cdp.on('Runtime.exceptionThrown', (p) => errors.exceptions.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text));
    cdp.on('Log.entryAdded', (p) => { if (p.entry.level === 'error' || p.entry.level === 'warning') errors.console.push(`${p.entry.source}: ${p.entry.text} ${p.entry.url || ''}`); });
    cdp.on('Network.requestWillBeSent', (p) => {
      const u = p.request.url;
      let reqOrigin = null;
      try { reqOrigin = new URL(u).origin; } catch { reqOrigin = null; }
      if (reqOrigin !== origin && !u.startsWith('data:') && !u.startsWith('blob:')) errors.external.push(u);
    });
    cdp.on('Network.loadingFailed', (p) => { if (!p.canceled) errors.failed.push(`${p.errorText} ${p.requestId}`); });
    cdp.on('Network.responseReceived', (p) => { if (p.response.status >= 400) errors.badStatus.push(`${p.response.status} ${p.response.url}`); });

    const viewport = async (width, height, mobile = false) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    };
    const load = async () => {
      const loaded = cdp.once('Page.loadEventFired');
      load.n = (load.n || 0) + 1;
      await cdp.send('Page.navigate', { url: `${origin}/?run=${load.n}` });
      await loaded;
      for (let i = 0; i < 100; i += 1) {
        if (await cdp.eval(`document.documentElement.classList.contains('is-ready')`)) return;
        await sleep(100);
      }
      throw new Error('app never became ready');
    };
    const shot = async (name) => {
      await cdp.send('Page.captureScreenshot', { format: 'png' });
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      saveArtifact(`${name}.png`, Buffer.from(data, 'base64'));
    };
    const fullShot = async (name) => {
      const h = await cdp.eval('Math.min(document.documentElement.scrollHeight, 2400)');
      const w = await cdp.eval('document.documentElement.clientWidth');
      await cdp.send('Page.captureScreenshot', { format: 'png' });
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: w, height: h, scale: 1 } });
      saveArtifact(`${name}.png`, Buffer.from(data, 'base64'));
    };
    const text = (sel) => cdp.eval(`(document.querySelector(${JSON.stringify(sel)})?.textContent || '').trim()`);
    const click = async (selector, label = selector) => {
      const box = await cdp.eval(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        const hit = document.elementFromPoint(x, y);
        const ok = Boolean(hit && (hit === el || el.contains(hit) || (el.labels && [...el.labels].some((l) => l.contains(hit)))));
        return { x, y, hit: ok, what: hit ? (hit.id || hit.className || hit.tagName) : 'nothing', rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] };
      })()`);
      if (!box) throw new Error(`click target missing: ${label}`);
      if (!box.hit) throw new Error(`click target covered: ${label} by ${box.what} at ${JSON.stringify(box.rect)}`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
      await sleep(120);
    };
    const key = async (name, code, keyCode) => {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code, windowsVirtualKeyCode: keyCode });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode: keyCode });
      await sleep(80);
    };
    const typeInto = async (selector, value) => {
      await click(selector);
      await cdp.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.select && el.select(); return true; })()`);
      await cdp.send('Input.insertText', { text: value });
      await sleep(250);
    };
    const selectOllamaMode = async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await click('#mode-ollama');
        for (let i = 0; i < 20; i += 1) {
          if (await cdp.eval(`document.getElementById('mode-ollama').checked && document.getElementById('ollama-fields').classList.contains('is-active')`)) return;
          await sleep(50);
        }
      }
      throw new Error('Ollama mode did not activate');
    };
    const connectOllama = async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await click('#ollama-connect');
        for (let i = 0; i < 25; i += 1) {
          if ((await text('#ollama-status')).startsWith('Connected.')) return;
          await sleep(100);
        }
      }
      throw new Error(`Ollama mock did not connect: ${await text('#ollama-status')}`);
    };
    const pickSample = async (id) => {
      await cdp.eval(`(() => { const s = document.getElementById('sample-select'); s.value = ${JSON.stringify(id)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      await click('#load-sample');
      await sleep(250);
    };
    // Waits for the page's own completion counter, so a slow run can never be read half-rendered.
    const analyze = async () => {
      const before = Number(await cdp.eval(`document.documentElement.dataset.runs || 0`));
      await click('#analyze-btn');
      for (let i = 0; i < 200; i += 1) {
        if (Number(await cdp.eval(`document.documentElement.dataset.runs || 0`)) > before) break;
        await sleep(50);
      }
      await sleep(80);
    };
    const setLang = async (lang) => { await click(`#lang-${lang}`); await sleep(300); };
    const overflow = () => cdp.eval('document.documentElement.scrollWidth - document.documentElement.clientWidth');
    const overflowCulprits = () => cdp.eval(`(() => {
      const w = document.documentElement.clientWidth;
      return [...document.querySelectorAll('#app *')].filter((e) => e.getBoundingClientRect().right > w + 0.5 && getComputedStyle(e).display !== 'none')
        .slice(0, 4).map((e) => (e.id || e.className || e.tagName) + ':' + Math.round(e.getBoundingClientRect().right)).join(', ');
    })()`);

    // ---------- desktop, English ----------
    await viewport(1440, 1000);
    await load();
    check('boot notice is hidden once the app runs', await cdp.eval(`document.getElementById('boot-notice').hidden`));
    check('page title is the product name', (await cdp.eval('document.title')) === 'PlainLanguage Bridge');
    check('authority banner is visible', (await text('#authority')) === STRINGS.en.authority);
    check('baseline engine is selected by default', await cdp.eval(`document.querySelector('input[name=mode]:checked').value === 'baseline'`));
    check('on-device AI is reported honestly in headless Chrome', (await text('#browser-status')).length > 0, await text('#browser-status'));

    // Keyboard: first Tab lands on the skip link with a visible focus ring.
    await key('Tab', 'Tab', 9);
    const focus = await cdp.eval(`(() => { const a = document.activeElement; const s = getComputedStyle(a); return { cls: a.className, outline: s.outlineStyle, width: s.outlineWidth }; })()`);
    check('first Tab focuses the skip link with a visible focus ring', focus.cls === 'skip' && focus.outline === 'solid' && focus.width === '3px', JSON.stringify(focus));

    // Empty input is refused in both languages.
    await analyze();
    check('empty notice shows the English validation error', (await text('#input-error')) === STRINGS.en['error.empty']);
    check('empty notice produces no results', !(await cdp.eval(`Boolean(document.getElementById('mode-badge'))`)));
    await typeInto('#notice-input', '    \n   ');
    await analyze();
    check('whitespace-only notice is refused too', (await text('#input-error')) === STRINGS.en['error.empty']);
    await setLang('es');
    await analyze();
    check('empty notice shows the Spanish validation error', (await text('#input-error')) === STRINGS.es['error.empty']);
    await setLang('en');
    await click('#clear-input');

    // All 8 samples in English and Spanish: grounded, labelled baseline, and one printed page each.
    let pdfOk = 0;
    for (const lang of ['en', 'es']) {
      await setLang(lang);
      for (const s of SAMPLES) {
        await pickSample(s.id);
        await analyze();
        const state = await cdp.eval(`(() => ({
          badge: document.getElementById('mode-badge')?.textContent || '',
          mode: document.getElementById('mode-badge')?.dataset.mode,
          counts: document.getElementById('result-counts')?.textContent || '',
          unverified: Boolean(document.getElementById('unverified-panel')),
          sources: document.querySelectorAll('#source-list li').length,
          cites: document.querySelectorAll('#results-body .cite').length
        }))()`);
        check(`${s.id} (${lang}) is labelled as the offline baseline`, state.mode === 'baseline' && state.badge.includes(STRINGS[lang]['engine.baseline']), state.badge);
        check(`${s.id} (${lang}) shows grounded items with citations and nothing unverified`, state.cites > 0 && state.sources > 0 && !state.unverified, state.counts);
        await cdp.eval(`window.dispatchEvent(new Event('beforeprint')); true`);
        const pdf = await cdp.send('Page.printToPDF', { paperWidth: 8.5, paperHeight: 11, preferCSSPageSize: true, printBackground: true });
        const buf = Buffer.from(pdf.data, 'base64');
        const pages = pdfPages(buf);
        if (pages === 1) pdfOk += 1;
        check(`${s.id} (${lang}) prints to exactly 1 US Letter page`, pages === 1, `${pages} pages`);
        if (s.id === 'immunization-clinic-consent') {
          const printDom = await cdp.eval(`document.getElementById('print-sheet').innerText`);
          check(`immunization (${lang}) print DOM keeps full 1:00 p.m. and no null`, printDom.includes('1:00 p.m.') && !printDom.includes('1…') && !/\bnull\b/.test(printDom));
          saveArtifact(`print-${lang}.pdf`, buf);
        }
      }
    }
    check('all 16 sample prints are one page', pdfOk === 16, `${pdfOk}/16`);

    // Detailed English walk on one sample.
    await setLang('en');
    await pickSample('library-coding-workshop');
    await analyze();
    const missing = await cdp.eval(`[...document.querySelectorAll('#missing-panel [data-missing]')].map((e) => e.dataset.missing)`);
    check('a notice with only public office contacts shows a calm note, not the warning', (await cdp.eval(`document.getElementById('pii-panel').hidden`)) && (await text('#pii-clean')) === `${STRINGS.en['pii.clean']} 2 public contacts kept for the reader.`, await text('#pii-clean'));
    check('library sample flags the missing cost', JSON.stringify(missing) === '["cost"]', JSON.stringify(missing));
    check('reading-level estimate is shown', /grade/.test(await text('#results-body')));
    await click('#results-body .cite', 'first citation');
    const hl = await cdp.eval(`(() => { const li = document.querySelector('#source-list li.is-highlighted'); return li ? { s: li.dataset.s, focused: document.activeElement === li, current: li.getAttribute('aria-current') } : null; })()`);
    const firstCite = await cdp.eval(`document.querySelector('#results-body .cite').dataset.s`);
    check('clicking a citation highlights and focuses the exact source sentence', hl && hl.s === firstCite && hl.focused && hl.current === 'true', JSON.stringify(hl));
    await cdp.eval('window.scrollTo(0, 0); true');
    await shot('desktop-en-results');
    await fullShot('desktop-en-full');
    // Screen hides the print sheet with CSS; print media hides the app and shows the sheet.
    check('print sheet is hidden on screen by CSS', (await cdp.eval(`getComputedStyle(document.getElementById('print-sheet')).display`)) === 'none');
    check('print sheet has no permanent aria-hidden', !(await cdp.eval(`document.getElementById('print-sheet').hasAttribute('aria-hidden')`)));
    await cdp.send('Emulation.setEmulatedMedia', { media: 'print' });
    const printView = await cdp.eval(`(() => ({ app: getComputedStyle(document.getElementById('app')).display, sheet: getComputedStyle(document.getElementById('print-sheet')).display, text: document.getElementById('print-sheet').textContent }))()`);
    check('print media shows only the summary sheet', printView.app === 'none' && printView.sheet === 'block');
    check('print sheet keeps the authority banner, mode disclosure, citations and missing flags',
      printView.text.includes(STRINGS.en.authority) && printView.text.includes(STRINGS.en['engine.baseline']) && /\[S\d+\]/.test(printView.text) && printView.text.includes(STRINGS.en['missing.cost']));
    const readablePrint = await cdp.eval(`(() => {
      const sheet = document.getElementById('print-sheet');
      const items = [...sheet.querySelectorAll('li, p, h1, h3')];
      const visible = items.filter((e) => e.getClientRects().length > 0 && e.textContent.trim()).length;
      return { visible, text: sheet.innerText, overflow: sheet.scrollWidth - sheet.clientWidth };
    })()`);
    check('print layout renders visible text without horizontal overflow', readablePrint.visible > 10 && readablePrint.overflow <= 1, JSON.stringify(readablePrint.overflow));
    await shot('print-preview-en');
    await cdp.send('Emulation.setEmulatedMedia', { media: '' });

    // A very long unbroken form name must wrap inside its cell and leave the deadline readable.
    await pickSample('');
    await click('#clear-input');
    const longForm = `Return the ${'X'.repeat(180)} form by Friday, July 30 at 1:00 p.m. Call the office at 555-555-0100.`;
    await typeInto('#notice-input', longForm);
    await analyze();
    await cdp.send('Emulation.setEmulatedMedia', { media: 'print' });
    const longPrint = await cdp.eval(`(() => {
      const sheet = document.getElementById('print-sheet');
      const grid = sheet.querySelector('.p-grid');
      const blocks = [...sheet.querySelectorAll('.p-block, .p-grid > *')];
      return {
        text: sheet.innerText,
        sheetOverflow: sheet.scrollWidth - sheet.clientWidth,
        gridOverflow: grid ? grid.scrollWidth - grid.clientWidth : 99,
        blockOverflows: blocks.map((e) => e.scrollWidth - e.clientWidth)
      };
    })()`);
    check('a long unbroken form name wraps without pushing the July 30 deadline off the print sheet',
      longPrint.text.includes('July 30') && longPrint.text.includes('1:00 p.m.') && !/1\s*…/.test(longPrint.text) && !/\bnull\b/.test(longPrint.text) && longPrint.sheetOverflow <= 1 && longPrint.gridOverflow <= 1 && longPrint.blockOverflows.every((n) => n <= 1), JSON.stringify({ sheet: longPrint.sheetOverflow, grid: longPrint.gridOverflow, blocks: longPrint.blockOverflows }));
    await cdp.send('Emulation.setEmulatedMedia', { media: '' });

    // Prohibitions become caution rows, never affirmative checkboxes, on screen and in print. Office
    // closing and workshop end times stay plain dates, not submission deadlines.
    await pickSample('');
    await click('#clear-input');
    await typeInto('#notice-input', 'Do not bring the signed consent form but bring your student card. The counseling office closes at 5:00 p.m. on Friday, August 8. The workshop ends at 4:00 p.m. on Saturday, August 9.');
    await analyze();
    const cautionDom = await cdp.eval(`(() => ({
      labels: [...document.querySelectorAll('.check-item label')].map((e) => e.textContent),
      cautions: [...document.querySelectorAll('.caution-item')].map((e) => e.textContent),
      sections: [...document.querySelectorAll('#results-body .out-section')].map((e) => ({ heading: e.querySelector('h4')?.textContent || '', text: e.textContent })),
      printBlocks: [...document.querySelectorAll('#print-sheet .p-block')].map((e) => ({ heading: e.querySelector('h3')?.textContent || '', text: e.textContent })),
      printChecks: [...document.querySelectorAll('#print-sheet .p-check')].map((e) => e.textContent),
      printText: document.getElementById('print-sheet').innerText,
      printCheckCount: document.querySelectorAll('#print-sheet .p-check').length,
      deadlineKindCount: document.querySelectorAll('#results-body .kind-deadline').length,
      dateKindCount: document.querySelectorAll('#results-body .kind-date').length
    }))()`);
    check('prohibited instructions are caution rows, not screen checkboxes', !cautionDom.labels.some((x) => /do not bring|signed consent form/i.test(x)) && cautionDom.cautions.some((x) => /do not bring|not allowed/i.test(x)), JSON.stringify(cautionDom.labels));
    check('prohibited instructions are caution rows, not print checkboxes', !/Do not \/ avoid[\s\S]*□[\s\S]*Do not bring/i.test(cautionDom.printText) && cautionDom.printText.includes('Do not / avoid'), `printChecks=${cautionDom.printCheckCount}`);
    const screenDocuments = cautionDom.sections.find((x) => x.heading === STRINGS.en['documents.heading']);
    const printDocuments = cautionDom.printBlocks.find((x) => x.heading === STRINGS.en['documents.heading']);
    check('prohibited document has zero screen Documents checkbox rows', !screenDocuments || !/signed consent form/i.test(screenDocuments.text), screenDocuments ? screenDocuments.text : 'no documents section');
    check('prohibited document has zero print Documents checkbox rows', (!printDocuments || !/signed consent form/i.test(printDocuments.text)) && !cautionDom.printChecks.some((x) => /signed consent form/i.test(x)), printDocuments ? printDocuments.text : 'no documents block');
    check('comma-less but keeps Student card in screen and print Documents while excluding Signed consent form',
      Boolean(screenDocuments && printDocuments) && /student card/i.test(screenDocuments.text) && /student card/i.test(printDocuments.text) && !/signed consent form/i.test(screenDocuments.text) && !/signed consent form/i.test(printDocuments.text),
      JSON.stringify({ screen: screenDocuments?.text || '', print: printDocuments?.text || '' }));
    check('office closing and workshop end times are not submission deadlines', cautionDom.deadlineKindCount === 0 && cautionDom.dateKindCount >= 2, JSON.stringify({ deadlines: cautionDom.deadlineKindCount, dates: cautionDom.dateKindCount }));

    await click('#clear-input');
    await typeInto('#notice-input', 'Although the office closes August 8, registration forms are due August 11.');
    await analyze();
    const multiDateDom = await cdp.eval(`[...document.querySelectorAll('#results-body .out-section')].filter((e) => e.querySelector('h4')?.textContent === ${JSON.stringify(STRINGS.en['deadlines.heading'])}).flatMap((e) => [...e.querySelectorAll('li')].map((li) => ({ kind: li.querySelector('.kind')?.className || '', text: li.querySelector('.out-text')?.textContent || li.textContent })))`);
    const aug8Row = multiDateDom.find((x) => x.text.startsWith('August 8:'));
    const aug11Row = multiDateDom.find((x) => x.text.startsWith('August 11:'));
    check('concessive although office closure is a date and only registration is the deadline', aug8Row?.kind.includes('kind-date') && aug11Row?.kind.includes('kind-deadline'), JSON.stringify(multiDateDom));

    // Flood sample: missing deadline and contact.
    await pickSample('flood-prep');
    await analyze();
    const floodMissing = await cdp.eval(`[...document.querySelectorAll('#missing-panel [data-missing]')].map((e) => e.dataset.missing).sort()`);
    check('flood flyer flags the missing deadline and contact', JSON.stringify(floodMissing) === '["contact","deadline"]', JSON.stringify(floodMissing));

    // Spanish: everything re-renders, including results and self-test output.
    await click('#selftest-run');
    await sleep(800);
    check('self-test reports 8 of 8 in English', (await text('#selftest-summary')) === '8 of 8 checks passed', await text('#selftest-summary'));
    await setLang('es');
    check('html lang switches to es', (await cdp.eval('document.documentElement.lang')) === 'es');
    check('self-test output re-renders in Spanish', (await text('#selftest-summary')) === '8 de 8 pruebas aprobadas', await text('#selftest-summary'));
    const allEs = await cdp.eval(`[...document.querySelectorAll('[data-i18n]')].every((n) => n.textContent.trim().length > 0)`);
    check('every labelled string is filled in Spanish', allEs);
    check('authority banner switches to Spanish', (await text('#authority')) === STRINGS.es.authority);
    check('results re-render in Spanish with the baseline label', (await text('#mode-badge')).includes(STRINGS.es['engine.baseline']));
    check('Spanish baseline says quotes stay in the original language', (await text('#results-body')).includes(STRINGS.es['results.baselineEs']));
    check('Spanish missing flags render', (await text('#missing-panel')).includes(STRINGS.es['missing.contact']));
    await pickSample('immunization-clinic-consent');
    await analyze();
    await cdp.eval('window.scrollTo(0, 0); true');
    await shot('desktop-es-results');
    await cdp.send('Emulation.setEmulatedMedia', { media: 'print' });
    const esPrint = await cdp.eval(`document.getElementById('print-sheet').textContent`);
    check('Spanish print sheet keeps content and the original-language disclosure', esPrint.includes(STRINGS.es['results.baselineEs']) && esPrint.includes(STRINGS.es['engine.baseline']) && esPrint.length > 500, `${esPrint.length} chars`);
    await shot('print-preview-es');
    await cdp.send('Emulation.setEmulatedMedia', { media: '' });
    await setLang('en');

    // Privacy gate: detect, block, redact.
    await click('#privacy-demo');
    await sleep(400);
    const gate = await cdp.eval(`(() => ({ visible: !document.getElementById('pii-panel').hidden, items: document.querySelectorAll('#pii-list li').length, checked: document.querySelectorAll('#pii-list input:checked').length, text: document.getElementById('pii-panel').textContent }))()`);
    check('privacy demo shows the personal-details warning', gate.visible && gate.items >= 8, JSON.stringify({ items: gate.items, checked: gate.checked }));
    check('six personal details are pre-checked and office contacts are not', gate.checked === 6, `${gate.checked} checked`);
    check('warning previews never show the raw values', !gate.text.includes('Jordan Sample') && !gate.text.includes('00123456') && !gate.text.includes('jordan.parent@example.org'));
    await cdp.eval('window.scrollTo(0, 0); true');
    await shot('desktop-privacy-gate');
    await analyze();
    check('analysis is blocked while checked details remain', (await text('#input-error')) === STRINGS.en['error.pii-unresolved'] && !(await cdp.eval(`Boolean(document.getElementById('mode-badge'))`)));
    // Consent is keyed by exact value and type: replacing the phone with a same-length value must not
    // inherit an unchecked choice for the old value.
    await click('#pii-4');
    await cdp.eval(`(() => { const input = document.getElementById('notice-input'); input.value = input.value.replace('555-555-0199', '555-555-0299'); input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(350);
    check('a same-length replacement phone returns to review instead of inheriting consent', (await cdp.eval(`document.querySelectorAll('#pii-list input:checked').length`)) === 6);
    await click('#redact-btn');
    await sleep(400);
    const after = await cdp.eval(`document.getElementById('notice-input').value`);
    check('redaction replaces each detail with its token', ['[REDACTED_NAME]', '[REDACTED_ID]', '[REDACTED_DOB]', '[REDACTED_ADDRESS]', '[REDACTED_PHONE]', '[REDACTED_EMAIL]'].every((t) => after.includes(t)));
    check('redaction removes the raw personal values', !['Jordan Sample', '00123456', '01/01/2012', '100 Example Lane', '555-555-0199', 'jordan.parent@example.org'].some((v) => after.includes(v)));
    check('redaction keeps the public office contacts', after.includes('nurse.office@example.org') && after.includes('(555) 555-0142'));
    check('redaction count is announced', /6 details redacted/.test(await text('#pii-clean')), await text('#pii-clean'));
    await analyze();
    check('analysis runs after redaction', await cdp.eval(`Boolean(document.getElementById('mode-badge'))`));

    // Hostile input stays text.
    await click('#clear-input');
    await typeInto('#notice-input', 'Please bring the <img src=x onerror="window.__pwned=1"> form by Friday, March 5. <script>window.__pwned=2</script> Call the office at 555-555-0100.');
    await analyze();
    const xss = await cdp.eval(`({ pwned: window.__pwned === undefined, imgs: document.querySelectorAll('#app img, #print-sheet img').length, scripts: document.querySelectorAll('#app script, #print-sheet script').length, shown: document.getElementById('source-list').textContent.includes('<img'), err: document.getElementById('input-error').textContent, badge: Boolean(document.getElementById('mode-badge')), val: document.getElementById('notice-input').value.slice(0, 40) })`);
    check('pasted markup is shown as text and never runs', xss.pwned && xss.imgs === 0 && xss.scripts === 0 && xss.shown, JSON.stringify(xss));

    await cdp.eval(`(() => { const input = document.getElementById('notice-input'); input.value = 'a'.repeat(20001); input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(350);
    check('oversize input is rejected on the debounced path before scanning', (await text('#input-error')) === STRINGS.en['error.too-long'].replace('{max}', '20000'));
    await click('#analyze-btn');
    await sleep(200);
    check('oversize input is rejected again on the immediate submit path', (await text('#input-error')) === STRINGS.en['error.too-long'].replace('{max}', '20000') && !(await cdp.eval(`Boolean(document.getElementById('mode-badge'))`)));
    await click('#clear-input');
    await typeInto('#notice-input', 'Return the permission form by Friday, March 5. Call the office at 555-555-0100.');

    // Local model address must be loopback: a remote host is refused before any request.
    await selectOllamaMode();
    for (let i = 0; i < 40 && !(await cdp.eval(`document.getElementById('ollama-fields').classList.contains('is-active')`)); i += 1) await sleep(50);
    await typeInto('#ollama-url', 'http://evil.example.org:11434');
    await click('#ollama-connect');
    await sleep(300);
    check('a non-loopback model address is refused in the page', (await text('#ollama-status')) === STRINGS.en['error.not-loopback'], await text('#ollama-status'));
    await typeInto('#ollama-url', 'http://127.0.0.1.evil.example:11434');
    await click('#ollama-connect');
    await sleep(300);
    check('a lookalike loopback host is refused in the page', (await text('#ollama-status')) === STRINGS.en['error.not-loopback']);
    await typeInto('#ollama-url', 'http://127.0.0.1:11434');
    await analyze();
    check('Ollama mode without a verified endpoint refuses before any request', (await text('#input-error')) === STRINGS.en['error.endpoint-unverified'] && !(await cdp.eval(`Boolean(document.getElementById('mode-badge'))`)));

    // Endpoint invalidation with a fully mocked loopback Ollama service: verify, send, edit the URL,
    // observe the binding clear, prove analyze refuses before another HTTP request, then reverify.
    const { identifier: fetchMockId } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: fakeOllamaFetchScript() });
    await load();
    await selectOllamaMode();
    await typeInto('#notice-input', 'Bring your student card. Return the permission form by Friday, May 1. Call the office at 555-555-0100.');
    await connectOllama();
    await analyze();
    const firstCalls = await cdp.eval(`window.__ollamaCalls || []`);
    check('verified loopback endpoint sends only after connect and model selection', firstCalls.some((c) => c.url === 'http://127.0.0.1:11434/api/tags') && firstCalls.filter((c) => c.url === 'http://127.0.0.1:11434/api/generate').length === 1 && (await cdp.eval(`document.getElementById('ollama-model').value`)) === 'localtest', JSON.stringify(firstCalls));
    await typeInto('#ollama-url', 'http://localhost:11434');
    await sleep(350);
    const cleared = await cdp.eval(`({ status: document.getElementById('ollama-status').textContent, model: document.getElementById('ollama-model').value, options: document.getElementById('ollama-model').options.length })`);
    const callCountBeforeRefusal = (await cdp.eval(`window.__ollamaCalls || []`)).length;
    await analyze();
    const callsAfterRefusal = await cdp.eval(`window.__ollamaCalls || []`);
    check('editing the endpoint clears the discovered model and verified state', cleared.status === STRINGS.en['ollama.status.idle'] && cleared.model === '' && cleared.options === 1, JSON.stringify(cleared));
    check('analyze refuses a changed endpoint before any HTTP request', (await text('#input-error')) === STRINGS.en['error.endpoint-unverified'] && callsAfterRefusal.length === callCountBeforeRefusal, `${callCountBeforeRefusal}->${callsAfterRefusal.length}`);
    await connectOllama();
    await analyze();
    const finalCalls = await cdp.eval(`window.__ollamaCalls || []`);
    check('reverified changed endpoint can send to the newly verified loopback URL', finalCalls.some((c) => c.url === 'http://localhost:11434/api/tags') && finalCalls.filter((c) => c.url === 'http://localhost:11434/api/generate').length === 1, JSON.stringify(finalCalls));
    await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: fetchMockId });
    await load();
    await click('input[name=mode][value=baseline]');

    // Reduced motion.
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    check('prefers-reduced-motion is honoured', await cdp.eval(`matchMedia('(prefers-reduced-motion: reduce)').matches && getComputedStyle(document.querySelector('.btn')).transitionDuration === '0s'`));
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });
    check('no horizontal overflow at 1440 px', (await overflow()) <= 0, `${await overflow()} px`);

    // ---------- stress notice at every print cap ----------
    await click('#clear-input');
    await typeInto('#notice-input', stressNotice());
    for (const lang of ['en', 'es']) {
      await setLang(lang);
      await analyze();
      const caps = await cdp.eval(`document.querySelectorAll('#print-sheet .p-more').length`);
      await cdp.eval(`window.dispatchEvent(new Event('beforeprint')); true`);
      const pdf = await cdp.send('Page.printToPDF', { paperWidth: 8.5, paperHeight: 11, preferCSSPageSize: true, printBackground: true });
      const pages = pdfPages(Buffer.from(pdf.data, 'base64'));
      check(`stress notice hits the print caps and still prints to 1 page (${lang})`, caps >= 3 && pages === 1, `${pages} pages, ${caps} capped lists`);
    }
    await setLang('en');

    // ---------- mocked on-device model (Chrome Prompt API stand-in, not a real model) ----------
    const { identifier: fakeId } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: fakeLanguageModelScript() });
    await load();
    check('[mocked model] on-device option is enabled when LanguageModel reports available', !(await cdp.eval(`document.getElementById('mode-browser').disabled`)) && (await text('#browser-status')) === STRINGS.en['browser.available']);
    await click('#mode-browser');
    await pickSample('immunization-clinic-consent');
    await analyze();
    const ai = await cdp.eval(`(() => ({
      mode: document.getElementById('mode-badge')?.dataset.mode,
      cls: document.getElementById('mode-badge')?.className,
      badge: document.getElementById('mode-badge')?.textContent,
      unverified: document.querySelectorAll('#unverified-panel li').length,
      verifiedText: [...document.querySelectorAll('#results-body .out-block:not(.block-missing)')].map((e) => e.textContent).join(' '),
      quarantine: document.getElementById('unverified-panel')?.textContent || '',
      notes: document.querySelector('.notes')?.textContent || '',
      body: document.getElementById('results-body').textContent
    }))()`);
    check('[mocked model] result is labelled as on-device browser AI, not the baseline', ai.mode === 'browser' && /is-ai/.test(ai.cls) && ai.badge.includes(STRINGS.en['engine.browser']), ai.badge);
    check('[mocked model] the model name is disclosed', ai.body.includes('Model: Chrome built-in model'));
    check('[mocked model] three invented claims are quarantined under the exact heading', ai.unverified === 3 && ai.quarantine.includes(STRINGS.en['unverified.heading']), `${ai.unverified} quarantined`);
    check('[mocked model] invented date, fee and phone never appear as verified facts', !/August 12|\$15|0999/.test(ai.verifiedText) && /August 12/.test(ai.quarantine) && /0999/.test(ai.quarantine));
    check('[mocked model] each quarantined claim shows its reason', ai.quarantine.includes(STRINGS.en['reason.quote-not-in-source']) && ai.quarantine.includes('which the cited sentence does not say'));
    check('[mocked model] grounded model claims are shown with citations', /Sign the consent form/.test(ai.verifiedText) && /July 30/.test(ai.verifiedText));
    check('[mocked model] model notes are labelled as not checked facts', ai.notes.includes(STRINGS.en['notes.heading']));
    await cdp.eval(`window.dispatchEvent(new Event('beforeprint')); true`);
    const aiPrint = await cdp.eval(`document.getElementById('print-sheet').textContent`);
    check('[mocked model] print sheet discloses the AI engine and the unverified claims', aiPrint.includes(STRINGS.en['engine.browser']) && aiPrint.includes(STRINGS.en['unverified.heading']));
    const aiPdf = await cdp.send('Page.printToPDF', { paperWidth: 8.5, paperHeight: 11, preferCSSPageSize: true, printBackground: true });
    check('[mocked model] print with quarantined claims is 1 page', pdfPages(Buffer.from(aiPdf.data, 'base64')) === 1);
    await cdp.eval(`document.getElementById('results').scrollIntoView(); true`);
    { const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }); saveTempOnly('mocked-model-quarantine.png', Buffer.from(data, 'base64')); }
    await setLang('es');
    check('[mocked model] switching language marks the model result as stale instead of relabelling it', (await text('#results-body')).includes(STRINGS.es['results.stale'].replace('{lang}', 'inglés')) && (await cdp.eval(`document.getElementById('mode-badge').dataset.mode`)) === 'browser');
    await setLang('en');
    await cdp.eval(`window.__fakeLM = 'malformed'; true`);
    await analyze();
    check('[mocked model] malformed model output shows an error and no result at all', (await text('#input-error')) === STRINGS.en['error.malformed-output'] && !(await cdp.eval(`Boolean(document.getElementById('mode-badge'))`)));
    await cdp.eval(`window.__fakeLM = 'hold'; true`);
    await analyze();
    await cdp.eval(`(() => { const input = document.getElementById('notice-input'); input.value = 'Bring the new form by Friday, May 1.'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await cdp.eval(`window.__releaseLM(); true`);
    await sleep(500);
    check('[mocked model] a late response is discarded after the notice changes', !(await cdp.eval(`Boolean(document.getElementById('mode-badge'))`)));
    await cdp.eval(`window.__fakeLM = ''; true`);
    await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: fakeId });

    // ---------- mocked grounding edge cases ----------
    const { identifier: groundingProbeId } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: fakeGroundingProbeScript() });
    await load();
    await click('#mode-browser');
    await typeInto('#notice-input', `No passport is required, but bring your student card.
You don't need to sign the consent form.
The first session is 2026-03-04T09:00Z and the second session is 2026-04-05T10:00Z.
Register at example.school/FormA.
Submit online; for questions, email the help desk at office@example.org.
Do not bring the signed consent form and medical card.
Bring your student card.
No birth certificate is required but bring your student card.`);
    await analyze();
    const groundingProbe = await cdp.eval(`(() => ({
      unverified: document.querySelectorAll('#unverified-panel li').length,
      quarantine: document.getElementById('unverified-panel')?.textContent || '',
      verifiedText: [...document.querySelectorAll('#results-body .out-block:not(.block-missing)')].map((e) => e.textContent).join(' ')
    }))()`);
    check('[mocked model] clause-scoped exemptions quarantine conflicts while the local control remains verified', groundingProbe.unverified === 10 && /Bring your passport/.test(groundingProbe.quarantine) && /Sign the consent form/.test(groundingProbe.quarantine) && /Bring your student card/.test(groundingProbe.verifiedText) && !/Bring your passport|Sign the consent form/.test(groundingProbe.verifiedText), `${groundingProbe.unverified} quarantined`);
    check('[mocked model] atomic ISO datetime and wrong-case URL path are quarantined', /2026-03-05T09:00Z/.test(groundingProbe.quarantine) && /2026-03-04T09:00Z/.test(groundingProbe.verifiedText) && /example\.school\/forma/.test(groundingProbe.quarantine) && !/2026-03-05T09:00Z|example\.school\/forma/.test(groundingProbe.verifiedText));
    check('[mocked model] timezone ISO datetime cannot borrow a day from another source datetime', /2026-03-05T09:00Z/.test(groundingProbe.quarantine) && !/2026-03-05T09:00Z/.test(groundingProbe.verifiedText));
    check('[mocked model] questions-only email cannot become a submission inbox', /Submit the application to office@example\.org/.test(groundingProbe.quarantine) && /Submit the application by email/.test(groundingProbe.quarantine) && !/Submit the application to office@example\.org|Submit the application by email/.test(groundingProbe.verifiedText));
    check('[mocked model] mixed questions and application email claim is quarantined', /Email the help desk with your questions and application/.test(groundingProbe.quarantine) && !/Email the help desk with your questions and application/.test(groundingProbe.verifiedText));
    check('[mocked model] comma-less but birth certificate exemption is quarantined', /Bring your birth certificate/.test(groundingProbe.quarantine) && !/Bring your birth certificate/.test(groundingProbe.verifiedText));
    check('[mocked model] inherited negation and prohibited documents stay out of verified results', /Bring your medical card/.test(groundingProbe.quarantine) && /Signed consent form/.test(groundingProbe.quarantine) && !/Bring your medical card|Signed consent form/.test(groundingProbe.verifiedText));
    await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: groundingProbeId });

    // ---------- mobile ----------
    await viewport(390, 844, true);
    await load();
    await pickSample('course-selection');
    await analyze();
    check('no horizontal overflow at 390 px', (await overflow()) <= 0, `${await overflow()} px ${await overflowCulprits()}`);
    const small = await cdp.eval(`(() => {
      const bad = [];
      const targets = [...document.querySelectorAll('#app button, #app select, #app textarea, #app input[type=text], #app a')];
      for (const el of targets) {
        if (el.closest('[hidden]') || getComputedStyle(el).display === 'none' || el.classList.contains('skip')) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        if (r.width < 44 || r.height < 44) bad.push((el.id || el.className || el.tagName) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
      }
      for (const input of document.querySelectorAll('#app input[type=checkbox], #app input[type=radio]')) {
        if (input.closest('[hidden]') || getComputedStyle(input).display === 'none') continue;
        const row = input.closest('label, li');
        const r = (row || input).getBoundingClientRect();
        if (r.height < 44) bad.push('row of ' + (input.id || input.name) + ' ' + Math.round(r.height));
      }
      return bad;
    })()`);
    check('every touch target is at least 44 x 44 px on mobile', small.length === 0, small.slice(0, 5).join(', '));
    await cdp.eval('window.scrollTo(0, 0); true');
    await shot('mobile-en-top');
    await cdp.eval(`document.getElementById('results').scrollIntoView(); true`);
    await shot('mobile-en-results');
    await setLang('es');
    check('no horizontal overflow at 390 px in Spanish', (await overflow()) <= 0, `${await overflow()} px ${await overflowCulprits()}`);
    await cdp.eval(`document.getElementById('results').scrollIntoView(); true`);
    await shot('mobile-es-results');

    await sleep(300);
    check('zero console errors or warnings', errors.console.length === 0, errors.console.slice(0, 3).join(' | '));
    check('zero page exceptions', errors.exceptions.length === 0, errors.exceptions.slice(0, 3).join(' | '));
    check('zero failed requests', errors.failed.length === 0, errors.failed.slice(0, 3).join(' | '));
    check('zero HTTP error responses', errors.badStatus.length === 0, errors.badStatus.slice(0, 3).join(' | '));
    check('zero external requests', errors.external.length === 0, errors.external.slice(0, 3).join(' | '));
  } catch (error) {
    check('audit ran to completion', false, String(error && error.stack || error).slice(0, 600));
  } finally {
    if (cdp) { try { await cdp.send('Browser.close'); } catch { /* already closing */ } }
    if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
      const timer = setTimeout(() => { try { chrome.kill('SIGKILL'); } catch { /* gone */ } }, 8000);
      if (!cdp) { try { chrome.kill('SIGTERM'); } catch { /* gone */ } }
      await exited;
      clearTimeout(timer);
    }
    server.close();
    console.log(`artifacts: ${updateArtifacts ? 'docs/evidence (updated) and ' : ''}temp folder (removed after the run)`);
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    check('Chrome exited with status 0', chrome && chrome.exitCode === 0, `exit ${chrome && chrome.exitCode}, signal ${chrome && chrome.signalCode}`);
    check('the temp profile was removed', !fs.existsSync(tmpRoot));
  }
  const readmeText = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  const mockedCountMatch = /(\d+) checks marked `\[mocked model\]`/.exec(readmeText);
  const mockedCount = results.filter((r) => r.name.includes('[mocked model]')).length;
  check('README mocked-model count matches live execution', mockedCountMatch && Number(mockedCountMatch[1]) === mockedCount, `README ${mockedCountMatch ? mockedCountMatch[1] : 'missing'}, live ${mockedCount}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\nbrowser audit: ${passed}/${results.length} checks passed`);
  process.exit(failures ? 1 : 0);
}

main();
