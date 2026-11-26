// Checks that the README's test counts match a live run. Each suite runs on its own with the TAP
// reporter, one test at a time, and must report pass === tests with zero fail, cancelled, skipped
// and todo.
//   node scripts/verify-test-counts.mjs
import { readdir, readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSelfTests } from '../js/selftest.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LABELS = ['ai-adapter', 'baseline', 'grounding', 'hygiene', 'i18n', 'pii-guard', 'samples', 'selftest'];
const TAP_LABELS = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];

function tapCount(output, label, file) {
  const value = Number(output.match(new RegExp(`^# ${label} (\\d+)$`, 'm'))?.[1] ?? NaN);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${file}: TAP summary has no integer "# ${label}" line`);
  return value;
}

function runSuite(file) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=tap', join('tests', file)], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', () => {});
    child.on('error', rejectRun);
    child.on('close', (code) => {
      try {
        resolveRun({ file, code, ...Object.fromEntries(TAP_LABELS.map((l) => [l, tapCount(stdout, l, file)])) });
      } catch (error) {
        rejectRun(error);
      }
    });
  });
}

const readme = await readFile(join(ROOT, 'README.md'), 'utf8');
const m = readme.match(/The unit suite has (\d+) tests: ai-adapter (\d+), baseline (\d+), grounding (\d+), hygiene (\d+), i18n (\d+), pii-guard (\d+), samples (\d+), selftest (\d+)\. The page self-test runs (\d+) checks\./);
if (!m) {
  console.error('README test-count sentence is missing or not in the expected format.');
  process.exit(1);
}
const [readmeTotal, ...rest] = m.slice(1).map(Number);
const readmeSelfTests = rest.pop();
const readmeCounts = Object.fromEntries(LABELS.map((l, i) => [l, rest[i]]));

const files = (await readdir(join(ROOT, 'tests'))).filter((f) => f.endsWith('.test.mjs')).sort();
const problems = [];
let total = 0;
for (const file of files) {
  const label = file.replace(/\.test\.mjs$/, '');
  const r = await runSuite(file);
  total += r.tests;
  console.log(`${file}: ${r.tests} tests, ${r.pass} pass, ${r.fail} fail, ${r.skipped} skipped`);
  if (r.pass !== r.tests) problems.push(`${file}: pass ${r.pass} is not tests ${r.tests}`);
  for (const l of ['fail', 'cancelled', 'skipped', 'todo']) if (r[l] !== 0) problems.push(`${file}: ${l} ${r[l]} is not zero`);
  if (r.code !== 0) problems.push(`${file}: exit code ${r.code}`);
  if (!LABELS.includes(label)) problems.push(`${file}: not listed in the README sentence`);
  else if (readmeCounts[label] !== r.tests) problems.push(`${label}: README ${readmeCounts[label]} but live ${r.tests}`);
}
for (const l of LABELS) if (!files.includes(`${l}.test.mjs`)) problems.push(`${l}: listed in the README but no test file`);
if (total !== readmeTotal) problems.push(`total: README ${readmeTotal} but live ${total}`);
const self = await runSelfTests();
if (self.length !== readmeSelfTests) problems.push(`page self-test: README ${readmeSelfTests} but live ${self.length}`);
if (self.some((x) => !x.ok)) problems.push('page self-test: a check failed');

if (problems.length) {
  for (const p of problems) console.error(p);
  process.exit(1);
}
console.log(`README test counts verified: ${total} unit tests, ${self.length} page self-test checks, all passing.`);
