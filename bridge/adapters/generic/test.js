// Unit tests for the generic adapter. Run: node bridge/adapters/generic/test.js
import adapter from './index.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
check('generic writes no files and removes none', adapter.install({ chat: 'c', cwd: '/nonexistent', home: {} }).written.length === 0 && adapter.uninstall({}).removed.length === 0);
check('generic is experimental and never claims a guard or a responder', adapter.manifest.level === 'experimental' && adapter.manifest.guard === null && adapter.manifest.responder === false);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
