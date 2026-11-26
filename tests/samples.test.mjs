// Evaluation set: each of the 8 sample notices is checked against the facts it is known to contain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLES, getSample } from '../js/samples.mjs';
import { analyzeNotice } from '../js/ai-adapter.mjs';
import { scanPII } from '../js/pii-guard.mjs';

test('there are exactly 8 samples with unique ids and bilingual titles', () => {
  assert.equal(SAMPLES.length, 8);
  assert.equal(new Set(SAMPLES.map((s) => s.id)).size, 8);
  for (const s of SAMPLES) {
    assert.ok(s.title.en && s.title.es);
    assert.notEqual(s.title.en, s.title.es);
  }
  assert.equal(getSample('nope'), null);
});

const REAL_PLACES = ['texas', 'houston', 'dallas', 'austin', 'san antonio', 'Riverside', 'katy', 'county', 'Lakeview', 'pearland',
  'richmond', 'stafford', 'Local', 'el paso', 'fort worth', 'galveston', 'plano', 'frisco', 'lubbock', 'harris county'];

test('samples avoid real place and school names', () => {
  for (const s of SAMPLES) {
    const low = s.text.toLowerCase();
    for (const p of REAL_PLACES) assert.ok(!low.includes(p), `${s.id} mentions ${p}`);
  }
});

test('sample contacts use reserved fictional numbers and domains', () => {
  for (const s of SAMPLES) {
    for (const m of s.text.matchAll(/\d{3}\)?[\s.-]\d{3}[\s.-](\d{4})/g)) assert.match(m[0], /555[\s.-]01\d\d$/, `${s.id} phone ${m[0]}`);
    for (const m of s.text.matchAll(/@([a-z.]+)/g)) assert.equal(m[1].replace(/\.$/, ''), 'example.org', s.id);
    for (const m of s.text.matchAll(/\b([a-z]+)\.example\.org/g)) assert.ok(m[0].endsWith('example.org'));
  }
});

for (const sample of SAMPLES) {
  for (const lang of ['en', 'es']) {
    test(`${sample.id} (${lang}): every baseline item is grounded`, async () => {
      const r = await analyzeNotice(sample.text, { lang });
      assert.equal(r.ok, true);
      assert.equal(r.mode, 'baseline');
      assert.equal(r.unverified.length, 0, JSON.stringify(r.unverified));
      assert.ok(r.verified.summary.length >= 2);
    });
  }

  test(`${sample.id}: finds the known deadlines`, async () => {
    const r = await analyzeNotice(sample.text, { lang: 'en' });
    for (const [i, day] of sample.expect.deadlineNumbers.entries()) {
      const month = sample.expect.deadlineMonths[i];
      const hit = r.verified.deadlines.find((d) => d.kind === 'deadline' && new RegExp(`\\b${day}\\b`).test(d.date));
      assert.ok(hit, `no deadline with day ${day}`);
      const monthName = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][month];
      assert.ok(hit.date.includes(monthName), `deadline ${hit.date} is not in ${monthName}`);
    }
  });

  test(`${sample.id}: finds the known contacts`, async () => {
    const r = await analyzeNotice(sample.text, { lang: 'en' });
    const all = r.verified.contacts.map((c) => c.text).join(' | ');
    for (const tok of sample.expect.contactTokens) assert.ok(all.includes(tok), `missing contact ${tok} in ${all}`);
  });

  test(`${sample.id}: finds the known documents`, async () => {
    const r = await analyzeNotice(sample.text, { lang: 'en' });
    const all = r.verified.documents.map((d) => d.text.toLowerCase()).join(' | ');
    for (const w of sample.expect.documentWords) assert.ok(all.includes(w), `missing document ${w} in ${all}`);
  });

  test(`${sample.id}: flags exactly the known missing details`, async () => {
    const r = await analyzeNotice(sample.text, { lang: 'en' });
    assert.deepEqual([...r.missing].sort(), [...sample.expect.missing].sort());
  });

  test(`${sample.id}: finds at least ${sample.expect.minActions} actions and has no personal details`, async () => {
    const r = await analyzeNotice(sample.text, { lang: 'en' });
    assert.ok(r.verified.actions.length >= sample.expect.minActions, `${r.verified.actions.length} actions`);
    assert.equal(scanPII(sample.text).personalCount, 0);
  });
}
