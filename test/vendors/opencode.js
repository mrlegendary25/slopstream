// Nightly vendor check: OpenCode. Does `opencode` parse our opencode.json, and does `opencode mcp add` still write the same shape we do?
import fs from 'node:fs';
import path from 'node:path';
import { runVendor, sh, detected } from './lib.js';
import { binFor } from '../../bridge/adapters/util.js';

const bin = binFor('opencode');
const version = detected('opencode')?.text || null;
const shapeOf = (o) => JSON.stringify(o, (k, v) => (typeof v === 'string' ? 's' : Array.isArray(v) ? v.map(() => 's') : v));
await runVendor({
  id: 'opencode', bin: version ? bin : null, version,
  checks: [
    ['OpenCode is version 2 or newer (slopstream writes the v2 config shape)', false, async () => ({ ok: Number((version || '0').split('.')[0]) >= 2, detail: `opencode ${version}` })],
    ['`opencode debug config` parses our opencode.json and finds the slopstream server', false, async (sb) => {
      const r = sh(bin, ['debug', 'config', '--standalone'], { cwd: sb.folder, env: sb.env }); // --standalone: a private server, so a background service already running on this machine cannot get in the way
      const docs = JSON.parse(r.out.slice(r.out.indexOf('[')));
      const srv = docs.find((d) => d.type === 'document' && d.path?.endsWith('opencode.json'))?.info?.mcp?.servers?.slopstream;
      return { ok: srv?.type === 'local' && Array.isArray(srv.command) && srv.environment?.SLOPSTREAM_AGENT === 'opencode', detail: JSON.stringify(srv)?.slice(0, 200) };
    }],
    ['`opencode mcp add` writes the same shape we do (drift detector)', false, async (sb) => {
      const probe = path.join(sb.tmp, 'probe'); fs.mkdirSync(probe);
      const r = sh(bin, ['mcp', 'add', '--env', 'A=1', 'probe', '--', 'node', '/x/server.js'], { cwd: probe, env: sb.env });
      const theirs = JSON.parse(fs.readFileSync(path.join(probe, 'opencode.json'), 'utf8')).mcp?.servers?.probe;
      const ours = JSON.parse(fs.readFileSync(path.join(sb.folder, 'opencode.json'), 'utf8')).mcp.servers.slopstream;
      return { ok: shapeOf(Object.keys(theirs || {}).sort()) === shapeOf(Object.keys(ours).sort()) && theirs?.type === ours.type && Array.isArray(theirs?.command) && typeof theirs?.environment === 'object', detail: `theirs: ${Object.keys(theirs || {}).join()} | ours: ${Object.keys(ours).join()} | ${r.out.trim().slice(0, 100)}` };
    }],
  ],
});
