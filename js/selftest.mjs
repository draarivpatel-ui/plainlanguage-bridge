// In-page self-test. Returns result keys, not sentences, so the page can re-render them in either
// language. The same checks run in the Node test suite.

import { scanPII, redactAllPersonal, PII_TYPES } from './pii-guard.mjs';
import { splitSentences, verifyAnalysis } from './grounding.mjs';
import { parseModelOutput, validateOllamaUrl, analyzeNotice } from './ai-adapter.mjs';
import { SAMPLES, PRIVACY_DEMO_HEADER } from './samples.mjs';
import { STRINGS } from './i18n.mjs';

export const SELF_TEST_IDS = ['pii', 'public', 'ground', 'malformed', 'loopback', 'empty', 'samples', 'parity'];

export async function runSelfTests() {
  const results = [];
  const add = (id, ok) => results.push({ id, ok: Boolean(ok) });

  const demo = scanPII(PRIVACY_DEMO_HEADER);
  const redacted = redactAllPersonal(PRIVACY_DEMO_HEADER).text;
  add('pii', PII_TYPES.every((type) => demo.counts[type] >= 1) && scanPII(redacted).findings.length === 0);

  const publicKept = SAMPLES.every((s) => scanPII(s.text).personalCount === 0);
  add('public', publicKept);

  const sentences = splitSentences(SAMPLES[0].text);
  const fake = { actions: [{ text: 'Turn in the record by March 3.', source: 5, quote: 'submit an updated immunization record' }] };
  const v = verifyAnalysis(fake, sentences);
  add('ground', v.verified.actions.length === 0 && v.unverified.length === 1 && v.unverified[0].reason === 'token-not-in-source');

  add('malformed', !parseModelOutput('{"summary": [ broken').ok && !parseModelOutput('Sure! Here is your summary.').ok);

  add('loopback', !validateOllamaUrl('http://127.0.0.1.evil.example:11434').ok && !validateOllamaUrl('http://203.0.113.5:11434').ok && validateOllamaUrl('http://127.0.0.1:11434').ok);

  const empty = await analyzeNotice('   \n  ', { lang: 'en' });
  add('empty', !empty.ok && empty.code === 'empty');

  let allGrounded = true;
  for (const s of SAMPLES) {
    for (const lang of ['en', 'es']) {
      const r = await analyzeNotice(s.text, { lang });
      if (!r.ok || r.unverified.length !== 0 || r.counts.actions + r.counts.deadlines + r.counts.documents + r.counts.contacts === 0) allGrounded = false;
    }
  }
  add('samples', allGrounded);

  const en = Object.keys(STRINGS.en).sort().join('|');
  const es = Object.keys(STRINGS.es).sort().join('|');
  add('parity', en === es);

  return results;
}
