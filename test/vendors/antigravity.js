// Nightly vendor check: Antigravity CLI (agy). Does it start, and does it load our .agents/hooks.json? (No model: an unauthenticated `agy mcp list` is enough.)
import fs from 'node:fs';
import path from 'node:path';
import { runVendor, sh, detected, REAL_HOME } from './lib.js';

const fallback = path.join(REAL_HOME, '.local', 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy');
const bin = process.env.SLOPSTREAM_ANTIGRAVITY_BIN || (detected('antigravity') && !sh('agy', ['--version']).error ? 'agy' : fallback);
const version = detected('antigravity')?.text || null;
await runVendor({
  id: 'antigravity', bin: version ? bin : null, version,
  checks: [
    ['`agy mcp list` starts and exits cleanly in a folder we set up', false, async (sb) => {
      const r = sh(bin, ['mcp', 'list'], { cwd: sb.folder, env: sb.env, timeout: 90000 });
      return { ok: r.code === 0, detail: r.out.trim().slice(0, 200) };
    }],
    ['agy loads our .agents/hooks.json ("loaded 1 named hooks")', false, async (sb) => {
      // Only a real run starts the backend that loads hooks. Without a login, `agy -p` loads them, then stops at the sign-in prompt: no model is called.
      // agy looks the home folder up itself (it ignores $HOME) and starts a new log file for each run, so take the newest one made after we started.
      const since = Date.now() - 1000;
      sh(bin, ['--output-format', 'json', '-p=ping'], { cwd: sb.folder, env: sb.env, timeout: 130000 });
      const dirs = [path.join(sb.home, '.gemini', 'antigravity-cli', 'log'), path.join(REAL_HOME, '.gemini', 'antigravity-cli', 'log')]; // $HOME as given, or the account's real home
      const files = dirs.filter((d) => fs.existsSync(d)).flatMap((d) => fs.readdirSync(d).filter((f) => /^cli-.*\.log$/.test(f)).map((f) => ({ f: path.join(d, f), t: fs.statSync(path.join(d, f)).mtimeMs }))).filter((x) => x.t >= since).sort((x, y) => y.t - x.t);
      let hit = false;
      for (const { f } of files) { const text = fs.readFileSync(f, 'utf8'); const m = /loaded (\d+) named hooks from (\d+) hooks\.json file/g; let x; while ((x = m.exec(text))) if (Number(x[1]) >= 1) hit = true; }
      return { ok: hit, detail: hit ? 'hooks loaded' : `no "loaded N named hooks" line in ${files.length} new log file(s) under ${dirs.join(' or ')}` };
    }],
    ['the MCP config we write uses the shape agy documents (mcpServers.<name>.command/args/env)', false, async (sb) => {
      const e = JSON.parse(fs.readFileSync(path.join(sb.folder, '.agents', 'mcp_config.json'), 'utf8')).mcpServers.slopstream;
      return { ok: typeof e.command === 'string' && Array.isArray(e.args) && !!e.env?.SLOPSTREAM_AGENT, detail: Object.keys(e).join() };
    }],
  ],
});
