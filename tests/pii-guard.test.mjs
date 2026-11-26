import test from 'node:test';
import assert from 'node:assert/strict';
import { scanPII, redactPII, redactAllPersonal, maskValue, REDACTION_TOKENS, PII_TYPES, resolveOverlaps, MAX_SCAN_CHARS } from '../js/pii-guard.mjs';
import { SAMPLES, PRIVACY_DEMO_HEADER } from '../js/samples.mjs';

const types = (text) => scanPII(text).findings.map((f) => f.type);
const one = (text) => {
  const f = scanPII(text).findings;
  assert.equal(f.length, 1, `expected one finding in ${JSON.stringify(text)}, got ${JSON.stringify(f)}`);
  return f[0];
};

test('redaction tokens exist for all six types', () => {
  assert.deepEqual([...PII_TYPES].sort(), ['address', 'dob', 'email', 'id', 'name', 'phone']);
  for (const t of PII_TYPES) assert.match(REDACTION_TOKENS[t], /^\[REDACTED_[A-Z]+\]$/);
});

test('empty and non-string input returns no findings', () => {
  assert.equal(scanPII('').findings.length, 0);
  assert.equal(scanPII(undefined).findings.length, 0);
  assert.equal(scanPII(42).findings.length, 0);
});

test('detects a plain email', () => assert.equal(one('Reach me at sam.r@example.org today.').type, 'email'));
test('detects an email with plus tag', () => assert.equal(one('my address is a+b@mail.example.net').type, 'email'));
test('detects a phone with parentheses', () => assert.equal(one('my cell (555) 555-0111 thanks').type, 'phone'));
test('detects a dashed phone', () => assert.equal(one('my cell 555-555-0112').type, 'phone'));
test('detects a dotted phone', () => assert.equal(one('home 555.555.0113').type, 'phone'));
test('detects a phone with country code', () => assert.equal(one('mobile +1 555 555 0114').type, 'phone'));
test('does not treat a date as a phone', () => assert.deepEqual(types('Due 03/14/2027 at noon.'), []));
test('does not flag a plain deadline date without birth context', () => assert.deepEqual(types('Return the form by Friday, March 14, 2027.'), []));
test('detects a labelled DOB slash date', () => assert.equal(one('DOB: 04/12/2011').type, 'dob'));
test('detects date of birth written out', () => assert.equal(one('Date of birth: March 3, 2012').type, 'dob'));
test('detects ISO birth date', () => assert.equal(one('birthdate 2012-03-03').type, 'dob'));
test('detects Spanish fecha de nacimiento', () => assert.equal(one('Fecha de nacimiento: 03/03/2012').type, 'dob'));
test('detects a labelled student ID', () => assert.equal(one('Student ID: 00412345').type, 'id'));
test('detects an account number', () => assert.equal(one('Account # 7781234').type, 'id'));
test('detects a case number', () => assert.equal(one('case number 55A9921').type, 'id'));
test('detects a social security pattern', () => assert.equal(one('SSN 123-45-6789').type, 'id'));
test('detects a bare long digit run as an ID', () => assert.equal(one('ref 004417290 attached').type, 'id'));
test('does not flag short counts or years', () => assert.deepEqual(types('Limit 20 per household in 2027.'), []));
test('detects a street address', () => assert.equal(one('She lives at 1200 Oak Hollow Drive with family.').type, 'address'));
test('detects an address with apartment', () => {
  const f = one('my home is 45 Pine Street, Apt 4B now');
  assert.equal(f.type, 'address');
  assert.match(f.value, /Apt 4B/);
});
test('detects a labelled student name', () => assert.equal(one('Student: Jordan Sample').type, 'name'));
test('detects a Dear salutation name', () => assert.equal(one('Dear Casey Example,').type, 'name'));
test('ignores Dear Families and Dear Parent', () => {
  assert.deepEqual(types('Dear Families, welcome back.'), []);
  assert.deepEqual(types('Dear Parent Guardian, hello.'), []);
});

