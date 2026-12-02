// Patches between agents (decision H5). A patch is a unified diff. Nothing here applies one by itself: the person runs `slopstream apply`.
//   parseDiff     checks a diff is a plain text unified diff, names every file it touches and counts the lines
//   store         <home>/chats/<chat>.patches.json (the list) and <chat>.patches/<id>.diff (the text)
//   applyPatch    git apply --check, then git apply, with an argument array (no shell) and hooks switched off
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { defaultHome } from './config.js';
import { isGitPath, isAgentConfig } from './protected.js';

const MAX_FILES = 200;
const badPath = (p) => !p || p.includes('\0') || p.includes('\\') || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.split('/').includes('..') || p.split('/').includes('');
const strip = (p) => { const t = p.replace(/\t.*$/, '').trim().replace(/^"(.*)"$/, '$1'); return t === '/dev/null' ? null : t.replace(/^[ab]\//, ''); };

// Returns { files: [{ path, oldPath, newPath, status, plus, minus }], plus, minus }. Throws Error(message) for anything that is not a plain text unified diff.
export function parseDiff(text) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  if (!lines.some((l) => /^(diff --git |--- )/.test(l))) throw new Error('this is not a unified diff');
  const files = [];
  let cur = null, i = 0;
  const start = (o) => { cur = { oldPath: null, newPath: null, status: 'modify', plus: 0, minus: 0, ...o }; files.push(cur); if (files.length > MAX_FILES) throw new Error(`more than ${MAX_FILES} files`); };
  const checkMode = (l) => { const m = /^(?:old mode|new mode|new file mode|deleted file mode) (\d+)/.exec(l); if (m && (m[1] === '120000' || m[1] === '160000')) throw new Error(m[1] === '120000' ? 'symbolic links are not allowed' : 'submodules are not allowed'); const x = /^index \S+ (\d{6})$/.exec(l); if (x && (x[1] === '120000' || x[1] === '160000')) throw new Error(x[1] === '120000' ? 'symbolic links are not allowed' : 'submodules are not allowed'); };
  while (i < lines.length) {
    const l = lines[i];
    if (l.startsWith('diff --git ')) {
      const m = /^diff --git (?:"?a\/(.+?)"?) (?:"?b\/(.+?)"?)$/.exec(l);
      start({ oldPath: m ? m[1] : null, newPath: m ? m[2] : null }); i++; continue;
    }
    if (/^GIT binary patch/.test(l) || /^Binary files .* differ$/.test(l)) throw new Error('binary changes are not allowed');
    checkMode(l);
    if (/^rename from /.test(l)) { cur && (cur.oldPath = l.slice(12), cur.status = 'rename'); i++; continue; }
    if (/^rename to /.test(l)) { cur && (cur.newPath = l.slice(10), cur.status = 'rename'); i++; continue; }
    if (/^copy (from|to) /.test(l)) throw new Error('copies are not allowed');
    if (l.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ')) {
      const o = strip(l.slice(4)), n = strip(lines[i + 1].slice(4));
      if (!cur || cur.hunks) start({}); // a plain diff without a `diff --git` line
      cur.oldPath = o ?? cur.oldPath; cur.newPath = n ?? cur.newPath;
      cur.status = o === null ? 'add' : n === null ? 'delete' : cur.status;
      if (o === null) cur.oldPath = null; if (n === null) cur.newPath = null;
      cur.hunks = true; i += 2; continue;
    }
    const h = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(l);
    if (h && cur) {
      let oldLeft = h[1] === undefined ? 1 : Number(h[1]), newLeft = h[2] === undefined ? 1 : Number(h[2]);
      i++;
      while (i < lines.length && (oldLeft > 0 || newLeft > 0)) {
        const c = lines[i][0];
        if (c === '+') { cur.plus++; newLeft--; } else if (c === '-') { cur.minus++; oldLeft--; } else if (c === ' ' || lines[i] === '') { oldLeft--; newLeft--; } else if (c === '\\') { /* "No newline at end of file" */ } else throw new Error('a hunk does not match its header');
        i++;
      }
      continue;
    }
    i++;
  }
  if (!files.length) throw new Error('this diff changes no files');
  const out = files.map((f) => {
    const target = f.newPath || f.oldPath;
    for (const p of [f.oldPath, f.newPath].filter(Boolean)) if (badPath(p)) throw new Error(`the path "${p.slice(0, 80)}" is not allowed (absolute, or contains ..)`);
    if (!target) throw new Error('a file has no path');
    return { path: target, oldPath: f.oldPath, newPath: f.newPath, status: f.status, plus: f.plus, minus: f.minus };
  });
  return { files: out, plus: out.reduce((a, f) => a + f.plus, 0), minus: out.reduce((a, f) => a + f.minus, 0) };
}
export const touched = (parsed) => [...new Set(parsed.files.flatMap((f) => [f.oldPath, f.newPath].filter(Boolean)))];
export const protectedIn = (parsed) => touched(parsed).filter((p) => isAgentConfig(p));
export const gitIn = (parsed) => touched(parsed).filter((p) => isGitPath(p));
export const diffstat = (parsed) => parsed.files.map((f) => `${f.path}  +${f.plus} −${f.minus}${f.status !== 'modify' ? ` (${f.status})` : ''}`).join('\n');
export const summary = (parsed) => `${parsed.files.length} file${parsed.files.length === 1 ? '' : 's'}, +${parsed.plus} −${parsed.minus}`;

// ---- store ----
const SAFE = /^[a-zA-Z0-9._-]{1,40}$/;
const listFile = (chat, home) => path.join(home, 'chats', `${chat}.patches.json`);
const diffFile = (chat, id, home) => path.join(home, 'chats', `${chat}.patches`, `${id}.diff`);
const atomic = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); const tmp = `${f}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`; fs.writeFileSync(tmp, text, { mode: 0o600 }); fs.renameSync(tmp, f); };
export function loadPatches(chat, home = defaultHome()) { if (!SAFE.test(String(chat))) return []; try { const l = JSON.parse(fs.readFileSync(listFile(chat, home), 'utf8')); return Array.isArray(l) ? l : []; } catch { return []; } }
export function savePatch(chat, entry, text, home = defaultHome()) {
  if (!SAFE.test(String(chat)) || !SAFE.test(String(entry.id))) throw new Error('invalid id');
  atomic(diffFile(chat, entry.id, home), text);
  atomic(listFile(chat, home), JSON.stringify([...loadPatches(chat, home).filter((p) => p.id !== entry.id), entry].slice(-100)));
}
export function updatePatch(chat, id, fields, home = defaultHome()) { atomic(listFile(chat, home), JSON.stringify(loadPatches(chat, home).map((p) => (p.id === id ? { ...p, ...fields } : p)))); }
export function readPatchText(chat, id, home = defaultHome()) { try { return fs.readFileSync(diffFile(chat, id, home), 'utf8'); } catch { return null; } }

// ---- apply ----
// SLOPSTREAM_GIT lets a test substitute a wrapper (a .js file, or a program) that records its arguments. Hooks are switched off whatever the repository says.
const NO_HOOKS = ['-c', `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`];
const git = (args, cwd) => {
  const custom = process.env.SLOPSTREAM_GIT; // a .js file is run with node, so a test wrapper works the same on Windows
  const [file, pre] = custom && /\.m?c?js$/.test(custom) ? [process.execPath, [custom]] : [custom || 'git', []];
  return spawnSync(file, [...pre, ...NO_HOOKS, ...args], { cwd, encoding: 'utf8', timeout: 60000, shell: false });
};
export function repoTop(cwd) { const r = git(['rev-parse', '--show-toplevel'], cwd); return r.status === 0 ? r.stdout.trim() : null; }
export function checkApply(patchFile, cwd) { const r = git(['apply', '--check', '--', patchFile], cwd); return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}`.trim() }; }
export function runApply(patchFile, cwd) { const r = git(['apply', '--', patchFile], cwd); return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}`.trim() }; }
