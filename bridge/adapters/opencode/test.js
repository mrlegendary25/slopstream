// Unit tests for the OpenCode adapter. Run: node bridge/adapters/opencode/test.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import adapter from './index.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const snap = (d) => { const o = {}; const walk = (p) => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); if (e.isDirectory()) { o[path.relative(d, f) + '/'] = 1; walk(f); } else o[path.relative(d, f)] = fs.readFileSync(f, 'utf8'); } }; walk(d); return JSON.stringify(o); };

const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-opencode-'));
const before = snap(d);
adapter.install({ chat: 'c', cwd: d, home: {} });
const once = snap(d);
adapter.install({ chat: 'c', cwd: d, home: {} });
check('install twice gives the same files (one ask rule, one server)', snap(d) === once && JSON.parse(fs.readFileSync(path.join(d, 'opencode.json'), 'utf8')).permissions.length === 1);
const cfg = JSON.parse(fs.readFileSync(path.join(d, 'opencode.json'), 'utf8'));
check('writes a local MCP server with the agent id, and asks before send_message', cfg.mcp.servers.slopstream.type === 'local' && Array.isArray(cfg.mcp.servers.slopstream.command) && cfg.mcp.servers.slopstream.environment.SLOPSTREAM_AGENT === 'opencode' && cfg.permissions[0].effect === 'ask');
check('inspect reads the chat back', adapter.inspect({ cwd: d }).chat === 'c');
adapter.uninstall({ cwd: d });
check('uninstall on a fresh folder leaves it byte-identical', snap(d) === before, snap(d));

fs.writeFileSync(path.join(d, 'opencode.json'), JSON.stringify({ model: 'x', mcp: { servers: { other: { type: 'local', command: ['y'] } } }, permissions: [{ action: 'shell', resource: '*', effect: 'ask' }] }, null, 2) + '\n');
fs.writeFileSync(path.join(d, 'AGENTS.md'), '# Mine\n');
const before2 = snap(d);
adapter.install({ chat: 'c', cwd: d, home: {} });
adapter.uninstall({ cwd: d });
check("uninstall keeps the person's own settings, servers, permissions and AGENTS.md", snap(d) === before2, snap(d));

fs.rmSync(path.join(d, 'opencode.json')); fs.writeFileSync(path.join(d, 'opencode.jsonc'), '// comment\n{}\n');
let msg = ''; try { adapter.install({ chat: 'c', cwd: d, home: {} }); } catch (e) { msg = e.message; }
check('an opencode.jsonc is never rewritten, with a plain message', /opencode\.jsonc/.test(msg) && fs.readFileSync(path.join(d, 'opencode.jsonc'), 'utf8') === '// comment\n{}\n');
fs.rmSync(d, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
