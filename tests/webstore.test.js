'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const {
  assessManifest,
  isValidExtensionId,
  crxZipOffset,
  readZipEntries,
  extractZipEntry,
  isSafeEntryName,
  webstoreDetailId,
} = require('../webstore');

test('判定: 素朴な拡張は動きそう、DNRは難しそう、履歴系は一部制限', () => {
  assert.equal(assessManifest({
    manifest_version: 3, name: 'x', permissions: ['storage', 'activeTab'],
    background: { service_worker: 'sw.js' },
  }).level, 'likely');
  assert.equal(assessManifest({
    manifest_version: 3, name: 'x', permissions: ['declarativeNetRequest'],
  }).level, 'hard');
  assert.equal(assessManifest({
    manifest_version: 2, name: 'x', permissions: ['history', 'webRequestBlocking'],
  }).level, 'limited');
  assert.equal(assessManifest(null), null);
});

test('判定: 補完済みAPIは理由にしない（alarms/scripting/cookies等）', () => {
  // uBlock Origin Lite相当: DNRとoffscreenだけが理由になる
  const lite = assessManifest({
    manifest_version: 3, name: 'x',
    permissions: ['alarms', 'declarativeNetRequest', 'offscreen', 'scripting', 'storage'],
    background: { service_worker: 'sw.js' },
  });
  assert.equal(lite.level, 'hard');
  assert.equal(lite.reasons.length, 2);
  assert.ok(lite.reasons.every((r) => !/alarms|scripting|service worker/.test(r)));
  // MV2広告ブロック相当（webRequestBlocking＋常駐background）は動きそう
  assert.equal(assessManifest({
    manifest_version: 2, name: 'x',
    permissions: ['webRequest', 'webRequestBlocking', 'contextMenus', 'cookies',
      'notifications', 'storage', 'tabs', 'alarms'],
    background: { page: 'bg.html', persistent: true },
  }).level, 'likely');
});

test('判定: 任意権限の未対応APIは難しそうにしない', () => {
  const result = assessManifest({
    manifest_version: 3, name: 'x', permissions: ['storage'],
    optional_permissions: ['nativeMessaging'],
  });
  assert.equal(result.level, 'limited');
  assert.ok(result.reasons[0].includes('任意権限'));
});

test('判定: commandsとchrome_url_overridesは一部制限', () => {
  assert.equal(assessManifest({
    manifest_version: 3, name: 'x', permissions: ['storage'],
    commands: { _execute_action: {} },
  }).level, 'limited');
  assert.equal(assessManifest({
    manifest_version: 3, name: 'x', permissions: ['storage'],
    chrome_url_overrides: { newtab: 'newtab.html' },
  }).level, 'limited');
});

test('拡張IDの形式', () => {
  assert.equal(isValidExtensionId('cjpalhdlnbpafiamejdnhcphjbkeiagm'), true);
  assert.equal(isValidExtensionId('short'), false);
  assert.equal(isValidExtensionId('zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'), false);
});

// テスト用の最小ZIPを作る（store + deflate）
function buildZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text, method] of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.from(text, 'utf8');
    const data = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const centralSize = centrals.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

test('CRX3ヘッダを飛ばしてmanifest.jsonを取り出せる', () => {
  const zip = buildZip([
    ['manifest.json', '{"manifest_version":3,"name":"x"}', 8],
    ['content.js', 'console.log(1)', 0],
  ]);
  const header = Buffer.alloc(12 + 10);
  header.write('Cr24', 0, 'ascii');
  header.writeUInt32LE(3, 4);
  header.writeUInt32LE(10, 8);
  const crx = Buffer.concat([header, zip]);
  const offset = crxZipOffset(crx);
  assert.equal(offset, 22);
  const entries = readZipEntries(crx, offset);
  assert.equal(entries.length, 2);
  const manifest = JSON.parse(extractZipEntry(crx, entries[0]).toString('utf8'));
  assert.equal(manifest.name, 'x');
  assert.equal(extractZipEntry(crx, entries[1]).toString('utf8'), 'console.log(1)');
  // 素のZIPはオフセット0
  assert.equal(crxZipOffset(zip), 0);
});

test('zip slipになる名前を弾く', () => {
  assert.equal(isSafeEntryName('a/b.js'), true);
  assert.equal(isSafeEntryName('../evil.js'), false);
  assert.equal(isSafeEntryName('/abs.js'), false);
  assert.equal(isSafeEntryName('C:\\evil.js'), false);
});

test('ウェブストア詳細ページURLから拡張IDを取り出す', () => {
  const id = 'cjpalhdlnbpafiamejdnhcphjbkeiagm';
  assert.equal(webstoreDetailId(
    `https://chromewebstore.google.com/detail/ublock-origin/${id}`), id);
  assert.equal(webstoreDetailId(
    `https://chromewebstore.google.com/detail/${id}`), id);
  assert.equal(webstoreDetailId(
    `https://chromewebstore.google.com/detail/ublock-origin/${id}?hl=ja`), id);
  assert.equal(webstoreDetailId(
    `https://chromewebstore.google.com/detail/ublock-origin/${id}/`), id);
  // 詳細ページ以外・他ホスト・httpは対象外
  assert.equal(webstoreDetailId('https://chromewebstore.google.com/'), '');
  assert.equal(webstoreDetailId(
    'https://chromewebstore.google.com/search/ublock'), '');
  assert.equal(webstoreDetailId(
    `https://example.com/detail/ublock-origin/${id}`), '');
  assert.equal(webstoreDetailId(
    `http://chromewebstore.google.com/detail/ublock-origin/${id}`), '');
  assert.equal(webstoreDetailId(''), '');
  assert.equal(webstoreDetailId('not a url'), '');
});
