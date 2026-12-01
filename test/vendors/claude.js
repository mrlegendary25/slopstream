// Nightly vendor check: Claude Code. Does `claude` accept what `slopstream init --agent claude` writes?
import { sandbox as _s, runVendor, sh, detected } from './lib.js';
import { binFor } from '../../bridge/adapters/util.js';

const bin = binFor('claude');
const version = detected('claude')?.text || null;
await runVendor({
  id: 'claude', bin: version ? bin : null, version,
  checks: [
    ['`claude --version` is parsed and meets the minimum (2.1.80) for channels', false, async () => {
      const [a, b, c] = (version || '0.0.0').split('.').map(Number);
      return { ok: a > 2 || (a === 2 && (b > 1 || (b === 1 && c >= 80))), detail: `claude ${version}` };
    }],
    ['`claude mcp list` sees the slopstream server from .mcp.json', false, async (sb) => {
      const r = sh(bin, ['mcp', 'list'], { cwd: sb.folder, env: sb.env, timeout: 90000 });
      const line = r.out.split('\n').find((l) => l.startsWith('slopstream:')) || '';
      // A project server waits for the person's approval ("Pending approval"); a connected one says so. Anything about failing to connect is a real problem.
      return { ok: !!line && !/fail|error|not found/i.test(line), detail: line || r.out };
    }],
    ['the hooks file Claude reads is valid JSON with both hooks', false, async (sb) => {
      const j = JSON.parse((await import('node:fs')).readFileSync(`${sb.folder}/.claude/settings.local.json`, 'utf8'));
      return { ok: !!j.hooks?.UserPromptSubmit?.length && !!j.hooks?.PreToolUse?.length, detail: Object.keys(j.hooks || {}).join() };
    }],
  ],
});
