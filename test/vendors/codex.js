// Nightly vendor check: Codex. Written without a Codex install on hand: the required check is only that the version parses, and `codex mcp list` is advisory
// until it has been seen to work on a real install.
import { runVendor, sh, detected } from './lib.js';
import { binFor } from '../../bridge/adapters/util.js';

const bin = binFor('codex');
const version = detected('codex')?.text || null;
await runVendor({
  id: 'codex', bin: version ? bin : null, version,
  checks: [
    ['`codex --version` is parsed', false, async () => ({ ok: !!version, detail: `codex ${version}` })],
    ['the config.toml we write parses as TOML-ish (marked block present, one slopstream table, a SessionStart hook)', false, async (sb) => {
      const t = (await import('node:fs')).readFileSync(`${sb.folder}/.codex/config.toml`, 'utf8');
      return { ok: /\[mcp_servers\.slopstream\]/.test(t) && /\[\[hooks\.SessionStart\]\]/.test(t) && (t.match(/\[mcp_servers\.slopstream\]/g) || []).length === 1, detail: 'written by init' };
    }],
    ['`codex mcp list` runs (advisory: unverified on a real install)', true, async (sb) => {
      const r = sh(bin, ['mcp', 'list'], { cwd: sb.folder, env: sb.env });
      return { ok: r.code === 0, detail: r.out.trim().slice(0, 200) };
    }],
  ],
});
