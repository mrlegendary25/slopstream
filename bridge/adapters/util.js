// Helpers every adapter shares. Kept free of the bridge's heavy modules (no ws, no MCP SDK, no keychain), because hook.js loads adapters on every tool call.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { resolveWindowsBin } from '../winbin.js';

const BRIDGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SERVER_PATH = path.join(BRIDGE, 'server.js');
export const CLI_PATH = path.join(BRIDGE, 'cli.js');
export const HOOK_PATH = path.join(BRIDGE, 'hook.js');
export const START = '<!-- slopstream:start -->';
export const END = '<!-- slopstream:end -->';
export const TOML_START = '# slopstream:start';
export const TOML_END = '# slopstream:end';
export const shq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
export const tomlStr = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

export const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

// Adds or replaces the marked rules block in a Markdown file; everything outside the markers is left alone.
export function upsertBlock(file, block) {
  let md = ''; try { md = fs.readFileSync(file, 'utf8'); } catch { /* new file */ }
  const re = new RegExp(`${START}[\\s\\S]*?${END}\\n?`);
  const next = re.test(md) ? md.replace(re, block) : (md ? md.replace(/\n*$/, '\n\n') : '') + block;
  fs.writeFileSync(file, next);
}
// Removes the marked block. A file that held nothing else is deleted; otherwise the text around it is kept.
export function removeBlock(file) {
  const md = readText(file);
  if (md === null || !md.includes(START)) return false;
  const rest = md.replace(new RegExp(`\\n*${START}[\\s\\S]*?${END}\\n?`), '\n');
  if (!rest.trim()) fs.rmSync(file); else fs.writeFileSync(file, rest.replace(/\n+$/, '\n'));
  return true;
}
// Removes an empty folder an install created; never a folder that still holds something.
export function rmdirIfEmpty(dir) { try { fs.rmdirSync(dir); } catch { /* not empty, or gone */ } }

// Remove [prefix] and [prefix.*] tables (e.g. [mcp_servers.slopstream] and [mcp_servers.slopstream.env]).
export function removeTomlTables(text, prefix) {
  const out = []; let skipping = false;
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*\[{1,2}\s*([^\]]+?)\s*\]{1,2}\s*(#.*)?$/);
    if (m) skipping = m[1] === prefix || m[1].startsWith(prefix + '.');
    if (!skipping) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

// ---- finding an agent on this machine ----
// run(cmd, args) -> { status, stdout, stderr }, injectable for tests.
// On Windows an npm-installed agent is a .cmd shim, which spawnSync can't run directly: run the script it wraps instead.
export const defaultRun = (cmd, args) => {
  if (process.platform === 'win32') { const r = resolveWindowsBin(cmd); if (r) return spawnSync(r.file, [...r.args, ...args], { encoding: 'utf8', timeout: 8000 }); }
  return spawnSync(cmd, args, { encoding: 'utf8', timeout: 8000 });
};
export function ver(cmd, run = defaultRun) {
  try {
    const r = run(cmd, ['--version']);
    if (!r || r.error || r.status !== 0) return null;
    const m = (r.stdout || r.stderr || '').match(/(\d+)\.(\d+)\.(\d+)/);
    return m ? { text: m[0], parts: [+m[1], +m[2], +m[3]] } : { text: '(version unknown)', parts: null };
  } catch { return null; }
}
export const atLeast = (parts, min) => { if (!parts) return true; for (let i = 0; i < 3; i++) { if (parts[i] !== min[i]) return parts[i] > min[i]; } return true; };
// SLOPSTREAM_CLAUDE_BIN / SLOPSTREAM_CODEX_BIN: full path to the binary, for installs that are not on PATH (and for tests).
export const binFor = (name, env = process.env) => env[`SLOPSTREAM_${name.toUpperCase().replace(/-/g, '_')}_BIN`] || name;
export const has = (cwd, f) => fs.existsSync(path.join(cwd, f));