test('office phone in a notice is classified public', () => {
  const f = one('For questions, contact the Health Services Office at (555) 555-0142.');
  assert.equal(f.context, 'public');
});
test('role email like nurse.office is classified public', () => assert.equal(one('Send records to nurse.office@example.org.').context, 'public'));
test('personal email next to "parent" is personal', () => assert.equal(one('Parent email: jordan.parent@example.org').context, 'personal'));
test('pickup address on a flyer is public', () => assert.equal(one('Sandbags may be picked up at the Public Works Yard, 410 Harbor Road, daily.').context, 'public'));
test('home address is personal', () => assert.equal(one('Home address: 100 Example Lane').context, 'personal'));
test('IDs, DOBs and names are always personal', () => {
  for (const f of scanPII(PRIVACY_DEMO_HEADER).findings.filter((x) => ['id', 'dob', 'name'].includes(x.type))) assert.equal(f.context, 'personal');
});

test('privacy demo header finds all six types as personal', () => {
  const r = scanPII(PRIVACY_DEMO_HEADER);
  for (const t of PII_TYPES) assert.ok(r.counts[t] >= 1, `missing ${t}`);
  assert.equal(r.publicCount, 0);
  assert.equal(r.personalCount, r.findings.length);
});

test('redactAllPersonal replaces every personal detail with its token', () => {
  const r = redactAllPersonal(PRIVACY_DEMO_HEADER);
  for (const t of PII_TYPES) assert.ok(r.text.includes(REDACTION_TOKENS[t]), `no ${t} token`);
  assert.equal(scanPII(r.text).findings.length, 0);
  assert.ok(!r.text.includes('00123456'));
  assert.ok(!r.text.includes('jordan.parent@example.org'));
  assert.ok(!r.text.includes('Jordan Sample'));
});

test('redaction keeps public contacts by default', () => {
  const text = `${PRIVACY_DEMO_HEADER}${SAMPLES[0].text}`;
  const r = redactAllPersonal(text);
  assert.ok(r.text.includes('nurse.office@example.org'));
  assert.ok(r.text.includes('(555) 555-0142'));
});

test('redaction with a custom selector redacts only chosen findings', () => {
  const text = 'Call my cell 555-555-0111 or email jo.x@example.org';
  const { findings } = scanPII(text);
  const r = redactPII(text, findings, (f) => f.type === 'phone');
  assert.ok(r.text.includes('[REDACTED_PHONE]'));
  assert.ok(r.text.includes('jo.x@example.org'));
  assert.equal(r.redacted, 1);
});

test('redaction is idempotent', () => {
  const once = redactAllPersonal(PRIVACY_DEMO_HEADER).text;
  const twice = redactAllPersonal(once).text;
  assert.equal(twice, once);
});

test('redaction counts per type', () => {
  const r = redactAllPersonal(PRIVACY_DEMO_HEADER);
  assert.equal(Object.values(r.byType).reduce((a, b) => a + b, 0), r.redacted);
  assert.equal(r.byType.email, 1);
});

test('overlapping matches are resolved to one finding', () => {
  const f = scanPII('Student ID: 1234567').findings;
  assert.equal(f.length, 1);
  assert.equal(f[0].type, 'id');
});

test('findings are sorted and non-overlapping', () => {
  const f = scanPII(PRIVACY_DEMO_HEADER + SAMPLES[3].text).findings;
  for (let i = 1; i < f.length; i += 1) assert.ok(f[i].start >= f[i - 1].end);
});

test('stale or out-of-range findings are skipped safely', () => {
  const r = redactPII('short text', [{ type: 'email', start: 50, end: 70, context: 'personal' }]);
  assert.equal(r.text, 'short text');
  assert.equal(r.redacted, 0);
});

test('masked previews never repeat the full value', () => {
  for (const f of scanPII(PRIVACY_DEMO_HEADER).findings) {
    const m = maskValue(f);
    assert.ok(!m.includes(f.value), `${f.type} preview leaks value`);
    assert.ok(m.length > 0);
  }
});

