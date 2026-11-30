// Unit tests for the Copilot adapter. Run: node bridge/adapters/copilot/test.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import adapter from './index.js';
import claude from '../claude/index.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const snap = (d) => { const o = {}; const walk = (p) => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); if (e.isDirectory()) { o[path.relative(d, f) + '/'] = 1; walk(f); } else o[path.relative(d, f)] = fs.readFileSync(f, 'utf8'); } }; walk(d); return JSON.stringify(o); };

const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-copilot-'));
const before = snap(d);
adapter.install({ chat: 'c', cwd: d, home: {} });
const once = snap(d);
adapter.install({ chat: 'c', cwd: d, home: {} });
check('install twice gives the same files', snap(d) === once);
check('inspect reads the chat back from the slopstream-copilot entry', adapter.inspect({ cwd: d }).chat === 'c');
adapter.uninstall({ cwd: d });
check('uninstall on a fresh folder leaves it byte-identical', snap(d) === before, snap(d));

// shares .mcp.json with Claude Code: neither touches the other's entry
claude.install({ chat: 'c', cwd: d, home: {} });
const claudeOnly = snap(d);
const r = adapter.install({ chat: 'c', cwd: d, home: {} });
const mcp = JSON.parse(fs.readFileSync(path.join(d, '.mcp.json'), 'utf8')).mcpServers;
check('with Claude Code in the same folder both entries exist, and Claude\'s is untouched', !!mcp.slopstream && !!mcp['slopstream-copilot'] && mcp.slopstream.env.SLOPSTREAM_AGENT === undefined && /also set up for Claude Code/.test(r.next.join()));
adapter.uninstall({ cwd: d });
check("uninstalling Copilot leaves Claude Code's setup exactly as it was", snap(d) === claudeOnly, snap(d));
claude.uninstall({ cwd: d });
check('and then the folder is empty again', snap(d) === before, snap(d));
fs.rmSync(d, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
