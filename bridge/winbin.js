import fs from 'node:fs';
import path from 'node:path';

// On Windows an npm-installed CLI is a .cmd shim, which Node cannot spawn without a shell — and
// routing the (untrusted) message text through cmd.exe would hand it to a command interpreter.
// So resolve the shim to the node script it wraps and run that directly instead. Returns
// { file, args } to spawn, or null when nothing usable is on PATH.
export function resolveWindowsBin(bin) {
  const exts = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.trim().toLowerCase()).filter(Boolean);
  const candidates = [];
  if (path.isAbsolute(bin) || bin.includes('/') || bin.includes('\\')) {
    candidates.push(bin, ...exts.map((e) => bin + e));
  } else {
    for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
      candidates.push(path.join(dir, bin), ...exts.map((e) => path.join(dir, bin + e)));
    }
  }
  for (const c of candidates) {
    let stat; try { stat = fs.statSync(c); } catch { continue; }
    if (!stat.isFile()) continue;
    const ext = path.extname(c).toLowerCase();
    if (ext === '.exe' || ext === '.com') return { file: c, args: [] };
    if (ext !== '.cmd' && ext !== '.bat') continue;
    // An npm shim looks like (older npm writes %~dp0, current npm sets dp0 and writes %dp0%):  "%~dp0\node.exe"  "%~dp0\..\pkg\bin\thing.js" %*   (or, for a package that ships a native program, "%~dp0\node_modules\pkg\bin\thing.exe" %*)
    try {
      const text = fs.readFileSync(c, 'utf8');
      for (const m of text.matchAll(/%~?dp0%?[\\/]?([^"%\r\n]*?\.(?:js|exe))/gi)) {
        const target = path.resolve(path.dirname(c), m[1].trim().replace(/[\\/]/g, path.sep));
        if (/(^|[\\/])node\.exe$/i.test(target) || !fs.existsSync(target)) continue; // the shim's own `node.exe` is the interpreter, not the program
        return /\.exe$/i.test(target) ? { file: target, args: [] } : { file: process.execPath, args: [target] };
      }
    } catch { /* unreadable shim, try the next candidate */ }
  }
  return null;
}

