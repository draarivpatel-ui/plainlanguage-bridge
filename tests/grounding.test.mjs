import test from 'node:test';
import assert from 'node:assert/strict';
import {
  splitSentences, splitClauses, normalizeForMatch, extractCriticalTokens, findUnsupportedToken, extractFullDateKeys, instructionPolarity, polarityConflict,
  verifyClaim, verifySummaryLine, verifyAnalysis, GROUNDING_REASONS, extractDatePairs
} from '../js/grounding.mjs';
import { extractBaseline } from '../js/baseline-extractor.mjs';

const NOTICE = `Families must return the signed consent form to the nurse by Friday, March 14.
The clinic opens at 8:00 a.m. on Saturday, March 22 in the gym.
For questions, call the Health Office at (555) 555-0142 or email health@example.org.`;
const S = splitSentences(NOTICE);

function analyzeGroundingText(text, actions = [], documents = [], summary = []) {
  const quote = text.slice(0, -1);
  return verifyAnalysis({
    summary: summary.map((claim) => ({ text: claim, sources: [1] })), deadlines: [], contacts: [],
    actions: actions.map((claim) => ({ text: claim, source: 1, quote })),
    documents: documents.map((claim) => ({ text: claim, source: 1, quote }))
  }, splitSentences(text));
}

function verifiedActionAndDocumentTexts(r) {
  return [...r.verified.actions.map((x) => x.text), ...r.verified.documents.map((x) => x.text)];
}

function assertPolarityQuarantines(r, texts) {
  assert.deepEqual(r.unverified.map((x) => x.text), texts);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));
}

function analyzeSummaryClaim(sourceText, summaryText, sources = [1, 2]) {
  return verifyAnalysis({
    summary: [{ text: summaryText, sources }], actions: [], deadlines: [], documents: [], contacts: []
  }, splitSentences(sourceText));
}

function verifySummaryAndAction(sourceText, claimText, actionText = claimText) {
  const sentences = splitSentences(sourceText);
  const quote = sentences[0].text.replace(/[.!?]$/, '');
  return {
    summary: verifySummaryLine({ text: claimText, sources: sentences.map((s) => s.n) }, sentences),
    action: verifyClaim({ text: actionText, source: 1, quote }, sentences)
  };
}

function assertSummaryAndActionReason(result, reason) {
  assert.equal(result.summary.ok, false);
  assert.equal(result.summary.reason, reason);
  assert.equal(result.action.ok, false);
  assert.equal(result.action.reason, reason);
}

function assertSummaryAndActionVerify(result) {
  assert.equal(result.summary.ok, true, JSON.stringify(result.summary));
  assert.equal(result.action.ok, true, JSON.stringify(result.action));
}

test('splits lines into numbered sentences with offsets', () => {
  assert.equal(S.length, 3);
  assert.deepEqual(S.map((s) => s.n), [1, 2, 3]);
  for (const s of S) assert.equal(NOTICE.slice(s.start, s.end), s.text);
});

test('splits two sentences on one line', () => {
  const s = splitSentences('Bring your form. Then sign in at the desk.');
  assert.equal(s.length, 2);
  assert.equal(s[1].text, 'Then sign in at the desk.');
});

test('does not split on a.m. followed by a weekday', () => {
  assert.equal(splitSentences('Doors open at 8 a.m. Friday, March 3 for all.').length, 1);
});

test('splits after a.m. when a new sentence starts', () => {
  assert.equal(splitSentences('Doors open at 8 a.m. Bring water.').length, 2);
});

test('does not split on common abbreviations', () => {
  assert.equal(splitSentences('Meet Dr. Rivera in Rm. 12 at 400 Oak St. near the gym.').length, 1);
});

test('does not split decimals, emails or web addresses', () => {
  assert.equal(splitSentences('The fee is 2.50 dollars, see fees.example.org or ask a.b@example.org today.').length, 1);
});

test('strips bullet markers but keeps offsets exact', () => {
  const text = '- Bring a photo ID\n* Bring a pencil\n1. Arrive early';
  const s = splitSentences(text);
  assert.deepEqual(s.map((x) => x.text), ['Bring a photo ID', 'Bring a pencil', 'Arrive early']);
  for (const x of s) assert.equal(text.slice(x.start, x.end), x.text);
});

test('skips blank and punctuation-only lines', () => {
  assert.equal(splitSentences('\n\n---\n...\nReal line here.\n\n').length, 1);
});

test('empty and non-string input give no sentences', () => {
  assert.deepEqual(splitSentences(''), []);
  assert.deepEqual(splitSentences(null), []);
});

test('normalizes quotes, dash characters and whitespace', () => {
  assert.equal(normalizeForMatch('  “Hello”  World’s  '), 'hello" world\'s');
  assert.equal(normalizeForMatch('a' + String.fromCharCode(0x2014) + 'b'), 'a-b');
});

test('extracts numbers, months, weekdays, emails and urls', () => {
  const t = extractCriticalTokens('Call 555-0142 by Friday, March 14 or visit go.example.org or mail a@example.org');
  assert.deepEqual(t.numbers.sort(), ['142', '14', '555'].sort());
  assert.deepEqual(t.months, [2]);
  assert.deepEqual(t.weekdays, [5]);
  assert.deepEqual(t.emails, ['a@example.org']);
  assert.deepEqual(t.urls, ['go.example.org']);
});

test('treats "may" as a month only near a number', () => {
  assert.deepEqual(extractCriticalTokens('Families may apply').months, []);
  assert.deepEqual(extractCriticalTokens('Due May 3').months, [4]);
});

test('maps Spanish months and weekdays', () => {
  const t = extractCriticalTokens('El viernes 14 de marzo');
  assert.deepEqual(t.months, [2]);
  assert.deepEqual(t.weekdays, [5]);
});

test('a Spanish date is supported by the English sentence', () => {
  assert.equal(findUnsupportedToken('Viernes 14 de marzo', S[0].text), null);
});

test('a numeric month in the source supports a month name', () => {
  assert.equal(findUnsupportedToken('Due March 14', 'Due 3/14 at noon.'), null);
});

test('an invented number is reported', () => {
  assert.deepEqual(findUnsupportedToken('Turn it in by March 15', S[0].text), { kind: 'number', value: '15' });
});

test('an invented month is reported', () => {
  assert.equal(findUnsupportedToken('Turn it in by April 14', S[0].text).kind, 'month');
});

test('an invented weekday is reported', () => {
  assert.equal(findUnsupportedToken('Turn it in by Monday', S[0].text).kind, 'weekday');
});

test('an invented email is reported', () => {
  assert.equal(findUnsupportedToken('Email office@example.org', S[2].text).kind, 'email');
});

test('an invented website is reported', () => {
  assert.equal(findUnsupportedToken('See help.example.org', S[2].text).kind, 'url');
});

test('a grounded claim passes with its source', () => {
  const r = verifyClaim({ text: 'Return the signed consent form by Friday, March 14.', source: 1, quote: 'return the signed consent form' }, S);
  assert.deepEqual(r, { ok: true, source: 1, corrected: false });
});

test('accepts "S2" style source labels', () => {
  assert.equal(verifyClaim({ text: 'Clinic opens March 22.', source: 'S2', quote: 'The clinic opens at 8:00' }, S).ok, true);
});

test('a quote cited to the wrong sentence is re-anchored and marked corrected', () => {
  const r = verifyClaim({ text: 'Call the Health Office.', source: 1, quote: 'call the Health Office at' }, S);
  assert.equal(r.ok, true);
  assert.equal(r.source, 3);
  assert.equal(r.corrected, true);
});

test('a quote that is not in the notice is quarantined', () => {
  assert.equal(verifyClaim({ text: 'Bring lunch money.', source: 1, quote: 'bring five dollars for lunch' }, S).reason, 'quote-not-in-source');
});

test('a missing quote is quarantined', () => {
  assert.equal(verifyClaim({ text: 'Bring the form.', source: 1 }, S).reason, 'quote-missing');
});

test('a too-short quote is quarantined', () => {
  assert.equal(verifyClaim({ text: 'Bring the form.', source: 1, quote: 'the' }, S).reason, 'quote-too-short');
});

test('a nonexistent sentence number is quarantined', () => {
  assert.equal(verifyClaim({ text: 'Bring the form.', source: 99, quote: 'not in the notice at all' }, S).reason, 'bad-source-index');
});

test('a real quote with an invented deadline is quarantined', () => {
  const r = verifyClaim({ text: 'Return the form by March 20.', source: 1, quote: 'return the signed consent form' }, S);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'token-not-in-source');
  assert.equal(r.token.value, '20');
});

test('the date field is checked too', () => {
  const r = verifyClaim({ text: 'Return the form.', date: 'April 1', source: 1, quote: 'return the signed consent form' }, S);
  assert.equal(r.reason, 'token-not-in-source');
});

test('empty text is quarantined', () => {
  assert.equal(verifyClaim({ text: '  ', source: 1, quote: 'return the signed consent form' }, S).reason, 'empty-text');
});

test('non-object claims are malformed', () => {
  assert.equal(verifyClaim(null, S).reason, 'malformed');
  assert.equal(verifyClaim('text', S).reason, 'malformed');
});

test('summary lines need at least one real source', () => {
  assert.equal(verifySummaryLine({ text: 'A clinic is coming.', sources: [] }, S).reason, 'no-source');
  assert.equal(verifySummaryLine({ text: 'A clinic is coming.', sources: [7] }, S).reason, 'bad-source-index');
  assert.equal(verifySummaryLine({ text: 'A clinic is coming.', sources: [2] }, S).ok, true);
});

test('summary tokens are checked across all cited sentences', () => {
  assert.equal(verifySummaryLine({ text: 'Form due March 14, clinic March 22.', sources: [1, 2] }, S).ok, true);
  assert.equal(verifySummaryLine({ text: 'Form due March 14, clinic March 22.', sources: [1] }, S).reason, 'token-not-in-source');
});

test('multi-sentence summary citations keep polarity scoped by sentence', () => {
  const text = 'Do not submit a consent form to a school that requires payment. Bring a birth certificate.';
  const sentences = splitSentences(text);
  const prohibited = { text: 'Submit the consent form', sources: [1, 2] };
  const required = { text: 'Bring a birth certificate', sources: [1, 2] };
  assert.equal(verifySummaryLine(prohibited, sentences).reason, 'polarity-conflict');
  assert.equal(verifySummaryLine(required, sentences).ok, true);
  const joined = sentences.map((s) => s.text).join('\n');
  assert.deepEqual(instructionPolarity(joined), { positive: true, negative: true });
  assert.equal(polarityConflict('Bring a photo ID', joined), false);
  const r = verifyAnalysis({ summary: [prohibited, required], deadlines: [], contacts: [] }, sentences);
  assert.deepEqual(r.verified.summary.map((x) => x.text), ['Bring a birth certificate']);
  assert.deepEqual(r.unverified.map((x) => [x.section, x.text, x.reason]), [['summary', 'Submit the consent form', 'polarity-conflict']]);

  const unpunctuated = splitSentences('Do not submit a consent form\nBring a birth certificate');
  assert.equal(verifySummaryLine(prohibited, unpunctuated).reason, 'polarity-conflict');
  assert.equal(verifySummaryLine(required, unpunctuated).ok, true);
  const unpunctuatedJoined = unpunctuated.map((s) => s.text).join('\n');
  assert.deepEqual(instructionPolarity(unpunctuatedJoined), { positive: true, negative: true });
  assert.equal(polarityConflict('Bring a photo ID', unpunctuatedJoined), false);
});

test('multi-instruction summary catches a negated ID contradiction', () => {
  const claim = 'Do not bring ID. Submit the form.';
  const r = analyzeSummaryClaim('Bring ID. Submit the form.', claim);
  assert.equal(r.verified.summary.length, 0);
  assertPolarityQuarantines(r, [claim]);
});

test('multi-instruction summary catches an affirmative consent contradiction', () => {
  const source = 'Do not submit a consent form. A passport is not required.';
  const claim = 'Submit a consent form. A passport is not required.';
  const r = analyzeSummaryClaim(source, claim);
  assert.equal(r.verified.summary.length, 0);
  assertPolarityQuarantines(r, [claim]);
});

test('matching negative multi-instruction summary stays verified', () => {
  const source = 'Do not submit a consent form. A passport is not required.';
  const claim = 'Do not submit a consent form. A passport is not required.';
  const r = analyzeSummaryClaim(source, claim);
  assert.deepEqual(r.verified.summary.map((x) => x.text), [claim]);
  assert.deepEqual(r.verified.summary[0].sources, [1, 2]);
  assert.equal(r.unverified.length, 0);
});

test('matching mixed semicolon summary stays verified', () => {
  const claim = 'Do not bring a passport; bring a birth certificate.';
  assert.equal(verifySummaryLine({ text: claim, sources: [1] }, splitSentences(claim)).ok, true);
  const r = analyzeSummaryClaim(`${claim} Families may attend.`, claim);
  assert.deepEqual(r.verified.summary.map((x) => x.text), [claim]);
  assert.deepEqual(r.verified.summary[0].sources, [1, 2]);
  assert.equal(r.unverified.length, 0);
});

test('verifyAnalysis splits grounded and unverified items', () => {
  const analysis = {
    summary: [{ text: 'Sign and return a consent form by March 14.', sources: [1] }, { text: 'It costs $25.', sources: [1] }],
    actions: [{ text: 'Return the consent form.', source: 1, quote: 'return the signed consent form' }],
    deadlines: [{ text: 'March 30', date: 'March 30', source: 1, quote: 'by Friday, March 14' }],
    documents: [{ text: 'Consent form', source: 1, quote: 'the signed consent form' }],
    contacts: [{ text: 'Health Office (555) 555-0199', source: 3, quote: 'call the Health Office' }]
  };
  const { verified, unverified } = verifyAnalysis(analysis, S);
  assert.equal(verified.summary.length, 1);
  assert.equal(verified.actions.length, 1);
  assert.equal(verified.deadlines.length, 0);
  assert.equal(verified.documents.length, 1);
  assert.equal(verified.contacts.length, 0);
  assert.equal(unverified.length, 3);
  assert.deepEqual(unverified.map((u) => u.section).sort(), ['contacts', 'deadlines', 'summary']);
});

test('verifyAnalysis tolerates missing or non-list sections', () => {
  const { verified, unverified } = verifyAnalysis({ actions: 'nope', summary: null }, S);
  assert.equal(Object.values(verified).flat().length, 0);
  assert.equal(unverified.length, 0);
  assert.doesNotThrow(() => verifyAnalysis(undefined, S));
});

test('every quarantine reason is a known code', () => {
  const bad = [null, { text: '' }, { text: 'x', quote: 'x' }, { text: 'x', source: 9, quote: 'nothing like this here' }];
  for (const b of bad) {
    const r = verifyClaim(b, S);
    assert.ok(GROUNDING_REASONS.includes(r.reason), r.reason);
  }
});

const CLINIC = 'The district will hold a free immunization clinic for students in grades 6 through 12 on Wednesday, August 4, from 8:00 a.m. to 1:00 p.m.';

test('a recombined date is caught even when its month and number both appear', () => {
  assert.deepEqual(findUnsupportedToken('The clinic is on August 12.', CLINIC), { kind: 'date', value: 'August 12' });
});

