import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractBaseline, findDates, formatDate, simplifySentence, detectAction, findDocuments, findContacts,
  detectTopic, detectMissingInfo, MISSING_KEYS, isDeadlineForDate
} from '../js/baseline-extractor.mjs';
import { splitSentences, verifyAnalysis, extractCriticalTokens } from '../js/grounding.mjs';
import { smartClip } from '../js/text-clip.mjs';
import { readingGrade, countSyllables } from '../js/readability.mjs';
import { SAMPLES } from '../js/samples.mjs';

test('finds a weekday, month and day', () => {
  const [d] = findDates('Turn it in by Friday, August 13.');
  assert.equal(d.weekday, 5);
  assert.equal(d.month, 7);
  assert.equal(d.day, 13);
});

test('finds numeric dates and attaches a time', () => {
  const [d] = findDates('Doors open 3/14 at 9:30 a.m. sharp.');
  assert.equal(d.month, 2);
  assert.equal(d.day, 14);
  assert.match(d.time, /9:30/);
});

test('a clock time in a multi-date sentence attaches to the nearest date only', () => {
  const dates = findDates('Register by May 1 and the workshop begins May 8 at 6:00 p.m.');
  const may1 = dates.find((d) => d.month === 4 && d.day === 1);
  const may8 = dates.find((d) => d.month === 4 && d.day === 8);
  assert.equal(may1.time, undefined);
  assert.match(may8.time, /6:00/);
});

test('ignores impossible dates', () => {
  assert.deepEqual(findDates('Room 13/40 and March 45.'), []);
});

test('formats dates in English and Spanish', () => {
  const d = { weekday: 5, month: 7, day: 13, year: null };
  assert.equal(formatDate(d, 'en'), 'Friday, August 13');
  assert.equal(formatDate(d, 'es'), 'Viernes 13 de agosto');
});

test('simplifies formal phrases without adding tokens', () => {
  const src = 'Please submit the form no later than Friday, May 2 prior to the meeting in lieu of a letter.';
  const out = simplifySentence(src);
  assert.equal(out, 'Turn in the form by Friday, May 2 before the meeting instead of a letter.');
  const a = extractCriticalTokens(src);
  const b = extractCriticalTokens(out);
  assert.deepEqual(b.numbers, a.numbers);
  assert.deepEqual(b.months, a.months);
});

test('detects imperative and modal actions', () => {
  assert.equal(detectAction('Return the signed form.').verb, 'return');
  assert.equal(detectAction('Please bring a pencil.').verb, 'bring');
  assert.equal(detectAction('Families must also complete the form.').verb, 'complete');
  assert.equal(detectAction('Do not drive through water.').verb, 'avoid');
  assert.equal(detectAction('All final forms are due on Friday.').verb, 'turn in');
  assert.equal(detectAction('The library is a quiet place.'), null);
});

test('each action has a Spanish label', () => {
  assert.equal(detectAction('Register online today.').es, 'Inscribirse');
  assert.equal(detectAction('Sign the form.').es, 'Firmar');
});

test('finds document phrases', () => {
  assert.deepEqual(findDocuments('Bring proof of residence, such as a utility bill or lease.'), ['proof of residence', 'utility bill', 'lease']);
  assert.deepEqual(findDocuments('Return the signed consent form today.'), ['signed consent form']);
  assert.deepEqual(findDocuments('Records are kept on file.'), []);
});

test('finds contact details and the office name', () => {
  const c = findContacts('Questions may be directed to the Transportation Department at 555-555-0123.');
  assert.deepEqual(c.phones, ['555-555-0123']);
  assert.equal(c.office, 'Transportation Department');
  assert.equal(findContacts('No contact here.'), null);
});

test('separates an email from a website', () => {
  const c = findContacts('See go.example.org or write help@example.org.');
  assert.deepEqual(c.emails, ['help@example.org']);
  assert.deepEqual(c.urls, ['go.example.org']);
});

test('detects topics and falls back to a generic topic', () => {
  assert.equal(detectTopic('Sandbags for the flood season').key, 'flood');
  assert.equal(detectTopic('Hello there').key, 'general');
});

