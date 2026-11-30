// Which agent is this folder for? Asks every adapter what is installed on this machine and what the folder already has.
import { listAdapters, getAdapter } from './adapters/index.js';
import { ver, atLeast, binFor, defaultRun } from './adapters/util.js';
import { CLAUDE_MIN } from './adapters/claude/index.js';

export { ver, atLeast, binFor, CLAUDE_MIN };

// Returns { installed: { <id>: { text, parts } | null }, hint }. `hint` is the one agent whose files are already in the folder, else null.
export function detectAgents({ cwd = process.cwd(), run = defaultRun, env = process.env } = {}) {
  const installed = {}, hinted = [];
  for (const a of listAdapters()) {
    const d = a.detect({ run, env, cwd });
    installed[a.id] = d.version;
    if (d.folderHint && a.id !== 'generic' && !a.builtin) hinted.push(a.id);
  }
  return { installed, hint: hinted.length === 1 ? hinted[0] : null };
}

const nameOf = (id) => getAdapter(id)?.name || id;

// Returns { agent, why, warnings[] }. `why` is a short phrase for the one line we print.
export async function chooseAgent({ flag, detected, isTTY = false, ask = async () => '' }) {
  const warnings = [];
  const { installed, hint } = detected;
  const have = listAdapters().map(a => a.id).filter(id => id !== 'generic' && !getAdapter(id).builtin && installed[id]);
  let agent, why;
  if (flag) { agent = String(flag).toLowerCase(); why = 'from --agent'; }
  else if (have.length === 1) { agent = have[0]; why = 'the only agent installed'; }
  else if (have.length > 1) {
    if (hint && have.includes(hint)) { agent = hint; why = `this folder already uses ${nameOf(hint)}`; }
    else if (isTTY) {
      const menu = have.map((id, i) => `[${i + 1}] ${nameOf(id)}`).join('  ');
      const a = (await ask(`Which agent will use this folder? ${menu} (default 1): `)).trim();
      agent = have[Number(a) - 1] || have.find(id => id === a.toLowerCase() || nameOf(id).toLowerCase() === a.toLowerCase()) || have[0]; why = 'your choice';
    } else { agent = have[0]; why = 'several are installed and this folder does not say which'; }
  } else {
    agent = 'claude'; why = 'no agent found on this machine yet';
    warnings.push('No supported agent was found. Install one first: Claude Code https://claude.com/claude-code  or  Codex https://github.com/openai/codex');
  }
  const a = getAdapter(agent);
  const note = a?.startNote && a.startNote(installed[agent]);
  if (note) warnings.push(note);
  return { agent, why, warnings };
}

export const describeChoice = ({ agent, why }) => `Using ${nameOf(agent)} for this folder (${why}). To use another: --agent ${agent === 'claude' ? 'codex' : 'claude'} (see: slopstream agents)`;

// ---- how a manifest reads in `slopstream agents` and in docs/agents.md (one place, so the table and the docs never disagree) ----
export function inboundText(m) {
  const paths = m.inbound.filter((p) => p !== 'notify');
  return paths.join(' → ') + (m.inbound.includes('notify') ? ' + notify' : '');
}
export const approvalText = (m) => (m.approval === 'agent' ? 'agent' : 'pop-up');
export const guardText = (m) => (m.guard === 'hook' ? 'hook' : '-');

// One row per adapter: what this machine has, and what the adapter declares.
export function agentRows({ detected = detectAgents() } = {}) {
  return listAdapters().map((a) => ({
    id: a.id, name: a.name, installed: a.builtin ? 'built in' : detected.installed[a.id]?.text || null, level: a.manifest.level,
    inbound: inboundText(a.manifest), approval: approvalText(a.manifest), guard: guardText(a.manifest), autoAnswers: !!a.manifest.responder,
    testedVersion: a.manifest.testedVersion,
  }));
}

export function renderAgents(rows) {
  const head = ['Agent', 'Installed', 'Level', 'Inbound', 'Approval', 'Guard', 'Auto answers'];
  const body = rows.map((r) => [r.name, r.installed || '-', r.level, r.inbound, r.approval, r.guard, r.autoAnswers ? 'yes' : 'no']);
  const w = head.map((h, i) => Math.max(h.length, ...body.map((r) => String(r[i]).length)));
  const line = (r) => r.map((c, i) => String(c).padEnd(w[i])).join('  ').trimEnd();
  return [line(head), ...body.map(line)].join('\n');
}

// Decision G3 and G7. An adapter that can't show a message to the person first relies on the bridge's pop-up, which Linux doesn't have.
// Codex and generic already worked this way before adapters existed, so for them this is a warning; every newer adapter is refused.
const BEFORE_ADAPTERS = new Set(['codex', 'generic']);
export function initNotes(adapter, { env = process.env, platform = process.platform } = {}) {
  const warnings = []; let refuse = null;
  if (adapter.manifest.level === 'experimental') warnings.push(`${adapter.name} support is experimental: part of the safety rules depends on the model following them. Read docs/agents.md before relying on it.`);
  if (adapter.manifest.approval === 'native' && platform === 'linux' && !env.SLOPSTREAM_GATE_CMD) {
    const msg = "this agent needs approval pop-ups, which Linux doesn't have yet: set SLOPSTREAM_GATE_CMD to your own approver";
    if (BEFORE_ADAPTERS.has(adapter.id)) warnings.push(`On Linux, ${msg} (until then incoming and outgoing messages are refused, not delivered).`);
    else refuse = msg;
  }
  return { warnings, refuse };
}
