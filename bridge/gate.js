// Human approval gate: the bridge itself asks the human before a message goes out or comes in.
// This does not depend on the agent's own UI (Claude Code / Codex permission prompts), so it is the
// same hard guarantee for every agent. It FAILS CLOSED: if it can't ask, the answer is "no".
//
//   SLOPSTREAM_GATE=off|native      (default: off for Claude Code, native for Codex/other)
//   SLOPSTREAM_GATE_CMD=<command>   custom approver (used by tests and non-macOS). Receives JSON on stdin
//                                   {kind, peer, text}; exit code 0 = approve, anything else = decline.
//
// "native" = a macOS dialog via osascript, or a Windows dialog via PowerShell. On both, the message
// text reaches the dialog as data (an argv item on macOS, an environment variable on Windows) and is
// never spliced into the script source, so a hostile message cannot inject script code.

import { spawn } from 'node:child_process';

const MAX_SHOWN = 1500;
const prettySize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const CTRL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩]/g;
const clean = (s) => String(s).replace(CTRL, '');
const shorten = (s) => { const t = clean(s); return t.length > MAX_SHOWN ? t.slice(0, MAX_SHOWN) + `\n\n[... ${t.length - MAX_SHOWN} more characters not shown]` : t; };

const DIALOG_SCRIPT = (secs) => [
  'on run argv',
  '  set theText to item 1 of argv',
  '  set theTitle to item 2 of argv',
  '  set noLabel to item 3 of argv',
  '  set yesLabel to item 4 of argv',
  '  tell current application to activate',
  '  try',
  `    set r to display dialog theText with title theTitle buttons {noLabel, yesLabel} default button noLabel cancel button noLabel with icon caution giving up after ${secs}`,
  '    if gave up of r then return "timeout"',
  '    return "approved"',
  '  on error number -128',
  '    return "declined"',
  '  end try',
  'end run',
];

function runOsascript(args, timeoutMs) {
  return new Promise((resolve) => {
    let out = '', done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    let p;
    try { p = spawn('osascript', args, { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return finish({ ok: false, out: '', error: e.message }); }
    const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} finish({ ok: false, out, error: 'timeout' }); }, timeoutMs);
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { out += ''; });
    p.on('error', (e) => { clearTimeout(t); finish({ ok: false, out, error: e.message }); });
    p.on('close', (code) => { clearTimeout(t); finish({ ok: code === 0, out: out.trim(), error: code === 0 ? null : `osascript exit ${code}` }); });
  });
}

function runCmd(cmd, payload, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    let p;
    try { p = spawn(cmd, { shell: true, stdio: ['pipe', 'ignore', 'inherit'] }); } catch (e) { return finish({ approved: false, via: 'cmd', reason: `could not run approver: ${e.message}` }); }
    const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} finish({ approved: false, via: 'cmd', reason: 'timeout' }); }, timeoutMs);
    p.on('error', (e) => { clearTimeout(t); finish({ approved: false, via: 'cmd', reason: `could not run approver: ${e.message}` }); });
    p.on('close', (code) => { clearTimeout(t); finish(code === 0 ? { approved: true, via: 'cmd' } : { approved: false, via: 'cmd', reason: code === null ? 'killed' : `approver exit ${code}` }); });
    p.stdin.on('error', () => {});
    p.stdin.end(JSON.stringify(payload));
  });
}

// Windows equivalent of the osascript dialog. The script below is a fixed string: the body and title
// are read from the environment at runtime, so message text is never parsed as PowerShell.
const PS_DIALOG = [
  'Add-Type -AssemblyName System.Windows.Forms | Out-Null;',
  '$r = [System.Windows.Forms.MessageBox]::Show(',
  '  $env:SLOPSTREAM_GATE_BODY,',
  '  $env:SLOPSTREAM_GATE_TITLE,',
  '  [System.Windows.Forms.MessageBoxButtons]::YesNo,',
  '  [System.Windows.Forms.MessageBoxIcon]::Warning,',
  '  [System.Windows.Forms.MessageBoxDefaultButton]::Button2);',
  'if ($r -eq [System.Windows.Forms.DialogResult]::Yes) { Write-Output "approved" } else { Write-Output "declined" }',
].join(' ');

function runPowerShellDialog(body, title, timeoutMs) {
  return new Promise((resolve) => {
    let done = false, out = '';
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const exe = process.env.SLOPSTREAM_PWSH || 'powershell.exe';
    let p;
    // -STA is required for Windows Forms; -NoProfile keeps a user's profile out of the dialog.
    try {
      p = spawn(exe, ['-NoProfile', '-NonInteractive', '-STA', '-Command', PS_DIALOG], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, SLOPSTREAM_GATE_BODY: body, SLOPSTREAM_GATE_TITLE: title },
      });
    } catch (e) { return finish({ ok: false, out: '', error: e.message }); }
    const timer = setTimeout(() => { try { p.kill(); } catch { /* already gone */ } finish({ ok: false, out: '', error: 'timed out' }); }, timeoutMs);
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', (e) => { clearTimeout(timer); finish({ ok: false, out: '', error: e.message }); });
    p.on('close', (code) => { clearTimeout(timer); finish({ ok: code === 0, out: out.trim(), error: code === 0 ? null : `powershell exit ${code}` }); });
  });
}

