#!/usr/bin/env node
// slopstream CLI: setup, pairing (human-approved on BOTH sides), links, unlink, init.
// Deliberately NOT available to the agent.

import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import readline from 'node:readline';
import { loadConfig, saveConfig, deleteSecret, deleteSecrets, configFile, DEFAULT_RELAY, codexThreadFile, pausedFile, defaultHome } from './config.js';
import { admin, nextMsg, normCode } from './net.js';
import { runInit, runUninit } from './init.js';
import { maybeNotifyUpdate } from './update-check.js';
import { RelayError, explain } from './errors.js';
import { detectAgents, chooseAgent, describeChoice, agentRows, renderAgents, initNotes } from './agents.js';
import { requireAdapter, adapterIds } from './adapters/index.js';
import { responderAvailable } from './responder.js';
import { runLogin, openBrowser } from './login.js';
import { httpBase, getJson } from './http.js';
import { runDoctor, readFolder } from './doctor.js';
import { loadProposals, readDecisions, readOutbox, updateOutbox, TERMINAL, replyCount } from './proposals.js';
import { unseen as digestUnseen, readDigest, markSeen as digestMarkSeen, formatDigest } from './digest.js';
import { loadChatSettings, saveChatSettings, modeFor, loosens, QUESTION_MODES, MODE_LIMITS, QUIET_RE } from './chat-settings.js';
import { readLog, formatEntry, parseSince, clearLogs, logFiles } from './history.js';
import { ensureKeys, keysProblem, loadLocalKeys, fetchDeviceList, linkThisDevice, approveDeviceLink, removeFromDeviceList, buildDeviceList, deviceEntry, deviceLabel, saveLocalKeys, publishDeviceList } from './keys-local.js';
import { newInviteSecret, fragmentFor, saveInviteSecret, deleteInviteSecret, sweepInviteSecrets, parseInvite, verifyJoiner } from './verified.js';
import { getPin, pin as setPin, markVerified, repin, hostOf } from './peers.js';
import { verifyDeviceList, ikFingerprint, safetyNumber, joinProof, deviceCode, generateIdentity, generateDevice, keyId } from './crypto/keys.js';
import { demoUp, demoStatus, demoPeer, demoDown } from './demo.js';
import { runCollab, COLLAB_COMMANDS } from './cli-collab.js';
import { ALLOW_TOKENS, clearFiles } from './attachments.js';

const args = process.argv.slice(2);
const yes = args.includes('--yes');
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined; };
const optVals = new Set(['peer', 'since', 'relay', 'agent', 'chat', 'home', 'a', 'b', 'c', 'port', 'dir', 'side', 'linger', 'to', 'relay-data', 'turns', 'budget', 'snippet-lines', 'quiet', 'limit', 'version', 'diff', 'template'].map(n => args.indexOf(`--${n}`)).filter(i => i >= 0).map(i => i + 1));
const pos = args.filter((a, i) => !a.startsWith('--') && !optVals.has(i));
const [cmd, ...rest] = pos;
const die = (m) => { console.error(m); process.exit(1); };

const ask = (q) => new Promise((res) => { const rl = readline.createInterface({ input: process.stdin, output: process.stdout }); rl.question(q, a => { rl.close(); res(a); }); });

// Stops a prompt-injected agent from linking chats on its own: an agent's shell tool has no TTY, a person's terminal does.
function requireHuman(action) {
  if (process.stdin.isTTY && process.stdout.isTTY) return;
  if (process.env.SLOPSTREAM_ALLOW_NONINTERACTIVE === '1') return; // tests only
  die(`"slopstream ${action}" must be typed by a person in a terminal, not run by an agent or a script.`);
}

// Folder name -> a valid chat label.
function defaultChat(cwd) {
  return path.basename(cwd).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'chat';
}

// Wire this folder up and say what to do next. Called BEFORE waiting, so the folder is ready even if the terminal closes.
// Which agent this folder is for: --agent, else what's installed and what the folder already has (bridge/agents.js).
async function pickAgent() {
  const choice = await chooseAgent({ flag: opt('agent'), detected: detectAgents({ cwd: process.cwd() }), isTTY: !!(process.stdin.isTTY && process.stdout.isTTY), ask });
  if (!opt('agent')) console.log(describeChoice(choice));
  for (const w of choice.warnings) console.log(`WARNING: ${w}`);
  const adapter = (() => { try { return requireAdapter(choice.agent); } catch (e) { die(e.message); } })();
  const notes = initNotes(adapter);
  if (notes.refuse) die(`${adapter.name}: ${notes.refuse}`);
  for (const w of notes.warnings) console.log(`WARNING: ${w}`);
  return choice.agent;
}

async function initFolder(chat) {
  const r = runInit({ chat, agent: await pickAgent(), cwd: process.cwd(), home: opt('home') });
  console.log(`Set up ${r.agent} in ${process.cwd()}: wrote ${r.written.join(' and ')}`);
  for (const w of r.warnings || []) console.log(`WARNING: ${w}`);
  return r;
}
function printStart(r) {
  if (r) console.log(r.next.join('\n'));
  else console.log('Start the linked session with:\n  claude --dangerously-load-development-channels server:slopstream');
}
const peersOf = (members) => members.map(p => `${p.user}/${p.chat}`).join(', ');
const who = (u) => `@${u.user}${u.github ? ` (github.com/${u.github})` : ''}`;

async function ensureLoggedIn(relay) {
  return loadHuman() || await runLogin({ relay });
}

// Does this relay want a click in the browser (signed in to GitHub) before a chat becomes reachable by someone new?
// Then the browser page IS the approval, so the terminal y/N is skipped. An old relay has no such flag: the terminal flow stays.
async function browserConfirms(cfg) {
  if (cfg.auth !== 'github') return false;
  try { return (await getJson(`${httpBase(cfg.relay)}/v1/info`)).confirmLinks === true; } catch { return false; }
}

// Like nextMsg, but if the relay parks the request until the person confirms in the browser, show the link and keep waiting.
// `retryHint` says what to run when the confirmation expires before anyone clicked.
async function waitConfirming(ws, cfg, types, mine, retryHint, firstTimeout = 0, what = 'linked') {
  let timeout = firstTimeout;
  for (;;) {
    const m = await nextMsg(ws, [...types, 'confirm_required', 'confirm_expired', 'confirm_declined'], timeout, mine);
    if (m.t === 'confirm_required') {
      console.log(`\nApprove in your browser: ${m.url}   (link expires in ${Math.max(1, Math.round(m.expiresInSec / 60))} minutes)`);
      openBrowser(m.url, { allowOrigin: httpBase(cfg.relay) });
      timeout = 0; continue;
    }
    if (m.t === 'confirm_expired') die(`The confirmation expired. Nothing was ${what}.\n  → ${retryHint}`);
    if (m.t === 'confirm_declined') die(`You declined in the browser. Nothing was ${what}.`);
    return m;
  }
}

