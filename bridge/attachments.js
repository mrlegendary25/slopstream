// Files that travel with a message (decisions H2, H3, H4). The BRIDGE reads the files, not the agent, so what is sent is exactly what is on
// disk and what the pop-up shows. Incoming files are checked, then saved under <home>/files, never in your project.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultHome } from './config.js';
import { isGitPath, isAgentConfig, isSecretName } from './protected.js';
import { ATT_NAME, MAX_ATT } from './crypto/envelope.js';
import { encode, decode } from './crypto/b64u.js';

export const TYPES = {
  code: ['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.go', '.rs', '.java', '.kt', '.rb', '.php', '.c', '.h', '.cpp', '.hpp', '.cs', '.swift', '.scala', '.sh', '.sql'],
  text: ['.md', '.txt', '.rst', '.adoc'],
  data: ['.json', '.yaml', '.yml', '.toml', '.csv', '.xml', '.graphql', '.proto'],
  diff: ['.diff', '.patch'],
  image: ['.png', '.jpg', '.jpeg', '.gif', '.webp'],
  pdf: ['.pdf'],
};
export const TEXT_TYPES = new Set(['code', 'text', 'data', 'diff']);
export const DEFAULT_ALLOWED = ['code', 'text', 'data', 'diff'];
export const ALLOW_TOKENS = [...Object.keys(TYPES), 'dotfiles'];
export const typeOf = (name) => { const ext = path.extname(String(name)).toLowerCase(); return Object.keys(TYPES).find((t) => TYPES[t].includes(ext)) || null; };
const INLINE_MAX = 4096;          // text files up to this size are also shown inline, framed
export const INLINE_MAX_NO_FILES = 16384; // an agent that can't open a path gets more inline, since that is the only way it sees the file

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const MAGIC = { image: [[0x89, 0x50, 0x4e, 0x47], [0xff, 0xd8, 0xff], [0x47, 0x49, 0x46, 0x38], [0x52, 0x49, 0x46, 0x46]], pdf: [[0x25, 0x50, 0x44, 0x46]] };
const decodeText = (buf) => { if (buf.includes(0)) return null; try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return null; } };
// A type is decided by the extension and then checked against the bytes, so a binary renamed to .md is refused.
export function contentOk(type, buf) {
  if (TEXT_TYPES.has(type)) return decodeText(buf) !== null;
  return (MAGIC[type] || []).some((m) => m.every((b, i) => buf[i] === b));
}
export const prettySize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const shorten = (p) => { const h = os.homedir(); return p.startsWith(h + path.sep) ? '~' + p.slice(h.length) : p; };

// What a person sees in the pop-up for one file: its first lines.
export function previewOf(buf, type, lines = 4) {
  if (!TEXT_TYPES.has(type)) return '(not text, no preview)';
  const t = decodeText(buf) || '';
  return t.split('\n').slice(0, lines).map((l) => l.slice(0, 100)).join('\n');
}

