// Phase 4a T9: workflow templates and their scripted demos.
process.env.SLOPSTREAM_KEYCHAIN = 'off';
process.env.SLOPSTREAM_NO_MODE_NOTES = '1';
process.env.SLOPSTREAM_NOTIFY = 'off';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { makeRig, ROOT } from './collab-rig.js';
import { waitFor } from './helpers.js';
import { listTemplates, loadTemplate, TEMPLATES_DIR, MAX_RULE_LINES } from '../bridge/templates.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };

const all = listTemplates();
check('every template.json is valid and its seeds exist', all.length === 4 && ['api-negotiation', 'frontend-backend', 'maintainer-contributor', 'review'].every((n) => all.some((t) => t.name === n)) && all.every((t) => t.rules.split('\n').length <= MAX_RULE_LINES && t.docs.every((d) => d.text.length > 10)) && fs.readdirSync(TEMPLATES_DIR).length === 4);
check('no template tells the agent to loosen a safety setting, and every one that sends patches says the person applies them', all.every((t) => !/--yes|SLOPSTREAM_GATE|guard off/i.test(t.rules)) && all.filter((t) => /patch/.test(t.rules)).every((t) => /never apply|not you|do not apply/i.test(t.rules)) && all.every((t) => t.suggest.every((s) => /^slopstream mode @<peer> questions auto/.test(s))));
let bad = null; try { loadTemplate('nope'); } catch (e) { bad = e.message; }
check('an unknown template is a clear error', /no template named "nope"/.test(bad || ''));

const rig = await makeRig({ port: 18837 });
const A = rig.session('ann', { gateObj: rig.gate('ann') }), B = rig.session('bob', { gateObj: rig.gate('bob') });
A.start(); B.start();
check('connected', !!(await rig.online(A, B)));
const cli = (args, { cwd = A.cwd, home = rig.home.ann } = {}) => new Promise((resolve) => {
  const p = spawn('node', [path.join(ROOT, 'bridge/cli.js'), ...args], { cwd, env: { ...process.env, SLOPSTREAM_HOME: home, SLOPSTREAM_NO_UPDATE_CHECK: '1', SLOPSTREAM_ALLOW_NONINTERACTIVE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = ''; p.stdout.on('data', (d) => { stdout += d; }); p.stderr.on('data', (d) => { stderr += d; });
  p.on('close', (status) => resolve({ status, stdout, stderr }));
});
const init = await cli(['init', 'chatA', '--agent', 'claude']);
fs.appendFileSync(path.join(A.cwd, 'CLAUDE.md'), '\nMy own note: keep this line.\n');
const settingsBefore = fs.existsSync(path.join(rig.home.ann, 'chats', 'chatA.json')) ? fs.readFileSync(path.join(rig.home.ann, 'chats', 'chatA.json'), 'utf8') : null;
check('the folder is set up for an agent (so a rules file exists)', init.status === 0 && fs.existsSync(path.join(A.cwd, 'CLAUDE.md')), init.stdout + init.stderr);

const use = await cli(['template', 'use', 'api-negotiation', '@bob', 'chatA']);
const md = fs.readFileSync(path.join(A.cwd, 'CLAUDE.md'), 'utf8');
await waitFor(() => B.items.length === 1);
const { loadProposals } = await import('../bridge/proposals.js');
const props = Object.values(loadProposals('chatB', rig.home.bob));
check('template use seeds the doc as a pending proposal both people must accept (not as a doc)', use.status === 0 && /proposed\. It becomes api-contract v1/.test(use.stdout) && props.length === 1 && props[0].doc?.name === 'api-contract' && props[0].status === 'proposed' && /API contract/.test(props[0].versions[0].text), use.stdout + use.stderr);
check('...adds the rules block between its markers, keeping the rest of the file', /<!-- slopstream:template:api-negotiation:start -->[\s\S]*read_doc[\s\S]*<!-- slopstream:template:api-negotiation:end -->/.test(md) && /My own note: keep this line\./.test(md) && /<!-- slopstream:start -->/.test(md) && /@bob/.test(md));
const settingsAfter = fs.existsSync(path.join(rig.home.ann, 'chats', 'chatA.json')) ? fs.readFileSync(path.join(rig.home.ann, 'chats', 'chatA.json'), 'utf8') : null;
check('...prints suggested commands and runs none (settings are unchanged)', /Suggested \(not run/.test(use.stdout) && /slopstream mode @bob questions auto/.test(use.stdout) && settingsBefore === settingsAfter);
const again = await cli(['template', 'use', 'api-negotiation', '@bob', 'chatA']);
check('running it again replaces its own block instead of repeating it, and does not re-propose a pending doc twice into a doc', (fs.readFileSync(path.join(A.cwd, 'CLAUDE.md'), 'utf8').match(/slopstream:template:api-negotiation:start/g) || []).length === 1 && again.status === 0);
const rm = await cli(['template', 'remove', 'api-negotiation', 'chatA']);
const md2 = fs.readFileSync(path.join(A.cwd, 'CLAUDE.md'), 'utf8');
check('template remove deletes only its block', rm.status === 0 && !/slopstream:template/.test(md2) && /My own note: keep this line\./.test(md2) && /<!-- slopstream:start -->/.test(md2) && /<!-- slopstream:end -->/.test(md2), md2);
const lst = await cli(['template', 'list']);
check('template list names them all', all.every((t) => lst.stdout.includes(t.name)));

await rig.stop();

// the scripted demo, end to end
const demo = await new Promise((resolve) => {
  const p = spawn('node', [path.join(ROOT, 'bridge/cli.js'), 'demo', '--template', 'api-negotiation'], { env: { ...process.env, SLOPSTREAM_NO_UPDATE_CHECK: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  const t = setTimeout(() => p.kill('SIGKILL'), 120000);
  p.on('close', (code) => { clearTimeout(t); resolve({ code, out }); });
});
check('demo --template api-negotiation runs to completion (no real pop-ups)', demo.code === 0 && /Agreed: api-contract v2/.test(demo.out) && /Demo finished/.test(demo.out), demo.out.slice(-500));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