test('missing-info keys are the five promised categories', () => {
  assert.deepEqual(MISSING_KEYS, ['deadline', 'cost', 'contact', 'eligibility', 'location']);
});

test('flags every category for a bare event notice', () => {
  assert.deepEqual(detectMissingInfo('A workshop will be held soon. Register to join us.').sort(), ['contact', 'cost', 'deadline', 'eligibility', 'location'].sort());
});

test('flags nothing when every detail is present', () => {
  const text = 'The free workshop is open to teens ages 13 to 18. Register by March 3 in Room 4. Call the front office at 555-555-0100.';
  assert.deepEqual(detectMissingInfo(text), []);
});

test('missing info is empty for empty text', () => {
  assert.deepEqual(detectMissingInfo('   '), []);
});

test('baseline output passes its own grounding verifier in both languages', () => {
  for (const s of SAMPLES) {
    for (const lang of ['en', 'es']) {
      const sentences = splitSentences(s.text);
      const { unverified } = verifyAnalysis(extractBaseline(s.text, lang, sentences), sentences);
      assert.equal(unverified.length, 0, `${s.id} ${lang}: ${JSON.stringify(unverified)}`);
    }
  }
});

test('every baseline item cites a quote that is its own source sentence', () => {
  const sentences = splitSentences(SAMPLES[3].text);
  const a = extractBaseline(SAMPLES[3].text, 'en', sentences);
  for (const key of ['actions', 'deadlines', 'documents', 'contacts']) {
    for (const item of a[key]) assert.equal(item.quote, sentences.find((x) => x.n === item.source).text);
  }
});

test('Spanish baseline labels quotes as original text instead of translating', () => {
  const a = extractBaseline(SAMPLES[0].text, 'es');
  assert.match(a.summary[0].text, /^Este aviso habla de /);
  for (const act of a.actions) assert.match(act.text, /^[A-ZÁ-Ú][a-zá-ú ]+: «.+»$/);
  for (const doc of a.documents) assert.match(doc.text, /texto original/);
});

test('baseline follows a mutated date instead of a stored answer', () => {
  const mutated = SAMPLES[0].text.replace('Friday, August 13', 'Monday, September 20');
  const a = extractBaseline(mutated, 'en');
  const dl = a.deadlines.find((d) => d.kind === 'deadline');
  assert.match(dl.text, /September 20/);
  assert.ok(!a.deadlines.some((d) => /August 13/.test(d.text)));
});

test('baseline follows a mutated contact instead of a stored answer', () => {
  const mutated = SAMPLES[1].text.replace('555-555-0123', '555-555-0177');
  const a = extractBaseline(mutated, 'en');
  assert.ok(a.contacts.some((c) => c.text.includes('555-555-0177')));
  assert.ok(!a.contacts.some((c) => c.text.includes('0123')));
});

test('removing the only contact makes the contact flag appear', () => {
  const lines = SAMPLES[2].text.split('\n').filter((l) => !l.includes('@'));
  assert.ok(detectMissingInfo(lines.join('\n')).includes('contact'));
});

test('adding a fee removes the cost flag', () => {
  const t = `${SAMPLES[3].text}\nThe workshop fee is $5.`;
  assert.ok(!detectMissingInfo(t).includes('cost'));
});

test('the baseline never claims to be a model', () => {
  const a = extractBaseline(SAMPLES[4].text, 'en');
  assert.deepEqual(a.modelNotes, []);
  assert.ok(!JSON.stringify(a).toLowerCase().includes(' ai '));
});

test('empty text gives an empty analysis', () => {
  const a = extractBaseline('', 'en');
  assert.equal(a.summary.length + a.actions.length + a.deadlines.length, 0);
});

test('syllable counter and grade behave sensibly', () => {
  assert.equal(countSyllables('cat'), 1);
  assert.ok(countSyllables('immunization') >= 4);
  assert.equal(readingGrade('Too short'), null);
  assert.ok(readingGrade('The cat sat on the mat. The dog ran to the park.') < readingGrade('Pursuant to comprehensive immunization documentation requirements, administrative verification is mandatory.'));
});