const loadHuman = () => loadConfig(defaultHome(), { migrate: true }); // human commands only: moves an old plain-file token into the keychain
// Commands that need a newer relay say so once, instead of waiting for an answer that never comes.
async function needRelayProtocol(cfg, min, what) {
  let p = null;
  try { p = (await getJson(`${httpBase(cfg.relay)}/v1/info`)).protocol; } catch { return; } // unreachable: the command's own error will say so
  if (typeof p === 'number' && p < min) die(`This relay is older than slopstream (protocol ${p}, needs ${min}) and doesn't support ${what}.\n  → Ask the relay's operator to update it, or use a relay that does.`);
}

// A human command's connection, with this device's keys checked first (made on the very first run). Stops with the reason if they're not usable.
async function adminKeyed(cfg) {
  const ws = await admin(cfg);
  let r = await ensureKeys(cfg, ws);
  if (r.status === 'needs_link') {
    try { r = { status: (await linkThisDevice(cfg, ws)).status }; console.log('This device is linked: it has your security keys now.'); }
    catch (e) { ws.close(); die(e.message); }
  }
  const problem = keysProblem(r);
  if (problem) { ws.close(); die(problem); }
  if (r.status === 'created') console.log('Made this device\'s encryption keys and published your signed device list.');
  return ws;
}

// The inviter's yes/no. A joiner whose key was verified by the invite link goes through the usual prompt (or the browser click);
// one who could not be verified must be typed "yes" in full (or --yes), after the warning.
async function approveVerified(vr, viaBrowser, prompt) {
  if (vr.verified) return viaBrowser || yes || /^y(es)?$/i.test((await ask(prompt)).trim());
  console.log(vr.note);
  return yes || /^yes$/i.test((await ask('This person could not be verified. Type yes to approve anyway: ')).trim());
}

const needCfg = () => loadHuman() || die('Not set up. Run: slopstream login');

