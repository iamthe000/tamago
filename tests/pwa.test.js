const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseManifest,
  sanitizeAppName,
  sanitizePwaApps,
  pickIcon,
  icoFromPng,
  desktopEntryContent,
  appIdFor,
  appIdFromArgv,
} = require('../pwa');

const MANIFEST_URL = 'https://example.com/app/manifest.webmanifest';
const PAGE_URL = 'https://example.com/app/';

function validManifest(overrides = {}) {
  return {
    name: 'Example App',
    short_name: 'Example',
    start_url: '/app/?source=pwa',
    scope: '/app/',
    display: 'standalone',
    theme_color: '#123456',
    background_color: '#ffffff',
    icons: [
      { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    ...overrides,
  };
}

test('parseManifest: 正常なmanifestを正規化する', () => {
  const app = parseManifest(validManifest(), MANIFEST_URL, PAGE_URL);
  assert.equal(app.name, 'Example App');
  assert.equal(app.shortName, 'Example');
  assert.equal(app.startUrl, 'https://example.com/app/?source=pwa');
  assert.equal(app.scope, 'https://example.com/app/');
  assert.equal(app.themeColor, '#123456');
  assert.equal(app.iconUrl, 'https://example.com/app/icon-512.png');
});

test('parseManifest: displayがbrowser等なら対象外', () => {
  assert.equal(parseManifest(validManifest({ display: 'browser' }), MANIFEST_URL, PAGE_URL), null);
  assert.equal(parseManifest(validManifest({ display: undefined }), MANIFEST_URL, PAGE_URL), null);
  const override = parseManifest(
    validManifest({ display: 'browser', display_override: ['window-controls-overlay', 'standalone'] }),
    MANIFEST_URL, PAGE_URL,
  );
  assert.equal(override.display, 'window-controls-overlay');
});

test('parseManifest: http（localhost以外）と別オリジンstart_urlは対象外', () => {
  assert.equal(parseManifest(validManifest(), 'http://example.com/manifest.json', 'http://example.com/'), null);
  const local = parseManifest(
    validManifest({ start_url: '/' }),
    'http://localhost:3000/manifest.json',
    'http://localhost:3000/',
  );
  assert.ok(local);
  assert.equal(
    parseManifest(validManifest({ start_url: 'https://other.example/' }), MANIFEST_URL, PAGE_URL),
    null,
  );
});

test('parseManifest: nameなし・アイコンなし・小さいアイコンは対象外', () => {
  assert.equal(parseManifest(validManifest({ name: '', short_name: '' }), MANIFEST_URL, PAGE_URL), null);
  assert.equal(parseManifest(validManifest({ icons: [] }), MANIFEST_URL, PAGE_URL), null);
  assert.equal(parseManifest(
    validManifest({ icons: [{ src: 'i.png', sizes: '64x64', type: 'image/png' }] }),
    MANIFEST_URL, PAGE_URL,
  ), null);
});

test('pickIcon: PNGとanyを優先し、192〜512を選ぶ', () => {
  const icon = pickIcon([
    { src: 'big.png', sizes: '1024x1024', type: 'image/png' },
    { src: 'mask.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    { src: 'any.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: 'photo.jpg', sizes: '512x512', type: 'image/jpeg' },
  ], MANIFEST_URL);
  assert.equal(icon.url, 'https://example.com/app/any.png');
});

test('sanitizeAppName: パス区切り・予約名・末尾ドットを潰す', () => {
  assert.equal(sanitizeAppName('../../etc/passwd'), 'etc passwd');
  assert.equal(sanitizeAppName('CON'), 'CON アプリ');
  assert.equal(sanitizeAppName('  名前...  '), '名前');
  assert.equal(sanitizeAppName(''), 'Webアプリ');
  assert.equal(sanitizeAppName('a/b\\c:d'), 'a b c d');
});

test('sanitizePwaApps: 壊れたエントリを落とす', () => {
  const apps = sanitizePwaApps([
    { id: 'abcdef0123456789', name: 'A', startUrl: 'https://example.com/', iconFile: 'abcdef0123456789.png' },
    { id: 'abcdef0123456789', name: 'dup', startUrl: 'https://example.com/' },
    { id: '../evil', name: 'B', startUrl: 'https://example.com/' },
    { id: '0123456789abcdef', name: 'C', startUrl: 'file:///etc/passwd' },
    { id: '0123456789abcdef', name: 'D', startUrl: 'https://example.com/', iconFile: '../../x.png' },
  ]);
  assert.equal(apps.length, 2);
  assert.equal(apps[1].iconFile, '');
});

test('icoFromPng: PNG埋め込みicoを作る', () => {
  const png = Buffer.alloc(32);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
  png.writeUInt32BE(192, 16);
  png.writeUInt32BE(192, 20);
  const ico = icoFromPng(png);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico[6], 192);
  assert.equal(ico.readUInt32LE(14), png.length);
  assert.equal(icoFromPng(Buffer.from('not png')), null);
});

test('desktopEntryContent: Execをクォートし改行を潰す', () => {
  const text = desktopEntryContent({
    name: '悪意\nExec=rm',
    execPath: '/opt/tamago/tamago',
    args: ['--app=abcdef0123456789'],
    iconPath: '/home/u/.local/share/icons/tamago-pwa/x.png',
  });
  assert.match(text, /Name=悪意 Exec=rm/);
  assert.match(text, /Exec="\/opt\/tamago\/tamago" "--app=abcdef0123456789"/);
  assert.doesNotMatch(text, /^Exec=rm/m);
});

test('appIdFor / appIdFromArgv', () => {
  const id = appIdFor({ manifestUrl: MANIFEST_URL, startUrl: PAGE_URL });
  assert.match(id, /^[0-9a-f]{16}$/);
  assert.equal(appIdFromArgv(['tamago', `--app=${id}`]), id);
  assert.equal(appIdFromArgv(['tamago', '--app=../../etc']), '');
  assert.equal(appIdFromArgv(['tamago']), '');
});