test('the topic line names only a subject the cited sentence mentions', () => {
  const trip = 'The 5th grade field trip is on Friday, May 7. A bus will leave at 8 a.m. Return the permission slip by May 3.';
  const a = extractBaseline(trip, 'en');
  const line = a.summary[0];
  assert.equal(line.text, 'This notice talks about school buses and schedules.');
  assert.match(splitSentences(trip).find((s) => s.n === line.sources[0]).text, /\bbus\b/);
});

test('no topic line when no topic is detected', () => {
  const a = extractBaseline('Please bring a pencil to the meeting on March 3.', 'en');
  assert.ok(!a.summary.some((l) => /talks about/.test(l.text)));
});

test('"due to" becomes "because of" only in its causal sense', () => {
  assert.equal(simplifySentence('Due to bad roads, buses run late.'), 'Because of bad roads, buses run late.');
  assert.equal(simplifySentence('The form is due to the counseling office by Friday.'), 'The form is due to the counseling office by Friday.');
  assert.equal(simplifySentence('All forms are due to the coordinator on Friday.'), 'All forms are due to the coordinator on Friday.');
});

// Adversarial review regressions: deadlines are not office hours or event dates.
test('office hours are dates, not deadlines', () => {
  const text = 'The counseling office is open 8:00 a.m. to 1:00 p.m. on July 30. Students may visit with questions.';
  const a = extractBaseline(text, 'en');
  assert.equal(a.deadlines.some((d) => d.kind === 'deadline'), false);
});

test('a workshop date does not suppress a missing application deadline', () => {
  const text = 'Register for the coding workshop. The workshop begins on Saturday, August 8 at 10:00 a.m.';
  assert.ok(detectMissingInfo(text).includes('deadline'));
});

test('a submission date remains a real deadline', () => {
  const text = 'Submit the application by Friday, August 8. The office is open on Monday.';
  const a = extractBaseline(text, 'en');
  assert.ok(a.deadlines.some((d) => d.kind === 'deadline'));
  assert.ok(!detectMissingInfo(text).includes('deadline'));
});

test('a negated instruction is not an affirmative checklist item', () => {
  const a = extractBaseline('Do not bring the signed consent form. Bring your student card.', 'en');
  assert.equal(a.actions.some((x) => x.negative && /do not bring/i.test(x.text)), true);
  assert.equal(a.actions.some((x) => !x.negative && /^bring the signed consent form/i.test(x.text)), false);
});

test('office opening and closing times are never submission deadlines', () => {
  for (const sentence of [
    'The counseling office is open 8:00 a.m. to 1:00 p.m. on July 30.',
    'The counseling office closes at 5:00 p.m. on Friday, August 8.',
    'The help desk closes at 4:30 p.m. on Friday, August 8.'
  ]) {
    const a = extractBaseline(sentence, 'en');
    assert.equal(a.deadlines.length > 0, true, sentence);
    assert.equal(a.deadlines.every((d) => d.kind === 'date'), true, sentence);
  }
});

test('workshop and session end times are never submission deadlines', () => {
  for (const sentence of [
    'The workshop runs 2:00 p.m. to 4:00 p.m. on Saturday, August 8.',
    'The workshop ends at 4:00 p.m. on Saturday, August 8.',
    'Register for the workshop that runs until 4:00 p.m. on Saturday, August 8.',
    'The session closes at 3:00 p.m. on Saturday, August 8.'
  ]) {
    const a = extractBaseline(sentence, 'en');
    assert.equal(a.deadlines.length > 0, true, sentence);
    assert.equal(a.deadlines.every((d) => d.kind === 'date'), true, sentence);
  }
});

test('event end times do not suppress a missing submission deadline', () => {
  const text = 'Register for the coding workshop. The workshop ends at 4:00 p.m. on Saturday, August 8.';
  assert.ok(detectMissingInfo(text).includes('deadline'));
});

