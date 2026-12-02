// Shared by the nightly vendor checks (test/vendors/<id>.js). Each check installs our adapter into a throwaway folder, with a throwaway HOME so the agent's own
// settings are never touched, then asks the agent's own CLI whether it accepts what we wrote. No model is called and no API key is needed (decision G9).
// Output: one JSON object on stdout { id, version, testedVersion, ok, skipped, checks: [{ name, ok, optional, detail }] }. Exit 0 = all required checks pass, 1 = one failed, 2 = the agent is not installed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { getAdapter } from '../../bridge/adapters/index.js';
import { defaultRun } from '../../bridge/adapters/util.js';
import { resolveWindowsBin } from '../../bridge/winbin.js';

export const REAL_HOME = os.homedir();
// Runs a command with our own cwd and environment. On Windows an npm-installed agent is a .cmd shim: run the script it wraps instead (bridge/winbin.js).
export const sh = (cmd, args, { cwd, env = {}, timeout = 60000 } = {}) => {
  let file = cmd, pre = [];
  if (process.platform === 'win32') { const w = resolveWindowsBin(cmd); if (w) { file = w.file; pre = w.args; } }
  const res = spawnSync(file, [...pre, ...args], { cwd, env: { ...process.env, ...env }, encoding: 'utf8', timeout });
  return { code: res.status, out: `${res.stdout || ''}${res.stderr || ''}`, error: res.error };
};

export function sandbox(adapterId, chat = 'vendorcheck') {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `ss-vendor-${adapterId}-`));
  const folder = path.join(tmp, 'folder'), home = path.join(tmp, 'home'), shHome = path.join(tmp, 'slopstream-home');
  fs.mkdirSync(folder); fs.mkdirSync(home); fs.mkdirSync(shHome);
  const adapter = getAdapter(adapterId);
  const written = adapter.install({ chat, cwd: folder, home: { SLOPSTREAM_HOME: shHome }, env: process.env });
  // HOME and the XDG folders point at the throwaway home: the agent writes its own state there, not into yours.
  const env = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local', 'share'), XDG_STATE_HOME: path.join(home, '.local', 'state'), XDG_CACHE_HOME: path.join(home, '.cache'), SLOPSTREAM_HOME: shHome, SLOPSTREAM_NOTIFY: 'off', SLOPSTREAM_NO_UPDATE_CHECK: '1' };
  return { tmp, folder, home, shHome, env, adapter, written, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

// Runs the checks and prints the result. `bin` is the agent's command (null = not installed).
export async function runVendor({ id, bin, checks, version }) {
  const adapter = getAdapter(id);
  const result = { id, name: adapter.name, version: version || null, testedVersion: adapter.manifest.testedVersion, ok: true, skipped: false, checks: [] };
  if (process.env.INSTALL_OUTCOME === 'failure') result.installFailed = true; // set by the workflow: the install step itself failed, so this is our CI, not a vendor break
  if (!bin) {
    const probe = sh(process.env[`SLOPSTREAM_${id.toUpperCase().replace(/-/g, '_')}_BIN`] || id, ['--version'], { timeout: 20000 }); // say why, not only that
    const why = probe.error ? probe.error.message : `\`--version\` exited ${probe.code}: ${probe.out.trim().slice(0, 160)}`;
    result.skipped = true; result.ok = false; result.checks.push({ name: 'agent is installed', ok: false, detail: `${adapter.name} was not found or did not run (${why}). Set SLOPSTREAM_${id.toUpperCase().replace(/-/g, '_')}_BIN, or install it` });
    console.log(JSON.stringify(result, null, 2)); process.exit(2);
  }
  const sb = sandbox(id);
  try {
    for (const [name, optional, fn] of checks) {
      let ok = false, detail = '';
      try { const r = await fn(sb); ok = !!r.ok; detail = r.detail || ''; } catch (e) { detail = `threw: ${e.message}`; }
      result.checks.push({ name, ok, ...(optional ? { optional: true } : {}), detail: String(detail).slice(0, 400) });
      if (!ok && !optional) result.ok = false;
    }
  } finally { sb.cleanup(); }
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

export const detected = (id, env = process.env) => getAdapter(id).detect({ run: defaultRun, env, cwd: process.cwd() }).version;
