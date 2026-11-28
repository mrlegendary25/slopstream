// Canonical JSON for anything that is signed or authenticated: keys sorted by UTF-16 code unit order (what a plain JS sort does),
// no whitespace, strings exactly as JSON.stringify writes them, integers only. Anything else throws, so two honest
// implementations can never produce different bytes for the same value.
export function canonical(v) {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'boolean': return v ? 'true' : 'false';
    case 'string': return JSON.stringify(v);
    case 'number':
      if (!Number.isSafeInteger(v)) throw new Error('canonical JSON allows integers only');
      return String(v);
    case 'object': {
      if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
      const keys = Object.keys(v).sort();
      return '{' + keys.map((k) => {
        if (v[k] === undefined) throw new Error('canonical JSON does not allow undefined');
        return JSON.stringify(k) + ':' + canonical(v[k]);
      }).join(',') + '}';
    }
    default: throw new Error(`canonical JSON does not allow ${typeof v}`);
  }
}