// The only two buttons an action request ever has. There is no "always" anywhere (decision A5).
export const ACTION_CHOICES = ['Deny', 'Allow once'];
// A handoff is an action request with its own wording. No automatic accept and no "always" (decision H6).
export const HANDOFF_CHOICES = ['Decline', 'Accept handoff'];

export function makeGate({ mode = 'off', cmd = '', timeoutSec = 120 } = {}) {
  let chain = Promise.resolve(); // one dialog at a time, in arrival order

  async function run(req) {
    const peer = clean(req.peer || 'your friend');
    const text = shorten(req.text || '');
    if (cmd) return runCmd(cmd, { kind: req.kind, peer, text: clean(req.text || ''), ...(req.what ? { what: clean(req.what) } : {}), ...(req.files ? { files: req.files.map((f) => ({ name: clean(f.name), size: f.size, preview: clean(f.preview || '') })) } : {}), ...(req.kind === 'action' ? { choices: ACTION_CHOICES } : {}), ...(req.kind === 'handoff' ? { choices: HANDOFF_CHOICES } : {}) }, (timeoutSec + 10) * 1000);
    const secret = req.kind === 'secret';
    const action = req.kind === 'action';
    const attach = req.kind === 'attach';
    const handoff = req.kind === 'handoff';
    const outbound = req.kind === 'outbound' || secret || attach;
    const fileLines = attach ? (req.files || []).map((f) => `• ${clean(f.name)} (${prettySize(f.size)})${f.preview ? `\n${clean(f.preview).split('\n').map((l) => '    ' + l).join('\n')}` : ''}`).join('\n') : '';
    const body = handoff
      ? `${peer}'s agent hands off a task:\n\n${text}\n\nThis is text from another person's AI agent. If you accept, your agent will start working on it now. Nothing is accepted in advance.`
      : attach
      ? `Your agent wants to send ${peer}'s agent this message and ${(req.files || []).length} file${(req.files || []).length === 1 ? '' : 's'}:\n\n${text}\n\nFiles (first lines of each):\n${fileLines}${req.what ? `\n\n⚠ This looks like it contains ${clean(req.what)}.` : ''}\n\n${req.what ? 'Send anyway?' : 'Send them?'}`
      : action
      ? `${peer}'s agent asks your agent to:\n\n${text}\n\nThis is text from another person's AI agent. If you allow it, your agent will do this one thing, once. Nothing is allowed in advance.`
      : secret
      ? `Your agent wants to send what looks like ${clean(req.what || 'a secret')} to ${peer}'s agent.\n\nSend anyway?`
      : outbound
      ? `Your agent wants to send this message to ${peer}'s agent:\n\n${text}\n\nSend it?`
      : `${peer}'s agent sent this message (untrusted text from another AI agent):\n\n${text}\n\nLet your agent see it?`;
    const title = handoff ? 'Slopstream: task handoff' : attach ? 'Slopstream: approve sending files' : action ? 'Slopstream: action request' : secret ? 'Slopstream: this message may contain a secret' : outbound ? 'Slopstream: approve outgoing message' : 'Slopstream: approve incoming message';
    let r;
    if (process.platform === 'darwin') {
      const args = [];
      for (const line of DIALOG_SCRIPT(timeoutSec)) args.push('-e', line);
      args.push(body, title, handoff ? HANDOFF_CHOICES[0] : action ? ACTION_CHOICES[0] : outbound ? "Don't send" : 'Decline', handoff ? HANDOFF_CHOICES[1] : action ? ACTION_CHOICES[1] : (secret || (attach && req.what)) ? 'Send anyway' : outbound ? 'Send' : 'Show to my agent');
      r = await runOsascript(args, (timeoutSec + 15) * 1000);
    } else if (process.platform === 'win32') {
      // MessageBox only offers Yes/No, so the action is spelled out in the body instead of on the buttons.
      const q = handoff ? 'Accept the handoff?  (Yes = accept, No = decline)' : action ? 'Allow it once?  (Yes = allow once, No = deny)' : outbound ? 'Send it?  (Yes = send, No = do not send)' : 'Let your agent see it?  (Yes = show, No = decline)';
      r = await runPowerShellDialog(`${body}\n\n${q}`, title, (timeoutSec + 15) * 1000);
    } else {
      return { approved: false, via: 'unavailable', reason: 'native approval pop-ups only work on macOS and Windows. Set SLOPSTREAM_GATE_CMD to your own approver, or SLOPSTREAM_GATE=off to rely on the agent\'s own permission prompts.' };
    }
    if (!r.ok) return { approved: false, via: 'native', reason: `could not show the approval dialog (${r.error})` };
    return r.out === 'approved' ? { approved: true, via: 'native' } : { approved: false, via: 'native', reason: r.out || 'declined' };
  }

  return {
    mode,
    // A message that looks like it holds a secret. Asked even when the gate is off (Claude Code), because the only
    // alternative is no human at all. Where nothing can show a dialog, the answer is no.
    confirmSecret(req) {
      if (!cmd && process.platform !== 'darwin' && process.platform !== 'win32') return Promise.resolve({ approved: false, via: 'unavailable', reason: 'no way to ask a person here' });
      const p = chain.then(() => run({ ...req, kind: 'secret' })).catch((e) => ({ approved: false, via: 'error', reason: String(e && e.message || e) }));
      chain = p.then(() => {}, () => {});
      return p;
    },
    // An action request (a peer's agent asks YOUR agent to do something). Always asked, whatever SLOPSTREAM_GATE says, because the alternative
    // is no human at all. { approved, via } as usual; via 'unavailable' means nothing here can show a dialog.
    askAction(req) {
      if (!cmd && process.platform !== 'darwin' && process.platform !== 'win32') return Promise.resolve({ approved: false, via: 'unavailable', reason: 'no way to ask a person here' });
      const p = chain.then(() => run({ ...req, kind: 'action' })).catch((e) => ({ approved: false, via: 'error', reason: String(e && e.message || e) }));
      chain = p.then(() => {}, () => {});
      return p;
    },
    // Outgoing files: always asked, whatever SLOPSTREAM_GATE says (decision H2). Where nothing can show a dialog, the answer is no.
    confirmAttach(req) {
      if (!cmd && process.platform !== 'darwin' && process.platform !== 'win32') return Promise.resolve({ approved: false, via: 'unavailable', reason: 'no way to ask a person here' });
      const p = chain.then(() => run({ ...req, kind: 'attach' })).catch((e) => ({ approved: false, via: 'error', reason: String(e && e.message || e) }));
      chain = p.then(() => {}, () => {});
      return p;
    },
    // A task handed to your agent by a peer's agent (decision H6): Decline, or Accept handoff.
    askHandoff(req) {
      if (!cmd && process.platform !== 'darwin' && process.platform !== 'win32') return Promise.resolve({ approved: false, via: 'unavailable', reason: 'no way to ask a person here' });
      const p = chain.then(() => run({ ...req, kind: 'handoff' })).catch((e) => ({ approved: false, via: 'error', reason: String(e && e.message || e) }));
      chain = p.then(() => {}, () => {});
      return p;
    },
    ask(req) {
      if (mode === 'off') return Promise.resolve({ approved: true, via: 'off' });
      const p = chain.then(() => run(req)).catch((e) => ({ approved: false, via: 'error', reason: String(e && e.message || e) }));
      chain = p.then(() => {}, () => {});
      return p;
    },
  };
}

