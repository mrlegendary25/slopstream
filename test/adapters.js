// The adapter registry: every manifest is valid, every adapter folder is complete, an unknown agent is a clear fatal error, and each adapter's own tests pass.
process.env.SLOPSTREAM_KEYCHAIN = 'off';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { initNotes, agentRows } from '../bridge/agents.js';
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
  if (typeof m.files !== 'boolean') bad('files');
  if (!fs.readFileSync(path.join(DIR, a.id, 'RESEARCH.md'), 'utf8').includes(`**\`files: ${m.files}\`.**`)) bad('RESEARCH.md does not back up the files value');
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
check('unknown agent id is a clear fatal error that lists the valid ids', bad.status === 1 && /unknown agent "nope"/.test(bad.stderr) && bad.stderr.includes(`Valid agents: ${listAdapters().map(a => a.id).join(', ')}`), bad.stderr);

check('docs/agents.md is up to date with the manifests and conformance results (run: node scripts/agents-matrix.js)', spawnSync('node', [path.join(ROOT, 'scripts/agents-matrix.js'), '--check'], { encoding: 'utf8' }).status === 0);
check('every adapter folder has a CODEOWNERS line', listAdapters().every(a => fs.readFileSync(path.join(ROOT, '.github/CODEOWNERS'), 'utf8').includes(`/bridge/adapters/${a.id}/`)));
check('every adapter that links a ./agents/<id> page has one', ['human','antigravity','cursor','opencode','copilot','claude-desktop'].every(i => fs.existsSync(path.join(ROOT, `docs/agents/${i}.md`))) && fs.existsSync(path.join(ROOT, 'docs/agents/writing-an-adapter.md')));
check('the template folder exists and is not registered', fs.existsSync(path.join(DIR, '_template/index.js')) && !Object.keys(ADAPTERS).some(k => k.startsWith('_')));

// ---- the CLI through the registry ----
const CLI = path.join(ROOT, 'bridge/cli.js');
const cliEnv = { ...process.env, SLOPSTREAM_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'ss-adh-')), SLOPSTREAM_ALLOW_NONINTERACTIVE: '1', SLOPSTREAM_NO_UPDATE_CHECK: '1' };
const cli = (cwd, ...a) => spawnSync('node', [CLI, ...a], { cwd, env: cliEnv, encoding: 'utf8' });
const ag = cli(ROOT, 'agents');
check('agents lists every adapter', listAdapters().every(a => ag.stdout.includes(a.name)) && /Level/.test(ag.stdout) && agentRows().length === listAdapters().length, ag.stdout);
check('agents --json is one row per adapter', JSON.parse(cli(ROOT, 'agents', '--json').stdout).map(r => r.id).join() === listAdapters().map(a => a.id).join());
const snapDir = (d) => { const o = {}; const walk = (p) => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); if (e.isDirectory()) { o[path.relative(d, f) + '/'] = 1; walk(f); } else o[path.relative(d, f)] = fs.readFileSync(f, 'utf8'); } }; walk(d); return JSON.stringify(o); };
for (const id of ['claude', 'codex']) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `ss-un-${id}-`));
  fs.writeFileSync(path.join(d, id === 'claude' ? 'CLAUDE.md' : 'AGENTS.md'), '# Notes\n\nMy own text.\n');
  const before = snapDir(d);
  const i1 = cli(d, 'init', 'proj', '--agent', id);
  const i2 = cli(d, 'init', 'proj', '--agent', id);
  const after = snapDir(d);
  cli(d, 'init', 'proj', '--agent', id);
  check(`init and doctor through the registry: ${id} init works, twice gives the same files, doctor sees the folder`, i1.status === 0 && i2.status === 0 && snapDir(d) === after && /folder is set up for/.test(JSON.parse(cli(d, 'doctor', '--json').stdout || '[]').find?.(c => c.id === 'folder')?.msg || ''), i1.stdout + i1.stderr);
  const u = cli(d, 'uninit', '--agent', id);
  check(`uninit removes exactly what init wrote (${id}, byte-compare)`, u.status === 0 && snapDir(d) === before, snapDir(d) + u.stdout + u.stderr);
  fs.rmSync(d, { recursive: true, force: true });
}
check('init with an unknown agent is a clear error', /unknown agent "nope"/.test(cli(ROOT, 'uninit', '--agent', 'nope').stderr + cli(ROOT, 'uninit', '--agent', 'nope').stdout));
const exp = initNotes(getAdapter('generic'), { env: {}, platform: 'linux' });
check('init: experimental agents get the level warning, and Linux without a gate command is flagged (a warning for codex and generic, as before)', exp.warnings.some(w => /experimental/.test(w)) && exp.warnings.some(w => /Linux/.test(w)) && !exp.refuse);
const fake = { id: 'newagent', name: 'New', manifest: { level: 'supported', approval: 'native' } };
check('init: a new adapter that needs pop-ups is refused on Linux unless SLOPSTREAM_GATE_CMD is set', /SLOPSTREAM_GATE_CMD/.test(initNotes(fake, { env: {}, platform: 'linux' }).refuse) && !initNotes(fake, { env: { SLOPSTREAM_GATE_CMD: 'x' }, platform: 'linux' }).refuse && !initNotes(fake, { env: {}, platform: 'darwin' }).refuse);
fs.rmSync(cliEnv.SLOPSTREAM_HOME, { recursive: true, force: true });

for (const a of listAdapters()) {
  const r = spawnSync('node', [path.join(DIR, a.id, 'test.js')], { encoding: 'utf8', timeout: 60000 });
  check(`adapter tests pass: ${a.id}`, r.status === 0, r.stdout + r.stderr);
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