async function main() {
  switch (cmd) {
    case 'setup': {
      const [relay, user, token] = rest;
      if (!relay || !user || !token) die('usage: slopstream setup <relay-url e.g. wss://host or ws://127.0.0.1:8787> <user> <token>');
      const cfg = { relay, user, token };
      const ws = await admin(cfg); ws.close();
      saveConfig(cfg);
      console.log(`OK. Authenticated as "${user}". Saved to ${configFile()}`);
      break;
    }
    case 'link': {
      requireHuman('link');
      const cfg = await ensureLoggedIn(DEFAULT_RELAY);
      // `link @alice [chat]`: an invite only @alice can use. Otherwise `link [chat]` makes a link anyone you send it to can use.
      const target = rest[0]?.startsWith('@') ? rest[0].slice(1) : null;
      const chat = (target ? rest[1] : rest[0]) || defaultChat(process.cwd());
      console.log(`Chat label: ${chat}`);
      const ws = await adminKeyed(cfg);
      ws.send(JSON.stringify({ t: 'list_links' }));
      const { links } = await nextMsg(ws, ['links'], 5000);
      const mineLink = links.find(l => l.members.some(m => m.user === cfg.user && m.chat === chat));
      const add = args.includes('--add');
      if (mineLink && !add) {
        const peers = peersOf(mineLink.members.filter(m => !(m.user === cfg.user && m.chat === chat)));
        die(`"${chat}" is already linked with ${peers}. To add another person to that group, run: slopstream link --add`);
      }
      const init = args.includes('--no-init') ? null : await initFolder(chat);
      ws.send(JSON.stringify({ t: add ? 'invite_create' : 'pair_create', chat, ...(target ? { for: target } : {}) }));
      const c = await nextMsg(ws, ['pair_code']);
      const mine = (m) => normCode(m.code) === normCode(c.code);
      const until = new Date(Date.now() + c.expiresInSec * 1000).toLocaleString();
      // The secret after # never reaches the relay (browsers don't send fragments). It lets the joiner prove it saw the whole link.
      const myIk = loadLocalKeys(cfg).ik;
      let fullUrl = c.url || c.code;
      if (myIk && c.url) { const sec = newInviteSecret(); saveInviteSecret(c.code, sec); fullUrl = `${c.url}#${fragmentFor(myIk.pub, sec)}`; }
      sweepInviteSecrets();
      console.log(`\nSend this to ${target ? `@${target}` : 'your teammate'}:\n\n  Link our agents: ${fullUrl}\n\n${myIk ? 'Send the whole link, including the part after #: it is what lets you both check each other\'s security keys.\n\n' : ''}(valid for ${Math.round(c.expiresInSec / 3600)} hours, works once${target ? `, and only @${target} can use it` : ''}). Waiting for them to join... (Ctrl+C is fine; approve later with: slopstream requests)`);
      if (target) console.log(`If @${target} uses slopstream on this relay, they'll also see it in: slopstream requests`);
      const stays = () => { console.log(`\nThe invite stays valid until ${until}. When someone uses it, approve with: slopstream requests`); process.exit(0); };
      process.on('SIGINT', stays); ws.on('close', stays);
      const viaBrowser = await browserConfirms(cfg);
      const req = await nextMsg(ws, ['pair_request'], 0, mine);
      console.log(`\n${who(req.from)} wants to link their chat "${req.from.chat}" with your chat "${chat}".`);
      const vr = await verifyJoiner({ ws, cfg, requester: { user: req.from.user, proof: req.proof }, code: req.code });
      if (vr.refuse) { ws.send(JSON.stringify({ t: 'pair_decision', code: req.code, ok: false })); ws.off('close', stays); process.off('SIGINT', stays); ws.close(); die(vr.note); }
      const ok = await approveVerified(vr, viaBrowser, `Approve? [y/N] `);
      ws.send(JSON.stringify({ t: 'pair_decision', code: req.code, ok }));
      const r = await waitConfirming(ws, cfg, ['paired', 'pair_denied'], mine, `Run: slopstream approve ${req.code}`);
      ws.off('close', stays); process.off('SIGINT', stays);
      deleteInviteSecret(req.code);
      if (r.t === 'paired') { console.log(`Linked! ${chat} <-> ${peersOf(r.members)}`); printStart(init); } else console.log('Denied.');
      ws.close(); break;
    }
    case 'join': {
      requireHuman('join');
      const input = rest[0]; if (!input) die('usage: slopstream join <code-or-link> [chat-label]');
      const parsed = parseInvite(input);
      const relayFromUrl = parsed.relay, code = parsed.code;
      if (!code) die('That does not look like an invite code or link.');
      let cfg = loadHuman();
      if (cfg && relayFromUrl && httpBase(cfg.relay) !== httpBase(relayFromUrl)) {
        die(`This invite is for ${relayFromUrl} but you're logged in to ${cfg.relay}. Run: slopstream logout, then try again.`);
      }
      cfg = cfg || await runLogin({ relay: relayFromUrl || DEFAULT_RELAY });
      const inv = await getJson(`${httpBase(cfg.relay)}/v1/invite/${code}`);
      if (inv.status === 'used') die(explain('bad_code', 'That invite was already used.'));
      if (inv.status !== 'open') die(explain('bad_code', 'That invite is unknown or has expired.'));
      const chat = rest[1] || defaultChat(process.cwd());
      const ws = await adminKeyed(cfg);
      // Check the inviter's security key BEFORE asking for anything: with the full link it must match the fingerprint in it.
      const myIk = loadLocalKeys(cfg).ik;
      let got = null; try { got = await fetchDeviceList(ws, inv.inviter, code); } catch { /* handled below */ }
      const host = hostOf(cfg.relay);
      const cur = getPin(host, inv.inviter);
      const check = got ? verifyDeviceList(got.list, got.sig, inv.inviter, cur ? { ik: cur.ik, dlVersion: cur.dlVersion } : null) : { ok: false, reason: 'no_keys' };
      const mismatch = `The security key for @${inv.inviter} doesn't match the link they sent you. Someone may be intercepting. Nothing was linked.`;
      if (parsed.fp && !(check.ok && ikFingerprint(got.list.ik) === parsed.fp)) { ws.close(); die(mismatch); }
      if (check.ok) { setPin(host, inv.inviter, { ik: got.list.ik, verified: !!parsed.fp, via: parsed.fp ? 'invite' : 'tofu', dlVersion: got.list.version }); }
      else if (check.reason === 'key_changed') { ws.close(); die(`@${inv.inviter}'s security key is different from the one you pinned earlier. Nothing was linked.\n  → Run: slopstream verify ${inv.inviter}`); }
      else if (got) { ws.close(); die(`@${inv.inviter}'s security key list did not verify (${check.reason}). Nothing was linked.`); }
      if (check.ok && parsed.fp) console.log(`Checked: @${inv.inviter}'s security key matches the link.`);
      else if (check.ok) console.log(`Note: this invite came without its security check (the part after # was left out), so @${inv.inviter} is not verified. Compare safety numbers after linking: slopstream verify ${inv.inviter}`);
      console.log(`Link this folder (chat "${chat}") with @${inv.inviter}'s chat "${inv.chat}"?\nTheir agent will be able to send messages here; you approve each one.`);
      const viaBrowser = await browserConfirms(cfg);
      if (!viaBrowser && !yes && !/^y(es)?$/i.test((await ask('[y/N] ')).trim())) { ws.close(); die('Cancelled.'); }
      const init = args.includes('--no-init') ? null : await initFolder(chat);
      const proof = parsed.s && myIk ? joinProof(parsed.s, code, cfg.user, myIk.pub) : null;
      ws.send(JSON.stringify({ t: 'pair_accept', code, chat, ...(proof ? { proof } : {}) }));
      await waitConfirming(ws, cfg, ['pair_waiting'], (m) => normCode(m.code) === code, 'Run the same command again: slopstream join ' + input, 8000);
      console.log(`Waiting for @${inv.inviter} to approve... (you can close this; check later with: slopstream links)`);
      const r = await nextMsg(ws, ['paired', 'pair_denied'], 0, (m) => normCode(m.code) === code);
      if (r.t === 'paired') { console.log(`Linked! ${chat} <-> ${peersOf(r.members)}`); printStart(init); } else console.log('Denied by the other side.');
      ws.close(); break;
    }
    case 'login': {
      await runLogin({ relay: opt('relay') });
      break;
    }
    case 'devices': {
      const cfg = needCfg(); const ws = await adminKeyed(cfg);
      if (rest[0] === 'add') {
        requireHuman('devices add');
        ws.send(JSON.stringify({ t: 'device_link_list' }));
        const { pending } = await nextMsg(ws, ['device_links'], 5000);
        if (!pending.length) { ws.close(); die('No device is waiting to be added. On the new device, run: slopstream login   (or any slopstream command)'); }
        for (const p of pending) {
          console.log(`\nA device wants to be added to your account: ${p.label}\nDevice code (computed here from its key):  ${deviceCode(p.pub)}`);
          const a = (await ask('Do these 20 digits match the other screen? Type yes: ')).trim();
          if (!/^yes$/i.test(a)) { console.log('Skipped. If the digits differ, someone may be interfering: do not add it.'); continue; }
          try { await approveDeviceLink(cfg, ws, p); console.log(`Added ${p.label}. It has your security keys now.`); }
          catch (e) { ws.close(); die(e.message); }
        }
        ws.close(); break;
      }
      if (rest[0] === 'revoke') {
        if (!rest[1]) die('usage: slopstream devices revoke <id-prefix>');
        ws.send(JSON.stringify({ t: 'device_list' }));
        const { devices } = await nextMsg(ws, ['devices'], 5000);
        const hits = devices.filter(d => d.id.startsWith(rest[1]));
        if (hits.length !== 1) die(hits.length ? 'that prefix matches more than one device; use more characters' : 'no device with that id');
        ws.send(JSON.stringify({ t: 'device_revoke', id: hits[0].id }));
        await nextMsg(ws, ['device_revoked'], 5000);
        console.log(`Revoked ${hits[0].label} (${hits[0].id.slice(0, 8)}).`);
        const res = await removeFromDeviceList(cfg, ws, hits[0].id);
        console.log({ updated: 'Its encryption key was removed from your signed device list, so peers stop encrypting to it.',
          absent: 'It had no key in your signed device list.',
          no_identity_key: 'This device has no identity key, so your signed device list was not updated. Run this on a device that has one to remove its key.',
          last_device: 'Its key is the only one in your signed device list, so the list was left as it is.' }[res]);
      } else {
        ws.send(JSON.stringify({ t: 'device_list' }));
        const { devices } = await nextMsg(ws, ['devices'], 5000);
        const signed = await fetchDeviceList(ws, cfg.user);
        const mineKey = loadLocalKeys(cfg).dk?.keyId;
        if (!devices.length) console.log('(no devices; this login uses a legacy token)');
        for (const d of devices) {
          const e = signed?.list.devices.find(x => x.relayDeviceId === d.id);
          console.log(`${d.id.slice(0, 8)}  ${d.label.padEnd(30)}  last seen ${new Date(d.lastSeenAt).toLocaleString()}${d.current ? '  (this device)' : ''}${e ? `  key ${e.keyId}${e.keyId === mineKey ? ' (this device\'s key)' : ''}, in your signed list` : '  no key in your signed list'}`);
        }
        if (signed) console.log(`\nSigned device list v${signed.list.version}: ${signed.list.devices.map(d => `${d.label} [${d.keyId}]`).join(', ')}`);
      }
      ws.close(); break;
    }
    case 'keys': {
      if (rest[0] !== 'reset') die('usage: slopstream keys reset');
      requireHuman('keys reset');
      const cfg = needCfg();
      console.log(`This makes new security keys for @${cfg.user}. Everyone you are linked with will see a key-change warning and must run "slopstream verify" before messages with you flow again. Your other devices will need to be linked again. Use it only if you lost every device that has your keys.`);
      if (!/^reset$/.test((await ask('Type reset to continue: ')).trim())) die('Not reset.');
      const ws = await admin(cfg);
      const cur = ws.welcome?.protocol >= 5 ? await fetchDeviceList(ws, cfg.user) : die('This relay does not support security keys.');
      const ik = generateIdentity(), dk = generateDevice(); dk.keyId = keyId(dk.pub);
      const signed = buildDeviceList({ user: cfg.user, ik, version: (cur?.list.version || 0) + 1, devices: [deviceEntry(dk, deviceLabel(), cfg.deviceId)] });
      ws.send(JSON.stringify({ t: 'keys_publish', ...signed }));
      await waitConfirming(ws, cfg, ['keys_published'], () => true, 'Nothing was changed. Run: slopstream keys reset', 0, 'changed');
      saveLocalKeys(cfg, { ik, dk });
      console.log('Done. You have new security keys. Tell the people you are linked with to run: slopstream verify ' + cfg.user);
      ws.close(); break;
    }
    case 'logout': {
      const cfg = loadConfig();
      if (cfg && cfg.auth === 'github' && cfg.deviceId && cfg.token) {
        try { const ws = await admin(cfg); ws.send(JSON.stringify({ t: 'device_revoke', id: cfg.deviceId })); await nextMsg(ws, ['device_revoked'], 3000).catch(() => {}); ws.close(); } catch { /* relay unreachable: still log out locally */ }
      }
      deleteSecret(cfg);
      fs.rmSync(configFile(), { force: true });
      console.log('Logged out.');
      break;
    }
    case 'requests': {
      const rqcfg = needCfg(); const ws = await adminKeyed(rqcfg);
      ws.send(JSON.stringify({ t: 'list_requests' }));
      const { invites, incoming = [] } = await nextMsg(ws, ['requests'], 5000);
      if (incoming.length) {
        console.log('Invites for you:');
        for (const v of incoming) console.log(`  ${v.code}  from @${v.from.user}${v.from.github ? ` (github.com/${v.from.github})` : ''}, chat "${v.chat}"  expires ${new Date(v.expiresAt).toLocaleString()}\n    → slopstream join ${v.code}`);
        console.log('');
      }
      if (!invites.length) console.log(incoming.length ? 'No invites of yours are open.' : 'No open invites.');
      for (const v of invites) {
        const r = v.requester;
        console.log(`${v.code}  ${v.kind}  chat "${v.chat}"  expires ${new Date(v.expiresAt).toLocaleString()}  ` +
          (r ? `REQUEST from ${r.user}${r.github ? ` (github.com/${r.github})` : ''} (chat "${r.chat}")  -> slopstream approve ${v.code}` : 'unused'));
        if (r) { const vr = await verifyJoiner({ ws, cfg: rqcfg, requester: { user: r.user, proof: r.proof }, code: v.code }); console.log(vr.verified ? `    ✓ @${r.user}'s security key is verified by the invite link` : `    ${vr.note}`); }
      }
      ws.close(); break;
    }
    case 'approve':
    case 'deny': {
      if (cmd === 'approve') requireHuman(cmd);
      const code = rest[0]; if (!code) die(`usage: slopstream ${cmd} <code>${cmd === 'approve' ? ' [--yes]' : ''}`);
      const apcfg = needCfg();
      const ws = await adminKeyed(apcfg);
      ws.send(JSON.stringify({ t: 'list_requests' }));
      const { invites } = await nextMsg(ws, ['requests'], 5000);
      const v = invites.find(x => normCode(x.code) === normCode(code));
      if (!v) die(`No open invite ${code}.`);
      if (!v.requester) {
        if (cmd === 'approve') die(`Nobody has used invite ${v.code} yet.`);
        // `deny` on an invite nobody used withdraws it.
        ws.send(JSON.stringify({ t: 'invite_cancel', code: v.code }));
        const c = await nextMsg(ws, ['invite_cancelled'], 5000);
        console.log(`Withdrew invite ${c.code}.`);
        ws.close(); break;
      }
      let ok = false;
      if (cmd === 'approve') {
        const r = v.requester;
        console.log(`${r.user}${r.github ? ` (github.com/${r.github})` : ''} wants to link their chat "${r.chat}" with your chat "${v.chat}".`);
        const vr = await verifyJoiner({ ws, cfg: apcfg, requester: { user: r.user, proof: r.proof }, code: v.code });
        if (vr.refuse) { ws.send(JSON.stringify({ t: 'pair_decision', code: v.code, ok: false })); ws.close(); die(vr.note); }
        ok = await approveVerified(vr, await browserConfirms(apcfg), 'Approve? [y/N] ');
      }
      const mine = (m) => normCode(m.code) === normCode(v.code);
      const done = waitConfirming(ws, apcfg, ['paired', 'pair_denied'], mine, `Run: slopstream approve ${v.code}`, cmd === 'approve' ? 0 : 5000);
      ws.send(JSON.stringify({ t: 'pair_decision', code: v.code, ok }));
      const r = await done;
      deleteInviteSecret(v.code);
      console.log(r.t === 'paired' ? `Linked: ${v.chat} <-> ${r.members.map(p => `${p.user}/${p.chat}`).join(', ')}` : 'Denied.');
      ws.close(); break;
    }
    case 'mode': {
      // slopstream mode [chat] [@user] [questions approve|auto|off] [attach code,text,...] [--turns N] [--budget N] [--snippet-lines N] [--quiet HH:MM-HH:MM|none] [guard on|off]
      const toks = [...rest]; let chat = null, peer = null; const patch = {}; let guard;
      if (toks[0] && !toks[0].startsWith('@') && !['questions', 'guard', 'attach'].includes(toks[0])) chat = toks.shift();
      while (toks.length) {
        const t = toks.shift();
        if (t.startsWith('@')) peer = t.slice(1);
        else if (t === 'questions') { const v = toks.shift(); if (!QUESTION_MODES.includes(v)) die(`questions must be one of: ${QUESTION_MODES.join(', ')} (you gave "${v || ''}").`); patch.questions = v; }
        else if (t === 'attach') { const v = (toks.shift() || '').split(',').filter(Boolean); const bad = v.filter((x) => !ALLOW_TOKENS.includes(x)); if (!v.length || bad.length) die(`attach takes a comma-separated list of: ${ALLOW_TOKENS.join(', ')} (you gave "${bad.join(',') || ''}").`); patch.attachTypes = [...new Set(v)]; }
        else if (t === 'guard') { const v = toks.shift(); if (!['on', 'off'].includes(v)) die(`guard must be on or off (you gave "${v || ''}").`); guard = v === 'on'; }
        else die(`I don't know what "${t}" means here.\n  → usage: slopstream mode [chat] [@user] [questions approve|auto|off] [--turns N] [--budget N] [--snippet-lines N] [--quiet HH:MM-HH:MM|none] [guard on|off]`);
      }
      const num = (flag, key, label) => { const v = opt(flag); if (v === undefined) return; const n = Number(v); const [lo, hi] = MODE_LIMITS[key];
        if (!Number.isInteger(n) || n < lo || n > hi) die(`--${flag} must be a whole number from ${lo} to ${hi} (you gave "${v}").`); patch[key] = n; };
      num('turns', 'maxTurns'); num('budget', 'dailyBudget'); num('snippet-lines', 'snippetLines');
      const q = opt('quiet');
      if (q !== undefined) { if (q === 'none') patch.quietHours = null; else if (QUIET_RE.test(q)) patch.quietHours = q; else die(`--quiet must look like 22:00-08:00, or "none" (you gave "${q}").`); }
      if (!chat) chat = readFolder(process.cwd())?.chat || defaultChat(process.cwd());
      if (peer !== null && !/^[a-zA-Z0-9._-]{1,40}$/.test(peer)) die(`"${peer}" is not a valid username.`);
      const settings = loadChatSettings(chat);
      const cur = modeFor(settings, peer || '');
      const describe = (label, m) => `  ${label.padEnd(14)} questions ${m.questions}, up to ${m.maxTurns} turns, ${m.dailyBudget} automatic answers a day, ${m.snippetLines} code lines, quiet hours ${m.quietHours || 'none'}, files accepted: ${(m.attachTypes || []).join(',') || 'none'}`;
      if (!Object.keys(patch).length && guard === undefined) {
        console.log(`Modes for chat "${chat}" (tool guard ${settings.guard ? 'on' : 'off'}):`);
        console.log(describe('everyone else', modeFor(settings, '')));
        for (const p of Object.keys(settings.peers)) console.log(describe(`@${p}`, modeFor(settings, p)));
        break;
      }
      const loose = Object.entries(patch).some(([k, v]) => loosens(k, cur[k], v)) || (guard !== undefined && loosens('guard', settings.guard, guard));
      if (loose) requireHuman('mode (this loosens a setting)');
      if (patch.questions === 'auto' && !responderAvailable()) die("Automatic answers need Claude Code installed (Codex isn't verified for this yet).\n  → Install Claude Code, then try again.");
      if (peer) settings.peers[peer] = { ...settings.peers[peer], ...patch }; else settings.default = { ...settings.default, ...patch };
      if (guard !== undefined) settings.guard = guard;
      saveChatSettings(chat, settings);
      console.log(`Saved. ${peer ? `@${peer}` : 'Everyone else'} in "${chat}":\n${describe('', modeFor(settings, peer || '')).trim()}${guard !== undefined ? `\n  tool guard ${guard ? 'on' : 'off'}` : ''}`);
      break;
    }
    case 'digest': {
      const chat = rest[0] || readFolder(process.cwd())?.chat || defaultChat(process.cwd());
      const entries = digestUnseen(chat);
      const text = formatDigest(entries);
      console.log(text || `Nothing new for "${chat}": your agent hasn't handled anything by itself since you last looked.`);
      if (entries.length) digestMarkSeen(chat);
      break;
    }
    case 'proposals':
    case 'decisions':
    case 'accept':
    case 'reject':
    case 'withdraw': {
      const home = defaultHome();
      const chatsWithProposals = () => { try { return fs.readdirSync(path.join(home, 'chats')).filter(f => f.endsWith('.proposals.json')).map(f => f.slice(0, -'.proposals.json'.length)); } catch { return []; } };
      const folderChat = readFolder(process.cwd())?.chat || null;
      if (cmd === 'decisions') {
        const chat = rest[0] || folderChat || defaultChat(process.cwd());
        const ds = readDecisions(chat);
        if (!ds.length) { console.log(`No decisions recorded for "${chat}" yet.`); break; }
        for (const d of ds) console.log(`${new Date(d.at).toLocaleString()}  ${d.title}\\n    agreed by ${d.by.join(' and ')}  (${d.id.slice(0, 8)})\\n${d.text.split('\\n').map(l => '    │ ' + l).join('\\n')}`);
        break;
      }
      if (cmd === 'proposals') {
        const chats = rest[0] ? [rest[0]] : (folderChat ? [folderChat] : chatsWithProposals());
        let any = false;
        for (const chat of chats) for (const p of Object.values(loadProposals(chat))) {
          any = true;
          const mine = p.me && !TERMINAL.has(p.status) && !p.accepts[p.me];
          console.log(`${p.id.slice(0, 8)}  ${p.status.padEnd(18)}  ${p.title}   (${chat}, with ${p.parties.filter(x => x !== p.me).join(', ')}, version ${p.versions.length})${mine ? '  ← waiting for you' : ''}${!TERMINAL.has(p.status) ? `\\n    → slopstream accept ${p.id.slice(0, 8)}   or   slopstream reject ${p.id.slice(0, 8)}` : ''}`);
        }
        if (!any) console.log('No proposals yet. When your agent and a peer\'s agent draft one, it shows up here.');
        break;
      }
      // accept / reject / withdraw: a person at a terminal (E15). The running bridge of that chat sends it.
      requireHuman(cmd);
      const prefix = rest[0]; if (!prefix) die(`usage: slopstream ${cmd} <proposal-id>   (see: slopstream proposals)`);
      const hint = opt('chat') || null;
      const hits = (hint ? [hint] : chatsWithProposals()).flatMap(chat => Object.values(loadProposals(chat)).filter(p => p.id.startsWith(prefix)).map(p => ({ chat, p })));
      if (hits.length !== 1) die(hits.length ? 'That id matches more than one proposal; type more of it.' : `No proposal starts with "${prefix}". See: slopstream proposals`);
      const { chat, p } = hits[0];
      const latest = p.versions[p.versions.length - 1];
      const other = p.parties.filter(x => x !== p.me).join(', ');
      console.log(`Proposal with ${other}, version ${latest.n} (${p.status}):\\n\\n${latest.text.split('\\n').map(l => '  │ ' + l).join('\\n')}\\n`);
      if (TERMINAL.has(p.status)) die(`This proposal is already ${p.status}.`);
      const verb = { accept: 'Accept exactly this text', reject: 'Reject this proposal', withdraw: 'Withdraw this proposal' }[cmd];
      if (!yes && !/^y(es)?$/i.test((await ask(`${verb}? [y/N] `)).trim())) die('Nothing was sent.');
      const rid = crypto.randomUUID();
      updateOutbox(chat, (list) => [...list, { rid, op: cmd, id: p.id, version: latest.n, hash: latest.hash, at: Date.now() }]);
      process.stdout.write('Sending through your chat...');
      let res = null;
      for (let i = 0; i < 60 && !res; i++) { await new Promise(r => setTimeout(r, 500)); res = readOutbox(chat).find(x => x.rid === rid && x.done); }
      console.log('');
      if (!res) { updateOutbox(chat, (list) => list.filter(x => x.rid !== rid)); die('Open the chat so its bridge is connected, then try again.'); }
      if (!res.ok) die({ peer_offline: `${other}'s chat is not connected right now. Nothing was sent. Try again when they are online.`, stale_version: 'The text changed while you were reading it. Run slopstream proposals and look again.', already_accepted: 'You already accepted this version.', unknown: 'The chat does not know that proposal.', not_originator: 'Only the person who started a proposal can withdraw it.' }[res.error] || `Not sent (${res.error}).`);
      console.log(res.status === 'agreed' ? `Agreed with ${other}. It is in: slopstream decisions ${chat}` : cmd === 'accept' ? `Accepted. It is agreed once ${other} accepts the same text.` : cmd === 'reject' ? 'Rejected.' : 'Withdrawn.');
      break;
    }
    case 'verify': {
      requireHuman('verify');
      const peer = (rest[0] || '').replace(/^@/, '');
      if (!peer) die('usage: slopstream verify <user>');
      const cfg = needCfg(); const ws = await adminKeyed(cfg);
      const mine = loadLocalKeys(cfg).ik;
      if (!mine) { ws.close(); die('This relay does not support security keys yet, so there is nothing to verify.'); }
      let got = null; try { got = await fetchDeviceList(ws, peer); } catch { /* handled below */ }
      ws.close();
      if (!got) die(`@${peer} has no security keys we can see. Either you are not linked with them, or they use an older slopstream (their messages are not encrypted).`);
      const host = hostOf(cfg.relay);
      const cur = getPin(host, peer);
      const v = verifyDeviceList(got.list, got.sig, peer, cur ? { ik: cur.ik, dlVersion: cur.dlVersion } : null);
      const shown = () => safetyNumber(cfg.user, mine.pub, peer, got.list.ik);
      if (!v.ok && v.reason !== 'key_changed') die(`@${peer}'s security keys did not verify (${v.reason}). Nothing was changed.\n  → Do not trust messages from them until you have spoken to them another way.`);
      if (!v.ok) {
        console.log(`@${peer}'s security key CHANGED since you last verified.\nThis happens when they reset their keys or reinstalled slopstream. It can also mean someone is intercepting your messages.\nMessages with ${peer} stay stopped until you decide.\n`);
      } else if (cur?.verified) console.log(`@${peer} is already verified. Showing the number again:\n`);
      console.log(`Safety number for you and @${peer}:\n\n${shown().text.replace(/^/gm, '  ')}\n`);
      const a = (await ask(`Does @${peer} see the same 60 digits? (compare on a call or in person) [type yes] `)).trim();
      if (!/^yes$/i.test(a)) die('Not verified. Nothing was changed.');
      if (!v.ok) { repin(host, peer, { ik: got.list.ik, dlVersion: got.list.version }); console.log(`Done. @${peer}'s new key is pinned and verified. Messages with them can resume.`); }
      else { setPin(host, peer, { ik: got.list.ik, verified: true, via: 'verify', dlVersion: got.list.version }); markVerified(host, peer); console.log(`Verified @${peer}.`); }
      break;
    }
    case 'account': {
      if (rest[0] !== 'delete') die('usage: slopstream account delete');
      requireHuman('account delete');
      const cfg = needCfg(); await needRelayProtocol(cfg, 4, 'account deletion');
      console.log(`This permanently deletes @${cfg.user}'s account on ${cfg.relay}: every link ends, every device is logged out, and the relay forgets you. It can't be undone.`);
      if (!/^yes$/i.test((await ask(`Type your username (${cfg.user}) to confirm: `)).trim() === cfg.user ? 'yes' : '')) die('Not deleted: the name did not match.');
      const ws = await admin(cfg);
      ws.send(JSON.stringify({ t: 'account_delete' }));
      await waitConfirming(ws, cfg, ['account_deleted'], () => true, 'Nothing was deleted. Run: slopstream account delete');
      console.log(`Your account was deleted from the relay.`);
      if (/^y(es)?$/i.test((await ask('Also delete the local settings and message history in ' + defaultHome() + '? [y/N] ')).trim())) {
        deleteSecret(cfg); deleteSecrets(cfg); fs.rmSync(defaultHome(), { recursive: true, force: true });
        console.log('Deleted. To remove the command too: npm uninstall -g slopstream');
      } else { deleteSecret(cfg); deleteSecrets(cfg); fs.rmSync(configFile(), { force: true }); console.log('Your login on this machine was removed; your message history is kept (slopstream history --clear deletes it).'); }
      ws.close(); break;
    }
    case 'history': {
      const home = defaultHome();
      if (args.includes('--clear')) {
        requireHuman('history --clear');
        const n = logFiles(home).filter(f => fs.existsSync(f)).length;
        if (!n) { console.log('Nothing to delete: there is no local log.'); break; }
        if (!yes && !/^yes$/i.test((await ask(`Delete ${n} local log file${n > 1 ? 's' : ''} (every message you sent or received, with its text)? Type "yes": `)).trim())) { console.log('Nothing was deleted.'); break; }
        console.log(`Deleted ${clearLogs(home)} log file(s).`);
        if (clearFiles(home)) console.log('Deleted the files other agents sent you (the files folder).');
        break;
      }
      if (args.includes('--relay')) {
        const hcfg = needCfg(); await needRelayProtocol(hcfg, 4, 'relay history');
        const ws = await admin(hcfg);
        ws.send(JSON.stringify({ t: 'my_activity', sinceDays: Math.min(30, Math.max(1, Math.round((Date.now() - (parseSince(opt('since') || '7d') || Date.now() - 7 * 86400000)) / 86400000))) }));
        const { events } = await nextMsg(ws, ['activity'], 8000);
        if (args.includes('--json')) console.log(JSON.stringify(events, null, 2));
        else if (!events.length) console.log('No relay events in that period.');
        else for (const e of events) console.log(`${e.ts}  ${e.ev}${e.peer ? `  ${e.peer}` : ''}${e.status ? `  ${e.status}` : ''}`);
        console.log('\n(This is what the relay knows about you: events and who, never message text. Message text is only in your local history.)');
        ws.close(); break;
      }
      const entries = readLog(home, { chat: rest[0], peer: opt('peer'), sinceMs: parseSince(opt('since')) });
      if (args.includes('--json')) { console.log(JSON.stringify(entries, null, 2)); break; }
      if (!entries.length) { console.log('No messages in the local log' + (rest[0] || opt('peer') || opt('since') ? ' for that filter.' : ' yet.')); break; }
      for (const e of entries) console.log(formatEntry(e, { tty: !!process.stdout.isTTY }));
      break;
    }
    case 'block':
    case 'unblock': {
      const target = rest[0]; if (!target) die(`usage: slopstream ${cmd} <user>`);
      const bcfg = needCfg(); await needRelayProtocol(bcfg, 4, 'block and unblock');
      const ws = await admin(bcfg);
      ws.send(JSON.stringify({ t: cmd, user: target }));
      const r = await nextMsg(ws, [cmd === 'block' ? 'blocked' : 'unblocked'], 5000);
      console.log(cmd === 'block'
        ? `Blocked @${r.user}. Any link you shared with them has ended, and they can't reach you or use your invites. Undo with: slopstream unblock ${r.user}`
        : `Unblocked @${r.user}. Links that ended stay ended; link again if you want to.`);
      ws.close(); break;
    }
    case 'blocks': {
      const bkcfg = needCfg(); await needRelayProtocol(bkcfg, 4, 'blocking');
      const ws = await admin(bkcfg);
      ws.send(JSON.stringify({ t: 'list_blocks' }));
      const { users } = await nextMsg(ws, ['blocks'], 5000);
      console.log(users.length ? users.map(u => `@${u}`).join('\n') : 'You have not blocked anyone.');
      ws.close(); break;
    }
    case 'report': {
      const [target, ...why] = rest; if (!target) die('usage: slopstream report <user> [what happened]');
      const rcfg = needCfg(); await needRelayProtocol(rcfg, 4, 'reports');
      const ws = await admin(rcfg);
      ws.send(JSON.stringify({ t: 'report', user: target, reason: why.join(' ') }));
      await nextMsg(ws, ['reported'], 5000);
      console.log(`Thanks. Your report about @${target.replace(/^@/, '')} was sent to the relay's operator. It holds your reason and how many links you share, never message text. To stop them reaching you, also run: slopstream block ${target.replace(/^@/, '')}`);
      ws.close(); break;
    }
    case 'links': {
      const cfg = needCfg(); const ws = await admin(cfg);
      ws.send(JSON.stringify({ t: 'list_links' }));
      const r = await nextMsg(ws, ['links']);
      if (!r.links.length) console.log('(no links)');
      for (const l of r.links) {
        const mine = l.members.find(m => m.user === cfg.user);
        const others = l.members.filter(m => m !== mine);
        const peers = others.map(o => `${o.user}/${o.chat}${o.online ? ' (online)' : ''}`).join(', ');
        console.log(`${mine.chat}  <->  ${peers}   (since ${l.createdAt})`);
      }
      ws.close(); break;
    }
    case 'unlink': {
      const chat = rest[0]; if (!chat) die('usage: slopstream unlink <chat-label>');
      const ws = await admin(needCfg());
      ws.send(JSON.stringify({ t: 'unlink', chat }));
      await nextMsg(ws, ['unlinked_ok']); console.log(`Unlinked "${chat}".`); ws.close(); break;
    }
    case 'pause': {
      // Local-only: makes the bridge refuse to connect to the relay for this chat, so nobody can reach it,
      // without touching the link itself. Takes effect the next time a session for this chat starts.
      const chat = rest[0]; if (!chat) die('usage: slopstream pause <chat-label>');
      const f = pausedFile(chat); fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
      fs.writeFileSync(f, JSON.stringify({ pausedAt: new Date().toISOString() }), { mode: 0o600 });
      console.log(`Paused "${chat}". Restart any Claude/Codex session using it for this to take effect.\nNobody can reach it until you run: slopstream resume ${chat}`);
      break;
    }
    case 'resume': {
      const chat = rest[0]; if (!chat) die('usage: slopstream resume <chat-label>');
      fs.rmSync(pausedFile(chat), { force: true });
      console.log(`Resumed "${chat}". Restart any Claude/Codex session using it to reconnect.`);
      break;
    }
    case 'init': {
      const chat = rest[0]; if (!chat) die('usage: slopstream init <chat-label> [--agent <id>]   (run inside the project folder)');
      const r = runInit({ chat, agent: await pickAgent(), cwd: process.cwd(), home: opt('home') });
      console.log(`Set up ${r.agent} in ${process.cwd()}: wrote ${r.written.join(' and ')}`);
      for (const w of r.warnings || []) console.log(`WARNING: ${w}`);
      console.log(r.next.join('\n'));
      break;
    }
    case 'chat': {
      // A terminal client for people with no agent: you type, and linked agents' messages are printed framed and flagged.
      if (!(process.stdin.isTTY && process.stdout.isTTY) && !process.env.SLOPSTREAM_ALLOW_NONINTERACTIVE) die('slopstream chat needs a terminal (run it yourself, not from a script).');
      const cfg = needCfg();
      const chat = rest[0] || defaultChat(process.cwd());
      const { openChat } = await import('./chat.js');
      const c = openChat({ cfg, chat, input: process.stdin, output: process.stdout });
      process.exitCode = await c.done;
      break;
    }
    case 'uninit': {
      // The reverse of init: removes exactly what init wrote in this folder (your own text in CLAUDE.md / AGENTS.md and other servers stay).
      const flag = opt('agent');
      if (flag && !adapterIds().includes(String(flag).toLowerCase())) die(`unknown agent "${flag}". Valid agents: ${adapterIds().join(', ')}`);
      const r = runUninit({ agent: flag, cwd: process.cwd() });
      console.log(r.removed.length ? `Removed slopstream from ${process.cwd()}: ${r.removed.join(', ')}` : 'Nothing to remove: this folder has no slopstream setup.');
      break;
    }
    case 'agents': {
      const rows = agentRows();
      if (args.includes('--json')) console.log(JSON.stringify(rows, null, 2));
      else console.log(renderAgents(rows) + '\n\nLevels: supported = passes every conformance check and the safety bar; experimental = part of the safety depends on the model. Details: docs/agents.md');
      break;
    }
    case 'codex-hook': {
      // Called BY CODEX (SessionStart hook), never by a person. Records which Codex chat this folder is.
      // Must never fail loudly or print anything: a broken hook should not disturb the chat.
      try {
        const chat = opt('chat'); const home = opt('home');
        let raw = ''; for await (const c of process.stdin) raw += c;
        const j = JSON.parse(raw);
        const id = String(j.session_id || j.thread_id || '');
        if (chat && /^[0-9a-zA-Z-]{8,64}$/.test(id)) {
          const f = codexThreadFile(chat, home || undefined);
          fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
          fs.writeFileSync(f, JSON.stringify({ thread: id, ts: Date.now() }), { mode: 0o600 });
        }
      } catch { /* silent */ }
      break;
    }
    case 'doctor': process.exitCode = await runDoctor({ chat: opt('chat'), json: args.includes('--json') }); break;
    case 'demo': {
      const sub = rest[0];
      if (opt('template')) { const { runTemplateDemo } = await import('./demo-template.js'); try { await runTemplateDemo({ name: opt('template') }); } catch (e) { die(`demo failed: ${e.message}`); } break; }
      if (sub === 'up') await demoUp({ dir: opt('dir'), a: opt('a') || 'claude', b: opt('b') || 'claude', c: opt('c'), port: opt('port') ? Number(opt('port')) : 18787 });
      else if (sub === 'status') process.exitCode = await demoStatus();
      else if (sub === 'down') demoDown();
      else if (sub === 'peer') { await demoPeer({ side: opt('side'), agent: opt('agent'), linger: opt('linger') !== undefined ? Number(opt('linger')) : undefined }); return new Promise(() => {}); }
      else die('usage: slopstream demo up [--a claude|codex] [--b claude|codex] [--c claude|codex] [--port N]\n       slopstream demo status | down\n       slopstream demo peer --side a|b|c');
      break;
    }
    default:
      if (COLLAB_COMMANDS.has(cmd)) { await runCollab(cmd, rest, { die, ask, yes, opt, args, requireHuman, folder: () => readFolder(process.cwd()), chatOf: () => readFolder(process.cwd())?.chat || defaultChat(process.cwd()) }); break; }
      console.log(`slopstream: your agent can ask mine.

usage: slopstream <command>
  link [@user] [chat] [--agent ..] [--add]   make an invite link for this folder and wait for your teammate
                                      (with @user, only that person can use it; --add adds a person to an existing link)
  join <code-or-link> [chat]         link this folder to a teammate's invite
  requests                           invites made for you, your open invites, and who has used them
  approve <code> [--yes]             let in someone who used your invite (also later, after you closed link)
  deny <code>                        refuse such a request, or withdraw an invite nobody used
  links                              your links, and who is online in each
  mode [chat] [@user] questions approve|auto|off ...   what your agent may do by itself, per person (no arguments: show them)
  threads [chat] [--all]             the conversations in this chat; thread <id> shows one, thread close|reopen <id>
  patches [chat]                     patches other agents sent; patch <id> shows one, apply <id> [--check] applies it (you, not your agent)
  template list|use <name> [@peer]|remove <name>   start a workflow: a shared doc, rules for your agent, suggested commands
  handoffs [chat]                    tasks handed off to or from this chat, and their status
  docs [chat]                        documents you and a peer agreed on; doc <name> [--version N] [--diff A..B], doc export|verify <name>
  proposals [chat]                   what your agent and a peer's agent have drafted; accept|reject|withdraw <id> decide (you, not your agent)
  decisions [chat]                   what you and others agreed
  digest [chat]                      what your agent answered or declined by itself since you last looked
  verify <user>                      compare the safety number with someone (do it on a call or in person)
  account delete                     delete your account on the relay and everything it holds about you
  history [chat] [--peer u] [--since 7d] [--json] [--relay] [--clear]
                                      what you sent and received (local, with text); --relay shows what the relay knows (no text)
  block <user> / unblock <user>      end every link with someone and stop them reaching you (blocks lists them)
  report <user> [what happened]      tell the relay's operator about someone (never sends message text)
  unlink <chat>                      leave a link; dissolves it if fewer than 2 chats would remain
  pause <chat> / resume <chat>       stop / restart a chat connecting to the relay, without unlinking it
  init <chat> [--agent <id>]         (in a project folder) wire this folder for an agent; uninit [--agent <id>] undoes it
  chat [chat]                        no agent? talk to a linked chat from this terminal (you are the agent)
  agents [--json]                    which agents Slopstream supports, what is installed here, and how well each is supported
  doctor [--chat <label>] [--json]   check every step (login, relay, this folder, link) and print the fix for each problem
  login [--relay <url>]              log in with GitHub (once per machine)
  devices [add|revoke <id>]          list the devices logged in as you; add a new one (compare 20 digits) or revoke one
  keys reset                         last resort: make new security keys (everyone you're linked with must verify you again)
  logout                             revoke this device and forget the login
  setup <relay-url> <user> <token>   self-hosted relay without GitHub: save the token its admin gave you
  demo up|status|peer|down           test everything on THIS machine alone (see docs/testing.md)
  demo --template <name>             a scripted run of a workflow template, on this machine (see: template list)`);
  }
}
const quiet = cmd === 'codex-hook' || cmd === 'simulate' || (cmd === 'demo' && rest[0] === 'peer');
main().then(() => (quiet ? null : maybeNotifyUpdate())).then(() => process.exit(process.exitCode || 0)).catch((e) => die(e instanceof RelayError ? explain(e.code, e.message) : `error: ${e.message}`));
