#!/usr/bin/env node
// tamago コマンド。Electron 本体を起動してアプリを開く。
// 引数にURLを渡すと、そのページをタブで開く（複数可）。
//   tamago
//   tamago https://example.com
const { spawn } = require('child_process');
const path = require('path');

// Node から require すると Electron バイナリのパスが返る
const electronPath = require('electron');
const appPath = path.join(__dirname, '..');

const child = spawn(electronPath, [appPath, ...process.argv.slice(2)], {
  stdio: 'inherit',
  windowsHide: false,
});

child.on('error', (err) => {
  console.error(`tamago: Electron を起動できませんでした: ${err.message}`);
  process.exit(1);
});

child.on('close', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code === null ? 0 : code);
});
