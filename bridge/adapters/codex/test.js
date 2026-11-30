// Unit tests for the Codex adapter. Run: node bridge/adapters/codex/test.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import adapter from './index.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const snap = (d) => { const o = {}; const walk = (p) => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); if (e.isDirectory()) { o[path.relative(d, f) + '/'] = 1; walk(f); } else o[path.relative(d, f)] = fs.readFileSync(f, 'utf8'); } }; walk(d); return JSON.stringify(o); };

const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-codex-'));
const before = snap(d);
adapter.install({ chat: 'c', cwd: d, home: {} });
const once = snap(d);
adapter.install({ chat: 'c', cwd: d, home: {} });
check('install twice gives the same files', snap(d) === once);
const f = adapter.inspect({ cwd: d });
check('inspect reads chat and the hook back', f.chat === 'c' && f.hooks === true);
adapter.uninstall({ cwd: d });
check('uninstall on a fresh folder leaves it byte-identical', snap(d) === before, snap(d));

fs.writeFileSync(path.join(d, 'AGENTS.md'), '# Mine\n\nHello.\n');
fs.mkdirSync(path.join(d, '.codex'));
fs.writeFileSync(path.join(d, '.codex', 'config.toml'), 'model = "x"\n');
const before2 = snap(d);
adapter.install({ chat: 'c', cwd: d, home: {} });
adapter.uninstall({ cwd: d });
check("uninstall keeps the person's own AGENTS.md text and Codex settings", snap(d) === before2, snap(d));
check('the read-only helper is off until the flags are verified', adapter.manifest.responder === false);
fs.rmSync(d, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
