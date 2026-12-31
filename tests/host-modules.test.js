// main.js から切り出した目的別モジュールが、host配線で生成でき、
// 期待する関数を返すことの確認（Electronはモック）。
const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');

const originalLoad = Module._load;
let lastMenuTemplate = null;
Module._load = function (request, ...args) {
  if (request === 'electron') {
    class WebContentsView {}
    return {
      WebContentsView,
      Menu: {
        buildFromTemplate: (template) => {
          lastMenuTemplate = template;
          return { popup() {} };
        },
      },
      clipboard: {},
      dialog: {},
      session: {},
    };
  }
  return originalLoad.call(this, request, ...args);
};

function makeHost() {
  return {
    app: { getPath: () => '/tmp', isPackaged: false, getVersion: () => '0.0.0' },
    session: {},
    TITLEBAR_HEIGHT: 40,
    TOPBAR_HEIGHT: 42,
    windows: new Set(),
    diag() {},
    getSettings: () => ({}),
    getExtensions: () => [],
    saveExtensions() {},
    sendDataState() {},
    sendState() {},
    flushHistory() {},
    writeSession() {},
    layout() {},
    contentRect: () => ({}),
    activateTab() {},
    ensureView() {},
    createTab() {},
    confirmOpenExternal() {},
    isTamagoUrl: () => false,
    getSearchEngine: () => ({ label: 'Google', url: 'https://www.google.com/search?q=' }),
    searchUrl: (text) => `https://www.google.com/search?q=${encodeURIComponent(text)}`,
  };
}

test('目的別モジュールが生成でき、公開関数が揃っている', () => {
  const host = makeHost();
  const cases = [
    ['../passkey-host', 'createPasskeyHost', ['loadWinPasskey', 'injectPasskeyShim', 'passkeyStatus']],
    ['../updater', 'createUpdater', ['checkForUpdates', 'restartToUpdate', 'scheduleUpdateChecks', 'getUpdateState', 'isUpdateRestarting']],
    ['../webstore-host', 'createWebstoreHost', ['fetchWithTimeout', 'webstoreAssess', 'webstoreAdd', 'webstoreCtxFromSender']],
    ['../devtools-host', 'createDevtoolsHost', ['toggleDevTools', 'syncDevToolsView', 'destroyTabDevTools']],
    ['../extension-popup', 'createExtensionPopup', ['openExtensionPopup', 'closeExtensionPopup', 'positionExtensionPopup']],
    ['../translate-host', 'createTranslateHost', ['togglePageTranslation', 'showPageContextMenu', 'closeTranslatePopup']],
    ['../extension-host', 'createExtensionHost', ['publicExtensions', 'toast', 'syncAllExtensionSessions', 'readExtensionManifest']],
  ];
  for (const [path, factory, expected] of cases) {
    const api = require(path)[factory](host);
    for (const name of expected) {
      assert.strictEqual(typeof api[name], 'function', `${path} ${name}`);
    }
    Object.assign(host, api);
  }
  assert.deepStrictEqual(host.getUpdateState(), { status: 'idle', version: '', percent: 0 });
  assert.strictEqual(host.isUpdateRestarting(), false);
});

test('選択テキストの右クリックメニューに現在の検索エンジンで検索が追加される', () => {
  const opened = [];
  const host = makeHost();
  host.createTab = (_ctx, url) => opened.push(url);
  host.getSettings = () => ({ translateLang: 'ja' });
  const { showPageContextMenu } = require('../translate-host').createTranslateHost(host);
  const ctx = { win: { isDestroyed: () => false } };

  lastMenuTemplate = null;
  showPageContextMenu(ctx, { url: 'https://example.com' }, { selectionText: '  tamago & egg  ' });
  assert.ok(Array.isArray(lastMenuTemplate));
  assert.strictEqual(lastMenuTemplate[0].label, 'Googleで「tamago && egg」を検索');
  lastMenuTemplate[0].click();
  assert.deepStrictEqual(opened, ['https://www.google.com/search?q=tamago%20%26%20egg']);

  // 長いテキストと改行は省略される
  lastMenuTemplate = null;
  const longText = 'あいうえおかきくけこ\nさしすせそたちつてとなにぬねの';
  showPageContextMenu(ctx, { url: 'https://example.com' }, { selectionText: longText });
  assert.strictEqual(
    lastMenuTemplate[0].label,
    'Googleで「あいうえおかきくけこ さしすせそたちつて…」を検索',
  );
  lastMenuTemplate[0].click();
  assert.strictEqual(opened[1], `https://www.google.com/search?q=${encodeURIComponent(longText)}`);
});
