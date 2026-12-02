// Shared by the test files. Windows runners are slower, so waits there get twice as long.
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function waitFor(fn, ms = 5000, step = 50) {
  const limit = ms * (process.platform === 'win32' ? 2 : 1);
  const t = Date.now();
  while (Date.now() - t < limit) { const v = await fn(); if (v) return v; await sleep(step); }
  return null;
}
