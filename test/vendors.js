// The nightly vendor checks (test/vendors/<id>.js) and the issue reporter (scripts/vendor-report.js), run against FAKE agents and a FAKE `gh`, so their logic is covered
// without installing anything or touching GitHub. (The real checks run in .github/workflows/vendors.yml.) Skipped on Windows: the fakes are shell-style scripts.
process.env.SLOPSTREAM_KEYCHAIN = 'off';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
if (process.platform === 'win32') { console.log('skipped on Windows (the fake agents are POSIX scripts)'); console.log('\n0 passed, 0 failed'); process.exit(0); }

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-vendors-'));
const fake = (name, body) => { const f = path.join(TMP, name); fs.writeFileSync(f, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 }); return f; };
const run = (id, env) => { const r = spawnSync('node', [path.join(ROOT, 'test/vendors', `${id}.js`)], { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 120000 }); let j = null; try { j = JSON.parse(r.stdout); } catch { /* checked below */ } return { code: r.status, j, raw: r.stdout + r.stderr }; };
const failed = (r) => (r.j?.checks || []).filter((c) => !c.ok && !c.optional).map((c) => c.name);

// ---- fake agents that behave like the real ones did when these checks were written ----
const claude = (mcpLine) => fake('claude', `const a=process.argv.slice(2);if(a[0]==='--version')console.log('2.1.326 (Claude Code)');else if(a[0]==='mcp'&&a[1]==='list'){console.log('Checking MCP server health…\\n');console.log(${JSON.stringify(mcpLine)});}`);
let r = run('claude', { SLOPSTREAM_CLAUDE_BIN: claude('slopstream: node /x/server.js - ⏸ Pending approval (run `claude` to approve)') });
check('claude: a pending-approval server is accepted', r.code === 0 && r.j.ok && r.j.version === '2.1.326', r.raw);
r = run('claude', { SLOPSTREAM_CLAUDE_BIN: claude('slopstream: node /x/server.js - ✗ Failed to connect') });
check('claude: a server that fails to connect is a failure, named', r.code === 1 && failed(r).some((n) => /mcp list/.test(n)), r.raw);

const opencode = (shape) => fake('opencode', `const fs=require('fs'),a=process.argv.slice(2);
if(a[0]==='--version')console.log('opencode v2.4.3');
else if(a[0]==='debug'&&a[1]==='config'){const p=process.cwd()+'/opencode.json';console.log(JSON.stringify([{type:'directory',path:'/x'},{type:'document',path:p,info:JSON.parse(fs.readFileSync(p,'utf8'))}]));}
else if(a[0]==='mcp'&&a[1]==='add'){fs.writeFileSync(process.cwd()+'/opencode.json',JSON.stringify(${shape}));console.log('MCP server "probe" added');}`);
const v2 = "{mcp:{servers:{probe:{type:'local',command:['node','/x'],environment:{A:'1'}}}}}";
r = run('opencode', { SLOPSTREAM_OPENCODE_BIN: opencode(v2) });
check('opencode: our config parses and matches what `mcp add` writes', r.code === 0 && r.j.ok, r.raw);
r = run('opencode', { SLOPSTREAM_OPENCODE_BIN: opencode("{mcp:{servers:{probe:{kind:'stdio',cmd:'node',env:{A:'1'}}}}}") });
check('opencode: a changed `mcp add` shape is caught as drift', r.code === 1 && failed(r).some((n) => /drift/.test(n)), r.raw);

const cursor = (tools) => fake('cursor-agent', `const fs=require('fs'),a=process.argv.slice(2),f=process.cwd()+'/.enabled';
if(a[0]==='--version')console.log('2026.11.22-abc');
else if(a[0]==='mcp'&&a[1]==='enable'){fs.writeFileSync(f,'1');console.log('Enabled');}
else if(a[0]==='mcp'&&a[1]==='list')console.log(fs.existsSync(f)?'slopstream: ready':'slopstream: not loaded (needs approval)');
else if(a[0]==='mcp'&&a[1]==='list-tools')console.log(${JSON.stringify(tools)});`);
r = run('cursor', { SLOPSTREAM_CURSOR_BIN: cursor('Tools for slopstream (3):\n- check_inbox ()\n- link_status ()\n- send_message (text)') });
check('cursor: approval flow and the three tools are checked', r.code === 0 && r.j.ok && r.j.version === '2026.11.22', r.raw);
r = run('cursor', { SLOPSTREAM_CURSOR_BIN: cursor('Tools for slopstream (1):\n- link_status ()') });
check('cursor: a missing tool fails the check', r.code === 1 && failed(r).some((n) => /lists check_inbox/.test(n)), r.raw);

