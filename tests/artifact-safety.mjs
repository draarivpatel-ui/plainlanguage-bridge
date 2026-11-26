// Artifact path validation and exclusive writes for the browser audit. Kept separate so the safety
// rules can be unit-tested without launching Chrome.
import fs from 'node:fs';
import path from 'node:path';

export function assertSafeArtifactName(name) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(name) || path.basename(name) !== name) throw new Error(`unsafe artifact name ${name}`);
}

export function assertNoSymlinkAncestors(dir) {
  let cur = path.resolve(dir);
  const chain = [];
  while (true) {
    chain.push(cur);
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  for (const part of chain.reverse()) {
    let st;
    try { st = fs.lstatSync(part); } catch (e) { if (e && e.code === 'ENOENT') break; throw e; }
    if (st.isSymbolicLink()) throw new Error(`artifact path has a symlinked ancestor: ${part}`);
    if (!st.isDirectory()) throw new Error(`artifact path ancestor is not a directory: ${part}`);
  }
}

export function validateArtifactsDir(input, { root, cwd = process.cwd() } = {}) {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0')) throw new Error('--artifacts-dir must be a non-empty path');
  if (!root) throw new Error('repository root is required');
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(cwd, input);
  const rel = path.relative(resolvedRoot, resolved);
  if (!rel || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel))) {
    throw new Error('--artifacts-dir must be outside the repository; use --update-artifacts for tracked evidence');
  }
  assertNoSymlinkAncestors(resolved);
  if (fs.existsSync(resolved)) {
    const st = fs.lstatSync(resolved);
    if (st.isSymbolicLink()) throw new Error(`--artifacts-dir is a symlink: ${resolved}`);
    if (!st.isDirectory()) throw new Error(`--artifacts-dir is not a directory: ${resolved}`);
  }
  return resolved;
}

function writeExclusiveNoFollow(dest, buf) {
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0);
  let fd = null;
  try {
    fd = fs.openSync(dest, flags, 0o666);
    fs.writeFileSync(fd, buf);
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

export function writeArtifactFile(dir, name, buf, { overwrite = false } = {}) {
  assertSafeArtifactName(name);
  assertNoSymlinkAncestors(dir);
  fs.mkdirSync(dir, { recursive: true });
  assertNoSymlinkAncestors(dir);
  const dest = path.join(dir, name);
  if (!overwrite) {
    writeExclusiveNoFollow(dest, buf);
    return dest;
  }
  if (fs.existsSync(dest) || fs.lstatSync(dest, { throwIfNoEntry: false })?.isSymbolicLink()) {
    const st = fs.lstatSync(dest, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || !st.isFile()) throw new Error(`refusing unsafe artifact destination: ${dest}`);
  }
  const tmp = path.join(dir, `.${name}.${process.pid}.tmp`);
  writeExclusiveNoFollow(tmp, buf);
  fs.renameSync(tmp, dest);
  return dest;
}
