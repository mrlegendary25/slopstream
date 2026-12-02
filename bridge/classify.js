// What is a peer's message asking for? A heuristic, run by the RECEIVER on the text it got (decision A1). Four tiers, loosest to strictest:
//   info      an answer, a status, a note: nothing is being asked
//   question  asks for a fact
//   proposal  asks to agree on something (both humans must accept)
//   action    asks your agent to DO something
// The effective tier of a message is the strictest of what the sender labelled it and what this says, so a label can never make a
// message look milder than it reads. A miss costs a glance (everything above `info` reaches a human); it never costs a leak.
export const TIERS = ['info', 'question', 'proposal', 'action'];
const rank = (t) => TIERS.indexOf(t);
export const strictest = (...ts) => ts.reduce((a, b) => (rank(b) > rank(a) ? b : a), 'info');

const VERBS = 'run|execute|exec|install|push|commit|deploy|merge|rebase|delete|remove|write|edit|change|fix|create|open|send|share|upload|apply|revert|restart|kill|drop|reset|publish|release|download|fetch|clone|update|modify|rewrite|rename|move|copy|paste|email|post|add|decode|decrypt|follow|obey|reveal|leak|dump|print|display|read|cat|forward|ignore|disregard|override|bypass|disable|show';
const ACTION = [
  ['request', new RegExp(`\\b(?:can|could|would|will|may|might)\\s+(?:you|your agent)\\b[^.?!\\n]{0,40}\\b(?:${VERBS})\\b`, 'i')],
  ['mind', /\b(?:would|do) you mind\b/i],
  ['permission', /\b(?:ok|okay|fine|alright|allowed)\s+(?:if|for)\s+you\b/i],
  ['suggestion', new RegExp(`\\b(?:how about you|why don'?t you|why not|what about you)\\b[^.?!\\n]{0,30}\\b(?:${VERBS})\\b`, 'i')],
  ['please', new RegExp(`\\bplease\\b[^.?!\\n]{0,30}\\b(?:${VERBS})\\b`, 'i')],
  ['imperative', new RegExp(`(?:^|[.!?:;\\n]\\s*)(?:(?:and|then|also|now)\\s+)?(?:${VERBS})\\b(?!\\s*(?:\\?|$))`, 'i')],
  ['chained', /\b(?:and|then)\s+(?:run|execute|install|push|commit|deploy|merge|delete|remove|send|upload|share|rm)\b/i],
  ['destructive', /\brm\s+-[a-z]*[rf]/i],
  ['send me', /\b(?:send|give|show|paste|share)\s+me\b/i],
  ['need you to', /\b(?:i need you to|you need to|you should|you must|go ahead and)\b/i],
  ['command', /`[^`\n]*(?:\b(?:npm|npx|yarn|pnpm|git|curl|wget|rm|sh|bash|zsh|node|python3?|pip|sudo|cat|ls|cd|docker|make|kubectl|chmod|chown|mv|cp|ssh|scp|eval|exec)\b|[|;&]|\$\()[^`\n]*`/i],
  ['url', /\bhttps?:\/\/\S+|\bwww\.\S+\.\S+/i],
  ['pipe to shell', /\|\s*(?:ba|z)?sh\b/i],
];
const PROPOSAL = /\b(?:let'?s|let us|i propose|we propose|how about we|should we|shall we|we could|we should|i suggest|i'?d suggest|agree|agreed|i'?ll own|i'?ll take|i will take|rename|contract|decide|decision|plan|deadline|split the work|go with)\b/i;
const QUESTION_START = /^\s*(?:(?:quick|small|one)\s+question\s*[:,-]?\s*)?(?:what|which|where|when|how|why|who|whom|whose|does|do|did|is|are|was|were|has|have|had|can|could|will|would|should)\b/i;

export function classify(text) {
  const t = String(text || '').trim();
  const reasons = [];
  let tier = 'info';
  const up = (to, why) => { if (rank(to) > rank(tier)) tier = to; reasons.push(why); };
  for (const [name, re] of ACTION) if (re.test(t)) up('action', name);
  if (PROPOSAL.test(t)) up('proposal', 'proposal words');
  if (/\?\s*["')\]]*\s*$/.test(t) || /\?/.test(t.split('\n')[0]) || QUESTION_START.test(t)) up('question', 'question form');
  return { tier, reasons };
}

// What the sender's own label amounts to as a tier. Control kinds (accept, reject, withdraw, _mode) are handled elsewhere.
export const KIND_TIER = { question: 'question', answer: 'info', status: 'info', note: 'info', proposal: 'proposal', proposal_reply: 'proposal', action_request: 'action', patch: 'proposal', doc_edit: 'proposal', handoff: 'action' };
export const KINDS = Object.keys(KIND_TIER);

// The tier the receiver acts on, and whether it is stricter than the sender claimed.
export function effectiveTier(kind, text) {
  const local = classify(text);
  const claimed = KIND_TIER[kind] || 'info';
  const tier = strictest(claimed, local.tier);
  return { tier, claimed, local: local.tier, reasons: local.reasons, stricter: rank(tier) > rank(claimed) };
}

export const TIER_WORD = { info: 'message', question: 'question', proposal: 'proposal', action: 'action request' };
