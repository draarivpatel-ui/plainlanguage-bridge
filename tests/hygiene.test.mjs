// Repository hygiene. Patterns that would flag this file itself are built from escapes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFinalTapSummary } from '../scripts/tap-summary.mjs';
import { validateArtifactsDir, writeArtifactFile } from './artifact-safety.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEXT_EXT = new Set(['.mjs', '.js', '.html', '.css', '.md', '.json', '.txt', '.svg', '']);

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else if (TEXT_EXT.has(path.extname(entry.name))) out.push(p);
  }
  return out;
}
const FILES = walk(ROOT);
const rel = (p) => path.relative(ROOT, p);
const read = (p) => fs.readFileSync(p, 'utf8');
const JS = FILES.filter((p) => rel(p).startsWith('js' + path.sep));
// The social preview image is named by its first-party absolute URL because link crawlers need one;
// the page itself never requests it.
const PREVIEW_IMAGE = 'https://aariv.xyz/plainlanguage-bridge/docs/og-preview.png';
// The canonical page address in og:url is link-crawler metadata as well; the page never requests it.
const SITE_URL = 'https://aariv.xyz/plainlanguage-bridge/';

test('the scan covers the source tree', () => {
  for (const f of ['index.html', 'css/style.css', 'js/app.mjs', 'README.md', 'package.json']) assert.ok(FILES.map(rel).includes(f.split('/').join(path.sep)), f);
});

test('the dash scanner catches a planted dash (probe)', () => {
  const DASHES = new RegExp('[' + String.fromCharCode(0x2013) + String.fromCharCode(0x2014) + ']');
  assert.ok(DASHES.test('a' + String.fromCharCode(0x2014) + 'b'));
  assert.ok(DASHES.test('a' + String.fromCharCode(0x2013) + 'b'));
  assert.ok(!DASHES.test('a-b'));
});

test('zero em dashes and en dashes in any text file', () => {
  const DASHES = new RegExp('[' + String.fromCharCode(0x2013) + String.fromCharCode(0x2014) + ']');
  for (const f of FILES) assert.ok(!DASHES.test(read(f)), `${rel(f)} has a dash character`);
});

test('zero private paths, personal emails or home details', () => {
  const needles = ['/Us' + 'ers/', 'C:\\Us' + 'ers\\', 'gm' + 'ail.com', 'yah' + 'oo.com', 'out' + 'look.com'];
  const homePath = /\/(?:Users|home)\/[a-zA-Z0-9._-]+\//;
  for (const f of FILES) {
    const text = read(f);
    for (const n of needles) assert.ok(!text.includes(n), `${rel(f)} contains a private marker`);
    assert.ok(!homePath.test(text), `${rel(f)} contains a local home path`);
  }
  assert.ok(homePath.test('/ho' + 'me/sampleuser/x') && !homePath.test('https://github.com/example/repo'), 'probe');
});

test('no HTML string sinks in page code', () => {
  const sinks = ['inner' + 'HTML', 'outer' + 'HTML', 'insertAdjacent' + 'HTML', 'document.' + 'write', 'eval' + '(', 'new Func' + 'tion'];
  for (const f of [...JS, path.join(ROOT, 'index.html')]) {
    const text = read(f);
    for (const s of sinks) assert.ok(!text.includes(s), `${rel(f)} uses ${s}`);
  }
});