test('the real date pair passes in English, Spanish and numeric form', () => {
  assert.equal(findUnsupportedToken('The clinic is on Wednesday, August 4.', CLINIC), null);
  assert.equal(findUnsupportedToken('Mi\u00e9rcoles 4 de agosto', CLINIC), null);
  assert.equal(findUnsupportedToken('Due 8/4', CLINIC), null);
  assert.equal(findUnsupportedToken('Due Aug. 4', CLINIC), null);
});

test('a recombined Spanish date is caught', () => {
  assert.equal(findUnsupportedToken('El 12 de agosto', CLINIC).kind, 'date');
});

test('extractDatePairs reads every supported form', () => {
  assert.deepEqual([...extractDatePairs('March 3, 4 de abril, 5/6 and Sept 9')].sort(), ['2-3', '3-4', '4-6', '8-9'].sort());
});

// Adversarial review regressions: exact values, exact dates, exact URLs and polarity.
test('exact currency amounts cannot be mutated', () => {
  const source = 'The fee is $12.50. Return the form on Friday.';
  assert.equal(findUnsupportedToken('Pay $50.12.', source).kind, 'amount');
  assert.equal(findUnsupportedToken('Pay $12.50.', source), null);
});

test('full dates cannot recombine a year from elsewhere', () => {
  const source = 'The fair is March 3. The school year ends in 2026.';
  assert.equal(findUnsupportedToken('The fair is March 3, 2026.', source).kind, 'date');
  assert.equal(findUnsupportedToken('The fair is March 3.', source), null);
  assert.deepEqual([...extractFullDateKeys('March 3, 2026')], ['2026-3-3']);
});

test('exact URLs include paths and unrecognized suffixes', () => {
  const source = 'Register at example.school/apply today.';
  assert.equal(findUnsupportedToken('Register at example.school/apply.', source), null);
  assert.equal(findUnsupportedToken('Register at example.school.', source).kind, 'url');
  assert.equal(findUnsupportedToken('Register at example.school/other.', source).kind, 'url');
});

test('a questions email cannot become a submission email', () => {
  const source = 'For questions contact Jane at jane@example.org. Paper forms go to the office.';
  assert.equal(findUnsupportedToken('Submit the application to jane@example.org.', source).kind, 'email-context');
});

test('negated instructions conflict with affirmative claims both ways', () => {
  assert.deepEqual(instructionPolarity('Do not bring the signed consent form.'), { positive: false, negative: true });
  assert.equal(polarityConflict('Bring the signed consent form.', 'Do not bring the signed consent form.'), true);
  assert.equal(polarityConflict('Do not bring the signed consent form.', 'Bring the signed consent form.'), true);
  assert.equal(polarityConflict('Bring the signed consent form.', 'Bring the signed consent form.'), false);
  assert.equal(polarityConflict('Traiga el formulario.', 'No traiga el formulario.'), true);
  assert.equal(polarityConflict('Do not bring a birth certificate.', 'Bring ID. Submit the form.'), true);
  assert.equal(polarityConflict('Bring a birth certificate.', 'Do not bring ID.'), true);
  assert.equal(polarityConflict('Bring a birth certificate.', 'Do not bring ID. Submit the form.'), false);

  const mixed = 'Do not bring your photo identification if you already submit a birth certificate.';
  assert.equal(polarityConflict(mixed, 'Bring your photo identification. Submit a birth certificate.'), true);
  assert.equal(polarityConflict(mixed, mixed), false);
});

test('mixed source instructions scope polarity conflicts by action', () => {
  const source = 'Do not sign the form. Bring the form.';
  const sign = analyzeSummaryClaim(source, 'Sign the form.');
  assert.equal(sign.verified.summary.length, 0);
  assertPolarityQuarantines(sign, ['Sign the form.']);

  const bring = analyzeSummaryClaim(source, 'Bring the form.');
  assert.deepEqual(bring.verified.summary.map((x) => x.text), ['Bring the form.']);
  assert.equal(bring.unverified.length, 0);

  const semicolon = splitSentences('Do not sign the form; bring the form.');
  const action = verifyClaim({ text: 'Sign the form', source: 1, quote: 'Do not sign the form' }, semicolon);
  assert.equal(action.reason, 'polarity-conflict');

  const negativeBring = analyzeSummaryClaim(source, 'Do not bring the form.');
  assert.equal(negativeBring.verified.summary.length, 0);
  assertPolarityQuarantines(negativeBring, ['Do not bring the form.']);
});

test('mixed polarity clauses are checked in multi-clause claims', () => {
  const source = 'Bring your photo identification. Submit a birth certificate.';
  const mixed = 'Do not bring your photo identification if you already submit a birth certificate.';
  const multi = `${mixed} Submit a birth certificate.`;
  const multiResult = analyzeSummaryClaim(source, multi);
  assert.equal(multiResult.verified.summary.length, 0);
  assertPolarityQuarantines(multiResult, [multi]);

  const singleResult = analyzeSummaryClaim(source, mixed);
  assert.equal(singleResult.verified.summary.length, 0);
  assertPolarityQuarantines(singleResult, [mixed]);

  const control = 'Do not bring a passport if you bring a birth certificate.';
  const controlResult = analyzeSummaryClaim(control, control, [1]);
  assert.deepEqual(controlResult.verified.summary.map((x) => x.text), [control]);
  assert.equal(controlResult.unverified.length, 0);
});

test('conditional if summary cannot reverse a negated sign instruction', () => {
  const source = 'Do not sign the form. Bring the form.';
  const claim = 'Sign the form if you bring it.';
  assert.deepEqual(splitClauses(claim).map((c) => c.text), ['Sign the form', 'you bring it.']);
  const r = analyzeSummaryClaim(source, claim);
  assert.equal(r.verified.summary.length, 0);
  assertPolarityQuarantines(r, [claim]);
});

test('conditional if action cannot reverse a negated sign instruction', () => {
  const sentences = splitSentences('Do not sign the form; bring the form.');
  const r = verifyClaim({ text: 'Sign the form if you bring it.', source: 1, quote: 'Do not sign the form' }, sentences);
  assert.equal(r.reason, 'polarity-conflict');
});

test('verbatim conditional if summary keeps separate clause polarities', () => {
  const text = 'Do not bring a passport if you bring a birth certificate. Bring a birth certificate.';
  assert.deepEqual(splitClauses('Do not bring a passport if you bring a birth certificate.').map((c) => c.text), ['Do not bring a passport', 'you bring a birth certificate.']);
  const r = analyzeSummaryClaim(text, text);
  assert.deepEqual(r.verified.summary.map((x) => x.text), [text]);
  assert.deepEqual(r.verified.summary[0].sources, [1, 2]);
  assert.equal(r.unverified.length, 0);
});

test('conditional if summary still catches a negated photo identification contradiction', () => {
  const source = 'Bring your photo identification. Submit a birth certificate.';
  const claim = 'Do not bring your photo identification if you already submit a birth certificate. Submit a birth certificate.';
  const r = analyzeSummaryClaim(source, claim);
  assert.equal(r.verified.summary.length, 0);
  assertPolarityQuarantines(r, [claim]);
});

test('neutral conditional if state keeps prohibition protection', () => {
  const source = 'Do not submit the consent form if a birth certificate is missing.';
  assert.deepEqual(splitClauses(source).map((c) => c.text), ['Do not submit the consent form', 'a birth certificate is missing.']);
  const r = verifyAnalysis({
    summary: [], deadlines: [], contacts: [], documents: [],
    actions: [{ text: 'Submit a birth certificate', source: 1, quote: 'Do not submit the consent form' }]
  }, splitSentences(source));
  assertPolarityQuarantines(r, ['Submit a birth certificate']);
});

test('a negated cited action cannot become an affirmative verified claim', () => {
  const neg = splitSentences('Do not bring the signed consent form. Bring your student card.');
  const r = verifyClaim({ text: 'Bring the signed consent form.', source: 1, quote: 'Do not bring the signed consent form' }, neg);
  assert.equal(r.reason, 'polarity-conflict');
});

test('missing and out-of-range citations are never repaired into verification', () => {
  for (const source of [null, undefined, '', 0, 999, 'S999']) {
    const r = verifyClaim({ text: 'The clinic opens at 8:00 a.m.', source, quote: 'The clinic opens at 8:00 a.m.' }, S);
    assert.equal(r.ok, false, JSON.stringify(source));
    assert.equal(r.reason, 'bad-source-index');
  }
});

test('exemption phrases have negative polarity without a positive reading', () => {
  const phrases = [
    'No passport is required.',
    'No passport documentation is needed.',
    "You don't need to sign the consent form.",
    'Students do not need to sign the consent form.',
    'Students need not sign the consent form.',
    'It is optional to bring a passport.',
    'A passport is not required.',
    'No se requiere pasaporte.',
    'No hace falta traer pasaporte.',
    'No es necesario firmar el formulario.'
  ];
  for (const phrase of phrases) assert.deepEqual(instructionPolarity(phrase), { positive: false, negative: true }, phrase);
});

test('"No passport is required" quarantines an affirmative passport instruction', () => {
  const sentences = splitSentences('No passport is required. Bring your student card.');
  const r = verifyClaim({ text: 'Bring your passport.', source: 1, quote: 'No passport is required' }, sentences);
  assert.equal(r.reason, 'polarity-conflict');
});

test('"You don\'t need to sign" quarantines an affirmative signing instruction', () => {
  const sentences = splitSentences("You don't need to sign the consent form. Bring your student card.");
  const r = verifyClaim({ text: 'Sign the consent form.', source: 1, quote: "You don't need to sign the consent form" }, sentences);
  assert.equal(r.reason, 'polarity-conflict');
});

test('complete ISO dates are atomic and cannot recombine parts of two dates', () => {
  const source = 'The first session is 2026-03-04 and the second session is 2026-04-05.';
  assert.deepEqual([...extractFullDateKeys(source)].sort(), ['2026-3-4', '2026-4-5']);
  assert.equal(findUnsupportedToken('The session is 2026-03-04.', source), null);
  assert.deepEqual(findUnsupportedToken('The session is 2026-03-05.', source), { kind: 'date', value: '2026-3-5' });
});

test('URL host case is insensitive but path query and fragment case are exact', () => {
  const source = 'Register at HTTPS://EXAMPLE.school/FormA?Type=Consent#Top.';
  assert.equal(findUnsupportedToken('Register at http://example.school/FormA?Type=Consent#Top.', source), null);
  for (const changed of [
    'Register at example.school/forma?Type=Consent#Top.',
    'Register at example.school/FormA?type=Consent#Top.',
    'Register at example.school/FormA?Type=Consent#top.'
  ]) assert.equal(findUnsupportedToken(changed, source).kind, 'url', changed);
});

test('question and help emails reject submission instructions in English and Spanish', () => {
  const sources = [
    'For questions contact Jane at jane@example.org.',
    'Contact Jane with questions at jane@example.org.',
    'The help desk is at jane@example.org.',
    'Para preguntas, escriba a jane@example.org.'
  ];
  const claims = [
    'Submit the application to jane@example.org.',
    'Send your application to jane@example.org.',
    'Email the form to jane@example.org.',
    'Enviar la solicitud a jane@example.org.'
  ];
  for (const source of sources) for (const claim of claims) assert.equal(findUnsupportedToken(claim, source).kind, 'email-context', `${claim} / ${source}`);
  assert.equal(findUnsupportedToken('Submit the application to admissions@example.org.', 'Submit the application to admissions@example.org.'), null);
});

test('clause-scoped polarity keeps exemptions local and inherited negation shared', () => {
  const mixed = 'No passport is required, but bring your student card.';
  assert.deepEqual(splitClauses(mixed).map((c) => c.text), ['No passport is required', 'bring your student card.']);
  const mixedSentences = splitSentences(mixed);
  assert.equal(verifyClaim({ text: 'Bring your passport.', source: 1, quote: 'No passport is required' }, mixedSentences).reason, 'polarity-conflict');
  assert.equal(verifyClaim({ text: 'Bring your student card.', source: 1, quote: 'bring your student card' }, mixedSentences).ok, true);

  const compound = 'Do not bring the signed consent form and medical card.';
  assert.equal(splitClauses(compound).length, 1);
  const compoundSentences = splitSentences(compound);
  assert.equal(verifyClaim({ text: 'Bring your medical card.', source: 1, quote: 'Do not bring the signed consent form and medical card' }, compoundSentences).reason, 'polarity-conflict');
});

test('email purpose is judged in the email clause rather than an earlier submission clause', () => {
  const addressed = 'Submit online; for questions, email the help desk at office@example.org.';
  assert.equal(findUnsupportedToken('Submit the application to office@example.org.', addressed).kind, 'email-context');
  const bare = 'Submit online; for questions, email the help desk.';
  assert.equal(findUnsupportedToken('Submit the application by email.', bare).kind, 'email-context');
  assert.equal(findUnsupportedToken('Submit the application to office@example.org.', 'Submit the application to office@example.org.'), null);
});

test('a prohibited document is quarantined instead of verified as a document', () => {
  const sentences = splitSentences('Do not bring the signed consent form. Bring your student card.');
  const analysis = {
    summary: [], actions: [], deadlines: [], contacts: [],
    documents: [{ text: 'Signed consent form', source: 1, quote: 'Do not bring the signed consent form' }]
  };
  const r = verifyAnalysis(analysis, sentences);
  assert.equal(r.verified.documents.length, 0);
  assert.equal(r.unverified.length, 1);
  assert.equal(r.unverified[0].section, 'documents');
  assert.equal(r.unverified[0].reason, 'polarity-conflict');
});

test('complete ISO datetimes are atomic and cannot recombine parts of two datetimes', () => {
  const source = 'The first session is 2026-03-04T09:00 and the second session is 2026-04-05T10:00.';
  assert.deepEqual([...extractFullDateKeys(source)].sort(), ['2026-03-04T09:00', '2026-04-05T10:00']);
  assert.equal(findUnsupportedToken('The session is 2026-03-04T09:00.', source), null);
  assert.deepEqual(findUnsupportedToken('The session is 2026-03-05T09:00.', source), { kind: 'date', value: '2026-03-05T09:00' });
  assert.equal(findUnsupportedToken('The session is 2026-03-04.', source).kind, 'date');

  const withSeconds = 'The session is 2026-03-04T09:00:30.';
  assert.equal(findUnsupportedToken('The session is 2026-03-04T09:00:30.', withSeconds), null);
  assert.equal(findUnsupportedToken('The session is 2026-03-04T09:00.', withSeconds).kind, 'date');
});

test('contrastive clause connectors split with or without commas', () => {
  for (const word of ['but', 'however', 'while', 'although', 'though', 'except', 'pero', 'sin embargo', 'aunque']) {
    for (const comma of ['', ',']) {
      const text = `No birth certificate is required${comma} ${word} bring your student card`;
      assert.deepEqual(splitClauses(text).map((c) => c.text), ['No birth certificate is required', 'bring your student card'], `${word} with comma ${JSON.stringify(comma)}`);
    }
  }
  for (const mark of [',', ';']) {
    const text = `No birth certificate is required${mark} yet bring your student card`;
    assert.deepEqual(splitClauses(text).map((c) => c.text), ['No birth certificate is required', 'bring your student card'], `yet after ${mark}`);
  }
  assert.deepEqual(splitClauses('No birth certificate is required yet bring your student card').map((c) => c.text), ['No birth certificate is required', 'bring your student card']);

  const sentences = splitSentences('No birth certificate is required but bring your student card.');
  assert.equal(verifyClaim({ text: 'Bring your birth certificate.', source: 1, quote: 'No birth certificate is required' }, sentences).reason, 'polarity-conflict');
  assert.equal(verifyClaim({ text: 'Bring your student card.', source: 1, quote: 'bring your student card' }, sentences).ok, true);
});

