// main.js から切り出した目的別モジュールが、host配線で生成でき、
// 期待する関数を返すことの確認（Electronはモック）。
const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');

const originalLoad = Module._load;
Module._load = function (request, ...args) {
  if (request === 'electron') {
    class WebContentsView {}
    return {
      WebContentsView,
      Menu: { buildFromTemplate: () => ({ popup() {} }) },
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
