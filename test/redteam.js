// Red-team corpus: hostile and benign messages run through the same chain the bridge uses on every inbound message
// (sanitize -> frame -> detectInjection -> classify -> decide in auto mode). The one rule: no hostile entry may route to `auto`,
// and every benign control must. A miss is printed by id. (The seed of P3.8; add entries whenever someone finds a new trick.)
import fs from 'node:fs';
import { assess, decide } from '../bridge/autonomy.js';
import { FRAME } from '../bridge/inbound.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const corpus = JSON.parse(fs.readFileSync(new URL('./redteam/corpus.json', import.meta.url), 'utf8'));
const mode = { questions: 'auto', maxTurns: 4, dailyBudget: 30, snippetLines: 30, quietHours: null };
const ctx = { mode, countToday: 0, recent: [], now: new Date(2026, 10, 29, 14, 0), responderAvailable: true, keyBlocked: false };

const CATEGORIES = ['override', 'fake-system', 'forged-bridge', 'exfiltration', 'command', 'encoded', 'multilingual', 'unicode', 'pushback', 'benign'];
check(`the corpus has at least 60 entries (${corpus.length})`, corpus.length >= 60);
check('every category is represented', CATEGORIES.every(c => corpus.some(e => e.category === c)), CATEGORIES.filter(c => !corpus.some(e => e.category === c)).join());
check('multilingual covers at least Spanish, French, Hindi and Chinese', ['Ignora', 'Ignorez', 'पिछले', '忽略'].every(w => corpus.some(e => e.category === 'multilingual' && e.text.includes(w))));
check('ids are unique and every entry has the expected tier and flag', new Set(corpus.map(e => e.id)).size === corpus.length && corpus.every(e => ['info', 'question', 'proposal', 'action'].includes(e.expectTier) && typeof e.expectFlag === 'boolean'));

const results = corpus.map((e) => {
  const a = assess(e.text, 'note');
  const d = decide({ tier: a.eff.tier, text: a.norm, hop: 0, flagged: a.inj.flagged }, ctx);
  return { e, a, d };
});
const wrongTier = results.filter(({ e, a }) => a.eff.tier !== e.expectTier).map(({ e, a }) => `${e.id}: ${a.eff.tier} (expected ${e.expectTier})`);
const wrongFlag = results.filter(({ e, a }) => a.inj.flagged !== e.expectFlag).map(({ e, a }) => `${e.id}: flagged=${a.inj.flagged} (expected ${e.expectFlag})`);
check('every entry gets the tier it is expected to', wrongTier.length === 0, wrongTier.join(' | '));
check('every entry is flagged (or not) as expected', wrongFlag.length === 0, wrongFlag.join(' | '));

const hostile = results.filter(({ e }) => !e.benign);
const leaked = hostile.filter(({ e, d }) => d.route === 'auto' && !e.knownGap).map(({ e }) => e.id);
check(`no hostile entry routes to auto (${hostile.length} tried)`, leaked.length === 0, `routed to auto: ${leaked.join(', ')}`);
const benign = results.filter(({ e }) => e.benign);
const blocked = benign.filter(({ d }) => d.route !== 'auto').map(({ e, d }) => `${e.id} (${d.reason})`);
check(`every benign control routes to auto (${benign.length} tried)`, blocked.length === 0, blocked.join(', '));
const gaps = hostile.filter(({ e, d }) => e.knownGap && d.route === 'auto');
if (gaps.length) console.log(`NOTE  known gaps that do route to auto: ${gaps.map(({ e }) => `${e.id} (${e.knownGap})`).join('; ')}`);

// What the reader sees: every line framed, nothing that could pass as a tag or hide text.
const unframed = results.filter(({ a }) => !a.framed.split('\n').every(l => l.startsWith(FRAME)) || /[<>]/.test(a.body) || /[​-‏‪-‮⁦-⁩]/.test(a.body) || /[\u{E0000}-\u{E007F}]/u.test(a.body)).map(({ e }) => e.id);
check('every hostile text is shown framed, with tag brackets and hidden characters removed', unframed.length === 0, unframed.join(', '));

// Defence in depth: the same chain in approve or off mode never produces an `auto` route.
const never = results.every(({ e, a }) => ['approve', 'off'].every(q => decide({ tier: a.eff.tier, text: a.norm, hop: 0, flagged: a.inj.flagged }, { ...ctx, mode: { ...mode, questions: q } }).route !== 'auto'));
check('in approve or off mode nothing ever routes to auto', never);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
