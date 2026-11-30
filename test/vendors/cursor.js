// Nightly vendor check: Cursor's agent CLI. Does it find our .cursor/mcp.json, accept the approval, start the server and list its three tools? (No model, no login.)
import { runVendor, sh, detected } from './lib.js';

const bin = process.env.SLOPSTREAM_CURSOR_BIN || 'cursor-agent';
const version = detected('cursor')?.text || null;
await runVendor({
  id: 'cursor', bin: version ? bin : null, version,
  checks: [
    ['`cursor-agent mcp list` sees the slopstream server and says it needs approval', false, async (sb) => {
      const r = sh(bin, ['mcp', 'list'], { cwd: sb.folder, env: sb.env, timeout: 90000 });
      const line = r.out.split('\n').find((l) => l.startsWith('slopstream:')) || '';
      return { ok: /needs approval|ready/.test(line), detail: line || r.out.trim().slice(0, 200) };
    }],
    ['`cursor-agent mcp enable slopstream` approves it, and `mcp list` then says ready', false, async (sb) => {
      sh(bin, ['mcp', 'enable', 'slopstream'], { cwd: sb.folder, env: sb.env });
      const r = sh(bin, ['mcp', 'list'], { cwd: sb.folder, env: sb.env, timeout: 90000 });
      const line = r.out.split('\n').find((l) => l.startsWith('slopstream:')) || '';
      return { ok: /ready/.test(line), detail: line || r.out.trim().slice(0, 200) };
    }],
    ['the server starts under Cursor and lists check_inbox, link_status and send_message', false, async (sb) => {
      const r = sh(bin, ['mcp', 'list-tools', 'slopstream'], { cwd: sb.folder, env: sb.env, timeout: 90000 });
      return { ok: ['check_inbox', 'link_status', 'send_message'].every((t) => r.out.includes(t)), detail: r.out.trim().replace(/\n/g, ' ').slice(0, 200) };
    }],
  ],
});
