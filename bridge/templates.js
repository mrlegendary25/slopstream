// Workflow templates (Phase 4a, P4.10): a shared doc skeleton, a short rules block for your agent, and suggested commands.
// A template never loosens a safety setting (decision H9): it prints commands like `slopstream mode @bob questions auto`, it never runs them.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOC_NAME } from './docs.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const TEMPLATES_DIR = path.resolve(HERE, '..', 'templates');
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const MAX_RULE_LINES = 40;

// Throws with a clear message when a template is malformed; returns it with its seeds read.
export function loadTemplate(name, dir = TEMPLATES_DIR) {
  if (!NAME.test(String(name))) throw new Error(`"${name}" is not a template name`);
  const folder = path.join(dir, name);
  let t; try { t = JSON.parse(fs.readFileSync(path.join(folder, 'template.json'), 'utf8')); } catch { throw new Error(`no template named "${name}"`); }
  const bad = (why) => { throw new Error(`template ${name}: ${why}`); };
  if (t.name !== name) bad('name does not match its folder');
  if (typeof t.title !== 'string' || !t.title || typeof t.description !== 'string' || !t.description) bad('needs a title and a description');
  if (typeof t.rules !== 'string' || !t.rules.trim() || t.rules.split('\n').length > MAX_RULE_LINES) bad(`rules must be 1 to ${MAX_RULE_LINES} lines`);
  if (!Array.isArray(t.docs) || !Array.isArray(t.suggest) || !t.suggest.every((s) => typeof s === 'string')) bad('docs and suggest must be lists');
  const docs = t.docs.map((d) => {
    if (!d || !DOC_NAME.test(String(d.name)) || typeof d.seed !== 'string' || d.seed.includes('..') || d.seed.includes('/')) bad('a doc needs a valid name and a seed file in the same folder');
    let text; try { text = fs.readFileSync(path.join(folder, d.seed), 'utf8'); } catch { bad(`seed ${d.seed} is missing`); }
    return { name: d.name, seed: d.seed, text };
  });
  return { ...t, docs };
}
export function listTemplates(dir = TEMPLATES_DIR) {
  let names = []; try { names = fs.readdirSync(dir).filter((n) => fs.existsSync(path.join(dir, n, 'template.json'))).sort(); } catch { /* none */ }
  return names.map((n) => loadTemplate(n, dir));
}

const start = (name) => `<!-- slopstream:template:${name}:start -->`;
const end = (name) => `<!-- slopstream:template:${name}:end -->`;
export const rulesBlock = (t, peer) => `${start(t.name)}\n${t.rules.replace(/\{peer\}/g, peer ? `@${peer}` : 'the other person')}\n${end(t.name)}`;
// Adds the block to `file` (or replaces this template's own block). Nothing outside the markers is touched.
export function addRules(file, t, peer) {
  let cur = ''; try { cur = fs.readFileSync(file, 'utf8'); } catch { /* new file */ }
  const re = new RegExp(`${start(t.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${end(t.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  const block = rulesBlock(t, peer);
  const next = re.test(cur) ? cur.replace(re, () => block) : `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}${cur ? '\n' : ''}${block}\n`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next);
  return re.test(cur) ? 'replaced' : 'added';
}
export function removeRules(file, name) {
  let cur; try { cur = fs.readFileSync(file, 'utf8'); } catch { return false; }
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\n?${esc(start(name))}[\\s\\S]*?${esc(end(name))}\\n?`);
  if (!re.test(cur)) return false;
  fs.writeFileSync(file, cur.replace(re, '\n').replace(/\n{3,}/g, '\n\n'));
  return true;
}
export const suggestions = (t, peer) => t.suggest.map((s) => s.replace(/<peer>/g, peer || '<peer>').replace(/\{peer\}/g, peer ? `@${peer}` : 'them'));
