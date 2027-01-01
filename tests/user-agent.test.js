'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { stableUserAgent, userAgentForUrl } = require('../user-agent');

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

test('Amazon系ドメインでだけtamago表記を外す', () => {
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) tamago/0.2.36 Chrome/156.0.8078.109 Electron/45.5.0 Safari/537.36';
  assert.equal(
    userAgentForUrl(ua, 'https://www.amazon.co.jp/gp/video/detail/B0CVDV9DP9'),
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36',
  );
  assert.equal(
    userAgentForUrl(ua, 'https://www.primevideo.com/'),
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36',
  );
});

test('Amazon以外ではtamago表記を維持する', () => {
  const ua = 'Mozilla/5.0 tamago/0.2.36 Chrome/156.0.8078.109 Electron/45.5.0 Safari/537.36';
  assert.equal(userAgentForUrl(ua, 'https://discord.com/app'), 'Mozilla/5.0 tamago Chrome/156.0.0.0 Safari/537.36');
  assert.equal(userAgentForUrl(ua, 'https://amazon.example.com/'), 'Mozilla/5.0 tamago Chrome/156.0.0.0 Safari/537.36');
  assert.equal(userAgentForUrl(ua, 'not a url'), 'Mozilla/5.0 tamago Chrome/156.0.0.0 Safari/537.36');
});