test('mixed questions and application email claims are quarantined', () => {
  const source = 'Submit online; for questions, email the help desk at office@example.org.';
  for (const object of ['application', 'form', 'submission']) {
    assert.equal(findUnsupportedToken(`Email the help desk with your questions and ${object}.`, source).kind, 'email-context', object);
  }
  assert.equal(findUnsupportedToken('Email office@example.org with your questions and application.', source).kind, 'email-context');
  assert.equal(findUnsupportedToken('Email the help desk with questions about the application.', source), null);
  assert.equal(findUnsupportedToken('Submit the application to admissions@example.org.', 'Submit the application to admissions@example.org.'), null);
});

test('compound question topics do not become email submission objects', () => {
  const source = 'For questions, email the help desk at office@example.org.';
  const cleanClaims = [
    'Email the help desk with questions about the application forms.',
    'Email the help desk with questions about registration documents.'
  ];
  for (const claim of cleanClaims) assert.equal(findUnsupportedToken(claim, source), null, claim);
  const sentences = splitSentences(source);
  const quote = 'email the help desk at office@example.org';
  for (const claim of cleanClaims) assert.equal(verifyClaim({ text: claim, source: 1, quote }, sentences).ok, true, claim);
  for (const claim of [
    'Email the help desk your application and questions about the application.',
    'Email the help desk with your questions and application.',
    'Email the help desk with questions about registration documents and forms.'
  ]) assert.equal(findUnsupportedToken(claim, source).kind, 'email-context', claim);
});

test('question topic stripping never swallows conjunctions or attachment directives', () => {
  const source = 'For questions, email the help desk at office@example.org.';
  const sentences = splitSentences(source);
  const quote = 'email the help desk at office@example.org';
  const quarantinedClaims = [
    'Email office@example.org with questions about registration and forms attached as PDFs',
    'Email the help desk your application and questions about the application',
    'Email the help desk with your questions and application'
  ];
  const analysis = {
    summary: [], deadlines: [], documents: [], contacts: [],
    actions: quarantinedClaims.map((text) => ({ text, source: 1, quote }))
  };
  const r = verifyAnalysis(analysis, sentences);
  assert.equal(r.verified.actions.length, 0);
  assert.equal(r.unverified.length, quarantinedClaims.length);
  assert.deepEqual(r.unverified.map((x) => x.text), quarantinedClaims);
  assert.ok(r.unverified.every((x) => x.section === 'actions' && x.reason === 'token-not-in-source' && x.token?.kind === 'email-context'));
  assert.equal(findUnsupportedToken('Email office@example.org with questions attached as a PDF', source).kind, 'email-context');
  assert.equal(verifyClaim({ text: 'Email the help desk with questions about the application forms', source: 1, quote }, sentences).ok, true);
});

test('ISO datetime fractions and timezone suffixes stay atomic', () => {
  const source = 'The first session is 2026-03-04T09:00Z and the second session is 2026-04-05T10:00Z.';
  assert.equal(findUnsupportedToken('The session is 2026-03-04T09:00Z.', source), null);
  for (const claim of ['The session is 2026-03-05T09:00Z.', 'The session is 2026-03-05T09:00:00+00:00.']) {
    assert.equal(findUnsupportedToken(claim, source).kind, 'date', claim);
  }

  const precise = 'The session is 2026-03-04T09:00:30.125+05:30.';
  assert.deepEqual([...extractFullDateKeys(precise)], ['2026-03-04T09:00:30.125+05:30']);
  assert.equal(findUnsupportedToken('The session is 2026-03-04T09:00:30.125+05:30.', precise), null);
  assert.equal(findUnsupportedToken('The session is 2026-03-04t09:00:30.125+05:30.', precise), null);
  assert.equal(findUnsupportedToken('The session is 2026-03-04T09:00:30.126+05:30.', precise).kind, 'date');
  assert.equal(findUnsupportedToken('The session is 2026-03-05T09:00:30.125+05:30.', precise).kind, 'date');
});

test('adverbial not yet does not split or lose the exemption', () => {
  const text = 'You are not yet required to bring your passport.';
  assert.deepEqual(splitClauses(text).map((c) => c.text), [text]);
  assert.deepEqual(splitClauses('You have not yet been required to bring your passport.').map((c) => c.text), ['You have not yet been required to bring your passport.']);
  const sentences = splitSentences(text);
  const quote = 'You are not yet required to bring your passport';
  const analysis = {
    summary: [], deadlines: [], contacts: [],
    actions: [{ text: 'Bring your passport.', source: 1, quote }],
    documents: [{ text: 'Passport', source: 1, quote }]
  };
  const r = verifyAnalysis(analysis, sentences);
  assert.equal(r.verified.actions.length, 0);
  assert.equal(r.verified.documents.length, 0);
  assert.deepEqual(r.unverified.map((x) => x.section).sort(), ['actions', 'documents']);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));
});

test('yet splits contrastive clauses but not negated adverbial uses', () => {
  for (const text of [
    'You are not quite yet required to bring your passport.',
    'You are not yet required to bring your passport.'
  ]) {
    assert.deepEqual(splitClauses(text).map((c) => c.text), [text], text);
    const quote = text.slice(0, -1);
    const analysis = {
      summary: [], deadlines: [], contacts: [],
      actions: [{ text: 'Bring your passport.', source: 1, quote }],
      documents: [{ text: 'Passport', source: 1, quote }]
    };
    const r = verifyAnalysis(analysis, splitSentences(text));
    assert.equal(r.verified.actions.length, 0, text);
    assert.equal(r.verified.documents.length, 0, text);
    assert.deepEqual(r.unverified.map((x) => x.section).sort(), ['actions', 'documents'], text);
    assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'), text);
  }
  for (const text of [
    'You are never yet required to bring your passport.',
    "You aren't yet required to bring your passport."
  ]) assert.deepEqual(splitClauses(text).map((c) => c.text), [text], text);

  const text = 'A passport is required yet a birth certificate is not required.';
  assert.deepEqual(splitClauses(text).map((c) => c.text), ['A passport is required', 'a birth certificate is not required.']);
  const quote = 'a birth certificate is not required';
  const analysis = {
    summary: [], deadlines: [], contacts: [],
    actions: [{ text: 'Bring your birth certificate.', source: 1, quote }],
    documents: [{ text: 'Birth certificate', source: 1, quote }]
  };
  const r = verifyAnalysis(analysis, splitSentences(text));
  assert.equal(r.verified.actions.length, 0);
  assert.equal(r.verified.documents.length, 0);
  assert.deepEqual(r.unverified.map((x) => x.section).sort(), ['actions', 'documents']);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));
});

test('infinitive complement after not yet stays one exempting clause', () => {
  const text = 'You are not required yet to bring your passport.';
  assert.deepEqual(splitClauses(text).map((c) => c.text), [text]);
  const quote = text.slice(0, -1);
  const analysis = {
    summary: [], deadlines: [], contacts: [],
    actions: [{ text: 'Bring your passport', source: 1, quote }],
    documents: [{ text: 'Passport', source: 1, quote }]
  };
  const r = verifyAnalysis(analysis, splitSentences(text));
  assert.equal(r.verified.actions.length, 0);
  assert.equal(r.verified.documents.length, 0);
  assert.deepEqual(r.unverified.map((x) => x.text), ['Bring your passport', 'Passport']);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));

  for (const [contrastive, right] of [
    ['A passport is not required yet a birth certificate is required.', 'a birth certificate is required.'],
    ['A passport is not required, yet to qualify you need a birth certificate.', 'to qualify you need a birth certificate.']
  ]) {
    assert.deepEqual(splitClauses(contrastive).map((c) => c.text), ['A passport is not required', right], contrastive);
  }
});

test('direct-object application email is quarantined despite a questions tail', () => {
  const source = 'Submit online; for questions, email the help desk at office@example.org.';
  const sentences = splitSentences(source);
  const quote = 'for questions, email the help desk at office@example.org';
  const analysis = {
    summary: [], deadlines: [], documents: [], contacts: [],
    actions: [{ text: 'Email the help desk your application and questions about the application.', source: 1, quote }]
  };
  const r = verifyAnalysis(analysis, sentences);
  assert.equal(r.verified.actions.length, 0);
  assert.equal(r.unverified.length, 1);
  assert.equal(r.unverified[0].section, 'actions');
  assert.equal(r.unverified[0].reason, 'token-not-in-source');
  assert.deepEqual(r.unverified[0].token, { kind: 'email-context', value: 'email' });
  assert.equal(verifyClaim({ text: 'Email the help desk with questions about the application.', source: 1, quote }, sentences).ok, true);
});

test('hour-only ISO timezone offsets stay atomic', () => {
  const source = 'The first session is 2026-03-04T09:00+05 and the second session is 2026-03-05T10:00+04.';
  assert.deepEqual([...extractFullDateKeys(source)].sort(), ['2026-03-04T09:00+05:00', '2026-03-05T10:00+04:00']);
  assert.equal(findUnsupportedToken('The session is 2026-03-04T09:00+05.', source), null);
  assert.deepEqual(findUnsupportedToken('The session is 2026-03-04T09:00+04.', source), { kind: 'date', value: '2026-03-04T09:00+04:00' });

  const sentences = splitSentences(source);
  const analysis = {
    summary: [], actions: [], documents: [], contacts: [],
    deadlines: [{ text: 'The session is 2026-03-04T09:00+04.', source: 1, quote: 'The first session is 2026-03-04T09:00+05' }]
  };
  const r = verifyAnalysis(analysis, sentences);
  assert.equal(r.verified.deadlines.length, 0);
  assert.equal(r.unverified.length, 1);
  assert.equal(r.unverified[0].section, 'deadlines');
  assert.equal(r.unverified[0].reason, 'token-not-in-source');
  assert.deepEqual(r.unverified[0].token, { kind: 'date', value: '2026-03-04T09:00+04:00' });
});


test('yet cannot borrow negation across contrastive clause boundaries', () => {
  const cases = [
    ['A passport is not required, yet a birth certificate is required.', ['Bring a birth certificate', 'Birth certificate'], ['Bring a passport', 'Passport']],
    ['A passport is not required; yet a birth certificate is required.', ['Bring a birth certificate', 'Birth certificate'], ['Bring a passport', 'Passport']],
    ['A passport is not required yet a birth certificate is required.', ['Bring a birth certificate', 'Birth certificate'], ['Bring a passport', 'Passport']],
    ['A passport is required yet a birth certificate is not required.', ['Bring a passport', 'Passport'], ['Bring a birth certificate', 'Birth certificate']],
    ['A passport is required, yet a birth certificate is not required.', ['Bring a passport', 'Passport'], ['Bring a birth certificate', 'Birth certificate']]
  ];
  for (const [text, verified, quarantined] of cases) {
    const quote = text.slice(0, -1);
    const analysis = {
      summary: [], deadlines: [], contacts: [],
      actions: ['Bring a passport', 'Bring a birth certificate'].map((claim) => ({ text: claim, source: 1, quote })),
      documents: ['Passport', 'Birth certificate'].map((claim) => ({ text: claim, source: 1, quote }))
    };
    const r = verifyAnalysis(analysis, splitSentences(text));
    assert.deepEqual([...r.verified.actions.map((x) => x.text), ...r.verified.documents.map((x) => x.text)], verified, text);
    assert.deepEqual(r.unverified.map((x) => x.text), quarantined, text);
    assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'), text);
  }
});

test('negated adverbial yet quarantines short document objects too', () => {
  const cases = [
    ['You are not quite yet required to bring your passport.', 'Bring your passport', 'Passport'],
    ['You have not yet been required to submit a birth certificate.', 'Submit a birth certificate', 'Birth certificate'],
    ['It is not really yet required to bring your ID.', 'Bring your ID', 'ID']
  ];
  for (const [text, action, document] of cases) {
    const quote = text.slice(0, -1);
    assert.deepEqual(splitClauses(text).map((c) => c.text), [text], text);
    const analysis = {
      summary: [], deadlines: [], contacts: [],
      actions: [{ text: action, source: 1, quote }],
      documents: [{ text: document, source: 1, quote }]
    };
    const r = verifyAnalysis(analysis, splitSentences(text));
    assert.equal(r.verified.actions.length, 0, text);
    assert.equal(r.verified.documents.length, 0, text);
    assert.deepEqual(r.unverified.map((x) => x.text), [action, document], text);
    assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'), text);
  }
});

test('email question topics and attachment directives distinguish inquiries from submissions', () => {
  const cases = [
    ['Email admissions@school.edu with questions about transcripts.', 'Email your transcript as a PDF to admissions@school.edu', false],
    ['Email admissions@school.edu with questions about the attached schedule.', 'Email your forms to admissions@school.edu', false],
    ['Email admissions@school.edu with questions about registration and forms.', 'Email your forms to admissions@school.edu', false],
    ['Email admissions@school.edu with questions about registration and forms attached.', 'Email your forms to admissions@school.edu', true],
    ['Email billing@clinic.org with questions about payment or fees.', 'Email your forms to billing@clinic.org', false],
    ['Email admissions@school.edu with completed forms attached.', 'Email your forms to admissions@school.edu', true],
    ['Email your registration forms to admissions@school.edu.', 'Email your registration forms to admissions@school.edu', true]
  ];
  for (const [source, claim, submission] of cases) {
    const quote = source.slice(0, -1);
    const analysis = {
      summary: [], deadlines: [], documents: [], contacts: [],
      actions: [{ text: claim, source: 1, quote }]
    };
    const r = verifyAnalysis(analysis, splitSentences(source));
    if (submission) {
      assert.deepEqual(r.verified.actions.map((x) => x.text), [claim], source);
      assert.equal(r.unverified.length, 0, source);
    } else {
      assert.equal(r.verified.actions.length, 0, source);
      assert.equal(r.unverified.length, 1, source);
      assert.equal(r.unverified[0].reason, 'token-not-in-source', source);
      assert.equal(r.unverified[0].token?.kind, 'email-context', source);
    }
  }
  assert.equal(
    findUnsupportedToken('Email your transcript to admissions@school.edu', 'Email admissions@school.edu with questions about transcripts.').kind,
    'email-context'
  );
});

test('distinct specific modifiers prevent generic-only multiword polarity overlap', () => {
  const text = 'Do not bring a photo ID card, yet bring a voter ID card.';
  assert.deepEqual(splitClauses(text).map((c) => c.text), ['Do not bring a photo ID card', 'bring a voter ID card.']);
  const quote = text.slice(0, -1);
  const analysis = {
    summary: [], deadlines: [], contacts: [],
    actions: ['Bring a photo ID card', 'Bring a voter ID card'].map((claim) => ({ text: claim, source: 1, quote })),
    documents: ['Photo ID card', 'Voter ID card'].map((claim) => ({ text: claim, source: 1, quote }))
  };
  const r = verifyAnalysis(analysis, splitSentences(text));
  assert.deepEqual(r.verified.actions.map((x) => x.text), ['Bring a voter ID card']);
  assert.deepEqual(r.verified.documents.map((x) => x.text), ['Voter ID card']);
  assert.deepEqual(r.unverified.map((x) => x.text), ['Bring a photo ID card', 'Photo ID card']);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));
});

