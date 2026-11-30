// Unit tests for the Antigravity CLI adapter. Run: node bridge/adapters/antigravity/test.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import adapter from './index.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const snap = (d) => { const o = {}; const walk = (p) => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); if (e.isDirectory()) { o[path.relative(d, f) + '/'] = 1; walk(f); } else o[path.relative(d, f)] = fs.readFileSync(f, 'utf8'); } }; walk(d); return JSON.stringify(o); };

const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-agy-'));
const before = snap(d);
adapter.install({ chat: 'c', cwd: d, home: {} });
const once = snap(d);
adapter.install({ chat: 'c', cwd: d, home: {} });
check('install twice gives the same files', snap(d) === once);
const f = adapter.inspect({ cwd: d });
check('inspect reads chat, server and hooks back', f.chat === 'c' && f.hooks === true && JSON.parse(fs.readFileSync(path.join(d, '.agents/mcp_config.json'), 'utf8')).mcpServers.slopstream.env.SLOPSTREAM_AGENT === 'antigravity');
adapter.uninstall({ cwd: d });
check('uninstall on a fresh folder leaves it byte-identical', snap(d) === before, snap(d));

fs.writeFileSync(path.join(d, 'AGENTS.md'), '# Mine\n\nHello.\n');
fs.mkdirSync(path.join(d, '.agents'));
fs.writeFileSync(path.join(d, '.agents', 'mcp_config.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } } }, null, 2) + '\n');
fs.writeFileSync(path.join(d, '.agents', 'hooks.json'), JSON.stringify({ mine: { enabled: true } }, null, 2) + '\n');
const before2 = snap(d);
adapter.install({ chat: 'c', cwd: d, home: {} });
adapter.uninstall({ cwd: d });
check("uninstall keeps the person's AGENTS.md, other MCP servers and their own hooks", snap(d) === before2, snap(d));

const h = adapter.hooks;
check('prompt hook: the same input is one turn, new input is a new turn (turnKey)', h.parsePrompt({ conversationId: 'a', lastUserInput: 'hi' }).turnKey === h.parsePrompt({ conversationId: 'a', lastUserInput: 'hi' }).turnKey && h.parsePrompt({ conversationId: 'a', lastUserInput: 'hi' }).turnKey !== h.parsePrompt({ conversationId: 'a', lastUserInput: 'more' }).turnKey);
check('pre-tool: ask is {"decision":"ask"}, no opinion is empty', JSON.parse(h.formatPreTool({ decision: 'ask', reason: 'r' })).decision === 'ask' && h.formatPreTool({}) === '');
check('prompt context is injected as a system message step', JSON.parse(h.formatPrompt({ context: 'N waiting', visible: 'x' })).injectSteps[0].systemMessage.systemMessage === 'N waiting');
fs.rmSync(d, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
