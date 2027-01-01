'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { stableUserAgent } = require('../user-agent');

test('tamagoとElectronのバージョンを落とし、Chromeはメジャーだけ残す', () => {
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) tamago/0.2.32 Chrome/156.0.8078.159 Electron/45.8.3 Safari/537.36';
  assert.equal(
    stableUserAgent(ua),
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) tamago Chrome/156.0.0.0 Safari/537.36',
  );
});

test('バージョンが変わっても同じUAになる', () => {
  const a = stableUserAgent('Mozilla/5.0 tamago/0.2.32 Chrome/156.0.8078.159 Electron/45.8.3 Safari/537.36');
  const b = stableUserAgent('Mozilla/5.0 tamago/0.3.0 Chrome/156.0.9000.1 Electron/45.9.0 Safari/537.36');
  assert.equal(a, b);
});

test('空や不正な値はそのまま返す', () => {
  assert.equal(stableUserAgent(''), '');
  assert.equal(stableUserAgent(null), null);
  assert.equal(stableUserAgent(undefined), undefined);
});
