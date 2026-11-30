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
    if (d.folderHint && a.id !== 'generic') hinted.push(a.id);
  }
  return { installed, hint: hinted.length === 1 ? hinted[0] : null };
}

const nameOf = (id) => getAdapter(id)?.name || id;

// Returns { agent, why, warnings[] }. `why` is a short phrase for the one line we print.
export async function chooseAgent({ flag, detected, isTTY = false, ask = async () => '' }) {
  const warnings = [];
  const { installed, hint } = detected;
  const have = listAdapters().map(a => a.id).filter(id => id !== 'generic' && installed[id]);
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
