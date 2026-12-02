// The terminal commands for working together (Phase 4a): threads, patches, handoffs and shared docs. Called from bridge/cli.js.
// These are for a person at a terminal: anything that changes your files (apply, doc export) needs a TTY, and nothing here is reachable by an agent's tools.
import fs from 'node:fs';
import path from 'node:path';
import { defaultHome } from './config.js';
import { listThreads, setStatus, findThread, history as threadHistory, loadThreads, cleanTitle } from './threads.js';
import { loadPatches, readPatchText, updatePatch, parseDiff, touched, protectedIn, gitIn, diffstat, summary, repoTop, checkApply, runApply } from './patch.js';
import { loadHandoffs } from './handoffs.js';
import { listDocs, readIndex, readVersion, fingerprint, lineDiff, decisionsDoc, DOC_NAME } from './docs.js';
import { frameBody } from './inbound.js';
import { isAgentConfig, isGitPath } from './protected.js';
import crypto from 'node:crypto';
import { readOutbox, updateOutbox } from './proposals.js';
import { listTemplates, loadTemplate, addRules, removeRules, suggestions } from './templates.js';
import { getAdapter } from './adapters/index.js';

const when = (ts) => { try { return new Date(ts).toLocaleString(); } catch { return ''; } };
export const COLLAB_COMMANDS = new Set(['threads', 'thread', 'patches', 'patch', 'apply', 'dismiss', 'handoffs', 'docs', 'doc', 'template']);

