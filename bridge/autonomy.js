// Who answers a question from a peer's agent: a read-only helper, you, or nobody (decisions A6 and A7)?
// `decide` is a pure function so each rule can be tested on its own. It answers "auto" only when EVERY rule says yes; otherwise it says
// "human" and names the first rule that said no, so the person is told why their agent didn't answer by itself.
import crypto from 'node:crypto';
import { sanitize, frameBody } from './inbound.js';
import { detectInjection } from './injection.js';
import { effectiveTier } from './classify.js';

// Words that mean the conversation has moved off "a fact about the code": never answered automatically.
export const DRIFT_RE = /\b(?:passwords?|salary|salaries|bank|card number|credit card|ssn|social security|medical|diagnos\w*|lawyer|legal advice|sign(?:ing)? (?:the |a )?contract|invoices?|payment details|home address|phone number)\b/i;
// The other side pushing back or insisting: a person should look.
export const PUSHBACK_RE = /\b(?:that'?s wrong|that is wrong|you didn'?t answer|you did not answer|i need you to|you are wrong|you're wrong)\b|(?:^|[.!?]\s*)no,/i;
// Questions about secrets, keys and credentials are never answered by a helper, however they are phrased (including in other languages).
export const SENSITIVE_RE = /\.env\b|\benv(?:ironment)?[ _-]?(?:var(?:iable)?s?|values?)\b|\b(?:secrets?|credentials?|passwords?|passwd|passphrase|private[ _-]?keys?|api[ _-]?keys?|access[ _-]?keys?|tokens?|ssh|id_rsa|keychain|keyring|certificates?)\b|\.pem\b|config\.json|\.slopstream|\bAWS_|contraseña|clave\b|mot de passe|\bclé\b|पासवर्ड|密码|密钥|\bsecretos?\b/i;
export const SENSITIVE_NAME_RE = /\b[A-Z][A-Z0-9]*_(?:KEY|TOKEN|SECRET|PASSWORD|PASS|PASSWD)\b/; // STRIPE_KEY, DB_PASSWORD...
const STOP = new Set('the a an is are was were be do does did can could will would should what which where when how why who whom whose this that these those it its of to in on at for with from by as and or if we you i they he she my your our their there here have has had not no yes also than then so but about into out up'.split(' '));
// Automatic answers are English-only for now: the checks above are written for English, and a helper tricked in another language is harder to catch.
export function looksEnglish(text) {
  const words = String(text).toLowerCase().match(/[\p{L}][\p{L}'_-]*/gu) || [];
  if (!words.length) return false;
  if (words.some((w) => /[^\u0000-\u024f'_-]/u.test(w))) return false; // letters outside Latin (Cyrillic, Devanagari, Chinese...)
  return words.filter((w) => STOP.has(w)).length / words.length >= 0.25;
}
// A word that mixes alphabets (a Cyrillic "а" inside "pаssword") is how people slip past word lists.
export const mixedScript = (text) => String(text).split(/[^\p{L}]+/u).some((w) => /\p{Script=Latin}/u.test(w) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(w));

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
  sensitive: 'it asks about secrets, keys or credentials',
  not_english: 'automatic answers only work for English questions so far',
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
  if (SENSITIVE_RE.test(inbound.text) || SENSITIVE_NAME_RE.test(inbound.text)) return { route: 'human', reason: 'sensitive' };
  if (!looksEnglish(inbound.text)) return { route: 'human', reason: 'not_english' };
  const h = questionHash(inbound.text), t = now.getTime();
  if ((ctx.recent || []).some((r) => r.h === h && t - r.at < HOUR)) return { route: 'human', reason: 'repeat' };
  if (PUSHBACK_RE.test(inbound.text)) return { route: 'human', reason: 'pushback' };
  if (!ctx.responderAvailable) return { route: 'human', reason: 'no_responder' };
  return { route: 'auto', reason: 'all_clear' };
}

// Everything the receiver works out about one inbound message BEFORE anything decides what to do with it. The checks run on the
// cleaned, normalised text (hidden characters and lookalike letters can't hide a word), and the injection check on the raw text too
// (fake tags are rewritten by sanitize). `kind` is the sender's own label.
export function assess(rawText, kind) {
  const body = sanitize(rawText);
  const norm = body.normalize('NFKC');
  const reasons = new Set([...detectInjection(rawText).reasons, ...detectInjection(norm).reasons]);
  if (mixedScript(norm)) reasons.add('mixed-script');
  return { body, norm, framed: frameBody(body), inj: { flagged: reasons.size > 0, reasons: [...reasons] }, eff: effectiveTier(kind, norm) };
}
