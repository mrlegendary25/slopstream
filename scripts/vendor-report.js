#!/usr/bin/env node
// Turns the nightly vendor-check results into a job summary and GitHub issues.
//   node scripts/vendor-report.js <results-dir>
// <results-dir> holds the result.json files the check jobs uploaded (any depth). For each agent:
//   - a check failed                                       -> open (or comment on) one issue labelled `vendor-break`
//   - the install step itself failed (installFailed)       -> the same, but labelled `vendor-ci` and titled "could not install": that is our CI, not the vendor
//   - everything passes and an issue is open             -> comment "passing again on <version>"
// Environment: GH (the gh command, default "gh"), GITHUB_STEP_SUMMARY (a file to append the table to), GITHUB_RUN_URL (linked from issues).
// Exit 1 if any agent is failing, so the workflow run shows red; 0 otherwise.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const GH = process.env.GH || 'gh';
const dir = process.argv[2];
if (!dir || !fs.existsSync(dir)) { console.error('usage: vendor-report.js <results-dir>'); process.exit(2); }

const find = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? find(path.join(d, e.name)) : e.name === 'result.json' ? [path.join(d, e.name)] : []));
const results = find(dir).map((f) => { try { const r = JSON.parse(fs.readFileSync(f, 'utf8')); r.os = /(ubuntu|macos|windows)/.exec(path.basename(path.dirname(f)))?.[1] || null; return r; } catch { return null; } }).filter((r) => r && r.id);

const gh = (...args) => { const r = spawnSync(GH, args, { encoding: 'utf8' }); return { ok: r.status === 0, out: r.stdout || '', err: r.stderr || '' }; };
const byAgent = new Map(); for (const r of results) byAgent.set(r.id, [...(byAgent.get(r.id) || []), r]);

// ---- the summary table ----
const rows = [['Agent', 'Latest version', 'Slopstream tested with', 'Result']];
for (const [, rs] of byAgent) {
  const r0 = rs[0];
  const where = rs.map((r) => `${r.os || '?'}: ${r.ok ? 'pass' : 'FAIL'}`).join(', ');
  rows.push([r0.name, [...new Set(rs.map((r) => r.version).filter(Boolean))].join(', ') || 'not installed', r0.testedVersion || 'not tested yet', where]);
}
const md = `## Vendor checks\n\n${rows.map((r, i) => `| ${r.join(' | ')} |${i === 0 ? '\n|' + r.map(() => '---').join('|') + '|' : ''}`).join('\n')}\n`;
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md); else console.log(md);

// ---- issues ----
const KINDS = {
  break: { label: 'vendor-break', color: 'B60205', description: 'A vendor update broke a Slopstream adapter (opened by the nightly check)', title: (n, v) => `Vendor check failing: ${n} ${v}`, prefix: (n) => `Vendor check failing: ${n}` },
  ci: { label: 'vendor-ci', color: 'FBCA04', description: 'The nightly check could not install a vendor agent (our CI, not a vendor break)', title: (n) => `Vendor check could not install ${n}`, prefix: (n) => `Vendor check could not install ${n}` },
};
for (const k of Object.values(KINDS)) gh('label', 'create', k.label, '--color', k.color, '--description', k.description); // fails harmlessly if it exists
const listOpen = (k) => { const open = gh('issue', 'list', '--label', k.label, '--state', 'open', '--json', 'number,title', '--limit', '100'); try { return JSON.parse(open.out || '[]'); } catch { return []; } };
const openBreak = listOpen(KINDS.break), openCi = listOpen(KINDS.ci);
const runUrl = process.env.GITHUB_RUN_URL ? `\n\nRun: ${process.env.GITHUB_RUN_URL}` : '';
const lastComment = (n) => { const r = gh('issue', 'view', String(n), '--json', 'comments,body'); try { const j = JSON.parse(r.out); return [j.body, ...(j.comments || []).map((c) => c.body)].filter(Boolean); } catch { return []; } }; // the issue text first, then the comments in order
let failing = 0;

for (const [id, rs] of byAgent) {
  const name = rs[0].name;
  const bad = rs.filter((r) => !r.ok);
  const versions = [...new Set(rs.map((r) => r.version).filter(Boolean))].join(', ') || 'unknown';
  const kind = bad.some((r) => !r.installFailed) ? KINDS.break : KINDS.ci;
  const mine = (kind === KINDS.break ? openBreak : openCi).find((i) => i.title.startsWith(kind.prefix(name)));
  const anyOpen = [...openBreak, ...openCi].filter((i) => i.title.startsWith(KINDS.break.prefix(name)) || i.title.startsWith(KINDS.ci.prefix(name)));
  if (bad.length) {
    failing++;
    const lines = bad.flatMap((r) => r.checks.filter((c) => !c.ok && !c.optional).map((c) => `- **${c.name}** (${r.os || '?'}, ${r.version || 'not installed'}): ${c.detail}`));
    const sig = crypto.createHash('sha256').update(`${kind.label}|${versions}|${lines.join('\n')}`).digest('hex').slice(0, 12);
    const intro = kind === KINDS.break ? `The nightly check of **${name}** failed with version **${versions}** (Slopstream was tested with ${rs[0].testedVersion || 'no version yet'}).` : `The nightly check could not install **${name}**. This is a problem with our workflow or the vendor's installer, not a finding about the adapter.`;
    const body = `${intro}\n\n${lines.join('\n')}${runUrl}\n\n<!-- vendor-check:${id} sig:${sig} -->`;
    if (!mine) gh('issue', 'create', '--title', kind.title(name, versions), '--label', kind.label, '--body', body);
    else if (!lastComment(mine.number).some((t) => t.includes(`sig:${sig}`))) gh('issue', 'comment', String(mine.number), '--body', body);
  } else {
    for (const issue of anyOpen) if (!lastComment(issue.number).at(-1)?.includes('<!-- vendor-passing -->')) gh('issue', 'comment', String(issue.number), '--body', `Passing again on ${versions}.${runUrl}\n\n<!-- vendor-passing -->`);
  }
}
process.exit(failing ? 1 : 0);
