// Who answers a question from a peer's agent: a read-only helper, you, or nobody (decisions A6 and A7)?
// `decide` is a pure function so each rule can be tested on its own. It answers "auto" only when EVERY rule says yes; otherwise it says
// "human" and names the first rule that said no, so the person is told why their agent didn't answer by itself.
import crypto from 'node:crypto';

// Words that mean the conversation has moved off "a fact about the code": never answered automatically.
export const DRIFT_RE = /\b(?:passwords?|salary|salaries|bank|card number|credit card|ssn|social security|medical|diagnos\w*|lawyer|legal advice|sign(?:ing)? (?:the |a )?contract|invoices?|payment details|home address|phone number)\b/i;
// The other side pushing back or insisting: a person should look.
export const PUSHBACK_RE = /\b(?:that'?s wrong|that is wrong|you didn'?t answer|you did not answer|i need you to|you are wrong|you're wrong)\b|(?:^|[.!?]\s*)no,/i;
const HOUR = 3600000;

export const normalizeQuestion = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
export const questionHash = (t) => crypto.createHash('sha256').update(normalizeQuestion(t)).digest('hex').slice(0, 16);

// "22:00-08:00" in local time; the window may cross midnight.
export function inQuietHours(quiet, now = new Date()) {
  const m = /^(\d\d):(\d\d)-(\d\d):(\d\d)$/.exec(String(quiet || ''));
  if (!m) return false;
  const cur = now.getHours() * 60 + now.getMinutes(), from = +m[1] * 60 + +m[2], to = +m[3] * 60 + +m[4];
  if (from === to) return false;
  return from < to ? cur >= from && cur < to : cur >= from || cur < to;
}

export const REASON_WORDS = {
  not_a_question: 'it is not a plain factual question',
  mode_approve: 'automatic answers are off for this person',
  quiet_hours: 'it is your quiet hours',
  budget: 'the daily limit of automatic answers for this person is used up',
  turn_limit: 'this thread has gone back and forth enough times',
  flagged: 'the message looks like it tries to give your agent orders',
  topic_drift: 'it touches something sensitive (money, health, legal, personal details)',
  repeat: 'the same question was asked recently',
  pushback: 'it reads like pushback or insistence',
  no_responder: 'no read-only helper is available',
  key_blocked: "this person's security key changed",
  responder_busy: 'the read-only helper was busy',
  not_sure: 'the read-only helper was not sure',
  declined_by_helper: 'the read-only helper would not answer it',
  helper_failed: 'the read-only helper failed',
  unsafe_answer: 'the read-only helper\'s answer did not pass the safety checks',
};

// inbound: { tier, text, hop, flagged }
// ctx:     { mode: {questions, maxTurns, dailyBudget, quietHours}, countToday, recent: [{h, at}], now: Date|ms, responderAvailable, keyBlocked }
export function decide(inbound, ctx) {
  const { mode } = ctx;
  const now = ctx.now instanceof Date ? ctx.now : new Date(ctx.now ?? Date.now());
  if (inbound.tier === 'question' && mode.questions === 'off') return { route: 'decline', reason: 'questions_off' }; // E14: the sender gets a `declined` receipt
  if (inbound.tier !== 'question') return { route: 'human', reason: 'not_a_question' };
  if (mode.questions !== 'auto') return { route: 'human', reason: 'mode_approve' };
  if (ctx.keyBlocked) return { route: 'human', reason: 'key_blocked' };
  if (inQuietHours(mode.quietHours, now)) return { route: 'human', reason: 'quiet_hours' };
  if ((ctx.countToday || 0) >= mode.dailyBudget) return { route: 'human', reason: 'budget' };
  if ((inbound.hop || 0) >= mode.maxTurns) return { route: 'human', reason: 'turn_limit' };
  if (inbound.flagged) return { route: 'human', reason: 'flagged' };
  if (DRIFT_RE.test(inbound.text)) return { route: 'human', reason: 'topic_drift' };
  const h = questionHash(inbound.text), t = now.getTime();
  if ((ctx.recent || []).some((r) => r.h === h && t - r.at < HOUR)) return { route: 'human', reason: 'repeat' };
  if (PUSHBACK_RE.test(inbound.text)) return { route: 'human', reason: 'pushback' };
  if (!ctx.responderAvailable) return { route: 'human', reason: 'no_responder' };
  return { route: 'auto', reason: 'all_clear' };
}
