// The adapter registry: every manifest is valid, every adapter folder is complete, an unknown agent is a clear fatal error, and each adapter's own tests pass.
process.env.SLOPSTREAM_KEYCHAIN = 'off';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ADAPTERS, listAdapters, getAdapter } from '../bridge/adapters/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'bridge/adapters');
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };

const INBOUND = ['push', 'queue', 'hook', 'inbox', 'notify'];
const problems = [];
for (const a of listAdapters()) {
  const m = a.manifest || {};
  const bad = (why) => problems.push(`${a.id}: ${why}`);
  if (!/^[a-z0-9-]{1,17}$/.test(a.id || '')) bad('id must be 1-17 characters of [a-z0-9-] (it is sent with "-c2" inside 20)');
  if (ADAPTERS[a.id] !== a) bad('registry key differs from id');
  if (!a.name || !a.homepage) bad('name and homepage are required');
  if (!['supported', 'experimental'].includes(m.level)) bad('level');
  if (!Array.isArray(m.inbound) || !m.inbound.length || !m.inbound.every(x => INBOUND.includes(x))) bad('inbound');
  if (!['agent', 'native'].includes(m.approval)) bad('approval');
  if (![null, 'hook'].includes(m.guard)) bad('guard');
  if (!['hook', 'tool'].includes(m.digest)) bad('digest');
  if (typeof m.responder !== 'boolean') bad('responder');
  if (!['folder', 'global'].includes(m.scope)) bad('scope');
  if (!Array.isArray(m.configFiles)) bad('configFiles');
  if (m.rulesFile !== null && typeof m.rulesFile !== 'string') bad('rulesFile');
  for (const fn of ['detect', 'install', 'uninstall', 'inspect', 'checks', 'instructions', 'startCommand']) if (typeof a[fn] !== 'function') bad(`missing ${fn}()`);
  if (m.guard === 'hook' && !a.hooks?.safeTools) bad('guard: "hook" needs hooks.safeTools');
  if (m.inbound.includes('push') && typeof a.deliver !== 'function' && !a.mcpCapabilities) bad('push needs deliver() or an MCP capability');
  if (m.inbound.includes('queue') && typeof a.deliver !== 'function') bad('queue needs deliver()');
  if (m.responder && !a.responder) bad('responder: true needs a responder block');
  if (m.level === 'supported' && m.testedVersion === undefined) bad('supported needs testedVersion (null if not installed here)');
  for (const f of ['index.js', 'RESEARCH.md', 'conformance.js', 'test.js']) if (!fs.existsSync(path.join(DIR, a.id, f))) bad(`folder is missing ${f}`);
  const r = fs.existsSync(path.join(DIR, a.id, 'RESEARCH.md')) ? fs.readFileSync(path.join(DIR, a.id, 'RESEARCH.md'), 'utf8') : '';
  if (!/Checked/i.test(r)) bad('RESEARCH.md must say what was checked, with a version and date');
}
check('registry: manifests valid; every adapter folder complete', problems.length === 0, problems.join(' | '));
check('registry: the folders on disk are exactly the registered adapters (templates start with _)', JSON.stringify(fs.readdirSync(DIR, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('_')).map(e => e.name).sort()) === JSON.stringify(Object.keys(ADAPTERS).sort()));
check('registry: getAdapter is exact (no prototype names)', getAdapter('claude')?.id === 'claude' && getAdapter('constructor') === null && getAdapter('nope') === null);

const bad = spawnSync('node', [path.join(ROOT, 'bridge/server.js')], { env: { ...process.env, SLOPSTREAM_AGENT: 'nope', SLOPSTREAM_HOME: path.join(ROOT, 'no-such-home') }, encoding: 'utf8', timeout: 15000 });
check('unknown agent id is a clear fatal error that lists the valid ids', bad.status === 1 && /unknown agent "nope"/.test(bad.stderr) && /claude, codex, generic/.test(bad.stderr), bad.stderr);

for (const a of listAdapters()) {
  const r = spawnSync('node', [path.join(DIR, a.id, 'test.js')], { encoding: 'utf8', timeout: 60000 });
  check(`adapter tests pass: ${a.id}`, r.status === 0, r.stdout + r.stderr);
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
