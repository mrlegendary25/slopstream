// The autonomy model (2C): modes, the read-only responder, automatic answers, proposals, action requests. Own relay, real bridges.
process.env.SLOPSTREAM_KEYCHAIN = 'off';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bridge/cli.js');
const TMP = fs.mkdtempSync(path.join(process.env.TEST_TMP || os.tmpdir(), 'ss-auto-'));
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 8000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(50); } return null; }

// ---- T20: modes (no relay needed) ----
{
  const home = path.join(TMP, 'modes-home'); fs.mkdirSync(home, { recursive: true });
  const cli = (a, extra = {}) => { const r = spawnSync('node', [CLI, ...a], { cwd: TMP, env: { ...process.env, SLOPSTREAM_HOME: home, SLOPSTREAM_NO_UPDATE_CHECK: '1', ...extra }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }; };
  const human = { SLOPSTREAM_ALLOW_NONINTERACTIVE: '1', SLOPSTREAM_CLAUDE_BIN: process.execPath }; // `node --version` stands in for an installed agent
  const file = path.join(home, 'chats', 'proj.json');
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8'));

  const shown = cli(['mode', 'proj']);
  check('mode with no changes prints the defaults', shown.code === 0 && /questions approve, up to 4 turns, 30 automatic answers a day, 30 code lines, quiet hours none/.test(shown.out), shown.out);
  const t1 = cli(['mode', 'proj', '@bob', 'questions', 'off']);
  check('tightening works without a terminal (approve -> off)', t1.code === 0 && saved().peers.bob.questions === 'off', t1.out);
  const t2 = cli(['mode', 'proj', '@bob', '--turns', '2', '--budget', '5', '--snippet-lines', '10', '--quiet', '22:00-08:00']);
  check('tightening every limit works without a terminal', t2.code === 0 && JSON.stringify(saved().peers.bob) === JSON.stringify({ questions: 'off', maxTurns: 2, dailyBudget: 5, snippetLines: 10, quietHours: '22:00-08:00' }), t2.out + JSON.stringify(saved().peers));
  const l1 = cli(['mode', 'proj', '@bob', 'questions', 'approve']);
  check('loosening without a terminal is refused, and nothing changes', l1.code === 1 && /must be typed by a person/.test(l1.out) && saved().peers.bob.questions === 'off', l1.out);
  for (const a of [['questions', 'auto'], ['--turns', '9'], ['--budget', '50'], ['--snippet-lines', '40'], ['--quiet', 'none'], ['guard', 'off']]) {
    if (a[0] === 'guard') { cli(['mode', 'proj', 'guard', 'on']); }
    check(`loosening ${a.join(' ')} needs a terminal`, cli(['mode', 'proj', '@bob', ...a], { SLOPSTREAM_CLAUDE_BIN: process.execPath }).code === 1);
  }
  const l2 = cli(['mode', 'proj', '@bob', 'questions', 'auto'], human);
  check('a person at a terminal can loosen (auto, with an agent installed)', l2.code === 0 && saved().peers.bob.questions === 'auto', l2.out);
  check('modes are per person: others keep the defaults', JSON.stringify(saved().default || {}) === '{}' && /everyone else\s+questions approve/.test(cli(['mode', 'proj']).out) && /@bob\s+questions auto/.test(cli(['mode', 'proj']).out));
  const d1 = cli(['mode', 'proj', 'questions', 'off']);
  check('the chat default can be set too (tightening)', d1.code === 0 && saved().default.questions === 'off');
  for (const [a, re] of [[['questions', 'sometimes'], /questions must be one of: off, approve, auto/], [['--turns', '0'], /--turns must be a whole number from 1 to 50/], [['--turns', 'x'], /--turns must be a whole number/], [['--budget', '-1'], /--budget must be a whole number from 0 to 500/], [['--quiet', '25:00-08:00'], /--quiet must look like 22:00-08:00/], [['guard', 'maybe'], /guard must be on or off/], [['frobnicate'], /don't know what "frobnicate" means/]]) {
    const r = cli(['mode', 'proj', '@bob', ...a], human);
    check(`invalid value rejected with a clear message: ${a.join(' ')}`, r.code === 1 && re.test(r.out), r.out);
  }
  const noAgent = cli(['mode', 'proj', '@carl', 'questions', 'auto'], { ...human, SLOPSTREAM_CLAUDE_BIN: path.join(TMP, 'no-such-claude'), SLOPSTREAM_CODEX_BIN: path.join(TMP, 'no-such-codex') });
  check('auto is refused without a responder', noAgent.code === 1 && /Automatic answers need Claude Code or Codex installed/.test(noAgent.out) && !(fs.existsSync(file) && saved().peers.carl), noAgent.out);
  fs.writeFileSync(path.join(home, 'chats', 'damaged.json'), '{"peers":{"x":{"questions":"bogus","maxTurns":9999}}}');
  const dm = cli(['mode', 'damaged']);
  check('a damaged settings file falls back to defaults field by field', dm.code === 0 && /@x\s+questions approve, up to 4 turns/.test(dm.out), dm.out);
}

console.log(`\n${pass} passed, ${fail} failed`);
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