const agy = (writeHook) => fake('agy', `const fs=require('fs'),a=process.argv.slice(2);
if(a[0]==='--version')console.log('1.5.20');
else if(a[0]==='mcp')console.log('No MCP servers configured.');
else if(a.includes('--output-format')){const d=process.env.HOME+'/.gemini/antigravity-cli/log';fs.mkdirSync(d,{recursive:true});fs.writeFileSync(d+'/cli-test.log',${writeHook ? "'I1 hooks_manager.go:54] loaded 1 named hooks from 1 hooks.json file(s)\\n'" : "'I1 loaded 0 named hooks from 0 hooks.json file(s)\\n'"});console.log('{"status":"ERROR"}');}`);
r = run('antigravity', { SLOPSTREAM_ANTIGRAVITY_BIN: agy(true) });
check('antigravity: hooks being loaded is read from the log', r.code === 0 && r.j.ok, r.raw);
r = run('antigravity', { SLOPSTREAM_ANTIGRAVITY_BIN: agy(false) });
check('antigravity: hooks not loaded fails the check', r.code === 1 && failed(r).some((n) => /hooks/.test(n)), r.raw);

const codex = fake('codex', "const a=process.argv.slice(2);if(a[0]==='--version')console.log('codex-cli 0.172.0');else{console.error('unknown subcommand');process.exit(2);}");
r = run('codex', { SLOPSTREAM_CODEX_BIN: codex });
check('codex: an unsupported `mcp list` is advisory, not a failure', r.code === 0 && r.j.ok && r.j.checks.some((c) => c.optional && !c.ok), r.raw);
r = run('codex', { SLOPSTREAM_CODEX_BIN: path.join(TMP, 'no-such-codex') });
check('an agent that is not installed exits 2 and says so', r.code === 2 && r.j.skipped === true, r.raw);