test('an explicit registration deadline beside an event end time remains a deadline', () => {
  const text = 'Register by Friday, August 7 for the workshop. The workshop ends at 4:00 p.m. on Saturday, August 8.';
  const a = extractBaseline(text, 'en');
  assert.equal(a.deadlines.some((d) => d.kind === 'deadline' && /August 7/.test(d.text)), true);
  assert.equal(a.deadlines.some((d) => d.kind === 'date' && /August 8/.test(d.text)), true);
});

test('prohibited items are extracted as negative caution actions', () => {
  const a = extractBaseline('Open flames are prohibited at the display. Bring your student card.', 'en');
  const caution = a.actions.find((x) => /not allowed|prohibited/i.test(x.text));
  assert.equal(Boolean(caution), true);
  assert.equal(caution.negative, true);
  assert.equal(caution.verb, 'avoid');
});

test('each date in a multi-date sentence is scored against its own local clause', () => {
  const text = 'The office closes August 8 and registration forms are due August 11.';
  assert.equal(isDeadlineForDate(text, 'August 8'), false);
  assert.equal(isDeadlineForDate(text, 'August 11'), true);
  const a = extractBaseline(text, 'en');
  const aug8 = a.deadlines.find((d) => /August 8/.test(d.date));
  const aug11 = a.deadlines.find((d) => /August 11/.test(d.date));
  assert.equal(aug8.kind, 'date');
  assert.equal(aug11.kind, 'deadline');
});

test('a concessive although office-closure clause is never the deadline', () => {
  const text = 'Although the office closes August 8, registration forms are due August 11.';
  assert.equal(isDeadlineForDate(text, 'August 8'), false);
  assert.equal(isDeadlineForDate(text, 'August 11'), true);
  const a = extractBaseline(text, 'en');
  assert.equal(a.deadlines.filter((d) => d.kind === 'deadline').length, 1);
  assert.equal(a.deadlines.find((d) => /August 8/.test(d.date)).kind, 'date');
  assert.equal(a.deadlines.find((d) => /August 11/.test(d.date)).kind, 'deadline');
});

test('comma-less but keeps the allowed document and drops the prohibited one', () => {
  const a = extractBaseline('Do not bring the signed consent form but bring your student card.', 'en');
  assert.equal(a.documents.length, 1);
  assert.equal(a.documents[0].text, 'Student card');
  assert.equal(/signed consent form/i.test(a.documents[0].text), false);
});

test('coordinated objects remain under one submission verb for deadline classification', () => {
  const a = extractBaseline('Students must submit a research plan and a signed student checklist to their science teacher by Monday, November 30.', 'en');
  assert.equal(a.deadlines.length, 1);
  assert.equal(a.deadlines[0].kind, 'deadline');
});

test('a prohibited document never enters the baseline documents list', () => {
  const a = extractBaseline('Do not bring the signed consent form. Bring your student card.', 'en');
  assert.equal(a.documents.some((d) => /signed consent form/i.test(d.text)), false);
  assert.equal(a.documents.some((d) => /student card/i.test(d.text)), true);
  assert.equal(a.actions.some((x) => x.negative && /do not bring the signed consent form/i.test(x.text)), true);
});

test('smartClip keeps a complete clock time atomic instead of cutting it to 1…', () => {
  const source = 'The district will hold a free immunization clinic for students in grades 6 through 12 on Wednesday, August 4, from 8:00 a.m. to 1:00 p.m.';
  const out = smartClip(source, 130);
  assert.equal(out.includes('1:00 p.m.'), true);
  assert.equal(/1\s*…/.test(out), false);
  assert.equal(out.endsWith('…'), false);
});

test('smartClip never cuts through a word or time token', () => {
  const out = smartClip('Return the verylongpermissionformname by Friday, July 30 at 1:00 p.m. sharp.', 45);
  assert.equal(out.endsWith('…'), true);
  assert.equal(/1\s*…|1:00\s*…/.test(out), false);
  assert.equal(!out.includes('verylong') || out.includes('verylongpermissionformname'), true);
});

test('smartClip keeps a single over-cap unbroken token whole so CSS can wrap it', () => {
  const token = 'X'.repeat(180);
  assert.equal(smartClip(token, 130), token);
});
