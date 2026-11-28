// base64url without padding. Strict on purpose: padding, other alphabets, whitespace and non-canonical encodings are rejected,
// so one value has exactly one spelling (this matters when text is signed or compared).
const RE = /^[A-Za-z0-9_-]*$/;

export const encode = (bytes) => Buffer.from(bytes).toString('base64url');

export function decode(s) {
  if (typeof s !== 'string' || !RE.test(s) || s.length % 4 === 1) throw new Error('invalid base64url');
  const b = Buffer.from(s, 'base64url');
  if (b.toString('base64url') !== s) throw new Error('invalid base64url'); // trailing bits that are not zero
  return b;
}

export const isB64u = (s, bytes) => { try { const b = decode(s); return bytes === undefined || b.length === bytes; } catch { return false; } };