// ---- the reporter, with a fake gh ----
const ghLog = path.join(TMP, 'gh.log'), ghState = path.join(TMP, 'gh-open.json'), ghComments = path.join(TMP, 'gh-comments.json');
const ghBin = fake('gh', `const fs=require('fs'),a=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(ghLog)},JSON.stringify(a)+'\\n');
if(a[0]==='issue'&&a[1]==='list')console.log(fs.existsSync(${JSON.stringify(ghState)})?fs.readFileSync(${JSON.stringify(ghState)},'utf8'):'[]');
else if(a[0]==='issue'&&a[1]==='view')console.log(fs.existsSync(${JSON.stringify(ghComments)})?fs.readFileSync(${JSON.stringify(ghComments)},'utf8'):'{"body":"x","comments":[]}');`);
const results = path.join(TMP, 'results'); const put = (n, o) => { fs.mkdirSync(path.join(results, n), { recursive: true }); fs.writeFileSync(path.join(results, n, 'result.json'), JSON.stringify(o)); };
const rep = (env = {}) => { fs.rmSync(ghLog, { force: true }); const x = spawnSync('node', [path.join(ROOT, 'scripts/vendor-report.js'), results], { env: { ...process.env, GH: ghBin, GITHUB_STEP_SUMMARY: path.join(TMP, 'summary.md'), ...env }, encoding: 'utf8' }); const calls = fs.existsSync(ghLog) ? fs.readFileSync(ghLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []; return { code: x.status, calls, raw: x.stdout + x.stderr }; };
const res = (ok, version = '1.0.0') => ({ id: 'opencode', name: 'OpenCode', version, testedVersion: '2.4.3', ok, skipped: false, checks: [{ name: 'config parses', ok, detail: ok ? 'fine' : 'cannot parse' }] });

put('vendor-opencode-ubuntu-latest', res(false, '2.9.0'));
let x = rep();
check('a failing agent opens one issue labelled vendor-break, with the check named', x.code === 1 && x.calls.some((c) => c[0] === 'issue' && c[1] === 'create' && c.includes('vendor-break') && /Vendor check failing: OpenCode 2\.9\.0/.test(c[c.indexOf('--title') + 1]) && /config parses/.test(c[c.indexOf('--body') + 1])), JSON.stringify(x.calls));
check('the label is created first (and a failure to create it is harmless)', x.calls.some((c) => c[0] === 'label' && c[1] === 'create' && c.includes('vendor-break')));
check('the summary table lists the version and what we tested with', /OpenCode \| 2\.9\.0 \| 2\.4\.3 \| ubuntu: FAIL/.test(fs.readFileSync(path.join(TMP, 'summary.md'), 'utf8')), fs.readFileSync(path.join(TMP, 'summary.md'), 'utf8'));

fs.writeFileSync(ghState, JSON.stringify([{ number: 7, title: 'Vendor check failing: OpenCode 2.8.0' }]));
x = rep();
check('with an issue already open, a new failure is a comment, not a second issue', x.calls.some((c) => c[0] === 'issue' && c[1] === 'comment' && c[2] === '7') && !x.calls.some((c) => c[1] === 'create' && c[0] === 'issue'), JSON.stringify(x.calls));
const commentCall = x.calls.find((c) => c[1] === 'comment');
const sig = /sig:([0-9a-f]+)/.exec(commentCall[commentCall.indexOf('--body') + 1])[1];
fs.writeFileSync(ghComments, JSON.stringify({ body: 'x', comments: [{ body: `same failure <!-- sig:${sig} -->` }] }));
x = rep();
check('the same failure is not commented on again', !x.calls.some((c) => c[1] === 'comment'), JSON.stringify(x.calls));

put('vendor-opencode-ubuntu-latest', res(true, '2.9.1'));
fs.rmSync(ghComments, { force: true });
x = rep();
check('passing again on an open issue gets one "passing again" comment, and the run is green', x.code === 0 && x.calls.some((c) => c[1] === 'comment' && /Passing again on 2\.9\.1/.test(c[c.indexOf('--body') + 1])), JSON.stringify(x.calls));
fs.writeFileSync(ghComments, JSON.stringify({ body: 'x', comments: [{ body: 'Passing again on 2.9.1 <!-- vendor-passing -->' }] }));
x = rep();
check('and not twice', !x.calls.some((c) => c[1] === 'comment') && x.code === 0, JSON.stringify(x.calls));

// ---- an install that failed is our CI, not a vendor break ----
fs.rmSync(ghState, { force: true }); fs.rmSync(ghComments, { force: true });
put('vendor-opencode-ubuntu-latest', { id: 'opencode', name: 'OpenCode', version: null, testedVersion: '2.4.3', ok: false, skipped: true, installFailed: true, checks: [{ name: 'agent is installed', ok: false, detail: 'OpenCode was not found' }] });
x = rep();
check('an install failure is filed as vendor-ci with its own title, not vendor-break', x.code === 1 && x.calls.some((c) => c[0] === 'issue' && c[1] === 'create' && c.includes('vendor-ci') && !c.includes('vendor-break') && c[c.indexOf('--title') + 1] === 'Vendor check could not install OpenCode'), JSON.stringify(x.calls));
fs.writeFileSync(ghState, JSON.stringify([{ number: 9, title: 'Vendor check could not install OpenCode' }]));
put('vendor-opencode-ubuntu-latest', res(true, '2.9.2'));
x = rep();
check('an open vendor-ci issue gets "passing again" when the install works', x.code === 0 && x.calls.some((c) => c[1] === 'comment' && c[2] === '9' && /Passing again on 2\.9\.2/.test(c[c.indexOf('--body') + 1])), JSON.stringify(x.calls));
put('vendor-opencode-ubuntu-latest', { ...res(false, '2.9.2'), installFailed: false });
fs.rmSync(ghState, { force: true });
x = rep();
check('a real failure is still vendor-break even when other results exist', x.calls.some((c) => c[1] === 'create' && c.includes('vendor-break')), JSON.stringify(x.calls));
r = run('codex', { SLOPSTREAM_CODEX_BIN: path.join(TMP, 'no-such-codex'), INSTALL_OUTCOME: 'failure' });
check('a check run after a failed install marks its result installFailed', r.j?.installFailed === true, r.raw);

// ---- a leg that never got a runner (GitHub cancels it before any step, so it uploads no result) ----
fs.rmSync(results, { recursive: true, force: true }); fs.rmSync(ghComments, { force: true }); fs.rmSync(path.join(TMP, 'summary.md'), { force: true });
fs.writeFileSync(ghState, JSON.stringify([{ number: 11, title: 'Vendor check failing: OpenCode 2.9.0' }]));
put('vendor-opencode-ubuntu-latest', res(true, '2.9.3'));
const expect = { VENDOR_AGENTS: 'opencode,cursor', VENDOR_OS: 'ubuntu,macos' };
x = rep(expect);
const summary = fs.readFileSync(path.join(TMP, 'summary.md'), 'utf8');
check('a missing leg is listed as not run, next to the legs that did run', /OpenCode \| 2\.9\.3 \| 2\.4\.3 \| ubuntu: pass, macos: not run \(no runner\)/.test(summary), summary);
check('an agent with no result at all is listed as not checked', /cursor \| not checked \| \? \| ubuntu: not run \(no runner\), macos: not run \(no runner\)/.test(summary), summary);
check('a leg that did not run is not a failure and opens no issue', x.code === 0 && !x.calls.some((c) => c[0] === 'issue' && c[1] === 'create'), JSON.stringify(x.calls));
check('and does not say "passing again" when only some legs ran', !x.calls.some((c) => c[1] === 'comment'), JSON.stringify(x.calls));
put('vendor-opencode-macos-latest', res(true, '2.9.3'));
x = rep({ ...expect, VENDOR_AGENTS: 'opencode' });
check('once every leg ran and passed, "passing again" is posted', x.code === 0 && x.calls.some((c) => c[1] === 'comment' && c[2] === '11'), JSON.stringify(x.calls));

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
