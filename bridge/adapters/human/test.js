// Unit tests for the human adapter. Run: node bridge/adapters/human/test.js
import adapter from './index.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const out = adapter.format({ from: 'sam', thread: 't1', id: 'm1', word: 'message', phrase: '', stricter: '', autoNote: '', propNote: '', longThread: '', flag: '\n⚠ Slopstream flagged this message', body: 'hello' });
check('inbound text is framed, labelled untrusted and keeps the flag', /^\[UNTRUSTED message from sam's agent\]/.test(out) && /flagged this message/.test(out) && /msg_id=m1/.test(out), out);
check('install writes nothing and says how to start', adapter.install().written.length === 0 && /slopstream chat/.test(adapter.install().next.join()));
check('no automatic answers, no guard, no rules file', adapter.manifest.responder === false && adapter.noResponder && adapter.manifest.guard === null && adapter.manifest.rulesFile === null);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