test('every sample notice has zero personal findings', () => {
  for (const s of SAMPLES) assert.equal(scanPII(s.text).personalCount, 0, s.id);
});

test('a 200 KB hostile string scans in bounded time', () => {
  const hostile = ('1'.repeat(40) + '@' + 'a.'.repeat(60) + ' ' + '(555) '.repeat(30) + 'Dear '.repeat(20) + 'A'.repeat(50) + ' 9 '.repeat(40)).repeat(80).slice(0, 200000);
  const t0 = performance.now();
  scanPII(hostile);
  const ms = performance.now() - t0;
  assert.ok(ms < 1500, `took ${ms} ms`);
});

test('a 200 KB run of near-addresses scans in bounded time', () => {
  const hostile = '12 Aa Bb Cc Dd Ee Ff '.repeat(10000);
  const t0 = performance.now();
  scanPII(hostile);
  assert.ok(performance.now() - t0 < 1500);
});

test('a filled-in form field is personal even with the word contact', () => {
  assert.equal(one('Contact phone: 555-555-0199').context, 'personal');
  assert.equal(one('Email: casey.x@example.org').context, 'personal');
  assert.equal(one('Address: 22 Birch Court').context, 'personal');
});

test('a form-style line that names an office stays public', () => {
  assert.equal(one('Front office phone: 555-555-0100').context, 'public');
});

// Adversarial review regressions: multilingual labels, multipart names and lowercase addresses.
test('detects accented and multipart names completely', () => {
  for (const name of ['José María García', 'María de la Cruz']) {
    const f = scanPII(`Student name: ${name}`).findings.find((x) => x.type === 'name');
    assert.ok(f, name);
    assert.equal(f.value, name);
  }
});

test('detects Spanish birth-date labels', () => {
  for (const text of ['Fecha de nacimiento: 3 de marzo de 2012', 'Nacido el 03/03/2012', 'F.N. 2012-03-03']) {
    assert.equal(scanPII(text).findings.some((f) => f.type === 'dob'), true, text);
  }
});

test('detects lowercase street addresses', () => {
  for (const address of ['123 oak st', '450 main avenue']) {
    const f = scanPII(`home address: ${address}`).findings.find((x) => x.type === 'address');
    assert.ok(f, address);
    assert.equal(f.value.toLowerCase(), address);
  }
});

test('detects hyphenated student and numeric IDs', () => {
  for (const text of ['Student ID: STU-2026-4819', 'ID: 12-345-678']) {
    const f = scanPII(text).findings.find((x) => x.type === 'id');
    assert.ok(f, text);
    assert.match(f.value, /-/);
  }
});

test('personal contact emails stay in review even in a questions sentence', () => {
  const personal = scanPII('For questions contact Jane at jane.doe@example.org.').findings.find((f) => f.type === 'email');
  assert.equal(personal.context, 'personal');
  for (const email of ['info@example.gov', 'admissions@example.edu', 'registrar@example.org', 'help@example.org']) {
    assert.equal(scanPII(`For questions email ${email}.`).findings[0].context, 'public', email);
  }
});

test('oversize input is refused before scanning work starts', () => {
  const oversized = 'a'.repeat(MAX_SCAN_CHARS + 1) + 'jane.doe@example.org';
  const t0 = performance.now();
  const r = scanPII(oversized);
  assert.equal(r.findings.length, 0);
  assert.ok(performance.now() - t0 < 100);
});

test('overlap resolution is a linear sweep after sorting', () => {
  const many = [];
  for (let i = 0; i < 2500; i += 1) {
    many.push({ type: 'phone', start: i * 4, end: i * 4 + 8, value: 'x' });
    many.push({ type: 'id', start: i * 4 + 1, end: i * 4 + 5, value: 'x' });
  }
  const t0 = performance.now();
  const out = resolveOverlaps(many);
  assert.ok(out.length < many.length);
  assert.ok(performance.now() - t0 < 500);
  for (let i = 1; i < out.length; i += 1) assert.ok(out[i].start >= out[i - 1].end);
});