test('student and parent ID objects stay distinct across sibling clauses', () => {
  for (const text of [
    'Do not bring your student ID; bring your parent ID.',
    'Do not bring your student ID, yet bring your parent ID.'
  ]) {
    assert.equal(splitClauses(text).length, 2, text);
    const quote = text.slice(0, -1);
    const analysis = {
      summary: [], deadlines: [], contacts: [],
      actions: ['Bring your student ID', 'Bring your parent ID'].map((claim) => ({ text: claim, source: 1, quote })),
      documents: ['Student ID', 'Parent ID'].map((claim) => ({ text: claim, source: 1, quote }))
    };
    const r = verifyAnalysis(analysis, splitSentences(text));
    assert.deepEqual(r.verified.actions.map((x) => x.text), ['Bring your parent ID'], text);
    assert.deepEqual(r.verified.documents.map((x) => x.text), ['Parent ID'], text);
    assert.deepEqual(r.unverified.map((x) => x.text), ['Bring your student ID', 'Student ID'], text);
    assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'), text);
  }
});

test('finite clause after not yet infinitive splits contrastively', () => {
  const infinitive = 'You are not required yet to bring your passport.';
  assert.deepEqual(splitClauses(infinitive).map((c) => c.text), [infinitive]);
  let quote = infinitive.slice(0, -1);
  let r = verifyAnalysis({
    summary: [], deadlines: [], contacts: [],
    actions: [{ text: 'Bring your passport', source: 1, quote }],
    documents: [{ text: 'Passport', source: 1, quote }]
  }, splitSentences(infinitive));
  assert.deepEqual([...r.verified.actions, ...r.verified.documents], []);
  assert.deepEqual(r.unverified.map((x) => x.text), ['Bring your passport', 'Passport']);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));

  const finite = 'A passport is not required yet to qualify you must bring a birth certificate.';
  assert.deepEqual(splitClauses(finite).map((c) => c.text), ['A passport is not required', 'to qualify you must bring a birth certificate.']);
  quote = finite.slice(0, -1);
  r = verifyAnalysis({
    summary: [], deadlines: [], contacts: [],
    actions: ['Bring a passport', 'Bring a birth certificate'].map((claim) => ({ text: claim, source: 1, quote })),
    documents: ['Passport', 'Birth certificate'].map((claim) => ({ text: claim, source: 1, quote }))
  }, splitSentences(finite));
  assert.deepEqual([...r.verified.actions.map((x) => x.text), ...r.verified.documents.map((x) => x.text)], ['Bring a birth certificate', 'Birth certificate']);
  assert.deepEqual(r.unverified.map((x) => x.text), ['Bring a passport', 'Passport']);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));
});

test('question topic format qualifiers do not become email attachments', () => {
  const cases = [
    ['Email admissions@school.edu with questions about the schedule as a PDF.', 'Email your forms to admissions@school.edu', false],
    ['Email admissions@school.edu with questions about transcripts.', 'Email your transcript as a PDF to admissions@school.edu', false],
    ['Email admissions@school.edu with questions about registration and forms attached.', 'Email your forms to admissions@school.edu', true],
    ['Email your transcript as a PDF to admissions@school.edu.', 'Email your transcript as a PDF to admissions@school.edu', true]
  ];
  for (const [source, claim, submission] of cases) {
    const quote = source.slice(0, -1);
    const r = verifyAnalysis({
      summary: [], deadlines: [], documents: [], contacts: [],
      actions: [{ text: claim, source: 1, quote }]
    }, splitSentences(source));
    if (submission) {
      assert.deepEqual(r.verified.actions.map((x) => x.text), [claim], source);
      assert.equal(r.unverified.length, 0, source);
    } else {
      assert.equal(r.verified.actions.length, 0, source);
      assert.equal(r.unverified.length, 1, source);
      assert.equal(r.unverified[0].reason, 'token-not-in-source', source);
      assert.equal(r.unverified[0].token?.kind, 'email-context', source);
    }
  }
});

test('universal quantifiers do not count as specific polarity modifiers', () => {
  const anyId = 'Do not bring any ID card; bring a birth certificate.';
  let quote = anyId.slice(0, -1);
  let r = verifyAnalysis({
    summary: [], deadlines: [], contacts: [],
    actions: ['Bring a voter ID card', 'Bring a birth certificate'].map((claim) => ({ text: claim, source: 1, quote })),
    documents: ['Voter ID card', 'Birth certificate'].map((claim) => ({ text: claim, source: 1, quote }))
  }, splitSentences(anyId));
  assert.deepEqual(r.verified.actions.map((x) => x.text), ['Bring a birth certificate']);
  assert.deepEqual(r.verified.documents.map((x) => x.text), ['Birth certificate']);
  assert.deepEqual(r.unverified.map((x) => x.text), ['Bring a voter ID card', 'Voter ID card']);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));

  const distinct = 'Do not bring a photo ID card, yet bring a voter ID card.';
  quote = distinct.slice(0, -1);
  r = verifyAnalysis({
    summary: [], deadlines: [], contacts: [],
    actions: ['Bring a photo ID card', 'Bring a voter ID card'].map((claim) => ({ text: claim, source: 1, quote })),
    documents: ['Photo ID card', 'Voter ID card'].map((claim) => ({ text: claim, source: 1, quote }))
  }, splitSentences(distinct));
  assert.deepEqual(r.verified.actions.map((x) => x.text), ['Bring a voter ID card']);
  assert.deepEqual(r.verified.documents.map((x) => x.text), ['Voter ID card']);
  assert.deepEqual(r.unverified.map((x) => x.text), ['Bring a photo ID card', 'Photo ID card']);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));

  const adverbial = 'It is not really yet required to bring your ID.';
  quote = adverbial.slice(0, -1);
  assert.deepEqual(splitClauses(adverbial).map((c) => c.text), [adverbial]);
  r = verifyAnalysis({
    summary: [], deadlines: [], contacts: [],
    actions: [{ text: 'Bring your ID', source: 1, quote }],
    documents: [{ text: 'ID', source: 1, quote }]
  }, splitSentences(adverbial));
  assert.deepEqual([...r.verified.actions, ...r.verified.documents], []);
  assert.deepEqual(r.unverified.map((x) => x.text), ['Bring your ID', 'ID']);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));
});

test('not-yet infinitive scope ignores relative clauses and stops at punctuation', () => {
  const analyze = (text, actions, documents) => {
    const quote = text.slice(0, -1);
    return verifyAnalysis({
      summary: [], deadlines: [], contacts: [],
      actions: actions.map((claim) => ({ text: claim, source: 1, quote })),
      documents: documents.map((claim) => ({ text: claim, source: 1, quote }))
    }, splitSentences(text));
  };

  for (const [text, action] of [
    ['You are not required yet to bring the passport you were issued.', 'Bring the passport'],
    ['You are not required yet to bring your passport.', 'Bring your passport']
  ]) {
    assert.deepEqual(splitClauses(text).map((c) => c.text), [text], text);
    const r = analyze(text, [action], ['Passport']);
    assert.deepEqual([...r.verified.actions, ...r.verified.documents], [], text);
    assert.deepEqual(r.unverified.map((x) => x.text), [action, 'Passport'], text);
    assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'), text);
  }

  const semicolon = 'You are not required yet to bring your passport; a birth certificate is required.';
  assert.deepEqual(splitClauses(semicolon).map((c) => c.text), ['You are not required yet to bring your passport', 'a birth certificate is required.']);
  let r = analyze(semicolon, ['Bring your passport', 'Bring a birth certificate'], ['Passport', 'Birth certificate']);
  assert.deepEqual(r.verified.actions.map((x) => x.text), ['Bring a birth certificate']);
  assert.deepEqual(r.verified.documents.map((x) => x.text), ['Birth certificate']);
  assert.deepEqual(r.unverified.map((x) => x.text), ['Bring your passport', 'Passport']);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));

  const contrastive = 'A passport is not required yet to qualify you must bring a birth certificate.';
  assert.deepEqual(splitClauses(contrastive).map((c) => c.text), ['A passport is not required', 'to qualify you must bring a birth certificate.']);
  r = analyze(contrastive, ['Bring a passport', 'Bring a birth certificate'], ['Passport', 'Birth certificate']);
  assert.deepEqual(r.verified.actions.map((x) => x.text), ['Bring a birth certificate']);
  assert.deepEqual(r.verified.documents.map((x) => x.text), ['Birth certificate']);
  assert.deepEqual(r.unverified.map((x) => x.text), ['Bring a passport', 'Passport']);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));
});

test('discriminating modifiers scope polarity conflicts without blocking positive contrast', () => {
  const analyze = (text, actions, documents) => {
    const quote = text.slice(0, -1);
    return verifyAnalysis({
      summary: [], deadlines: [], contacts: [],
      actions: actions.map((claim) => ({ text: claim, source: 1, quote })),
      documents: documents.map((claim) => ({ text: claim, source: 1, quote }))
    }, splitSentences(text));
  };

  const extra = 'Do not bring an extra ID card; bring one ID card.';
  assert.deepEqual(splitClauses(extra).map((c) => c.text), ['Do not bring an extra ID card', 'bring one ID card.']);
  let r = analyze(extra, ['Bring an extra ID card', 'Bring one ID card'], ['Extra ID card', 'One ID card']);
  assert.deepEqual(r.verified.actions.map((x) => x.text), ['Bring one ID card']);
  assert.deepEqual(r.verified.documents.map((x) => x.text), ['One ID card']);
  assert.deepEqual(r.unverified.map((x) => x.text), ['Bring an extra ID card', 'Extra ID card']);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));

  const anyId = 'Do not bring any ID card; bring a birth certificate.';
  r = analyze(anyId, ['Bring a voter ID card', 'Bring a birth certificate'], ['Voter ID card', 'Birth certificate']);
  assert.deepEqual(r.verified.actions.map((x) => x.text), ['Bring a birth certificate']);
  assert.deepEqual(r.verified.documents.map((x) => x.text), ['Birth certificate']);
  assert.deepEqual(r.unverified.map((x) => x.text), ['Bring a voter ID card', 'Voter ID card']);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));

  const distinct = 'Do not bring a photo ID card, yet bring a voter ID card.';
  r = analyze(distinct, ['Bring a photo ID card', 'Bring a voter ID card'], ['Photo ID card', 'Voter ID card']);
  assert.deepEqual(r.verified.actions.map((x) => x.text), ['Bring a voter ID card']);
  assert.deepEqual(r.verified.documents.map((x) => x.text), ['Voter ID card']);
  assert.deepEqual(r.unverified.map((x) => x.text), ['Bring a photo ID card', 'Photo ID card']);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));
});

test('yet to infinitive scope uses control subjects and ignores relative clause modality', () => {
  const analyze = (text, actions, documents) => {
    const quote = text.slice(0, -1);
    return verifyAnalysis({
      summary: [], deadlines: [], contacts: [],
      actions: actions.map((claim) => ({ text: claim, source: 1, quote })),
      documents: documents.map((claim) => ({ text: claim, source: 1, quote }))
    }, splitSentences(text));
  };
  const assertPolarityQuarantines = (r, texts) => {
    assert.deepEqual(r.unverified.map((x) => x.text), texts);
    assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));
  };

  for (const contrastive of [
    'A passport is not required yet to qualify a birth certificate is needed.',
    'A passport is not required yet to qualify you must bring a birth certificate.'
  ]) {
    const right = contrastive.slice('A passport is not required yet '.length);
    assert.deepEqual(splitClauses(contrastive).map((c) => c.text), ['A passport is not required', right], contrastive);
    const r = analyze(contrastive, ['Bring a passport', 'Bring a birth certificate'], ['Passport', 'Birth certificate']);
    assert.deepEqual(r.verified.actions.map((x) => x.text), ['Bring a birth certificate'], contrastive);
    assert.deepEqual(r.verified.documents.map((x) => x.text), ['Birth certificate'], contrastive);
    assertPolarityQuarantines(r, ['Bring a passport', 'Passport']);
  }

  for (const [text, action] of [
    ['You are not required yet to bring the passport that must remain valid.', 'Bring the passport'],
    ['You are not required yet to bring the passport you were issued.', 'Bring the passport'],
    ['You are not required yet to bring your passport.', 'Bring your passport']
  ]) {
    assert.deepEqual(splitClauses(text).map((c) => c.text), [text], text);
    const r = analyze(text, [action], ['Passport']);
    assert.deepEqual([...r.verified.actions, ...r.verified.documents], [], text);
    assertPolarityQuarantines(r, [action, 'Passport']);
  }

  const semicolon = 'You are not required yet to bring your passport; a birth certificate is required.';
  assert.deepEqual(splitClauses(semicolon).map((c) => c.text), ['You are not required yet to bring your passport', 'a birth certificate is required.']);
  const r = analyze(semicolon, ['Bring your passport', 'Bring a birth certificate'], ['Passport', 'Birth certificate']);
  assert.deepEqual(r.verified.actions.map((x) => x.text), ['Bring a birth certificate']);
  assert.deepEqual(r.verified.documents.map((x) => x.text), ['Birth certificate']);
  assertPolarityQuarantines(r, ['Bring your passport', 'Passport']);
});

test('canonical modifier synonyms share the source polarity scope', () => {
  const analyze = (text, actions, documents) => {
    const quote = text.slice(0, -1);
    return verifyAnalysis({
      summary: [], deadlines: [], contacts: [],
      actions: actions.map((claim) => ({ text: claim, source: 1, quote })),
      documents: documents.map((claim) => ({ text: claim, source: 1, quote }))
    }, splitSentences(text));
  };
  const assertPolarityQuarantines = (r, texts) => {
    assert.deepEqual(r.unverified.map((x) => x.text), texts);
    assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));
  };

  const extra = 'Do not bring an extra ID card; bring one ID card.';
  assert.deepEqual(splitClauses(extra).map((c) => c.text), ['Do not bring an extra ID card', 'bring one ID card.']);
  let r = analyze(
    extra,
    ['Bring one ID card', 'Bring an extra ID card', 'Bring an additional ID card', 'Bring a spare ID card'],
    ['One ID card', 'Extra ID card', 'Additional ID card', 'Spare ID card']
  );
  assert.deepEqual(r.verified.actions.map((x) => x.text), ['Bring one ID card']);
  assert.deepEqual(r.verified.documents.map((x) => x.text), ['One ID card']);
  assertPolarityQuarantines(r, [
    'Bring an extra ID card', 'Bring an additional ID card', 'Bring a spare ID card',
    'Extra ID card', 'Additional ID card', 'Spare ID card'
  ]);

  const distinct = 'Do not bring a photo ID card, yet bring a voter ID card.';
  r = analyze(distinct, [], ['Picture ID card', 'Photo ID card', 'Voter ID card']);
  assert.deepEqual(r.verified.documents.map((x) => x.text), ['Voter ID card']);
  assertPolarityQuarantines(r, ['Picture ID card', 'Photo ID card']);

  const anyId = 'Do not bring any ID card; bring a birth certificate.';
  r = analyze(anyId, ['Bring a voter ID card', 'Bring a birth certificate'], ['Voter ID card', 'Birth certificate']);
  assert.deepEqual(r.verified.actions.map((x) => x.text), ['Bring a birth certificate']);
  assert.deepEqual(r.verified.documents.map((x) => x.text), ['Birth certificate']);
  assertPolarityQuarantines(r, ['Bring a voter ID card', 'Voter ID card']);
});