test('only the adapter calls fetch', () => {
  for (const f of JS) {
    if (rel(f).endsWith('ai-adapter.mjs')) continue;
    assert.ok(!/\bfetch\s*\(/.test(read(f)), `${rel(f)} calls fetch`);
  }
});

test('no external URLs in page files', () => {
  const allowedHosts = new Set(['127.0.0.1', 'localhost']);
  // Reserved documentation hosts (RFC 2606, RFC 5737) appear only as refused examples in the self-test.
  const RESERVED_TEST_HOST = /(^|\.)example(\.org)?$|^203\.0\.113\.\d+$/;
  for (const f of [...JS, path.join(ROOT, 'index.html'), path.join(ROOT, 'css', 'style.css')]) {
    for (const m of read(f).replaceAll(PREVIEW_IMAGE, '').replaceAll(SITE_URL, '').matchAll(/\bhttps?:\/\/([^/:\s"'`)]+)/g)) assert.ok(allowedHosts.has(m[1]) || m[1].startsWith('$') || RESERVED_TEST_HOST.test(m[1]), `${rel(f)} links to ${m[1]}`);
  }
});

test('no imports from outside the repo or from packages', () => {
  for (const f of JS) {
    const specs = [...read(f).matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    assert.ok(specs.length > 0 || !/^\s*import\b/m.test(read(f)), `${rel(f)} import scan found nothing`);
    for (const spec of specs) assert.ok(spec.startsWith('./'), `${rel(f)} imports ${spec}`);
  }
});

test('the page has a strict CSP with no inline allowances', () => {
  const html = read(path.join(ROOT, 'index.html'));
  const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /style-src 'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'none'/);
  assert.match(csp, /require-trusted-types-for 'script'/);
  assert.ok(!/unsafe-inline|unsafe-eval|\*/.test(csp));
});

test('no inline scripts, inline styles or event handler attributes', () => {
  const html = read(path.join(ROOT, 'index.html'));
  for (const m of html.matchAll(/<script\b([^>]*)>/g)) assert.match(m[1], /\bsrc=/);
  assert.ok(!/<style\b/i.test(html));
  assert.ok(!/\sstyle=/i.test(html));
  assert.ok(!/\son[a-z]+=/i.test(html));
});

test('no web fonts, CDNs or analytics', () => {
  const all = FILES.filter((f) => !rel(f).startsWith('tests')).map(read).join('\n');
  for (const n of ['fonts.goo' + 'gleapis', 'cdn.js' + 'delivr', 'unp' + 'kg.com', 'google-an' + 'alytics', 'gta' + 'g(', '@font' + '-face']) assert.ok(!all.includes(n), n);
});

test('the print sheet is hidden by CSS, not by a permanent aria-hidden', () => {
  const html = read(path.join(ROOT, 'index.html'));
  const tag = /<section class="print-sheet"[^>]*>/.exec(html)[0];
  assert.ok(!/aria-hidden/.test(tag));
  assert.ok(!/\shidden\b/.test(tag));
  assert.match(read(path.join(ROOT, 'css', 'style.css')), /@media screen \{\s*\.print-sheet \{ display: none; \}/);
});

test('package.json has no dependencies', () => {
  const pkg = JSON.parse(read(path.join(ROOT, 'package.json')));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
  assert.equal(pkg.type, 'module');
});

test('no stray build output or logs', () => {
  for (const f of FILES.map(rel)) assert.ok(!/(^|\/)(node_modules|dist|coverage)\//.test(f) && !f.endsWith('.log'), f);
});

// ---------- colour contrast from the CSS tokens ----------

function tokens() {
  const css = read(path.join(ROOT, 'css', 'style.css'));
  const root = /:root\s*\{([^}]+)\}/.exec(css)[1];
  return Object.fromEntries([...root.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]]));
}
function lum(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function ratio(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

const PAIRS = [
  ['ink', 'paper'], ['ink', 'surface'], ['ink-2', 'paper'], ['ink-2', 'surface'], ['accent-ink', 'accent'], ['accent', 'surface'],
  ['accent', 'accent-soft'], ['accent', 'paper'], ['warn-ink', 'warn-bg'], ['bad-ink', 'bad-bg'], ['bad-ink', 'surface'], ['ink', 'mark'],
  ['ok-ink', 'surface'], ['ink-2', 'warn-bg']
];
for (const [fg, bg] of PAIRS) {
  test(`contrast ${fg} on ${bg} is at least 4.5:1`, () => {
    const t = tokens();
    assert.ok(t[fg] && t[bg], `${fg} or ${bg} missing`);
    const r = ratio(t[fg], t[bg]);
    assert.ok(r >= 4.5, `${fg} on ${bg} is ${r.toFixed(2)}:1`);
  });
}

test('the focus ring has at least 3:1 contrast on the page', () => {
  const t = tokens();
  assert.ok(ratio(t.focus, t.paper) >= 3 && ratio(t.focus, t.surface) >= 3);
});

test('the stylesheet honours reduced motion and visible focus', () => {
  const css = read(path.join(ROOT, 'css', 'style.css'));
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /:focus-visible \{ outline: 3px solid/);
});

// ---------- audit script safety (static) ----------

const AUDIT = () => read(path.join(ROOT, 'tests', 'browser-audit.mjs'));

test('browser audit creates its own temp root with mkdtemp inside the real temp dir', () => {
  assert.match(AUDIT(), /fs\.mkdtempSync\(path\.join\(fs\.realpathSync\(os\.tmpdir\(\)\), 'plb-audit-'\)\)/);
});

test('browser audit only ever removes its own temp root', () => {
  const calls = [...AUDIT().matchAll(/fs\.rmSync\(([^,]+),/g)].map((m) => m[1].trim());
  assert.deepEqual(calls, ['tmpRoot']);
});

test('browser audit uses a fresh profile, never a real one', () => {
  const src = AUDIT();
  const dirs = [...src.matchAll(/--user-data-dir=\$\{(\w+)\}/g)].map((m) => m[1]);
  assert.deepEqual(dirs, ['profileDir']);
  assert.match(src, /const profileDir = path\.join\(tmpRoot, 'chrome-profile'\)/);
  for (const banned of ['93' + '33', 'Default/Cook' + 'ies', 'Login ' + 'Data', 'Local ' + 'State', 'gmail_monitor' + '_profile']) assert.ok(!src.includes(banned), banned);
});

test('browser audit spawns Chrome inside try and handles error and close', () => {
  const src = AUDIT();
  const tryAt = src.indexOf('  try {\n    const port = await freePort();');
  const spawnAt = src.indexOf('chrome = spawn(');
  assert.ok(tryAt > 0 && spawnAt > tryAt, 'spawn must be inside the try block');
  assert.match(src, /chrome\.once\('error'/);
  assert.match(src, /chrome\.once\('close'/);
  assert.match(src, /\} finally \{/);
});

test('browser audit writes into the repo only with --update-artifacts', () => {
  const src = AUDIT();
  const helper = read(path.join(ROOT, 'tests', 'artifact-safety.mjs'));
  assert.match(src, /const updateArtifacts = process\.argv\.includes\('--update-artifacts'\);/);
  assert.match(src, /if \(updateArtifacts\) writeArtifactFile\(evidenceDir/);
  assert.match(src, /validateArtifactsDir/);
  assert.match(helper, /--artifacts-dir must be outside the repository/);
  assert.match(helper, /assertNoSymlinkAncestors/);
  assert.match(helper, /lstatSync/);
  assert.match(helper, /O_EXCL/);
  assert.match(helper, /O_NOFOLLOW/);
});

// ---------- artifact destination safety (live filesystem) ----------

function artifactFixture() {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'plb-artifact-test-'));
  for (const d of ['repo', 'work', 'out', 'real']) fs.mkdirSync(path.join(base, d));
  return {
    base,
    repo: path.join(base, 'repo'),
    work: path.join(base, 'work'),
    out: path.join(base, 'out'),
    cleanup: () => fs.rmSync(base, { recursive: true, force: true })
  };
}

test('artifacts-dir resolves a relative outside path and rejects repo paths', () => {
  const f = artifactFixture();
  try {
    assert.equal(validateArtifactsDir('../out', { root: f.repo, cwd: f.work }), f.out);
    assert.throws(() => validateArtifactsDir('../repo/evidence', { root: f.repo, cwd: f.work }), /outside the repository/);
    assert.throws(() => validateArtifactsDir('../repo', { root: f.repo, cwd: f.work }), /outside the repository/);
  } finally { f.cleanup(); }
});

test('artifacts-dir rejects a symlinked directory before Chrome can start', () => {
  const f = artifactFixture();
  try {
    const link = path.join(f.base, 'linked-out');
    fs.symlinkSync(f.out, link, 'dir');
    assert.throws(() => validateArtifactsDir(link, { root: f.repo, cwd: f.work }), /symlink/);
  } finally { f.cleanup(); }
});

test('artifact writes reject an existing regular file and never overwrite it', () => {
  const f = artifactFixture();
  try {
    const first = Buffer.from('first');
    writeArtifactFile(f.out, 'proof.txt', first);
    assert.throws(() => writeArtifactFile(f.out, 'proof.txt', Buffer.from('second')), /EEXIST|exists/);
    assert.equal(fs.readFileSync(path.join(f.out, 'proof.txt'), 'utf8'), 'first');
  } finally { f.cleanup(); }
});

test('artifact writes reject a dangling symlink at the target path', () => {
  const f = artifactFixture();
  try {
    const dest = path.join(f.out, 'proof.txt');
    fs.symlinkSync(path.join(f.out, 'missing-target'), dest);
    assert.throws(() => writeArtifactFile(f.out, 'proof.txt', Buffer.from('x')), /EEXIST|exists/);
    assert.equal(fs.lstatSync(dest).isSymbolicLink(), true);
    assert.equal(fs.existsSync(path.join(f.out, 'missing-target')), false);
  } finally { f.cleanup(); }
});

test('artifact writes reject a symlinked ancestor directory', () => {
  const f = artifactFixture();
  try {
    const link = path.join(f.base, 'linked-ancestor');
    fs.symlinkSync(f.out, link, 'dir');
    assert.throws(() => writeArtifactFile(link, 'proof.txt', Buffer.from('x')), /symlinked ancestor/);
  } finally { f.cleanup(); }
});

test('the count verifier forces the TAP reporter and one test at a time', () => {
  const src = read(path.join(ROOT, 'scripts', 'verify-test-counts.mjs'));
  assert.match(src, /'--test-reporter=tap'/);
  assert.match(src, /'--test-concurrency=1'/);
  assert.match(src, /r\.pass !== r\.tests/);
});

test('the local server binds to loopback only', () => {
  assert.match(read(path.join(ROOT, 'scripts', 'serve.mjs')), /\.listen\(port, '127\.0\.0\.1'/);
});

test('the TAP parser reads only the final summary block', () => {
  const out = parseFinalTapSummary('TAP version 13\n# diagnostic says pass 1\nok 1 real\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 1.2\n');
  assert.equal(out.tests, 1);
  assert.equal(out.pass, 1);
  assert.equal(parseFinalTapSummary('# pass 1\nok 1 x\n'), null);
  const decoy = parseFinalTapSummary('# tests 99\n# suites 0\n# pass 99\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 1\nok 1 real\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 2\n');
  assert.equal(decoy.tests, 1);
});

// ---------- social preview card ----------

function metaContent(html, key) {
  for (const tag of html.matchAll(/<meta\s[^>]*>/gi)) {
    const attrs = Object.fromEntries(
      [...tag[0].matchAll(/([a-z:-]+)="([^"]*)"/gi)].map((m) => [m[1].toLowerCase(), m[2]])
    );
    if (attrs.property === key || attrs.name === key) return attrs.content;
  }
  return undefined;
}

test('index.html points og:image and twitter:image at the absolute first-party preview', () => {
  const html = read(path.join(ROOT, 'index.html'));
  assert.equal(metaContent(html, 'og:image'), PREVIEW_IMAGE);
  assert.equal(metaContent(html, 'twitter:image'), PREVIEW_IMAGE);
  assert.equal(metaContent(html, 'twitter:card'), 'summary_large_image');
  assert.equal(metaContent(html, 'og:image:width'), '1200');
  assert.equal(metaContent(html, 'og:image:height'), '630');
  // Pages publishes the repository root, so the URL path must be the committed file path.
  assert.equal(new URL(PREVIEW_IMAGE).pathname, '/plainlanguage-bridge/docs/og-preview.png');
});

test('docs/og-preview.png is a committed 1200 x 630 PNG', () => {
  const file = path.join(ROOT, 'docs', 'og-preview.png');
  assert.ok(fs.statSync(file).size > 1000, 'preview image is present and not a stub');
  const png = fs.readFileSync(file);
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'png signature');
  assert.equal(png.toString('ascii', 12, 16), 'IHDR', 'first chunk is IHDR');
  assert.equal(png.readUInt32BE(16), 1200, 'width');
  assert.equal(png.readUInt32BE(20), 630, 'height');
  assert.equal(png.toString('ascii', png.length - 8, png.length - 4), 'IEND', 'png is complete');
});
