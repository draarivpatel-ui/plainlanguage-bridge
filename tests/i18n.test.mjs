import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { STRINGS, LANGS, t, plural } from '../js/i18n.mjs';
import { GROUNDING_REASONS, SECTIONS } from '../js/grounding.mjs';
import { MISSING_KEYS } from '../js/baseline-extractor.mjs';
import { PII_TYPES } from '../js/pii-guard.mjs';
import { SELF_TEST_IDS } from '../js/selftest.mjs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const placeholders = (v) => [...JSON.stringify(v).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test('English and Spanish have exactly the same keys', () => {
  assert.deepEqual(Object.keys(STRINGS.es).sort(), Object.keys(STRINGS.en).sort());
  assert.deepEqual(LANGS, ['en', 'es']);
});

test('no string is empty in either language', () => {
  for (const lang of LANGS) for (const [k, v] of Object.entries(STRINGS[lang])) {
    if (typeof v === 'string') assert.ok(v.trim(), `${lang}.${k}`);
    else assert.ok(v.other && v.one, `${lang}.${k} plural forms`);
  }
});

test('plural entries are plural in both languages', () => {
  for (const k of Object.keys(STRINGS.en)) assert.equal(typeof STRINGS.en[k], typeof STRINGS.es[k], k);
});

test('placeholders match between languages', () => {
  for (const k of Object.keys(STRINGS.en)) assert.deepEqual(placeholders(STRINGS.es[k]), placeholders(STRINGS.en[k]), k);
});

test('Spanish is translated, not copied', () => {
  const same = Object.keys(STRINGS.en).filter((k) => JSON.stringify(STRINGS.en[k]) === JSON.stringify(STRINGS.es[k]));
  assert.deepEqual(same.sort(), ['app.title', 'lang.en', 'lang.es']);
});

test('the baseline label names "No AI Model Connected" in both languages', () => {
  assert.equal(STRINGS.en['engine.baseline'], 'Offline Rule-Based Baseline: No AI Model Connected');
  assert.match(STRINGS.es['engine.baseline'], /ningún modelo de IA conectado/);
});

test('the authority banner is exact in English and present in Spanish', () => {
  assert.equal(STRINGS.en.authority, 'Check the original notice before acting. Simplifications are reading aids, not official district or legal advice.');
  assert.match(STRINGS.es.authority, /Revise el aviso original antes de actuar/);
});

test('the quarantine heading is exact', () => {
  assert.equal(STRINGS.en['unverified.heading'], 'Unverified / Cannot Verify From Source');
});

for (const lang of LANGS) {
  test(`${lang}: plural counts read right for 0, 1 and 2`, () => {
    const c = (n) => plural(lang, 'input.chars', n);
    if (lang === 'en') {
      assert.equal(c(0), '0 characters');
      assert.equal(c(1), '1 character');
      assert.equal(c(2), '2 characters');
      assert.equal(plural(lang, 'source.count', 1), '1 sentence');
      assert.equal(plural(lang, 'pii.count', 0), '0 details found');
      assert.equal(plural(lang, 'selftest.result', 1, { passed: 1 }), '1 of 1 check passed');
      assert.equal(plural(lang, 'selftest.result', 8, { passed: 8 }), '8 of 8 checks passed');
    } else {
      assert.equal(c(0), '0 caracteres');
      assert.equal(c(1), '1 carácter');
      assert.equal(c(2), '2 caracteres');
      assert.equal(plural(lang, 'source.count', 1), '1 oración');
      assert.equal(plural(lang, 'pii.count', 1), 'Se encontró 1 dato');
      assert.equal(plural(lang, 'pii.count', 2), 'Se encontraron 2 datos');
      assert.equal(plural(lang, 'selftest.result', 8, { passed: 8 }), '8 de 8 pruebas aprobadas');
    }
  });

  test(`${lang}: large counts fall back to the other form`, () => {
    assert.ok(plural(lang, 'input.chars', 1000000).startsWith('1000000 '));
  });
}

test('t fills variables and returns the key when unknown', () => {
  assert.equal(t('en', 'cite', { n: 4 }), 'Source S4');
  assert.equal(t('es', 'cite', { n: 4 }), 'Fuente S4');
  assert.equal(t('en', 'no.such.key'), 'no.such.key');
  assert.equal(t('fr', 'cite', { n: 1 }), 'Source S1');
});

test('t on a plural key uses vars.n', () => {
  assert.equal(t('en', 'results.unverified', { n: 0 }), '0 unverified');
});

test('every data-i18n key in the page exists', () => {
  const keys = [...read('../index.html').matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(keys.length > 20);
  for (const k of keys) assert.ok(k in STRINGS.en, k);
});

test('every literal key used in app.mjs exists', () => {
  const src = read('../js/app.mjs');
  const keys = [...src.matchAll(/\b(?:tr|pl)\('([a-z][\w.-]*)'/g)].map((m) => m[1]);
  assert.ok(keys.length > 30);
  for (const k of keys) assert.ok(k in STRINGS.en, k);
});

test('every error code the app can show has a string', () => {
  const codes = ['empty', 'no-words', 'too-long', 'pii-unresolved', 'malformed-output', 'model-error', 'unreachable', 'unavailable',
    'bad-url', 'not-http', 'credentials', 'not-loopback', 'bad-port', 'bad-path', 'bad-model'];
  for (const c of codes) assert.ok(`error.${c}` in STRINGS.en, c);
});

test('every grounding reason, section, missing key, PII type, self-test and browser state has a string', () => {
  for (const r of GROUNDING_REASONS) assert.ok(`reason.${r}` in STRINGS.en, r);
  for (const s of ['summary', ...SECTIONS]) assert.ok(`section.${s}` in STRINGS.en, s);
  for (const m of MISSING_KEYS) assert.ok(`missing.${m}` in STRINGS.en, m);
  for (const p of PII_TYPES) assert.ok(`pii.type.${p}` in STRINGS.en, p);
  for (const id of SELF_TEST_IDS) assert.ok(`selftest.${id}` in STRINGS.en, id);
  for (const b of ['unsupported', 'unavailable', 'downloadable', 'downloading', 'available']) assert.ok(`browser.${b}` in STRINGS.en, b);
});