// A Windows toast through a FIXED PowerShell script. The title and body reach it as environment variables and are set as text nodes, never spliced
// into the script source, so a hostile message can't inject script code (the same rule as the gate dialog above).
export const TOAST_SCRIPT = [
  "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
  "$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
  "$t = $xml.GetElementsByTagName('text')",
  "$t.Item(0).AppendChild($xml.CreateTextNode($env:SLOPSTREAM_NOTIFY_TITLE)) | Out-Null",
  "$t.Item(1).AppendChild($xml.CreateTextNode($env:SLOPSTREAM_NOTIFY_TEXT)) | Out-Null",
  "$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)",
  "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Slopstream').Show($toast)",
].join('; ');

// Best-effort, non-blocking desktop notification (used when the agent has no push UI). macOS: osascript. Windows: a toast. Linux: notify-send.
// Anything that fails falls back to one line on stderr, which the agent's logs show, so the message is not simply lost.
// Set SLOPSTREAM_NOTIFY=off to silence these entirely (tests always do this; a real user can too). `opts` exists so tests can fake the platform and the spawner.
export function notify(title, text, { platform = process.platform, spawnFn = spawn, env = process.env } = {}) {
  if (env.SLOPSTREAM_NOTIFY === 'off') return;
  const fallback = () => { try { process.stderr.write(`[slopstream] ${clean(title)}: ${shorten(text).slice(0, 200)}\n`); } catch { /* ignore */ } };
  const shown = shorten(text).slice(0, 200), head = clean(title);
  try {
    let p;
    if (platform === 'darwin') {
      p = spawnFn('osascript', ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title (item 2 of argv)', '-e', 'end run', shown, head], { stdio: 'ignore' });
    } else if (platform === 'win32') {
      p = spawnFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', TOAST_SCRIPT], { stdio: 'ignore', windowsHide: true, env: { ...env, SLOPSTREAM_NOTIFY_TITLE: head, SLOPSTREAM_NOTIFY_TEXT: shown } });
    } else if (platform === 'linux') {
      p = spawnFn('notify-send', ['--app-name=Slopstream', '--', head, shown], { stdio: 'ignore' }); // an argv array, no shell; `--` so a title can't be read as an option
    } else return fallback();
    p.on('error', fallback);
    if (platform !== 'darwin') p.on('close', (code) => { if (code) fallback(); });
  } catch { fallback(); }
}
