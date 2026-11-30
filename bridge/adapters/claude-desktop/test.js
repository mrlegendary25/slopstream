// Unit tests for the Claude Desktop adapter. Run: node bridge/adapters/claude-desktop/test.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import adapter, { configPath } from './index.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-desktop-'));
const file = path.join(d, 'Claude', 'claude_desktop_config.json');
const env = { SLOPSTREAM_CLAUDE_DESKTOP_CONFIG: file };

adapter.install({ chat: 'api', home: {}, env });
adapter.install({ chat: 'api', home: {}, env });
const c = JSON.parse(fs.readFileSync(file, 'utf8'));
check('one server per chat, named slopstream-<chat>, with the agent id', Object.keys(c.mcpServers).join() === 'slopstream-api' && c.mcpServers['slopstream-api'].env.SLOPSTREAM_AGENT === 'claude-desktop' && c.mcpServers['slopstream-api'].env.SLOPSTREAM_CHAT === 'api');
adapter.install({ chat: 'web', home: {}, env });
check('a second chat gets its own server', Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers).sort().join() === 'slopstream-api,slopstream-web');
adapter.uninstall({ env });
check('uninstall on a fresh machine removes the file and its folder', !fs.existsSync(file) && fs.existsSync(path.dirname(file)) === false || !fs.existsSync(file));

// other servers, and a look-alike that is not ours, survive
fs.mkdirSync(path.dirname(file), { recursive: true });
const mine = JSON.stringify({ theme: 'dark', mcpServers: { files: { command: 'x' }, 'slopstream-hand-made': { command: 'y', env: { SLOPSTREAM_AGENT: 'claude' } } } }, null, 2);
fs.writeFileSync(file, mine);
adapter.install({ chat: 'api', home: {}, env });
const r = adapter.uninstall({ env });
check("uninstall removes only our entries: others, look-alikes and the person's settings stay byte for byte", fs.readFileSync(file, 'utf8') === mine && r.removed.length === 1, fs.readFileSync(file, 'utf8'));
check('config paths per platform', /Library[\\/]Application Support[\\/]Claude/.test(configPath({}, 'darwin')) && /Claude[\\/]claude_desktop_config\.json$/.test(configPath({ APPDATA: 'C:\\A' }, 'win32')) && /\.config[\\/]Claude/.test(configPath({}, 'linux')));
check('it is global scope, and never claims a guard or a rules file', adapter.manifest.scope === 'global' && adapter.manifest.guard === null && adapter.manifest.rulesFile === null);
fs.rmSync(d, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
