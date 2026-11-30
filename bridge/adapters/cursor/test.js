// Unit tests for the Cursor adapter. Run: node bridge/adapters/cursor/test.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import adapter from './index.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const snap = (d) => { const o = {}; const walk = (p) => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); if (e.isDirectory()) { o[path.relative(d, f) + '/'] = 1; walk(f); } else o[path.relative(d, f)] = fs.readFileSync(f, 'utf8'); } }; walk(d); return JSON.stringify(o); };

const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-cursor-'));
const before = snap(d);
adapter.install({ chat: 'c', cwd: d, home: {} });
const once = snap(d);
adapter.install({ chat: 'c', cwd: d, home: {} });
check('install twice gives the same files', snap(d) === once);
check('the rule is always applied and carries the markers', /alwaysApply: true/.test(fs.readFileSync(path.join(d, '.cursor/rules/slopstream.mdc'), 'utf8')) && adapter.inspect({ cwd: d }).chat === 'c');
adapter.uninstall({ cwd: d });
check('uninstall on a fresh folder leaves it byte-identical', snap(d) === before, snap(d));

fs.mkdirSync(path.join(d, '.cursor', 'rules'), { recursive: true });
fs.writeFileSync(path.join(d, '.cursor', 'rules', 'mine.mdc'), '---\nalwaysApply: true\n---\nMy rule\n');
fs.writeFileSync(path.join(d, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } } }, null, 2));
const before2 = snap(d);
adapter.install({ chat: 'c', cwd: d, home: {} });
adapter.uninstall({ cwd: d });
check("uninstall keeps the person's own rules and MCP servers", snap(d) === before2, snap(d));
check('no hooks and no guard are claimed (preToolUse ask is not enforced)', adapter.manifest.guard === null && !adapter.hooks);
fs.rmSync(d, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