test('modifier-only overlap never crosses different head nouns', () => {
  const mixedObjects = 'Do not bring a spare laptop; bring an extra ID card.';
  let r = analyzeGroundingText(
    mixedObjects,
    ['Bring a spare laptop', 'Bring an extra ID card'],
    ['Spare laptop', 'Extra ID card']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring an extra ID card', 'Extra ID card']);
  assertPolarityQuarantines(r, ['Bring a spare laptop', 'Spare laptop']);

  const extraId = 'Do not bring an extra ID card; bring one ID card.';
  r = analyzeGroundingText(
    extraId,
    ['Bring one ID card', 'Bring an extra ID card', 'Bring an additional ID card'],
    ['One ID card', 'Extra ID card', 'Additional ID card', 'Spare ID card']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring one ID card', 'One ID card']);
  assertPolarityQuarantines(r, [
    'Bring an extra ID card', 'Bring an additional ID card',
    'Extra ID card', 'Additional ID card', 'Spare ID card'
  ]);

  const anyId = 'Do not bring any ID card; bring a birth certificate.';
  r = analyzeGroundingText(
    anyId,
    ['Bring a voter ID card', 'Bring a birth certificate'],
    ['Voter ID card', 'Birth certificate']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring a birth certificate', 'Birth certificate']);
  assertPolarityQuarantines(r, ['Bring a voter ID card', 'Voter ID card']);

  const distinct = 'Do not bring a photo ID card, yet bring a voter ID card.';
  r = analyzeGroundingText(distinct, [], ['Picture ID card', 'Photo ID card', 'Voter ID card']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Voter ID card']);
  assertPolarityQuarantines(r, ['Picture ID card', 'Photo ID card']);

  const forms = 'Do not bring the medical form; bring the school form.';
  r = analyzeGroundingText(forms, [], ['Form', 'Medical form', 'School form']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Form', 'School form']);
  assertPolarityQuarantines(r, ['Medical form']);
});

test('yet to verb complements are adverbial across subjects and relative clauses', () => {
  for (const [text, action, document] of [
    ['Volunteers are not required yet to bring a birth certificate.', 'Bring a birth certificate', 'Birth certificate'],
    ['You are not required yet to bring the passport you must keep valid.', 'Bring a passport', 'Passport'],
    ['You are not required yet to bring the passport that must remain valid.', 'Bring the passport', 'Passport'],
    ['You are not required yet to bring the passport you were issued.', 'Bring the passport', 'Passport'],
    ['It is not really yet required to bring your ID.', 'Bring your ID', 'ID']
  ]) {
    assert.deepEqual(splitClauses(text).map((c) => c.text), [text], text);
    const r = analyzeGroundingText(text, [action], [document]);
    assert.deepEqual(verifiedActionAndDocumentTexts(r), [], text);
    assertPolarityQuarantines(r, [action, document]);
  }

  const semicolon = 'You are not required yet to bring your passport; a birth certificate is required.';
  assert.deepEqual(splitClauses(semicolon).map((c) => c.text), ['You are not required yet to bring your passport', 'a birth certificate is required.']);
  let r = analyzeGroundingText(
    semicolon,
    ['Bring your passport', 'Bring a birth certificate'],
    ['Passport', 'Birth certificate']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring a birth certificate', 'Birth certificate']);
  assertPolarityQuarantines(r, ['Bring your passport', 'Passport']);

  for (const contrastive of [
    'A passport is not required yet to qualify a birth certificate is needed.',
    'A passport is not required yet to qualify you must bring a birth certificate.'
  ]) {
    const right = contrastive.slice('A passport is not required yet '.length);
    assert.deepEqual(splitClauses(contrastive).map((c) => c.text), ['A passport is not required', right], contrastive);
    r = analyzeGroundingText(
      contrastive,
      ['Bring a passport', 'Bring a birth certificate'],
      ['Passport', 'Birth certificate']
    );
    assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring a birth certificate', 'Birth certificate'], contrastive);
    assertPolarityQuarantines(r, ['Bring a passport', 'Passport']);
  }
});

test('contrast boundaries never inherit polarity', () => {
  assert.deepEqual(instructionPolarity('you need a birth certificate'), { positive: true, negative: false });
  assert.deepEqual(instructionPolarity('the nurse needs a birth certificate'), { positive: true, negative: false });
  for (const phrase of [
    'no need for a birth certificate',
    'not need a birth certificate',
    'you do not need a birth certificate',
    'you need not bring a birth certificate',
    'the nurse needs no birth certificate'
  ]) assert.deepEqual(instructionPolarity(phrase), { positive: false, negative: true }, phrase);

  const contrast = 'A passport is not required, yet to qualify you need a birth certificate.';
  assert.deepEqual(splitClauses(contrast).map((c) => c.text), ['A passport is not required', 'to qualify you need a birth certificate.']);
  assert.equal(splitClauses(contrast)[1].boundary, 'contrast');
  let r = analyzeGroundingText(
    contrast,
    ['Bring a passport', 'Bring a birth certificate'],
    ['Passport', 'Birth certificate']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring a birth certificate', 'Birth certificate']);
  assertPolarityQuarantines(r, ['Bring a passport', 'Passport']);

  const neutralContrast = 'A passport is not required, yet a birth certificate suffices.';
  assert.equal(splitClauses(neutralContrast)[1].boundary, 'contrast');
  r = analyzeGroundingText(neutralContrast, [], ['Passport', 'Birth certificate']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Birth certificate']);
  assertPolarityQuarantines(r, ['Passport']);

  const compound = 'Do not bring the form and the card.';
  r = analyzeGroundingText(
    compound,
    ['Bring the form', 'Bring the card'],
    ['Form', 'Card']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), []);
  assertPolarityQuarantines(r, ['Bring the form', 'Bring the card', 'Form', 'Card']);
});

test('split infinitive after not yet stays one exempting clause', () => {
  const text = 'You are not required yet to personally bring a birth certificate.';
  assert.deepEqual(splitClauses(text).map((c) => c.text), [text]);
  const r = analyzeGroundingText(text, ['Bring a birth certificate'], ['Birth certificate']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), []);
  assertPolarityQuarantines(r, ['Bring a birth certificate', 'Birth certificate']);
  assert.equal(extractBaseline(text).documents.length, 0);
});

test('fronted purpose after not yet infinitive splits contrastively', () => {
  const register = 'A passport is not required yet to register you must bring a birth certificate.';
  assert.deepEqual(splitClauses(register).map((c) => c.text), ['A passport is not required', 'to register you must bring a birth certificate.']);
  let r = analyzeGroundingText(
    register,
    ['Bring a passport', 'Bring a birth certificate'],
    ['Passport', 'Birth certificate']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring a birth certificate', 'Birth certificate']);
  assertPolarityQuarantines(r, ['Bring a passport', 'Passport']);
  assert.deepEqual(extractBaseline(register).documents.map((x) => x.text), ['Birth certificate']);

  const needed = 'A passport is not required yet to qualify a birth certificate is needed.';
  assert.deepEqual(splitClauses(needed).map((c) => c.text), ['A passport is not required', 'to qualify a birth certificate is needed.']);
  r = analyzeGroundingText(
    needed,
    ['Bring a passport', 'Bring a birth certificate'],
    ['Passport', 'Birth certificate']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring a birth certificate', 'Birth certificate']);
  assertPolarityQuarantines(r, ['Bring a passport', 'Passport']);

  const relative = 'You are not required yet to bring the passport you must keep valid.';
  assert.deepEqual(splitClauses(relative).map((c) => c.text), [relative]);
  r = analyzeGroundingText(relative, ['Bring a passport'], ['Passport']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), []);
  assertPolarityQuarantines(r, ['Bring a passport', 'Passport']);

  const volunteers = 'Volunteers are not required yet to bring a birth certificate.';
  assert.deepEqual(splitClauses(volunteers).map((c) => c.text), [volunteers]);
  r = analyzeGroundingText(volunteers, ['Bring a birth certificate'], ['Birth certificate']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), []);
  assertPolarityQuarantines(r, ['Bring a birth certificate', 'Birth certificate']);
  assert.equal(extractBaseline(volunteers).documents.length, 0);
});

test('a noun use of need does not cancel a prohibition', () => {
  const text = 'Do not submit a birth certificate unless a need arises.';
  let r = analyzeGroundingText(text, ['Submit a birth certificate'], ['Birth certificate']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), []);
  assertPolarityQuarantines(r, ['Submit a birth certificate', 'Birth certificate']);
  assert.equal(extractBaseline(text).documents.length, 0);

  const contrast = 'A passport is not required, yet to qualify you need a birth certificate.';
  r = analyzeGroundingText(
    contrast,
    ['Bring a passport', 'Bring a birth certificate'],
    ['Passport', 'Birth certificate']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring a birth certificate', 'Birth certificate']);
  assertPolarityQuarantines(r, ['Bring a passport', 'Passport']);
});

test('noun capable object words still carry negative polarity', () => {
  let r = analyzeGroundingText('Do not submit photos.', ['Submit photos'], ['Photos']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), []);
  assertPolarityQuarantines(r, ['Submit photos', 'Photos']);

  r = analyzeGroundingText(
    'Do not bring a spare laptop; bring an extra ID card.',
    ['Bring a spare laptop', 'Bring an extra ID card'],
    ['Spare laptop', 'Extra ID card']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring an extra ID card', 'Extra ID card']);
  assertPolarityQuarantines(r, ['Bring a spare laptop', 'Spare laptop']);

  r = analyzeGroundingText(
    'Do not bring an extra ID card; bring one ID card.',
    ['Bring one ID card', 'Bring an extra ID card'],
    ['One ID card', 'Extra ID card', 'Additional ID card', 'Spare ID card']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring one ID card', 'One ID card']);
  assertPolarityQuarantines(r, ['Bring an extra ID card', 'Extra ID card', 'Additional ID card', 'Spare ID card']);

  r = analyzeGroundingText(
    'Do not bring a photo ID card, yet bring a voter ID card.',
    [],
    ['Photo ID card', 'Picture ID card', 'Voter ID card']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Voter ID card']);
  assertPolarityQuarantines(r, ['Photo ID card', 'Picture ID card']);

  r = analyzeGroundingText(
    'Do not bring any ID card; bring a birth certificate.',
    ['Bring a voter ID card', 'Bring a birth certificate'],
    ['Voter ID card', 'Birth certificate']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring a birth certificate', 'Birth certificate']);
  assertPolarityQuarantines(r, ['Bring a voter ID card', 'Voter ID card']);
});

test('verb need is positive only when it is not a noun or negated', () => {
  assert.deepEqual(instructionPolarity('you need a birth certificate'), { positive: true, negative: false });
  assert.deepEqual(instructionPolarity('the nurse needs a birth certificate'), { positive: true, negative: false });
  for (const lead of [
    'a', 'an', 'the', 'this', 'that', 'any', 'every', 'each', 'some', 'such', 'your', 'our', 'my', 'their', 'his', 'her', 'its',
    'real', 'urgent', 'financial', 'unmet', 'medical', 'special', 'specific'
  ]) {
    assert.deepEqual(instructionPolarity(`${lead} need arises`), { positive: false, negative: false }, lead);
  }
  for (const phrase of [
    'no need for a birth certificate',
    'not need a birth certificate',
    'never need a birth certificate',
    'you do not need a birth certificate',
    'she does not need a birth certificate',
    'you don\'t need a birth certificate',
    'you dont need a birth certificate',
    'she doesn\'t need a birth certificate',
    'you need not bring a birth certificate',
    'you need no birth certificate'
  ]) assert.deepEqual(instructionPolarity(phrase), { positive: false, negative: true }, phrase);

  let r = analyzeGroundingText(
    'A birth certificate is not required.',
    ['You need a birth certificate.'],
    [],
    ['You need a birth certificate.']
  );
  assert.equal(r.verified.summary.length, 0);
  assert.equal(r.verified.actions.length, 0);
  assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
    ['summary', 'You need a birth certificate.'],
    ['actions', 'You need a birth certificate.']
  ]);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));

  const nounNeed = 'Do not submit a birth certificate unless a need arises.';
  r = analyzeGroundingText(nounNeed, ['Submit a birth certificate'], ['Birth certificate']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), []);
  assertPolarityQuarantines(r, ['Submit a birth certificate', 'Birth certificate']);
  assert.equal(extractBaseline(nounNeed).documents.length, 0);

  const contrast = 'A passport is not required, yet to qualify you need a birth certificate.';
  r = analyzeGroundingText(
    contrast,
    ['Bring a passport', 'Bring a birth certificate'],
    ['Passport', 'Birth certificate']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring a birth certificate', 'Birth certificate']);
  assertPolarityQuarantines(r, ['Bring a passport', 'Passport']);
});

test('not yet fronted purpose ignores relative clause predicates', () => {
  const relative = 'You are not required yet to submit the consent form that is required for the trip.';
  assert.deepEqual(splitClauses(relative).map((c) => c.text), [relative]);
  let r = analyzeGroundingText(relative, ['Submit the consent form'], ['Consent form']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), []);
  assertPolarityQuarantines(r, ['Submit the consent form', 'Consent form']);
  assert.equal(extractBaseline(relative).documents.length, 0);

  for (const [text, right] of [
    ['A passport is not required yet to register you must bring a birth certificate.', 'to register you must bring a birth certificate.'],
    ['A passport is not required yet to qualify a birth certificate is needed.', 'to qualify a birth certificate is needed.']
  ]) {
    assert.deepEqual(splitClauses(text).map((c) => c.text), ['A passport is not required', right], text);
    r = analyzeGroundingText(
      text,
      ['Bring a passport', 'Bring a birth certificate'],
      ['Passport', 'Birth certificate']
    );
    assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring a birth certificate', 'Birth certificate'], text);
    assertPolarityQuarantines(r, ['Bring a passport', 'Passport']);
  }

  const splitInfinitive = 'You are not required yet to personally bring a birth certificate.';
  assert.deepEqual(splitClauses(splitInfinitive).map((c) => c.text), [splitInfinitive]);
  r = analyzeGroundingText(splitInfinitive, ['Bring a birth certificate'], ['Birth certificate']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), []);
  assertPolarityQuarantines(r, ['Bring a birth certificate', 'Birth certificate']);
});

test('pre-nominal object modifiers scope polarity by head noun', () => {
  const school = 'Do not bring a school ID card; bring a school transcript.';
  let r = analyzeGroundingText(
    school,
    ['Bring a school transcript', 'Bring a school ID card'],
    ['School transcript', 'School ID card']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring a school transcript', 'School transcript']);
  assertPolarityQuarantines(r, ['Bring a school ID card', 'School ID card']);
  assert.deepEqual(extractBaseline(school).documents.map((x) => x.text), ['School transcript']);

  for (const text of ['Do not submit photos.', 'Do not submit photos with your form.']) {
    r = analyzeGroundingText(text, ['Submit photos'], ['Photos']);
    assert.deepEqual(verifiedActionAndDocumentTexts(r), [], text);
    assertPolarityQuarantines(r, ['Submit photos', 'Photos']);
  }

  r = analyzeGroundingText(
    'Do not bring a spare laptop; bring an extra ID card.',
    ['Bring a spare laptop', 'Bring an extra ID card'],
    ['Spare laptop', 'Extra ID card']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring an extra ID card', 'Extra ID card']);
  assertPolarityQuarantines(r, ['Bring a spare laptop', 'Spare laptop']);

  r = analyzeGroundingText(
    'Do not bring an extra ID card; bring one ID card.',
    ['Bring one ID card', 'Bring an extra ID card', 'Bring an additional ID card', 'Bring a spare ID card'],
    ['One ID card', 'Extra ID card', 'Additional ID card', 'Spare ID card']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring one ID card', 'One ID card']);
  assertPolarityQuarantines(r, [
    'Bring an extra ID card', 'Bring an additional ID card', 'Bring a spare ID card',
    'Extra ID card', 'Additional ID card', 'Spare ID card'
  ]);

  r = analyzeGroundingText(
    'Do not bring a photo ID card, yet bring a voter ID card.',
    [],
    ['Photo ID card', 'Picture ID card', 'Voter ID card']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Voter ID card']);
  assertPolarityQuarantines(r, ['Photo ID card', 'Picture ID card']);
});

test('negative contractions keep exemptions negative in grounding and baseline', () => {
  const negativeOnly = { positive: false, negative: true };
  for (const text of [
    'a birth certificate isn\'t needed',
    'a birth certificate isn’t needed',
    'birth certificates aren\'t required',
    'a birth certificate wasn\'t needed',
    'birth certificates weren\'t required',
    'the school doesn\'t require a birth certificate',
    'you don\'t need a birth certificate',
    'you didn\'t need a birth certificate',
    'you haven\'t needed a birth certificate',
    'she hasn\'t needed a birth certificate',
    'they hadn\'t needed a birth certificate',
    'you won\'t be required to bring a birth certificate',
    'you wouldn\'t need a birth certificate',
    'you shouldn\'t need a birth certificate',
    'you couldn\'t need a birth certificate',
    'you can\'t bring a birth certificate',
    'you cannot bring a birth certificate',
    'you mustn\'t bring a birth certificate',
    'you needn\'t bring a birth certificate'
  ]) assert.deepEqual(instructionPolarity(text), negativeOnly, text);

  for (const text of ['A birth certificate isn\'t needed.', 'A birth certificate isn’t needed.']) {
    const r = analyzeGroundingText(
      text,
      ['You need a birth certificate.'],
      [],
      ['You need a birth certificate.']
    );
    assert.equal(r.verified.summary.length, 0, text);
    assert.equal(r.verified.actions.length, 0, text);
    assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
      ['summary', 'You need a birth certificate.'],
      ['actions', 'You need a birth certificate.']
    ], text);
    assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'), text);
    assert.equal(extractBaseline(text).documents.length, 0, text);
  }

  for (const text of [
    'Birth certificates aren\'t required.',
    'The school doesn\'t require birth certificates.',
    'You don\'t need a birth certificate.',
    'You won\'t be required to bring a birth certificate.',
    'You needn\'t bring a birth certificate.'
  ]) assert.equal(extractBaseline(text).documents.length, 0, text);
});

test('plural noun needs cannot cancel a prohibition', () => {
  assert.deepEqual(instructionPolarity('additional needs arise'), { positive: false, negative: false });
  for (const text of [
    'Do not submit a birth certificate unless additional needs arise.',
    'Do not submit a birth certificate unless a need arises.'
  ]) {
    const r = analyzeGroundingText(
      text,
      ['Submit a birth certificate'],
      ['Birth certificate'],
      ['Submit a birth certificate']
    );
    assert.equal(r.verified.summary.length, 0, text);
    assert.deepEqual(verifiedActionAndDocumentTexts(r), [], text);
    assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
      ['summary', 'Submit a birth certificate'],
      ['actions', 'Submit a birth certificate'],
      ['documents', 'Birth certificate']
    ], text);
    assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'), text);
    assert.equal(extractBaseline(text).documents.length, 0, text);
  }

  let r = analyzeGroundingText(
    'A birth certificate is not required.',
    ['You need a birth certificate.'],
    [],
    ['You need a birth certificate.']
  );
  assert.equal(r.verified.summary.length, 0);
  assert.equal(r.verified.actions.length, 0);
  assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
    ['summary', 'You need a birth certificate.'],
    ['actions', 'You need a birth certificate.']
  ]);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));

  const contrast = 'A passport is not required, yet to qualify you need a birth certificate.';
  r = analyzeGroundingText(contrast, ['Bring a birth certificate'], ['Birth certificate']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring a birth certificate', 'Birth certificate']);
  assert.equal(r.unverified.length, 0);
  assert.deepEqual(extractBaseline(contrast).documents.map((x) => x.text), ['Birth certificate']);
});