// Reads the files an agent asked to send. Returns { files: [{ name, rel, type, size, sha256, buf, text }] } or { error }.
export function readOutgoing(paths, { cwd, home = defaultHome(), allow = DEFAULT_ALLOWED, maxFileBytes }) {
  if (!Array.isArray(paths) || !paths.length) return { error: 'no files given' };
  if (paths.length > MAX_ATT) return { error: `at most ${MAX_ATT} files per message` };
  let root, homeReal;
  try { root = fs.realpathSync(cwd); } catch { return { error: 'the chat folder is not readable' }; }
  try { homeReal = fs.realpathSync(home); } catch { homeReal = path.resolve(home); }
  const files = [];
  for (const item of paths) {
    const given = String(item && typeof item === 'object' ? item.path : item || '');
    if (!given || given.includes('\0')) return { error: 'empty file path' };
    const bad = (why) => ({ error: `"${given}" was not sent: ${why}` });
    if (path.normalize(given.replace(/\\/g, '/')).split('/').includes('..')) return bad('paths with ".." are not allowed');
    const abs = path.resolve(root, given);
    let real;
    try { real = fs.realpathSync(abs); } catch { return bad('no such file'); }
    const rel = path.relative(root, real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return bad('it is outside this chat\'s folder');
    const relPath = rel.split(path.sep).join('/');
    const asked = path.relative(root, abs).split(path.sep).join('/');
    if (real === homeReal || real.startsWith(homeReal + path.sep)) return bad('it is inside the slopstream folder');
    for (const p of new Set([relPath, asked])) {
      if (isGitPath(p)) return bad('files inside .git are never sent');
      if (isSecretName(p)) return bad('it looks like a secret or credential file (.env, keys, certificates), which are never sent');
      if (isAgentConfig(p)) return bad('it is agent configuration or rules, which are never sent');
    }
    let st; try { st = fs.statSync(real); } catch { return bad('no such file'); }
    if (!st.isFile()) return bad('it is not a regular file');
    const name = path.basename(real);
    if (!ATT_NAME.test(name)) return bad('the file name has characters that are not allowed (use letters, numbers, . _ - and spaces)');
    if (name.startsWith('.') && !allow.includes('dotfiles')) return bad('hidden files (names starting with a dot) are not sent');
    const type = typeOf(name);
    if (!type) return bad('this file type is not supported');
    if (!allow.includes(type)) return bad(`${type} files are off for this link. Your user can turn them on: slopstream mode @<peer> attach ${[...allow, type].join(',')}`);
    if (maxFileBytes && st.size > maxFileBytes) return bad(`it is ${prettySize(st.size)}, over the ${prettySize(maxFileBytes)} limit`);
    const buf = fs.readFileSync(real);
    if (!contentOk(type, buf)) return bad(`the content is not valid ${TEXT_TYPES.has(type) ? 'UTF-8 text' : type}`);
    files.push({ name, rel: relPath, type, size: buf.length, sha256: sha256(buf), buf, text: TEXT_TYPES.has(type) ? decodeText(buf) : null });
  }
  return { files };
}
export const toAtt = (f) => ({ name: f.name, type: f.type, size: f.size, sha256: f.sha256, data: encode(f.buf) });
export const attBytes = (files) => files.reduce((a, f) => a + Math.ceil(f.size * 4 / 3) + 220, 0); // what the files add to the payload

// Checks every file of an incoming message. Returns { ok: [{ name, type, size, buf }], dropped: [{ name, why }] }. A dropped file never stops the message.
export function verifyIncoming(att, { allow = DEFAULT_ALLOWED } = {}) {
  const ok = [], dropped = [];
  const seenNames = new Set();
  for (const a of att || []) {
    const name = String(a.name).replace(/[^A-Za-z0-9._ -]/g, '?').slice(0, 100);
    const drop = (why) => dropped.push({ name, why });
    if (!ATT_NAME.test(a.name)) { drop('unsafe file name'); continue; }
    if (a.name.startsWith('.') && !allow.includes('dotfiles')) { drop('hidden file'); continue; }
    const real = typeOf(a.name);
    if (!real || real !== a.type) { drop('unsupported or mislabelled type'); continue; }
    if (!allow.includes(real)) { drop(`${real} files are not accepted on this link`); continue; }
    let buf; try { buf = decode(a.data); } catch { drop('data could not be read'); continue; }
    if (buf.length !== a.size) { drop('size does not match'); continue; }
    if (sha256(buf) !== a.sha256) { drop('checksum does not match'); continue; }
    if (!contentOk(real, buf)) { drop('content does not match its type'); continue; }
    ok.push({ name: a.name, type: real, size: buf.length, buf, text: TEXT_TYPES.has(real) ? decodeText(buf) : null });
  }
  return { ok, dropped };
}

// <home>/files/<chat>/<msgId>/<name>: folders 0700, files 0600, never executable. A repeated name gets -1, -2.
export function saveIncoming({ chat, msgId, files, home = defaultHome(), inlineMax = INLINE_MAX }) {
  const dir = path.join(home, 'files', chat, msgId);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const used = new Set();
  return files.map((f) => {
    let name = f.name, n = 0;
    const ext = path.extname(f.name), stem = path.basename(f.name, ext);
    while (used.has(name)) name = `${stem}-${++n}${ext}`;
    used.add(name);
    const file = path.join(dir, name);
    fs.writeFileSync(file, f.buf, { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch { /* windows */ }
    return { ...f, name, path: file, shown: shorten(file), inline: f.text !== null && f.size <= inlineMax ? f.text : null };
  });
}

// Deletes received files older than `days`. Runs at start and once a day.
export function sweepFiles(home = defaultHome(), days = Number(process.env.SLOPSTREAM_FILES_DAYS) || 7, now = Date.now()) {
  const root = path.join(home, 'files'); let n = 0;
  let chats = []; try { chats = fs.readdirSync(root); } catch { return 0; }
  for (const c of chats) {
    let msgs = []; try { msgs = fs.readdirSync(path.join(root, c)); } catch { continue; }
    for (const m of msgs) {
      const d = path.join(root, c, m);
      try { if (now - fs.statSync(d).mtimeMs > days * 86400000) { fs.rmSync(d, { recursive: true, force: true }); n++; } } catch { /* gone */ }
    }
  }
  return n;
}
export function clearFiles(home = defaultHome()) { try { fs.rmSync(path.join(home, 'files'), { recursive: true, force: true }); return true; } catch { return false; } }
