// Unit tests for the Claude Code adapter: install is idempotent, uninstall restores the folder byte for byte. Run: node bridge/adapters/claude/test.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import adapter from './index.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const snap = (d) => { const o = {}; const walk = (p) => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); if (e.isDirectory()) { o[path.relative(d, f) + '/'] = 1; walk(f); } else o[path.relative(d, f)] = fs.readFileSync(f, 'utf8'); } }; walk(d); return JSON.stringify(o); };

const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-claude-'));
const before = snap(d);
adapter.install({ chat: 'c', cwd: d, home: {} });
const once = snap(d);
adapter.install({ chat: 'c', cwd: d, home: {} });
check('install twice gives the same files', snap(d) === once);
check('inspect reads the chat back', adapter.inspect({ cwd: d }).chat === 'c');
const r = adapter.uninstall({ cwd: d });
check('uninstall on a fresh folder leaves it byte-identical', snap(d) === before && r.removed.length === 3, snap(d));

fs.writeFileSync(path.join(d, 'CLAUDE.md'), '# Mine\n\nHello.\n');
fs.writeFileSync(path.join(d, '.mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } } }, null, 2));
const before2 = snap(d);
adapter.install({ chat: 'c', cwd: d, home: {} });
adapter.uninstall({ cwd: d });
check('uninstall keeps the person\'s own CLAUDE.md text and other MCP servers', snap(d) === before2, snap(d));
check('hooks: pre-tool ask is formatted as Claude Code expects', JSON.parse(adapter.hooks.formatPreTool({ decision: 'ask', reason: 'r' })).hookSpecificOutput.permissionDecision === 'ask');
fs.rmSync(d, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