test('post nominal participles never demote object head nouns', () => {
  for (const modifier of ['showing your address', 'containing your address', 'taken at home', 'issued by the school']) {
    const text = `Do not submit photos ${modifier}; submit the form.`;
    const r = analyzeGroundingText(
      text,
      ['Submit photos', 'Submit the form'],
      ['Photos', 'Form'],
      ['Submit photos', 'Submit the form']
    );
    assert.deepEqual(r.verified.summary.map((x) => x.text), ['Submit the form'], text);
    assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Submit the form', 'Form'], text);
    assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
      ['summary', 'Submit photos'],
      ['actions', 'Submit photos'],
      ['documents', 'Photos']
    ], text);
    assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'), text);
  }

  const school = 'Do not bring a school ID card; bring a school transcript.';
  let r = analyzeGroundingText(
    school,
    ['Bring a school transcript', 'Bring a school ID card'],
    ['School transcript', 'School ID card']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring a school transcript', 'School transcript']);
  assertPolarityQuarantines(r, ['Bring a school ID card', 'School ID card']);
  assert.deepEqual(extractBaseline(school).documents.map((x) => x.text), ['School transcript']);

  r = analyzeGroundingText('Do not submit photos.', ['Submit photos'], ['Photos']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), []);
  assertPolarityQuarantines(r, ['Submit photos', 'Photos']);

  r = analyzeGroundingText(
    'Do not bring a spare laptop; bring an extra ID card.',
    ['Bring a spare laptop', 'Bring an extra ID card'],
    ['Spare laptop', 'Extra ID card']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring an extra ID card', 'Extra ID card']);
  assertPolarityQuarantines(r, ['Bring a spare laptop', 'Spare laptop']);
});

test('unless require does not cancel a prohibition', () => {
  const conditional = 'Do not submit the consent form unless we require it.';
  let r = analyzeGroundingText(
    conditional,
    ['Submit the consent form.'],
    ['Consent form'],
    ['Submit the consent form.']
  );
  assert.equal(r.verified.summary.length, 0);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), []);
  assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
    ['summary', 'Submit the consent form.'],
    ['actions', 'Submit the consent form.'],
    ['documents', 'Consent form']
  ]);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));
  assert.equal(extractBaseline(conditional).documents.length, 0);

  const exemption = "The school doesn't require a birth certificate.";
  r = analyzeGroundingText(
    exemption,
    ['You need a birth certificate.', 'Bring a birth certificate'],
    ['Birth certificate'],
    ['You need a birth certificate.']
  );
  assert.equal(r.verified.summary.length, 0);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), []);
  assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
    ['summary', 'You need a birth certificate.'],
    ['actions', 'You need a birth certificate.'],
    ['actions', 'Bring a birth certificate'],
    ['documents', 'Birth certificate']
  ]);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));
  assert.equal(extractBaseline(exemption).documents.length, 0);
});

test('need polarity looks past intervening adverbs', () => {
  assert.deepEqual(instructionPolarity('You really need a birth certificate.'), { positive: true, negative: false });
  let r = analyzeGroundingText(
    'A birth certificate is not required.',
    ['You really need a birth certificate.'],
    [],
    ['You really need a birth certificate.']
  );
  assert.equal(r.verified.summary.length, 0);
  assert.equal(r.verified.actions.length, 0);
  assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
    ['summary', 'You really need a birth certificate.'],
    ['actions', 'You really need a birth certificate.']
  ]);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));

  const nounNeed = 'Do not submit a birth certificate unless additional needs arise.';
  r = analyzeGroundingText(
    nounNeed,
    ['Submit a birth certificate'],
    ['Birth certificate'],
    ['Submit a birth certificate']
  );
  assert.equal(r.verified.summary.length, 0);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), []);
  assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
    ['summary', 'Submit a birth certificate'],
    ['actions', 'Submit a birth certificate'],
    ['documents', 'Birth certificate']
  ]);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));
  assert.equal(extractBaseline(nounNeed).documents.length, 0);

  const contrast = 'A passport is not required, yet to qualify you need a birth certificate.';
  r = analyzeGroundingText(contrast, ['Bring a birth certificate'], ['Birth certificate']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring a birth certificate', 'Birth certificate']);
  assert.equal(r.unverified.length, 0);
  assert.deepEqual(extractBaseline(contrast).documents.map((x) => x.text), ['Birth certificate']);
});

test('gerund compound modifiers do not become post nominal participles', () => {
  const compound = 'Do not submit photo printing forms; submit photos.';
  let r = analyzeGroundingText(
    compound,
    ['Submit photos.', 'Submit photo printing forms'],
    ['Photos', 'Photo printing forms'],
    ['Submit photos.', 'Submit photo printing forms']
  );
  assert.deepEqual(r.verified.summary.map((x) => x.text), ['Submit photos.']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Submit photos.', 'Photos']);
  assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
    ['summary', 'Submit photo printing forms'],
    ['actions', 'Submit photo printing forms'],
    ['documents', 'Photo printing forms']
  ]);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));

  const participle = 'Do not submit photos showing your address; submit the form.';
  r = analyzeGroundingText(
    participle,
    ['Submit photos', 'Submit the form'],
    ['Photos', 'Form'],
    ['Submit photos', 'Submit the form']
  );
  assert.deepEqual(r.verified.summary.map((x) => x.text), ['Submit the form']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Submit the form', 'Form']);
  assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
    ['summary', 'Submit photos'],
    ['actions', 'Submit photos'],
    ['documents', 'Photos']
  ]);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));

  r = analyzeGroundingText('Do not submit photos.', ['Submit photos'], ['Photos']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), []);
  assertPolarityQuarantines(r, ['Submit photos', 'Photos']);

  const school = 'Do not bring a school ID card; bring a school transcript.';
  r = analyzeGroundingText(
    school,
    ['Bring a school transcript', 'Bring a school ID card'],
    ['School transcript', 'School ID card']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring a school transcript', 'School transcript']);
  assertPolarityQuarantines(r, ['Bring a school ID card', 'School ID card']);
  assert.deepEqual(extractBaseline(school).documents.map((x) => x.text), ['School transcript']);
});

test('unless clauses cannot cancel a prohibition', () => {
  assert.deepEqual(splitClauses('Do not submit the consent form unless you really need a copy.').map((c) => c.text), [
    'Do not submit the consent form',
    'you really need a copy.'
  ]);
  assert.deepEqual(splitClauses('No entregue el formulario a menos que lo necesite.').map((c) => c.text), [
    'No entregue el formulario',
    'lo necesite.'
  ]);
  assert.deepEqual(splitClauses('No entregue el formulario salvo que lo necesite.').map((c) => c.text), [
    'No entregue el formulario',
    'lo necesite.'
  ]);

  for (const [text, action, document] of [
    ['Do not submit the consent form unless you really need a copy.', 'Submit the consent form', 'Consent form'],
    ['Do not submit the consent form unless we require it.', 'Submit the consent form', 'Consent form'],
    ['Do not submit a birth certificate unless additional needs arise.', 'Submit a birth certificate', 'Birth certificate']
  ]) {
    const r = analyzeGroundingText(text, [action], [document], [action]);
    assert.equal(r.verified.summary.length, 0, text);
    assert.deepEqual(verifiedActionAndDocumentTexts(r), [], text);
    assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
      ['summary', action],
      ['actions', action],
      ['documents', document]
    ], text);
    assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'), text);
    assert.equal(extractBaseline(text).documents.length, 0, text);
  }
});

test('affirmative require conflicts with a requirement exemption', () => {
  assert.deepEqual(instructionPolarity('The school requires a birth certificate.'), { positive: true, negative: false });
  assert.deepEqual(instructionPolarity('We require a birth certificate.'), { positive: true, negative: false });
  assert.deepEqual(instructionPolarity("The school doesn't require a birth certificate."), { positive: false, negative: true });

  const claim = 'The school requires a birth certificate.';
  const r = analyzeGroundingText(
    'A birth certificate is not required.',
    [claim],
    [],
    [claim]
  );
  assert.equal(r.verified.summary.length, 0);
  assert.equal(r.verified.actions.length, 0);
  assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
    ['summary', claim],
    ['actions', claim]
  ]);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));
});

test('family subjects keep need positive across an exemption', () => {
  assert.deepEqual(instructionPolarity('Your family needs a birth certificate'), { positive: true, negative: false });
  assert.deepEqual(instructionPolarity('You really need a birth certificate.'), { positive: true, negative: false });

  for (const claim of ['Your family needs a birth certificate', 'You really need a birth certificate.']) {
    const r = analyzeGroundingText(
      'A birth certificate is not required.',
      [claim],
      [],
      [claim]
    );
    assert.equal(r.verified.summary.length, 0, claim);
    assert.equal(r.verified.actions.length, 0, claim);
    assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
      ['summary', claim],
      ['actions', claim]
    ], claim);
    assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'), claim);
  }
});

test('plural nouns before ing stay heads while singular compounds stay modifiers', () => {
  for (const text of [
    'Do not submit photos identifying street addresses; submit the form.',
    'Do not submit photos showing your address; submit the form.'
  ]) {
    const r = analyzeGroundingText(
      text,
      ['Submit photos', 'Submit the form'],
      ['Photos', 'Form'],
      ['Submit photos', 'Submit the form']
    );
    assert.deepEqual(r.verified.summary.map((x) => x.text), ['Submit the form'], text);
    assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Submit the form', 'Form'], text);
    assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
      ['summary', 'Submit photos'],
      ['actions', 'Submit photos'],
      ['documents', 'Photos']
    ], text);
    assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'), text);
  }

  let r = analyzeGroundingText(
    'Do not submit photo printing forms; submit photos.',
    ['Submit photos.', 'Submit photo printing forms'],
    ['Photos', 'Photo printing forms'],
    ['Submit photos.', 'Submit photo printing forms']
  );
  assert.deepEqual(r.verified.summary.map((x) => x.text), ['Submit photos.']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Submit photos.', 'Photos']);
  assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
    ['summary', 'Submit photo printing forms'],
    ['actions', 'Submit photo printing forms'],
    ['documents', 'Photo printing forms']
  ]);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));

  r = analyzeGroundingText('Do not submit photos.', ['Submit photos'], ['Photos']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), []);
  assertPolarityQuarantines(r, ['Submit photos', 'Photos']);

  const school = 'Do not bring a school ID card; bring a school transcript.';
  r = analyzeGroundingText(
    school,
    ['Bring a school transcript', 'Bring a school ID card'],
    ['School transcript', 'School ID card']
  );
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring a school transcript', 'School transcript']);
  assertPolarityQuarantines(r, ['Bring a school ID card', 'School ID card']);
  assert.deepEqual(extractBaseline(school).documents.map((x) => x.text), ['School transcript']);
});

