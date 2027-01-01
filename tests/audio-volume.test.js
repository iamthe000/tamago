const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeVolume } = require('../audio-volume');
const { electronVersion, electronZipName, electronReleaseBase, parseShasums } = require('../bin/tamago');

test('音量の未指定・不正値は既定の1になる', () => {
  assert.equal(normalizeVolume(undefined), 1);
  assert.equal(normalizeVolume(null), 1);
  assert.equal(normalizeVolume(''), 1);
  assert.equal(normalizeVolume(NaN), 1);
  assert.equal(normalizeVolume('abc'), 1);
});

test('音量の明示的な0は0のまま、範囲外は丸める', () => {
  assert.equal(normalizeVolume(0), 0);
  assert.equal(normalizeVolume(0.5), 0.5);
  assert.equal(normalizeVolume(2), 1);
  assert.equal(normalizeVolume(-1), 0);
});

test('bin: Electronバージョンとzip名', () => {
  // castLabs版（Widevine CDM同梱）の +wvcus 付きバージョン
  assert.match(electronVersion(), /^\d+\.\d+\.\d+\+wvcus$/);
  assert.equal(
    electronZipName('45.5.0+wvcus', 'win32', 'x64'),
    'electron-v45.5.0+wvcus-win32-x64.zip',
  );
  assert.equal(
    electronReleaseBase('45.5.0+wvcus'),
    'https://github.com/castlabs/electron-releases/releases/download/v45.5.0+wvcus',
  );
});

test('bin: SHASUMS256.txt の解析', () => {
  const hash = 'a'.repeat(64);
  const text = `${hash} *electron-v45.8.3-win32-x64.zip\n${'b'.repeat(64)} *other.zip\n`;
  assert.equal(parseShasums(text, 'electron-v45.8.3-win32-x64.zip'), hash);
  assert.equal(parseShasums(text, 'missing.zip'), null);
});
