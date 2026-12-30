'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const test = require('node:test');

test('Electron starts and renderer reaches ui-ready', async () => {
  const electron = require('electron');
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'tamago-e2e-'));
  const child = spawn(electron, ['.', `--user-data-dir=${userData}`, '--no-sandbox', '--disable-gpu'], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      TAMAGO_E2E: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
      ELECTRON_DISABLE_SANDBOX: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error(`Electron did not reach ui-ready\n${output}`));
    }, 20_000);
    child.on('exit', (code, signal) => {
      clearTimeout(timeout);
      try {
        assert.equal(code, 0, `Electron exited with ${code || signal}\n${output}`);
        assert.match(output, /\[tamago-e2e\] ui-ready/);
        resolve();
      } catch (error) { reject(error); }
    });
    child.on('error', (error) => { clearTimeout(timeout); reject(error); });
  });
});
