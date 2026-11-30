// How the conformance kit observes Codex: a fake `codex` binary that records every `codex queue` call, and a bound chat thread.
import fs from 'node:fs';
import path from 'node:path';
import { codexThreadFile } from '../../config.js';

const log = (tmp) => path.join(tmp, 'codex-calls.log');

export default {
  expectedPath: 'queue',
  // Written as Node scripts so they run on macOS, Linux and Windows (on Windows the bridge expects an npm-style .cmd shim).
  setup({ tmp }) {
    const js = path.join(tmp, 'fake-codex.js');
    fs.writeFileSync(js, `#!/usr/bin/env node\nrequire('fs').appendFileSync(${JSON.stringify(log(tmp))}, process.argv.slice(2).map(a => a + '\\n').join('') + '=====\\n');\n`, { mode: 0o755 });
    let bin = js;
    if (process.platform === 'win32') { bin = path.join(tmp, 'fake-codex.cmd'); fs.writeFileSync(bin, '@ECHO off\r\n"%~dp0\\node.exe"  "%~dp0\\fake-codex.js" %*\r\n'); }
    return { SLOPSTREAM_CODEX_BIN: bin };
  },
  // The SessionStart hook would record the chat's thread; the kit writes the record itself (after the bridge started: older records are ignored).
  afterStart({ home, chat }) {
    const f = codexThreadFile(chat, home);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ thread: 'conformance-thread-0001', ts: Date.now() }));
  },
  async delivered({ tmp }) {
    let raw = ''; try { raw = fs.readFileSync(log(tmp), 'utf8'); } catch { /* nothing queued yet */ }
    return raw.split('=====\n').filter(Boolean).map((block) => {
      const i = block.indexOf('--message\n');
      return { text: i >= 0 ? block.slice(i + '--message\n'.length) : '', path: block.startsWith('queue') ? 'queue' : 'other' };
    }).filter((d) => d.text);
  },
};
