'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  extensionPathKey,
  sanitizeExtensionEntries,
  sanitizePopupPath,
  manifestInfo,
} = require('../extensions');

test('保存済み拡張一覧は壊れた項目と重複を落とす', () => {
  const entries = sanitizeExtensionEntries([
    { path: 'C:\\ext\\ublock', enabled: true, name: 'uBlock', version: '1.0' },
    { path: 'c:\\ext\\ublock\\', enabled: false },
    { path: '' },
    null,
    { path: '/home/user/ext', enabled: false, popup: 'popup.html' },
  ]);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].enabled, true);
  assert.equal(entries[1].enabled, false);
  assert.equal(entries[1].popup, 'popup.html');
  assert.deepEqual(sanitizeExtensionEntries('nope'), []);
});

test('extensionPathKey は末尾区切りと大文字小文字を寄せる', () => {
  assert.equal(extensionPathKey('C:\\Ext\\Foo\\'), extensionPathKey('c:\\ext\\foo'));
});

test('ポップアップパスは相対パスだけ許可する', () => {
  assert.equal(sanitizePopupPath('popup.html'), 'popup.html');
  assert.equal(sanitizePopupPath('./ui/popup.html'), 'ui/popup.html');
  assert.equal(sanitizePopupPath('../secret.html'), '');
  assert.equal(sanitizePopupPath('/etc/passwd'), '');
  assert.equal(sanitizePopupPath('https://example.com/x.html'), '');
  assert.equal(sanitizePopupPath(''), '');
});

test('manifestInfo は名前・版・ポップアップを取り出す', () => {
  assert.deepEqual(
    manifestInfo({
      manifest_version: 3,
      name: 'My Ext',
      version: '2.1',
      action: { default_popup: 'pop.html' },
    }),
    { name: 'My Ext', version: '2.1', popup: 'pop.html' },
  );
  assert.deepEqual(
    manifestInfo({
      manifest_version: 2,
      name: '__MSG_appName__',
      version: '1.0',
      browser_action: { default_popup: 'p.html' },
    }, { appName: { message: 'アプリ名' } }),
    { name: 'アプリ名', version: '1.0', popup: 'p.html' },
  );
  assert.equal(manifestInfo({ manifest_version: 1, name: 'x' }), null);
  assert.equal(manifestInfo(null), null);
});
