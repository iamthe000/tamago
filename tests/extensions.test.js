'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  extensionPathKey,
  sanitizeExtensionEntries,
  sanitizePopupPath,
  manifestInfo,
  pickManifestIcon,
  pinnedBarExtensions,
  clampPopupSize,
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
    { name: 'My Ext', version: '2.1', popup: 'pop.html', icon: '', title: '' },
  );
  assert.deepEqual(
    manifestInfo({
      manifest_version: 2,
      name: '__MSG_appName__',
      version: '1.0',
      browser_action: { default_popup: 'p.html' },
    }, { appName: { message: 'アプリ名' } }),
    { name: 'アプリ名', version: '1.0', popup: 'p.html', icon: '', title: '' },
  );
  assert.equal(manifestInfo({ manifest_version: 1, name: 'x' }), null);
  assert.equal(manifestInfo(null), null);
});

test('固定状態とアイコンは保存一覧に残る', () => {
  const entries = sanitizeExtensionEntries([
    { path: '/ext/a', pinned: true, icon: 'icons/32.png', title: 'A' },
    { path: '/ext/b', icon: '../evil.png' },
  ]);
  assert.equal(entries[0].pinned, true);
  assert.equal(entries[0].icon, 'icons/32.png');
  assert.equal(entries[0].title, 'A');
  assert.equal(entries[1].pinned, false);
  assert.equal(entries[1].icon, '');
});

test('pickManifestIcon は32px前後を優先する', () => {
  const manifest = { icons: { 16: 'i16.png', 48: 'i48.png', 128: 'i128.png' } };
  assert.equal(pickManifestIcon(manifest, {}), 'i48.png');
  assert.equal(
    pickManifestIcon(manifest, { default_icon: { 32: 'a32.png', 16: 'a16.png' } }),
    'a32.png',
  );
  assert.equal(pickManifestIcon({ icons: { 16: 'i16.png' } }, {}), 'i16.png');
  assert.equal(pickManifestIcon({}, { default_icon: 'icon.png' }), 'icon.png');
  assert.equal(pickManifestIcon({}, {}), '');
  assert.equal(pickManifestIcon({ icons: { 32: 'https://example.com/i.png' } }, {}), '');
});

test('pinnedBarExtensions は無効・エラー・シークレット未許可を除く', () => {
  const entries = [
    { path: '/a', pinned: true, enabled: true, error: '' },
    { path: '/b', pinned: true, enabled: false, error: '' },
    { path: '/c', pinned: false, enabled: true, error: '' },
    { path: '/d', pinned: true, enabled: true, error: 'boom' },
  ];
  assert.deepEqual(
    pinnedBarExtensions(entries).map((e) => e.path),
    ['/a'],
  );
  assert.deepEqual(pinnedBarExtensions(entries, { incognito: true }), []);
  assert.deepEqual(
    pinnedBarExtensions(entries, { incognito: true, extensionsInIncognito: true })
      .map((e) => e.path),
    ['/a'],
  );
});

test('clampPopupSize は上限と下限に収める', () => {
  assert.deepEqual(clampPopupSize(380, 480, 1200, 800), { width: 380, height: 480 });
  assert.deepEqual(clampPopupSize(2000, 2000, 1200, 800), { width: 800, height: 600 });
  assert.deepEqual(clampPopupSize(10, 10, 1200, 800), { width: 220, height: 140 });
  assert.deepEqual(clampPopupSize(0, 0, 1200, 800), { width: 380, height: 480 });
  assert.deepEqual(clampPopupSize(500, 500, 300, 300), { width: 300, height: 300 });
});
