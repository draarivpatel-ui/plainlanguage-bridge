// Renders the social preview card (docs/og-preview.png, 1200 x 630) with headless Chrome.
// Node stdlib only. Usage: node scripts/og-preview.mjs
// Env: CHROME_PATH points at a Chrome or Chromium binary when it is not in the default location.
// On macOS, keep the render off the foreground:
//   taskpolicy -c background nice -n 15 node scripts/og-preview.mjs
//
// The card markup below is served on 127.0.0.1, captured at 2x device scale and box filtered
// down to 1200 x 630, so the PNG depends only on this file, the installed fonts and the Chrome
// build. A throwaway Chrome profile in one temp folder is removed on exit, together with the
// local server, whether the run succeeds or fails.

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { inflateSync, deflateSync } from 'node:zlib';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const OUTPUT = join(ROOT, 'docs', 'og-preview.png');
const WIDTH = 1200;
const HEIGHT = 630;
const SCALE = 2;

const CARD = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>PlainLanguage Bridge preview card</title>
<style>
  html, body { margin: 0; width: 1200px; height: 630px; overflow: hidden; }
  body { background: #f6f1e7; color: #1e1b16; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; }
  .art { position: absolute; inset: 0; width: 1200px; height: 630px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; }
  .card { position: relative; box-sizing: border-box; width: 1200px; height: 630px; padding: 68px 72px 60px; display: flex; flex-direction: column; }
  h1 { margin: 0; max-width: 640px; font-family: "Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif; font-size: 92px; line-height: 1.04; font-weight: 700; letter-spacing: -0.02em; }
  .lede { margin: 26px 0 0; max-width: 600px; font-size: 28px; line-height: 1.45; color: #4a443a; }
  .chips { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 30px; max-width: 640px; }
  .chip { padding: 9px 18px; border: 1.5px solid #1f4f5c; border-radius: 999px; color: #1f4f5c; font-size: 19px; font-weight: 600; }
  .brand { display: flex; align-items: center; gap: 16px; margin-top: auto; }
  .brand svg { display: block; }
  .brand .name { font-family: "Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif; font-size: 34px; font-weight: 700; letter-spacing: -0.01em; }
  .url { margin-left: auto; font: 500 22px ui-monospace, "SF Mono", Menlo, Consolas, monospace; color: #4a443a; }
</style>
</head>
<body>
<svg class="art" viewBox="0 0 1200 630" aria-hidden="true">
  <rect x="716" y="84" width="404" height="178" rx="10" fill="#fffcf5" stroke="#d8cfbd" stroke-width="2"/>
  <rect x="744" y="114" width="348" height="10" rx="5" fill="#d8cfbd"/>
  <rect x="744" y="131" width="124" height="24" rx="5" fill="#ffe48a" stroke="#b9822a" stroke-width="1.5"/>
  <rect x="876" y="138" width="186" height="10" rx="5" fill="#d8cfbd"/>
  <rect x="744" y="162" width="338" height="10" rx="5" fill="#d8cfbd"/>
  <rect x="744" y="179" width="124" height="24" rx="5" fill="#ffe48a" stroke="#b9822a" stroke-width="1.5"/>
  <rect x="876" y="186" width="168" height="10" rx="5" fill="#d8cfbd"/>
  <rect x="744" y="210" width="346" height="10" rx="5" fill="#d8cfbd"/>
  <rect x="744" y="234" width="210" height="10" rx="5" fill="#d8cfbd"/>
  <line x1="806" y1="262" x2="806" y2="293" stroke="#1f4f5c" stroke-width="3"/>
  <path d="M798 291 H814 L806 302 Z" fill="#1f4f5c"/>
  <rect x="716" y="302" width="404" height="212" rx="10" fill="#fffcf5" stroke="#d8cfbd" stroke-width="2"/>
  <circle cx="748" cy="338" r="12" fill="#1f5a32"/>
  <path d="M742.5 338 L746.5 342.5 L754 333.5" fill="none" stroke="#fffcf5" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
  <text x="772" y="345" font-size="19" fill="#1e1b16">Action</text>
  <rect x="850" y="330" width="238" height="16" rx="8" fill="#e3eef0"/>
  <circle cx="748" cy="378" r="12" fill="#1f5a32"/>
  <path d="M742.5 378 L746.5 382.5 L754 373.5" fill="none" stroke="#fffcf5" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
  <text x="772" y="385" font-size="19" fill="#1e1b16">Deadline</text>
  <rect x="850" y="370" width="186" height="16" rx="8" fill="#e3eef0"/>
  <rect x="736" y="402" width="364" height="34" rx="8" fill="#fbefd6" stroke="#b9822a" stroke-width="1.5"/>
  <text x="752" y="426" font-size="21" font-weight="700" fill="#5f3b05">!</text>
  <text x="770" y="425" font-size="19" fill="#5f3b05">Missing detail</text>
  <circle cx="748" cy="470" r="12" fill="#1f5a32"/>
  <path d="M742.5 470 L746.5 474.5 L754 465.5" fill="none" stroke="#fffcf5" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
  <text x="772" y="477" font-size="19" fill="#1e1b16">Contact</text>
  <rect x="850" y="462" width="218" height="16" rx="8" fill="#e3eef0"/>
</svg>
<main class="card">
  <h1>PlainLanguage<br>Bridge</h1>
  <p class="lede">Summaries, action checklists and missing-detail warnings for public notices, grounded sentence by sentence on-device.</p>
  <div class="chips">
    <span class="chip">English and Spanish</span>
    <span class="chip">Source-cited actions</span>
    <span class="chip">On-device</span>
  </div>
  <div class="brand">
    <svg viewBox="0 0 40 40" width="42" height="42" aria-hidden="true"><rect width="40" height="40" rx="10" fill="#1f4f5c"/><path d="M8 27 H32 M8 27 Q20 9 32 27 M14 27 V18 M26 27 V18" fill="none" stroke="#fffcf5" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
    <span class="name">PlainLanguage Bridge</span>
    <span class="url">aariv.xyz/plainlanguage-bridge</span>
  </div>
</main>
</body>
</html>`;

/* ---------- PNG codec (8 bit RGB and RGBA, no interlacing) ---------- */

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG file');
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat = [];
  for (let offset = 8; offset + 12 <= buf.length;) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (crc32(buf.subarray(offset + 4, offset + 8 + length)) !== buf.readUInt32BE(offset + 8 + length)) {
      throw new Error(`corrupt ${type} chunk`);
    }
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const depth = data[8];
      const colorType = data[9];
      if (depth !== 8 || (colorType !== 2 && colorType !== 6)) throw new Error(`unsupported PNG format: depth ${depth}, type ${colorType}`);
      if (data[10] !== 0 || data[11] !== 0 || data[12] !== 0) throw new Error('unsupported PNG compression, filter or interlace');
      channels = colorType === 2 ? 3 : 4;
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);
  let pos = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[pos];
    pos += 1;
    const row = pixels.subarray(y * stride, (y + 1) * stride);
    const prior = y ? pixels.subarray((y - 1) * stride, y * stride) : null;
    raw.copy(row, 0, pos, pos + stride);
    pos += stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? row[x - channels] : 0;
      const up = prior ? prior[x] : 0;
      const corner = prior && x >= channels ? prior[x - channels] : 0;
      if (filter === 1) row[x] = (row[x] + left) & 0xff;
      else if (filter === 2) row[x] = (row[x] + up) & 0xff;
      else if (filter === 3) row[x] = (row[x] + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) row[x] = (row[x] + paeth(left, up, corner)) & 0xff;
      else if (filter !== 0) throw new Error(`unsupported PNG filter ${filter}`);
    }
  }
  return { width, height, channels, pixels };
}

function encodePng({ width, height, channels, pixels }) {
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = channels === 3 ? 2 : 6;
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* Averages each SCALE x SCALE block. Colors are weighted by alpha so transparent edges stay clean. */
function downsample(image) {
  const { channels, pixels } = image;
  const width = image.width / SCALE;
  const height = image.height / SCALE;
  const opaque = channels === 3 || !pixels.some((v, i) => i % 4 === 3 && v !== 255);
  const outChannels = opaque ? 3 : 4;
  const out = Buffer.alloc(width * height * outChannels);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let dy = 0; dy < SCALE; dy += 1) {
        for (let dx = 0; dx < SCALE; dx += 1) {
          const i = ((y * SCALE + dy) * image.width + x * SCALE + dx) * channels;
          const alpha = channels === 4 ? pixels[i + 3] : 255;
          r += pixels[i] * alpha;
          g += pixels[i + 1] * alpha;
          b += pixels[i + 2] * alpha;
          a += alpha;
        }
      }
      const o = (y * width + x) * outChannels;
      out[o] = Math.round(r / a);
      out[o + 1] = Math.round(g / a);
      out[o + 2] = Math.round(b / a);
      if (outChannels === 4) out[o + 3] = Math.round(a / (SCALE * SCALE));
    }
  }
  return { width, height, channels: outChannels, pixels: out };
}

/* ---------- Capture ---------- */

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error('Chrome not found; set CHROME_PATH to a Chrome or Chromium binary');
  return found;
}

function serveCard(html) {
  const body = Buffer.from(html, 'utf8');
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-length': body.length });
    res.end(body);
  });
  return new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolvePromise({ server, url: `http://127.0.0.1:${server.address().port}/` }));
  });
}

function capture(url, workDir) {
  const shot = join(workDir, 'capture.png');
  const args = [
    '--headless=new',
    `--user-data-dir=${join(workDir, 'profile')}`,
    `--screenshot=${shot}`,
    `--window-size=${WIDTH},${HEIGHT}`,
    `--force-device-scale-factor=${SCALE}`,
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--metrics-recording-only',
    '--mute-audio',
    '--lang=en-US',
    '--virtual-time-budget=2000',
    '--run-all-compositor-stages-before-draw',
    url,
  ];
  return new Promise((resolvePromise, reject) => {
    const chrome = spawn(findChrome(), args, { stdio: 'ignore' });
    const timer = setTimeout(() => {
      chrome.kill('SIGKILL');
      reject(new Error('Chrome capture timed out'));
    }, 60000);
    chrome.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    chrome.once('exit', (code) => {
      clearTimeout(timer);
      if (code === 0 && existsSync(shot)) resolvePromise(readFileSync(shot));
      else reject(new Error(`Chrome capture failed (exit ${code})`));
    });
  });
}

async function main() {
  const workDir = mkdtempSync(join(tmpdir(), 'og-preview-'));
  let handle = null;
  try {
    handle = await serveCard(CARD);
    const shot = await capture(handle.url, workDir);
    const image = decodePng(shot);
    if (image.width !== WIDTH * SCALE || image.height !== HEIGHT * SCALE) {
      throw new Error(`captured ${image.width}x${image.height}, expected ${WIDTH * SCALE}x${HEIGHT * SCALE}`);
    }
    const png = encodePng(downsample(image));
    mkdirSync(dirname(OUTPUT), { recursive: true });
    writeFileSync(OUTPUT, png);
    console.log(`${OUTPUT} ${WIDTH}x${HEIGHT} ${png.length} bytes sha256 ${createHash('sha256').update(png).digest('hex')}`);
  } finally {
    if (handle) {
      handle.server.closeAllConnections();
      await new Promise((done) => handle.server.close(done));
    }
    rmSync(workDir, { recursive: true, force: true });
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => process.exit(130));
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
