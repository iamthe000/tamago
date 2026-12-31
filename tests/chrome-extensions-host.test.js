// chrome-extensions-host.js（electron-chrome-extensions統合）の配線確認。
// ライブラリ本体はモックし、セッションごとの生成・タブ追跡・
// remove/selectコールバックの再帰抑止を確かめる。
const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');

const instances = [];
class FakeElectronChromeExtensions {
  constructor(opts) {
    this.opts = opts;
    this.tabs = new Set();
    instances.push(this);
  }

  addTab(wc) { this.tabs.add(wc); }

  removeTab(wc) {
    this.tabs.delete(wc);
    // 本物は impl.removeTab を呼び返す
    if (this.opts.removeTab) this.opts.removeTab(wc);
  }

  selectTab(wc) {
    if (this.opts.selectTab) this.opts.selectTab(wc);
  }

  getContextMenuItems() { return [{ label: 'ext-item' }]; }
}

const originalLoad = Module._load;
Module._load = function (request, ...args) {
  if (request === 'electron-chrome-extensions') {
    return { ElectronChromeExtensions: FakeElectronChromeExtensions };
  }
  return originalLoad.call(this, request, ...args);
};
const { createChromeExtensionsHost } = require('../chrome-extensions-host');
Module._load = originalLoad;

function makeDeps() {
  const calls = { createTab: [], activateTab: [], closeTab: [], createWindow: [] };
  const defaultSession = { name: 'default' };
  const deps = {
    diag() {},
    windows: new Set(),
    session: { defaultSession },
    startPageUrl: () => 'tamago://newtab',
    createTab(ctx, url, opts) {
      calls.createTab.push([ctx, url, opts]);
      const tab = { id: 99, view: { webContents: { id: 7, isDestroyed: () => false } } };
      ctx.tabs.set(tab.id, tab);
      return tab;
    },
    ensureView() {},
    activateTab(ctx, id) { calls.activateTab.push([ctx, id]); },
    closeTab(ctx, id) { calls.closeTab.push([ctx, id]); },
    createWindow(opts) {
      calls.createWindow.push(opts);
      const ctx = {
        incognito: Boolean(opts.incognito),
        session: opts.incognito ? { name: 'incognito' } : defaultSession,
        tabs: new Map(),
        activeTabId: null,
        win: { id: 5, isDestroyed: () => false },
      };
      deps.windows.add(ctx);
      return ctx;
    },
  };
  return { deps, calls, defaultSession };
}

test('セッションごとに1インスタンスだけ作る', () => {
  instances.length = 0;
  const { deps, defaultSession } = makeDeps();
  const host = createChromeExtensionsHost(deps);
  assert.strictEqual(host.isAvailable(), true);
  const a = host.ensureChromeExtensions(defaultSession);
  const b = host.ensureChromeExtensions(defaultSession);
  assert.strictEqual(a, b);
  assert.strictEqual(instances.length, 1);
  const other = host.ensureChromeExtensions({ name: 'incognito' });
  assert.notStrictEqual(other, a);
  assert.strictEqual(instances.length, 2);
});

test('タブ追跡と、休止時のuntrackでタブを閉じ直さない', () => {
  const { deps, calls, defaultSession } = makeDeps();
  const host = createChromeExtensionsHost(deps);
  const wc = { id: 1, isDestroyed: () => false };
  const tab = { id: 10, view: { webContents: wc }, favicons: [] };
  const ctx = {
    incognito: false,
    session: defaultSession,
    tabs: new Map([[10, tab]]),
    activeTabId: 10,
    win: { id: 3, isDestroyed: () => false },
  };
  deps.windows.add(ctx);
  host.trackTab(ctx, tab);
  const api = host.ensureChromeExtensions(defaultSession);
  assert.ok(api.tabs.has(wc));
  // 休止・クローズ経路のuntrackでは impl.removeTab 経由で閉じ直さない
  host.untrackTab(ctx, wc);
  assert.deepStrictEqual(calls.closeTab, []);
  // chrome.tabs.remove 経路（ライブラリからのコールバック）では閉じる
  api.opts.removeTab(wc);
  assert.deepStrictEqual(calls.closeTab, [[ctx, 10]]);
});

test('selectTab通知でactivateTabを呼び返さない', () => {
  const { deps, calls, defaultSession } = makeDeps();
  const host = createChromeExtensionsHost(deps);
  const wc = { id: 2, isDestroyed: () => false };
  const tab = { id: 11, view: { webContents: wc }, favicons: [] };
  const ctx = {
    incognito: false,
    session: defaultSession,
    tabs: new Map([[11, tab]]),
    activeTabId: 11,
    win: { id: 3, isDestroyed: () => false },
  };
  deps.windows.add(ctx);
  host.trackTab(ctx, tab);
  calls.activateTab.length = 0;
  host.selectTab(ctx, tab);
  assert.deepStrictEqual(calls.activateTab, []);
  // chrome.tabs.update(active) 経路ではアクティブ化する
  const api = host.ensureChromeExtensions(defaultSession);
  api.opts.selectTab(wc);
  assert.deepStrictEqual(calls.activateTab, [[ctx, 11]]);
});

test('chrome.tabs.create / windows.create がtamago側へ橋渡しされる', async () => {
  const { deps, calls, defaultSession } = makeDeps();
  const host = createChromeExtensionsHost(deps);
  const ctx = deps.createWindow({});
  ctx.session = defaultSession;
  const api = host.ensureChromeExtensions(defaultSession);
  const [wc, win] = await api.opts.createTab({ url: 'https://example.com', windowId: 5 });
  assert.strictEqual(win, ctx.win);
  assert.strictEqual(wc.id, 7);
  assert.strictEqual(calls.createTab[0][1], 'https://example.com');
  const createdWin = await api.opts.createWindow({ url: 'https://example.org', incognito: true });
  assert.ok(createdWin);
  assert.deepStrictEqual(calls.createWindow.at(-1), {
    incognito: true,
    initialUrls: ['https://example.org'],
  });
});

test('contextMenuItemsは未追跡でも空配列で落ちない', () => {
  const { deps, defaultSession } = makeDeps();
  const host = createChromeExtensionsHost(deps);
  assert.deepStrictEqual(host.contextMenuItems(null, null, {}), []);
  const wc = { id: 3, isDestroyed: () => false };
  const tab = { id: 12, view: { webContents: wc } };
  const ctx = { session: defaultSession, tabs: new Map([[12, tab]]), win: { id: 3 } };
  // まだensureしていないセッションでは空
  assert.deepStrictEqual(host.contextMenuItems(ctx, tab, {}), []);
  host.ensureChromeExtensions(defaultSession);
  assert.deepStrictEqual(host.contextMenuItems(ctx, tab, {}), [{ label: 'ext-item' }]);
});