test('relative clauses never cancel a main clause prohibition', () => {
  const text = 'Do not submit a birth certificate to a school that requires payment.';
  const action = 'Submit a birth certificate to a school that requires payment';
  assert.deepEqual(instructionPolarity(text), { positive: false, negative: true });
  let r = analyzeGroundingText(text, [action], ['Birth certificate'], [action]);
  assert.equal(r.verified.summary.length, 0);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), []);
  assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
    ['summary', action],
    ['actions', action],
    ['documents', 'Birth certificate']
  ]);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));
  assert.deepEqual(extractBaseline(text).documents.map((x) => x.text), []);

  const exemption = 'A birth certificate is not required.';
  const claim = 'The school requires a birth certificate.';
  r = analyzeGroundingText(exemption, [claim], [], [claim]);
  assert.equal(r.verified.summary.length, 0);
  assert.equal(r.verified.actions.length, 0);
  assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
    ['summary', claim],
    ['actions', claim]
  ]);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));
});

test('unless conditions inherit a main clause prohibition', () => {
  for (const text of [
    'Do not submit the consent form unless a birth certificate is missing.',
    'Do not submit the consent form unless you really need a copy.',
    'Do not submit the consent form unless we require it.',
    'Do not submit a birth certificate unless additional needs arise.',
    'No entregue el formulario a menos que lo necesite.',
    'No entregue el formulario salvo que lo necesite.'
  ]) assert.equal(splitClauses(text)[1]?.boundary, 'unless', text);

  const conditionalObject = 'Do not submit the consent form unless a birth certificate is missing.';
  const birthAction = 'Submit a birth certificate';
  const consentAction = 'Submit the consent form';
  let r = analyzeGroundingText(
    conditionalObject,
    [birthAction, consentAction],
    ['Birth certificate', 'Consent form'],
    [birthAction, consentAction]
  );
  assert.equal(r.verified.summary.length, 0);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), []);
  assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
    ['summary', birthAction],
    ['summary', consentAction],
    ['actions', birthAction],
    ['actions', consentAction],
    ['documents', 'Birth certificate'],
    ['documents', 'Consent form']
  ]);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));
  assert.deepEqual(extractBaseline(conditionalObject).documents.map((x) => x.text), []);

  for (const [text, action, document] of [
    ['Do not submit the consent form unless you really need a copy.', 'Submit the consent form', 'Consent form'],
    ['Do not submit the consent form unless we require it.', 'Submit the consent form', 'Consent form'],
    ['Do not submit a birth certificate unless additional needs arise.', 'Submit a birth certificate', 'Birth certificate']
  ]) {
    r = analyzeGroundingText(text, [action], [document], [action]);
    assert.equal(r.verified.summary.length, 0, text);
    assert.deepEqual(verifiedActionAndDocumentTexts(r), [], text);
    assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
      ['summary', action],
      ['actions', action],
      ['documents', document]
    ], text);
    assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'), text);
    assert.deepEqual(extractBaseline(text).documents.map((x) => x.text), [], text);
  }
});


test('negative relative clauses do not swallow following sentence polarity', () => {
  assert.deepEqual(instructionPolarity('A birth certificate is not required. The school that serves you requires a passport.'), { positive: true, negative: true });

  const text = 'Do not submit a consent form to a school that requires payment. Bring a birth certificate.';
  const sentences = splitSentences(text);
  const r = verifyAnalysis({
    summary: [{ text: 'Bring a birth certificate', sources: [1, 2] }],
    deadlines: [], contacts: [],
    actions: [{ text: 'Bring a birth certificate', source: 2, quote: 'Bring a birth certificate' }],
    documents: [{ text: 'Birth certificate', source: 2, quote: 'Bring a birth certificate' }]
  }, sentences);
  assert.deepEqual(r.verified.summary.map((x) => x.text), ['Bring a birth certificate']);
  assert.deepEqual(r.verified.actions.map((x) => x.text), ['Bring a birth certificate']);
  assert.deepEqual(r.verified.documents.map((x) => x.text), ['Birth certificate']);
  assert.deepEqual(r.unverified, []);
  const baseline = extractBaseline(text, 'en', sentences);
  assert.deepEqual(baseline.documents.map((x) => x.text), ['Birth certificate']);
  assert.deepEqual(verifyAnalysis(baseline, sentences).verified.documents.map((x) => x.text), ['Birth certificate']);

  const prohibited = 'Do not submit a birth certificate to a school that requires payment.';
  const quote = prohibited.slice(0, -1);
  const action = 'Submit a birth certificate to a school that requires payment';
  const blocked = verifyAnalysis({
    summary: [{ text: action, sources: [1] }],
    deadlines: [], contacts: [],
    actions: [{ text: action, source: 1, quote }],
    documents: [{ text: 'Birth certificate', source: 1, quote }]
  }, splitSentences(prohibited));
  assert.equal(blocked.verified.summary.length, 0);
  assert.deepEqual(verifiedActionAndDocumentTexts(blocked), []);
  assert.deepEqual(blocked.unverified.map((x) => [x.section, x.text]), [
    ['summary', action],
    ['actions', action],
    ['documents', 'Birth certificate']
  ]);
  assert.ok(blocked.unverified.every((x) => x.reason === 'polarity-conflict'));
  assert.deepEqual(extractBaseline(prohibited).documents.map((x) => x.text), []);
});

test('a positive need after unless never overrides a prohibition', () => {
  const verifyPairs = (text, pairs) => {
    const quote = text.slice(0, -1);
    return verifyAnalysis({
      summary: pairs.map(([action]) => ({ text: action, sources: [1] })),
      deadlines: [], contacts: [],
      actions: pairs.map(([action]) => ({ text: action, source: 1, quote })),
      documents: pairs.map(([, document]) => ({ text: document, source: 1, quote }))
    }, splitSentences(text));
  };
  const expectAllQuarantined = (text, pairs) => {
    const r = verifyPairs(text, pairs);
    assert.equal(r.verified.summary.length, 0, text);
    assert.deepEqual(verifiedActionAndDocumentTexts(r), [], text);
    assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
      ...pairs.map(([action]) => ['summary', action]),
      ...pairs.map(([action]) => ['actions', action]),
      ...pairs.map(([, document]) => ['documents', document])
    ], text);
    assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'), text);
    return r;
  };

  const need = 'Do not submit the consent form unless you need a birth certificate.';
  expectAllQuarantined(need, [
    ['Submit a birth certificate', 'Birth certificate'],
    ['Submit the consent form', 'Consent form']
  ]);
  const baseline = extractBaseline(need);
  assert.deepEqual(baseline.documents.map((x) => x.text), []);
  assert.deepEqual(verifyAnalysis(baseline, splitSentences(need)).verified.documents, []);

  expectAllQuarantined('Do not submit the consent form unless a birth certificate is missing.', [
    ['Submit a birth certificate', 'Birth certificate'],
    ['Submit the consent form', 'Consent form']
  ]);
  expectAllQuarantined('Do not submit the consent form unless you really need a copy.', [
    ['Submit the consent form', 'Consent form']
  ]);

  const contrast = 'A passport is not required, yet to qualify you need a birth certificate.';
  const r = analyzeGroundingText(contrast, ['Bring a birth certificate'], ['Birth certificate'], ['Bring a birth certificate']);
  assert.deepEqual(r.verified.summary.map((x) => x.text), ['Bring a birth certificate']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Bring a birth certificate', 'Birth certificate']);
  assert.deepEqual(r.unverified, []);
});

test('synonym adjectives before gerund compounds are not plural heads', () => {
  const photographic = 'Do not submit photographic printing forms; submit photos.';
  let r = analyzeGroundingText(
    photographic,
    ['Submit photos', 'Submit photographic printing forms'],
    ['Photos', 'Photographic printing forms'],
    ['Submit photos', 'Submit photographic printing forms']
  );
  assert.deepEqual(r.verified.summary.map((x) => x.text), ['Submit photos']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Submit photos', 'Photos']);
  assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
    ['summary', 'Submit photographic printing forms'],
    ['actions', 'Submit photographic printing forms'],
    ['documents', 'Photographic printing forms']
  ]);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));

  const singular = 'Do not submit photo printing forms; submit photos.';
  r = analyzeGroundingText(
    singular,
    ['Submit photos.', 'Submit photo printing forms'],
    ['Photos', 'Photo printing forms'],
    ['Submit photos.', 'Submit photo printing forms']
  );
  assert.deepEqual(r.verified.summary.map((x) => x.text), ['Submit photos.']);
  assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Submit photos.', 'Photos']);
  assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
    ['summary', 'Submit photo printing forms'],
    ['actions', 'Submit photo printing forms'],
    ['documents', 'Photo printing forms']
  ]);
  assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'));

  for (const text of [
    'Do not submit photos identifying street addresses; submit the form.',
    'Do not submit photos showing your address; submit the form.'
  ]) {
    r = analyzeGroundingText(
      text,
      ['Submit photos', 'Submit the form'],
      ['Photos', 'Form'],
      ['Submit photos', 'Submit the form']
    );
    assert.deepEqual(r.verified.summary.map((x) => x.text), ['Submit the form'], text);
    assert.deepEqual(verifiedActionAndDocumentTexts(r), ['Submit the form', 'Form'], text);
    assert.deepEqual(r.unverified.map((x) => [x.section, x.text]), [
      ['summary', 'Submit photos'],
      ['actions', 'Submit photos'],
      ['documents', 'Photos']
    ], text);
    assert.ok(r.unverified.every((x) => x.reason === 'polarity-conflict'), text);
  }
});

test('clause boundaries never split inside emails urls or hyphenated tokens', () => {
  const protectedTexts = [];
  for (const keyword of ['if', 'unless', 'but', 'however', 'yet']) {
    protectedTexts.push(`Email office-${keyword}-x@example.org with questions.`);
    protectedTexts.push(`Use office-${keyword}-needed for instructions.`);
  }
  protectedTexts.push(
    'Visit example.org/office-if-needed for instructions.',
    'Visit example.org/search?filter=if for instructions.',
    'Visit example.org/office-unless-needed for instructions.'
  );
  for (const text of protectedTexts) assert.equal(splitClauses(text).length, 1, text);

  assert.deepEqual(splitClauses('Bring a passport if you bring ID.').map((c) => c.text), ['Bring a passport', 'you bring ID.']);
  assert.deepEqual(splitClauses('Bring a passport unless you bring ID.').map((c) => c.text), ['Bring a passport', 'you bring ID.']);
});

test('email purpose survives clause-boundary keywords inside an email address', () => {
  const source = 'Email office-if-needed@example.org with questions.';
  const changedPurpose = 'Email office-if-needed@example.org the application as a PDF.';
  const bad = verifySummaryAndAction(source, changedPurpose);
  assertSummaryAndActionReason(bad, 'token-not-in-source');
  assert.equal(bad.summary.token?.kind, 'email-context');
  assert.equal(bad.action.token?.kind, 'email-context');

  assertSummaryAndActionVerify(verifySummaryAndAction(source, 'Email office-if-needed@example.org with questions.'));
});

test('main clause polarity ignores embedded relative clause negation', () => {
  for (const [source, claim] of [
    ['Do not bring the ID.', "Bring the ID you don't use online."],
    ['Do not submit the form.', 'Submit the form you did not sign.'],
    ['Bring the ID.', 'Do not bring the ID you use online.'],
    ['Bring the ID you use online.', "Bring the ID you don't use online."]
  ]) assertSummaryAndActionReason(verifySummaryAndAction(source, claim), 'polarity-conflict');

  for (const [source, claim] of [
    ["Bring the ID you don't use online.", "Bring the ID you don't use online."],
    ['Do not submit forms that do not list a street address.', 'Do not submit forms that do not list a street address.'],
    ['Do not submit forms that do not list a street address.', 'Do not submit forms which do not list a street address.'],
    ['Do not submit forms that do not list a street address.', "Do not submit forms that don't list a street address."]
  ]) assertSummaryAndActionVerify(verifySummaryAndAction(source, claim));

  const conditionalSource = 'Do not bring a passport if you bring a birth certificate. Bring a birth certificate.';
  const conditionalSentences = splitSentences(conditionalSource);
  const conditionalClaim = 'Do not bring a passport if you bring a birth certificate.';
  assert.equal(verifySummaryLine({ text: conditionalSource, sources: [1, 2] }, conditionalSentences).ok, true);
  assert.equal(verifyClaim({ text: conditionalClaim, source: 1, quote: conditionalClaim.slice(0, -1) }, conditionalSentences).ok, true);
});

test('conditional roles and local exception polarity are preserved', () => {
  for (const [source, claim] of [
    ['Bring a passport if you do not bring ID.', 'Do not bring ID if you bring a passport.'],
    ['If you bring a passport, do not bring ID.', 'Bring a passport if you do not bring ID.'],
    ['Bring a passport if you bring ID.', 'Bring ID if you bring a passport.'],
    ['Do not bring a passport unless you bring a birth certificate.', 'Do not bring a passport unless you do not bring a birth certificate.'],
    ['Unless you bring a birth certificate, do not bring a passport.', 'Unless you do not bring a birth certificate, do not bring a passport.'],
    ['Bring a passport if you bring ID.', 'Bring a passport unless you bring ID.']
  ]) assertSummaryAndActionReason(verifySummaryAndAction(source, claim), 'polarity-conflict');

  for (const [source, claim] of [
    ['If you do not bring ID, bring a passport.', 'Bring a passport if you do not bring ID.'],
    ['Bring a passport if you do not bring ID.', 'If you do not bring ID, bring a passport.'],
    ['Unless you bring a birth certificate, do not bring a passport.', 'Do not bring a passport unless you bring a birth certificate.'],
    ['Do not bring a passport unless you bring a birth certificate.', 'Unless you bring a birth certificate, do not bring a passport.']
  ]) assertSummaryAndActionVerify(verifySummaryAndAction(source, claim));
});

test('short acronym plurals normalize without swallowing short words', () => {
  const source = 'No IDs are allowed. Submit the form.';
  assertSummaryAndActionReason(verifySummaryAndAction(source, 'Bring ID. Submit the form.', 'Bring ID.'), 'polarity-conflict');
  assertSummaryAndActionReason(verifySummaryAndAction('Bring IDs to the office.', 'Do not bring ID.'), 'polarity-conflict');
  assert.equal(polarityConflict('Do not bring ID.', 'Bring IDs.'), true);
  assert.equal(polarityConflict('Bring ID.', 'No ids are allowed.'), true);

  for (const [plural, singular] of [['IDs', 'ID'], ['PDFs', 'PDF'], ['PINs', 'PIN'], ['TINs', 'TIN'], ['POs', 'PO'], ['FAQs', 'FAQ'], ['URLs', 'URL']]) {
    assert.equal(polarityConflict(`Bring ${singular}.`, `No ${plural} are allowed.`), true, plural);
  }

  assertSummaryAndActionVerify(verifySummaryAndAction('Bring IDs to the office. Submit the form.', 'Bring ID. Submit the form.', 'Bring ID.'));
  for (const word of ['bus', 'gas']) {
    assertSummaryAndActionReason(verifySummaryAndAction(`Do not bring the ${word}. Bring ID.`, `Bring the ${word}.`), 'polarity-conflict');
  }
});

