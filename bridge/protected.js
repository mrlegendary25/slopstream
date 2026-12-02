// Paths that decide what an agent does: its config, its hooks, its rules. A file a peer sends must never read these, and a patch a peer
// sends must never change them without a person typing `yes` (decision H5). Matching is on the path inside the project, any depth.
const SEGMENTS = ['.claude', '.codex', '.cursor', '.gemini'];                       // any file inside these folders
const BASENAMES = ['.mcp.json', 'opencode.json', 'claude_desktop_config.json', 'CLAUDE.md', 'AGENTS.md', 'GEMINI.md'];
const SUFFIXES = ['.vscode/mcp.json', '.github/copilot-instructions.md'];

const norm = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/');

// Inside .git: never, for anything (no override).
export const isGitPath = (p) => norm(p).split('/').includes('.git');
// Agent config or rules: only with an explicit person's override.
export function isAgentConfig(p) {
  const n = norm(p), parts = n.split('/'), base = parts[parts.length - 1];
  return parts.slice(0, -1).some((s) => SEGMENTS.includes(s)) || BASENAMES.includes(base) || SUFFIXES.some((x) => n === x || n.endsWith('/' + x));
}
// Secrets and credentials: a file with one of these names is never sent to anyone.
const SECRET_NAMES = [/^\.env(\..*)?$/i, /\.(pem|key|p12|pfx|kdbx)$/i, /^id_rsa/i, /^id_ed25519/i, /^\.npmrc$/i, /^\.netrc$/i, /^\.pypirc$/i];
export const isSecretName = (p) => SECRET_NAMES.some((re) => re.test(norm(p).split('/').pop()));