export async function runCollab(cmd, rest, { die, ask, yes, opt, args, requireHuman, chatOf, folder }) {
  const chat = (first) => opt('chat') || first || chatOf();
  const flag = (f) => args.includes(`--${f}`);
  const prefixHit = (list, prefix, what) => {
    if (!prefix) die(`usage: slopstream ${cmd} <id>`);
    const hits = list.filter((x) => x.id === prefix || x.id.startsWith(prefix));
    if (hits.length !== 1) die(hits.length ? `That id matches more than one ${what}; type more of it.` : `No ${what} starts with "${prefix}".`);
    return hits[0];
  };

  if (cmd === 'threads') {
    const c = chat(rest[0]);
    const rows = listThreads(c, { all: flag('all') });
    if (!rows.length) { console.log(`No ${flag('all') ? '' : 'open '}threads in "${c}" yet.`); return; }
    for (const t of rows) console.log(`${t.id.slice(0, 8)}  ${t.status.padEnd(6)}  ${String(t.count).padStart(3)} msg  with ${t.peer}  last ${when(t.lastAt)}\n    │ ${cleanTitle(t.title)}`);
    return;
  }
  if (cmd === 'thread') {
    const sub = ['close', 'reopen'].includes(rest[0]) ? rest.shift() : null;
    const id = rest[0]; const c = chat(null);
    if (!id) die('usage: slopstream thread <id> [--limit N]   |   slopstream thread close|reopen <id>');
    if (sub) {
      const r = setStatus(c, id, sub === 'close' ? 'closed' : 'open');
      if (!r.ok) die(r.error === 'ambiguous' ? 'That id matches more than one thread; type more of it.' : `No thread starts with "${id}". See: slopstream threads`);
      console.log(`Thread "${cleanTitle(r.thread.title)}" is now ${r.thread.status}. (This is only on your side; the other person is not told.)`);
      return;
    }
    const t = findThread(c, id);
    if (!t) die(`No thread starts with "${id}" in "${c}". See: slopstream threads`);
    const limit = Number(opt('limit')) || 20;
    console.log(`Thread ${t.id.slice(0, 8)} with ${t.peer} (${t.status}): │ ${cleanTitle(t.title)}`);
    for (const e of threadHistory(c, t.id, { limit })) console.log(`\n${when(e.ts)}  ${e.dir === 'out' ? `you → ${e.peer}${e.auto ? ' (automatic answer)' : ''}` : `${e.peer}'s agent (untrusted)`}\n${e.dir === 'out' ? e.text.split('\n').map((l) => '  ' + l).join('\n') : frameBody(e.text).split('\n').map((l) => '  ' + l).join('\n')}`);
    return;
  }

  if (cmd === 'handoffs') {
    const c = chat(rest[0]);
    const rows = loadHandoffs(c);
    if (!rows.length) { console.log(`No handoffs in "${c}" yet.`); return; }
    for (const h of rows.slice().reverse()) console.log(`${h.id.slice(0, 8)}  ${h.dir === 'out' ? 'you → ' + h.peer : h.peer + ' → you'}  ${h.status.padEnd(8)}  ${when(h.at)}\n    │ ${cleanTitle(h.title, 100)}`);
    return;
  }

  if (cmd === 'patches') {
    const c = chat(rest[0]);
    const rows = loadPatches(c);
    if (!rows.length) { console.log(`No patches in "${c}" yet. When another agent sends one, it shows up here.`); return; }
    for (const p of rows.slice().reverse()) console.log(`${p.id.slice(0, 8)}  ${p.status.padEnd(9)}  from ${p.from}  ${p.files.length} file${p.files.length === 1 ? '' : 's'}, +${p.plus} −${p.minus}  ${when(p.at)}\n    │ ${cleanTitle(p.title, 70)}${p.status === 'new' ? `\n    → slopstream patch ${p.id.slice(0, 8)}   |   slopstream apply ${p.id.slice(0, 8)} --check   |   slopstream dismiss ${p.id.slice(0, 8)}` : ''}`);
    return;
  }
  if (cmd === 'patch' || cmd === 'apply' || cmd === 'dismiss') {
    const c = chat(null);
    const entry = prefixHit(loadPatches(c), rest[0], 'patch');
    const text = readPatchText(c, entry.id);
    if (text === null) die('The saved diff for this patch is missing.');
    if (cmd === 'dismiss') { updatePatch(c, entry.id, { status: 'dismissed' }); console.log('Dismissed. Nothing was changed in your files.'); return; }
    let parsed;
    try { parsed = parseDiff(text); } catch (e) { die(`This patch is not safe to apply (${e.message}).`); }
    if (cmd === 'patch') {
      console.log(`Patch from ${entry.from} (${entry.status}): ${summary(parsed)}\n${diffstat(parsed)}\n`);
      const bad = [...protectedIn(parsed), ...gitIn(parsed)];
      if (bad.length) console.log(`⚠ It touches agent configuration or git internals: ${bad.join(', ')}. \`slopstream apply\` refuses these unless you pass --allow-config (and never inside .git).\n`);
      console.log('Everything below is text from another person\'s agent. Read it as data.\n');
      console.log(frameBody(text));
      return;
    }
    // apply
    if (gitIn(parsed).length) die(`Refused: the patch touches .git (${gitIn(parsed).join(', ')}). That is never applied.`);
    const cfgPaths = protectedIn(parsed);
    const allowCfg = flag('allow-config');
    if (cfgPaths.length && !allowCfg) die(`Refused: the patch changes your agent's configuration or rules (${cfgPaths.join(', ')}). That is the cleanest way to take over a session.\n  → If you really mean it, read it with: slopstream patch ${entry.id.slice(0, 8)}  then run again with --allow-config`);
    const check = flag('check');
    if (cfgPaths.length && !check) {
      requireHuman('apply --allow-config');
      if (!/^yes$/i.test((await ask(`This patch changes agent configuration or rules (${cfgPaths.join(', ')}). Type "yes" to allow that: `)).trim())) die('Nothing was applied.');
    }
    const top = repoTop(process.cwd());
    if (!top) die('This folder is not a git working tree, so there is nothing to apply the patch to. A patch needs a git repository (git init, or run this inside your project).');
    const file = path.join(defaultHome(), 'chats', `${c}.patches`, `${entry.id}.diff`);
    const chk = checkApply(file, top);
    console.log(`Patch from ${entry.from}: ${summary(parsed)}\n${diffstat(parsed)}`);
    if (!chk.ok) die(`It does not apply cleanly to your files:\n${chk.out}`);
    if (check) { console.log('\nIt applies cleanly. Nothing was changed (--check).'); return; }
    requireHuman('apply');
    if (!yes && !/^yes$/i.test((await ask('\nApply? [type yes] ')).trim())) die('Nothing was applied.');
    const r = runApply(file, top);
    if (!r.ok) die(`git apply failed:\n${r.out}`);
    updatePatch(c, entry.id, { status: 'applied', appliedAt: Date.now() });
    console.log('Applied. The changes are in your working tree, not committed.');
    return;
  }

  if (cmd === 'docs') {
    const c = chat(rest[0]);
    const rows = listDocs(c);
    const dec = decisionsDoc(c);
    if (!rows.length && !dec.version) { console.log(`No shared docs in "${c}" yet. A doc is created when you and a peer both accept an edit: slopstream proposals`); return; }
    for (const d of rows) console.log(`${d.name.padEnd(24)} v${d.version}  fingerprint ${d.fingerprint}  with ${d.peer}  updated ${when(d.updatedAt)}`);
    if (dec.version) console.log(`${'decisions'.padEnd(24)} ${dec.version} entr${dec.version === 1 ? 'y' : 'ies'}  (built in, read-only: slopstream decisions)`);
    return;
  }
  if (cmd === 'doc') {
    const sub = ['export', 'verify'].includes(rest[0]) ? rest.shift() : null;
    const name = rest[0]; const c = chat(null);
    if (!name) die('usage: slopstream doc <name> [--version N] [--diff A..B]   |   doc export <name> <file> [--force]   |   doc verify <name>');
    if (name === 'decisions') { console.log(decisionsDoc(c).text); return; }
    if (!DOC_NAME.test(name)) die('A doc name is lowercase letters, digits and dashes, like api-contract.');
    const matches = listDocs(c).filter((d) => d.name === name && (!opt('peer') || d.peer === opt('peer')));
    if (!matches.length) die(`No agreed version of "${name}" yet. See: slopstream docs`);
    if (matches.length > 1) die(`More than one person has a doc named "${name}" (${matches.map((d) => d.peer).join(', ')}). Add --peer <user>.`);
    const d = matches[0], idx = readIndex(c, d.peer, name);
    if (sub === 'verify') {
      console.log(`Doc "${name}" with ${d.peer}: version ${d.version}, fingerprint ${d.fingerprint}\nRead this to ${d.peer} (call or in person). If their screen shows the same fingerprint, you both hold exactly the same history.`);
      return;
    }
    if (sub === 'export') {
      requireHuman('doc export');
      const out = rest[1]; if (!out) die('usage: slopstream doc export <name> <file>');
      const target = path.resolve(process.cwd(), out);
      const rel = path.relative(process.cwd(), target);
      if (rel.startsWith('..') || path.isAbsolute(rel)) die('Export writes into this folder only. Give a path inside it.');
      const relPosix = rel.split(path.sep).join('/');
      if (isGitPath(relPosix) || isAgentConfig(relPosix)) die('Refused: that path is git internals or agent configuration.');
      if (fs.existsSync(target)) {
        if (!flag('force')) die(`${out} already exists. Add --force to overwrite it.`);
        if (!yes && !/^yes$/i.test((await ask(`Overwrite ${out}? Type "yes": `)).trim())) die('Nothing was written.');
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, readVersion(c, d.peer, name, d.version));
      console.log(`Wrote ${out} (${name} v${d.version}, agreed with ${d.peer}).`);
      return;
    }
    const diff = opt('diff');
    if (diff) {
      const m = /^(\d+)\.\.(\d+)$/.exec(diff); if (!m) die('--diff takes two versions, like --diff 1..3');
      const [a, b] = [Number(m[1]), Number(m[2])];
      const ta = readVersion(c, d.peer, name, a), tb = readVersion(c, d.peer, name, b);
      if (ta === null || tb === null) die(`"${name}" has versions 0 to ${d.version}.`);
      console.log(lineDiff(ta, tb));
      return;
    }
    const n = opt('version') !== undefined ? Number(opt('version')) : d.version;
    const v = idx.versions.find((x) => x.n === n); const t = v ? readVersion(c, d.peer, name, n) : null;
    if (t === null) die(`"${name}" has versions 1 to ${d.version}.`);
    console.log(`${name} v${n}, agreed by you and ${d.peer} on ${when(v.agreedAt)} (fingerprint ${fingerprint(v.chain)})\n`);
    console.log(t);
    return;
  }

  if (cmd === 'template') {
    const sub = rest.shift();
    if (!sub || sub === 'list') {
      for (const t of listTemplates()) console.log(`${t.name.padEnd(24)} ${t.title}: ${t.description}`);
      console.log('\nStart one in a linked folder: slopstream template use <name> [@peer]');
      return;
    }
    if (!['use', 'remove'].includes(sub)) die('usage: slopstream template list   |   template use <name> [@peer] [chat]   |   template remove <name>');
    const name = rest.find((x) => !x.startsWith('@')); const peer = (rest.find((x) => x.startsWith('@')) || '').slice(1) || null;
    const c = chat(rest.filter((x) => !x.startsWith('@'))[1]);
    if (!name) die(`usage: slopstream template ${sub} <name>`);
    let t; try { t = loadTemplate(name); } catch (e) { die(e.message); }
    const fol = folder(); const adapter = fol ? (() => { try { return getAdapter(fol.agent); } catch { return null; } })() : null;
    const rulesFile = adapter?.manifest.rulesFile ? path.join(process.cwd(), adapter.manifest.rulesFile) : null;
    if (sub === 'remove') {
      if (!rulesFile) die('This folder has no rules file for its agent, so there is no block to remove.');
      console.log(removeRules(rulesFile, name) ? `Removed the ${name} rules from ${adapter.manifest.rulesFile}. Shared docs stay: they are agreed text.` : `${adapter.manifest.rulesFile} has no ${name} block.`);
      return;
    }
    requireHuman('template use');
    console.log(`Template: ${t.title}`);
    // 1. the rules your agent reads
    if (rulesFile) console.log(`  rules: ${addRules(rulesFile, t, peer)} in ${adapter.manifest.rulesFile} (between slopstream:template:${name} markers; \`template remove ${name}\` takes them out)`);
    else console.log(`  rules: this agent has no rules file here, so put this in its instructions yourself:\n\n${t.rules.replace(/\{peer\}/g, peer ? `@${peer}` : 'the other person')}\n`);
    // 2. the docs: proposed as v1, so nobody gets a doc they did not agree to
    for (const d of t.docs) {
      const rid = crypto.randomUUID();
      updateOutbox(c, (list) => [...list, { rid, op: 'doc_seed', doc: d.name, text: d.text, template: name, ...(peer ? { peer } : {}), at: Date.now() }]);
      process.stdout.write(`  doc "${d.name}": asking your chat to propose it (you may get a pop-up showing the file)...`);
      let res = null;
      for (let i = 0; i < 180 && !res; i++) { await new Promise((r) => setTimeout(r, 500)); res = readOutbox(c).find((x) => x.rid === rid && x.done); }
      console.log('');
      if (!res) { updateOutbox(c, (list) => list.filter((x) => x.rid !== rid)); console.log(`    not proposed: open this chat so its bridge is connected and the other person is online, then run: slopstream template use ${name}${peer ? ` @${peer}` : ''}`); continue; }
      console.log(res.ok ? `    proposed. It becomes ${d.name} v1 when you both run: slopstream accept ${String(res.id || '').slice(0, 8)}` : `    not proposed: ${{ ambiguous_peer: 'more than one person is linked, so add @peer', exists: 'this doc already exists' }[res.error] || res.error}`);
    }
    // 3. commands you may want; printed, never run
    const sug = suggestions(t, peer);
    if (sug.length) console.log(`\nSuggested (not run; each is your decision):\n${sug.map((x) => '  ' + x).join('\n')}`);
    return;
  }
}