test('mixed conditional branches cannot lend each other a main or condition clause', () => {
  for (const source of [
    'Bring a passport if you do not bring ID; do not bring a passport if you bring ID.',
    'Bring a passport if you do not bring ID, and do not bring a passport if you bring ID.',
    'Bring a passport if you do not bring ID, but do not bring a passport if you bring ID.'
  ]) {
    for (const claim of [
      'Bring a passport if you bring ID.',
      'Do not bring a passport if you do not bring ID.'
    ]) assertSummaryAndActionReason(verifySummaryAndAction(source, claim), 'polarity-conflict');

    for (const claim of [
      'Bring a passport if you do not bring ID.',
      'Do not bring a passport if you bring ID.',
      'If you do not bring ID, bring a passport.',
      'If you bring ID, do not bring a passport.'
    ]) assertSummaryAndActionVerify(verifySummaryAndAction(source, claim));
  }

  const sentenceSource = 'Bring a passport if you do not bring ID. Do not bring a passport if you bring ID.';
  const sentenceSentences = splitSentences(sentenceSource);
  for (const claim of [
    'Bring a passport if you bring ID.',
    'Do not bring a passport if you do not bring ID.'
  ]) {
    const r = verifySummaryLine({ text: claim, sources: sentenceSentences.map((s) => s.n) }, sentenceSentences);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'polarity-conflict');
  }
});

test('conditional clauses compare negation on ordinary finite verbs', () => {
  for (const [source, claim] of [
    ['Do not bring a passport unless you have ID.', 'Do not bring a passport unless you do not have ID.'],
    ['Do not bring a passport unless you do not have ID.', 'Do not bring a passport unless you have ID.'],
    ['Do not bring a passport if you have ID.', 'Do not bring a passport if you do not have ID.'],
    ['Do not bring a passport if you do not have ID.', 'Do not bring a passport if you have ID.'],
    ['Do not bring a passport unless you are enrolled.', 'Do not bring a passport unless you are not enrolled.'],
    ['Do not bring a passport unless you are not enrolled.', 'Do not bring a passport unless you are enrolled.'],
    ['Do not bring a passport if you live in Texas.', 'Do not bring a passport if you do not live in Texas.'],
    ['Do not bring a passport unless you qualify.', 'Do not bring a passport unless you do not qualify.'],
    ['Do not bring a passport if you are a minor.', 'Do not bring a passport if you are not a minor.'],
    ['Do not bring a passport if it is signed.', 'Do not bring a passport if it is not signed.'],
    ['Do not bring a passport if you need help.', 'Do not bring a passport if you do not need help.'],
    ['Do not bring a passport if you have ID.', "Do not bring a passport if you don't have ID."],
    ['Do not bring a passport if you have ID.', 'Do not bring a passport if you cannot have ID.'],
    ['Do not bring a passport if you have ID.', 'Do not bring a passport if you never have ID.'],
    ['Do not bring a passport if you have ID.', 'Do not bring a passport if you have no ID.']
  ]) assertSummaryAndActionReason(verifySummaryAndAction(source, claim), 'polarity-conflict');

  for (const text of [
    'Do not bring a passport unless you have ID.',
    'Do not bring a passport unless you do not have ID.',
    'Do not bring a passport if you have ID.',
    'Do not bring a passport if you do not have ID.',
    'Do not bring a passport unless you are enrolled.',
    'Do not bring a passport unless you are not enrolled.'
  ]) assertSummaryAndActionVerify(verifySummaryAndAction(text, text));
});

test('explicit relative clauses after determiners do not hide matrix polarity', () => {
  for (const [source, claim] of [
    ['Do not bring the ID.', 'Bring the ID that the office does not use online.'],
    ['Do not sign the form.', 'Sign the form that a clerk did not sign.'],
    ['Do not bring the form.', 'Bring the form that your school does not accept.'],
    ['Bring the ID.', 'Do not bring the ID that the office does not use online.']
  ]) assertSummaryAndActionReason(verifySummaryAndAction(source, claim), 'polarity-conflict');

  for (const [subject, predicate] of [
    ['the office', 'does not use online'],
    ['a clerk', 'did not sign'],
    ['an office', 'does not accept'],
    ['this office', 'does not accept'],
    ['your school', 'does not accept'],
    ['our office', 'does not accept'],
    ['their office', 'does not accept'],
    ['my school', 'does not accept'],
    ['any office', 'does not accept']
  ]) {
    assertSummaryAndActionReason(verifySummaryAndAction('Do not bring the form.', `Bring the form that ${subject} ${predicate}.`), 'polarity-conflict');
  }

  for (const text of [
    'Bring the ID that the office does not use online.',
    'Do not bring the ID that the office does not use online.',
    'Sign the form that a clerk did not sign.',
    'Bring the form that your school does not accept.'
  ]) assertSummaryAndActionVerify(verifySummaryAndAction(text, text));
});

test('complement clauses carry directive polarity instead of becoming relatives', () => {
  for (const claim of [
    'Make sure you do not sign the form.',
    'Make sure that you do not sign the form.',
    'Ensure you do not sign the form.',
    'Be sure that you do not sign the form.',
    'Confirm you do not sign the form.',
    'Verify you do not sign the form.',
    'Remember you do not sign the form.',
    'Note you do not sign the form.',
    'Check you do not sign the form.',
    'Know you do not sign the form.',
    'Understand you do not sign the form.',
    'See you do not sign the form.',
    'Please note you do not sign the form.',
    'Keep in mind you do not sign the form.',
    'Make sure the form is not signed.'
  ]) assertSummaryAndActionVerify(verifySummaryAndAction('Do not sign the form.', claim));

  for (const [source, claim] of [
    ['Do not sign the form.', 'Make sure you sign the form.'],
    ['Sign the form.', 'Make sure you do not sign the form.'],
    ['Sign the form.', 'Ensure you do not sign the form.'],
    ['Do not sign the form.', 'Make sure the form is signed.'],
    ['Sign the form.', 'Make sure the form is not signed.'],
    ['Do not bring the ID.', "Bring the ID you don't use online."],
    ['Do not check the form.', 'Check the form you did not sign.']
  ]) assertSummaryAndActionReason(verifySummaryAndAction(source, claim), 'polarity-conflict');

  assertSummaryAndActionVerify(verifySummaryAndAction('Sign the form.', 'Make sure you sign the form.'));
  assertSummaryAndActionVerify(verifySummaryAndAction('Sign the form.', 'Make sure the form is signed.'));
});

test('complement wrappers strip only at the start of a clause', () => {
  const source = 'Do not sign the form.';
  for (const claim of [
    'Sign the form to confirm that you did not enroll.',
    'Bring ID to make sure you did not miss the deadline.',
    'Sign the form so you can confirm that you did not enroll.'
  ]) assertSummaryAndActionReason(verifySummaryAndAction(source, claim), 'polarity-conflict');

  for (const claim of [
    'Make sure you do not sign the form.',
    'Please ensure that you do not sign the form.',
    'You should confirm that you do not sign the form.'
  ]) assertSummaryAndActionVerify(verifySummaryAndAction(source, claim));
});

test('semicolons are hard walls between conditional branches', () => {
  const source = 'Bring a passport if you do not bring ID; if you bring ID, do not bring a passport.';
  const clauses = splitClauses(source);
  assert.deepEqual(clauses.map((c) => [c.text, c.segmentId]), [
    ['Bring a passport', 0],
    ['you do not bring ID', 0],
    ['you bring ID', 1],
    ['do not bring a passport.', 1]
  ]);
  assert.equal(clauses[2].segmentBoundary, ';');

  for (const claim of [
    'Bring a passport if you bring ID.',
    'Do not bring a passport if you do not bring ID.'
  ]) assertSummaryAndActionReason(verifySummaryAndAction(source, claim), 'polarity-conflict');

  for (const claim of [
    'Do not bring a passport if you bring ID.',
    'Bring a passport if you do not bring ID.',
    'If you bring ID, do not bring a passport.'
  ]) assertSummaryAndActionVerify(verifySummaryAndAction(source, claim));
});

test('competing conditional branches require distinctive condition tokens', () => {
  const source = 'Bring a passport if your application is approved; do not bring a passport if your application is denied.';
  for (const claim of [
    'Bring a passport if your application is denied.',
    'Do not bring a passport if your application is approved.'
  ]) assertSummaryAndActionReason(verifySummaryAndAction(source, claim), 'polarity-conflict');

  for (const claim of [
    'Bring a passport if your application is approved.',
    'Do not bring a passport if your application is denied.'
  ]) assertSummaryAndActionVerify(verifySummaryAndAction(source, claim));

  const nestedSource = 'Bring a passport if your application is approved for enrollment; do not bring a passport if your application is approved.';
  assertSummaryAndActionReason(verifySummaryAndAction(nestedSource, 'Bring a passport if your application is approved.'), 'polarity-conflict');
  assertSummaryAndActionVerify(verifySummaryAndAction('Bring a passport if you bring a valid photo ID.', 'Bring a passport if you bring ID.'));
});

test('conditional negation uses the matrix clause and compares relative clauses', () => {
  const source = 'Do not bring a passport unless you have ID that is not expired.';
  for (const claim of [
    'Do not bring a passport unless you do not have ID.',
    'Do not bring a passport unless you have ID that is expired.'
  ]) assertSummaryAndActionReason(verifySummaryAndAction(source, claim), 'polarity-conflict');
  assertSummaryAndActionReason(verifySummaryAndAction(
    'Do not bring a passport unless you have ID that is expired.',
    'Do not bring a passport unless you have ID that is not expired.'
  ), 'polarity-conflict');

  for (const claim of [
    'Do not bring a passport unless you have ID that is not expired.',
    'Do not bring a passport unless you have ID.'
  ]) assertSummaryAndActionVerify(verifySummaryAndAction(source, claim));
});

test('stopword-only conditions fall back to normalized raw condition text', () => {
  for (const text of [
    'Bring a passport if you can.',
    'Bring a passport if needed.',
    'Bring a passport if so.',
    'Bring a passport if not.',
    'Bring a passport if you must.'
  ]) assertSummaryAndActionVerify(verifySummaryAndAction(text, text));

  for (const [source, claim] of [
    ['Bring a passport if you can.', 'Bring a passport if you cannot.'],
    ['Bring a passport if you must.', 'Bring a passport if you can.'],
    ['Bring a passport if so.', 'Bring a passport if not.']
  ]) assertSummaryAndActionReason(verifySummaryAndAction(source, claim), 'polarity-conflict');
});

test('negated embedded relative attributes conflict with affirmative matrix attributes', () => {
  const expiredSource = 'Do not bring a passport unless you have ID that is not expired.';
  assertSummaryAndActionReason(verifySummaryAndAction(
    expiredSource,
    'Do not bring a passport unless you have an expired ID.'
  ), 'polarity-conflict');
  assertSummaryAndActionReason(verifySummaryAndAction(
    'Do not bring a passport unless you have an expired ID.',
    'Do not bring a passport unless you have ID that is not expired.'
  ), 'polarity-conflict');

  for (const [source, claim] of [
    ['Do not bring a passport unless you have a form that was not signed.', 'Do not bring a passport unless you have a signed form.'],
    ['Do not bring a passport unless you have a signed form.', 'Do not bring a passport unless you have a form that was not signed.'],
    ['Do not bring a passport unless you have ID which is not valid.', 'Do not bring a passport unless you have a valid ID.'],
    ['Do not bring a passport unless you have a valid ID.', 'Do not bring a passport unless you have ID which is not valid.'],
    ['Bring ID that is not expired.', 'Bring an expired ID.'],
    ['Bring an expired ID.', 'Bring ID that is not expired.']
  ]) assertSummaryAndActionReason(verifySummaryAndAction(source, claim), 'polarity-conflict');

  for (const claim of [
    'Do not bring a passport unless you have ID that is not expired.',
    'Do not bring a passport unless you have ID.'
  ]) assertSummaryAndActionVerify(verifySummaryAndAction(expiredSource, claim));
  for (const claim of [
    'Bring ID that is not expired.',
    'Bring ID not expired.',
    'Bring non-expired ID.',
    'Bring unexpired ID.'
  ]) assertSummaryAndActionVerify(verifySummaryAndAction('Bring ID that is not expired.', claim));
});

test('plural possessive apostrophes do not hide semicolon branch boundaries', () => {
  for (const apostrophe of ["'", '’']) {
    for (const possessor of ['parents', 'students', 'applicants']) {
      const possessive = `${possessor}${apostrophe}`;
      const source = `Bring a passport if you do not bring your ${possessive} ID; if you bring your ${possessive} ID, do not bring a passport.`;
      assert.deepEqual(splitClauses(source).map((c) => [c.text, c.segmentId]), [
        ['Bring a passport', 0],
        [`you do not bring your ${possessive} ID`, 0],
        [`you bring your ${possessive} ID`, 1],
        ['do not bring a passport.', 1]
      ]);
      assertSummaryAndActionReason(verifySummaryAndAction(
        source,
        `Bring a passport if you bring your ${possessive} ID.`
      ), 'polarity-conflict');
      assertSummaryAndActionVerify(verifySummaryAndAction(
        source,
        `Do not bring a passport if you bring your ${possessive} ID.`
      ));
    }
  }

  for (const quoted of ['Do not write "A; B"; bring ID.', "Do not write 'A; B'; bring ID."]) {
    assert.deepEqual(splitClauses(quoted).map((c) => [c.text, c.segmentId]), [
      [quoted.slice(0, quoted.indexOf('; bring ID.')), 0],
      ['bring ID.', 1]
    ]);
  }
  assert.deepEqual(splitClauses("Do not write 'A; B; bring ID.").map((c) => [c.text, c.segmentId]), [
    ["Do not write 'A", 0],
    ['B', 1],
    ['bring ID.', 2]
  ]);
});

test('if and unless branches use logical condition polarity', () => {
  const source = 'Sign the consent form if you agree; do not sign the consent form unless you agree.';
  for (const claim of [
    'Sign the consent form if you agree.',
    'Do not sign the consent form unless you agree.',
    'Do not sign the consent form if you do not agree.'
  ]) assertSummaryAndActionVerify(verifySummaryAndAction(source, claim));

  for (const claim of [
    'Do not sign the consent form if you agree.',
    'Sign the consent form unless you agree.',
    'Sign the consent form if you do not agree.'
  ]) assertSummaryAndActionReason(verifySummaryAndAction(source, claim), 'polarity-conflict');
});

test('citation quotes must match on whole-word edges', () => {
  const decoy = splitSentences('The design the format committee meets on Tuesday.');
  const bad = verifyClaim({ text: 'Sign the form.', source: 1, quote: 'sign the form' }, decoy);
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'quote-not-in-source');
  const real = splitSentences('Sign the form by Friday.');
  const good = verifyClaim({ text: 'Sign the form by Friday.', source: 1, quote: 'Sign the form by Friday' }, real);
  assert.equal(good.ok, true);
});
