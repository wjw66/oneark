const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-smoke-'));
try {
  const script = path.join(__dirname, 'workbench.cjs');
  const result = spawnSync(require('electron'), [script], {
    env: { ...process.env, ONEARK_HOME: home },
    stdio: 'inherit',
    timeout: 65_000,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `Electron window smoke exited: ${result.signal ?? result.status}`);
} finally {
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
