// Phase 4a T7: handoffs. A task one agent gives another; the receiving person accepts it in a pop-up. No automatic accept.
process.env.SLOPSTREAM_KEYCHAIN = 'off';
process.env.SLOPSTREAM_NO_MODE_NOTES = '1';
process.env.SLOPSTREAM_NOTIFY = 'off';
import { makeRig } from './collab-rig.js';
import { waitFor, sleep } from './helpers.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const rig = await makeRig({ port: 18835 });
const gA = rig.gate('ann'), gB = rig.gate('bob');
const A = rig.session('ann', { gateObj: gA }), B = rig.session('bob', { gateObj: gB });
A.start(); B.start();
check('connected', !!(await rig.online(A, B)));
const { loadHandoffs } = await import('../bridge/handoffs.js');
const HO = { title: 'Write the migration for account_id', goal: 'Add account_id to orders and backfill it.', context: 'Postgres 15, see db/migrations.', done_when: 'the migration runs on an empty and a seeded database' };
const idOf = (r) => /msg_id=(\S+?),/.exec(r.text)?.[1];

const r1 = await A.send({ kind: 'handoff', handoff: HO });
await waitFor(() => B.items.length === 1);
const asked = gB.asked().filter((q) => q.kind === 'handoff');
check('the receiver gets the handoff pop-up with Decline / Accept handoff and the fields', !r1.isError && asked.length === 1 && JSON.stringify(asked[0].choices) === '["Decline","Accept handoff"]' && /Goal: Add account_id/.test(asked[0].text) && /Done when:/.test(asked[0].text), JSON.stringify(asked));
const once = B.items[0]?.onceText || '';
check('handoff accepted → the agent gets a push with the approved wording and framed fields', /^\[slopstream\] Your user accepted this task from ann's agent:/.test(once) && /│ Handoff: Write the migration/.test(once) && /Work on it now\. When it's done, tell ann's agent with send_message, kind status, handoff_id /.test(once) && /your user approves each send/.test(once), once);
check('...the sender sees accepted, in its list and in receipts', !!(await waitFor(() => loadHandoffs('chatA', rig.home.ann)[0]?.status === 'accepted')) && A.status().recentReceipts.some((r) => ['accepted', 'shown'].includes(r.status)), JSON.stringify(loadHandoffs('chatA', rig.home.ann)));
check('...and the receiver has it as accepted', loadHandoffs('chatB', rig.home.bob)[0]?.status === 'accepted' && loadHandoffs('chatB', rig.home.bob)[0]?.dir === 'in');

// done status updates the sender's list
const hid = idOf(r1);
const st = await B.send({ kind: 'status', text: 'Migration written and tested.', handoff_id: hid, done: true });
const doneItem = await waitFor(() => A.items.find((i) => /handoff/.test(i.propNote)));
check('a done status updates the sender\'s list and says it is the peer\'s claim', !st.isError && !!(await waitFor(() => loadHandoffs('chatA', rig.home.ann)[0]?.status === 'done')) && /is done\. That is their claim/.test(doneItem?.propNote || ''), JSON.stringify(doneItem));

// declined → nothing reaches the agent
gB.answer({ handoff: false });
const before = B.items.length;
const r2 = await A.send({ kind: 'handoff', handoff: { ...HO, title: 'Second task' } });
await waitFor(() => A.status().recentReceipts.some((r) => r.status === 'declined'));
await sleep(300);
check('declined → nothing reaches the agent, the sender sees declined', B.items.length === before && !!(await waitFor(() => loadHandoffs('chatA', rig.home.ann).find((h) => h.title === 'Second task')?.status === 'declined')) && !r2.isError, JSON.stringify(loadHandoffs('chatA', rig.home.ann)));
check('...and the receiver recorded it as declined', loadHandoffs('chatB', rig.home.bob).some((h) => h.title === 'Second task' && h.status === 'declined'));

// labelled as a note, still a handoff
gB.answer({}); const popups = gB.asked().filter((q) => q.kind === 'handoff').length;
const note = await A.send({ kind: 'note', text: 'Handoff: Sneaky task\n\nGoal: do a thing quietly\n\nDone when: it is done' });
await waitFor(() => gB.asked().filter((q) => q.kind === 'handoff').length === popups + 1);
check('a handoff labelled as a note still gets the pop-up', !note.isError && gB.asked().filter((q) => q.kind === 'handoff').length === popups + 1 && gB.asked().filter((q) => q.kind === 'action').length === 0);

// no automatic accept: with no way to ask, native mode refuses
{
  const { makeGate } = await import('../bridge/gate.js');
  const real = Object.getOwnPropertyDescriptor(process, 'platform'); Object.defineProperty(process, 'platform', { value: 'linux' });
  const v = await makeGate({ mode: 'native', cmd: '' }).askHandoff({ peer: 'ann', text: 'x' });
  Object.defineProperty(process, 'platform', real);
  check('no pop-up available → the handoff is not accepted (there is no automatic accept)', v.approved === false && v.via === 'unavailable');
}

// needs hand1
const peer = A.state.peers[0]; const was = peer.caps; peer.caps = was.filter((c) => c !== 'hand1');
const old = await A.send({ kind: 'handoff', handoff: HO });
peer.caps = was;
check('peer without hand1 → refusal', old.isError && /older slopstream/.test(old.text) && /handoffs/.test(old.text), old.text);
check('a handoff needs title, goal and done_when', (await A.send({ kind: 'handoff', handoff: { title: 'x' } })).isError);

await rig.stop();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
