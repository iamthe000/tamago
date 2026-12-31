// chrome-extensions-host.js: electron-chrome-extensions（MIT）の統合。
// Electron標準では足りない chrome.tabs / windows / contextMenus /
// action / cookies / notifications / webNavigation 等のAPI層を補い、
// 使えるChrome拡張を増やす。拡張の追加・有効化・固定アイコン・
// ポップアップ・ウェブストア判定は従来通り自前（extension-host.js /
// extension-popup.js / webstore-host.js）が担い、ここはAPI補完だけ。
// User-Agentには一切触らない（tamagoのまま）。
//
// セッションごとに1インスタンス。シークレットはメモリ上セッション
// ごとに作るが、拡張自体の読み込みは extension-host 側の既存仕様
// （既定オフ、設定トグルで有効化）のまま。読み込まれていない
// セッションではAPI層があっても拡張は動かない。
let ElectronChromeExtensions = null;
try {
  ({ ElectronChromeExtensions } = require('electron-chrome-extensions'));
} catch {
  ElectronChromeExtensions = null;
}

function createChromeExtensionsHost(deps) {
  const { diag, windows } = deps;
  const bySession = new WeakMap(); // ses -> ElectronChromeExtensions | null
  // 自前経路（休止・クローズ）で api.removeTab を呼ぶとき、ライブラリが
  // impl.removeTab を呼び返してタブを閉じ直さないようにする抑止フラグ
  let suppressRemoveCallback = false;
  let suppressSelectCallback = false;

  function findCtxByWindow(win) {
    for (const ctx of windows) {
      if (ctx.win && !ctx.win.isDestroyed() && ctx.win === win) return ctx;
    }
    return null;
  }

  function findCtxTabByWebContents(wc) {
    for (const ctx of windows) {
      for (const tab of ctx.tabs.values()) {
        if (tab.view && tab.view.webContents === wc) return { ctx, tab };
      }
    }
    return null;
  }

  function ctxForSession(ses, windowId) {
    // 指定ウィンドウが同じセッションならそこへ。違うセッション
    // （通常⇔シークレット）のウィンドウへはタブを作れないため、
    // 同じセッションのウィンドウへ寄せる。
    let fallback = null;
    for (const ctx of windows) {
      if (!ctx.win || ctx.win.isDestroyed() || ctx.session !== ses) continue;
      if (windowId && ctx.win.id === windowId) return ctx;
      if (!fallback) fallback = ctx;
    }
    return fallback;
  }

  function ensureChromeExtensions(ses) {
    if (!ses) return null;
    if (bySession.has(ses)) return bySession.get(ses);
    if (!ElectronChromeExtensions) {
      diag('chrome-extensions-unavailable', {});
      bySession.set(ses, null);
      return null;
    }
    let api = null;
    try {
      api = new ElectronChromeExtensions({
        session: ses,
        // chrome.tabs.create
        async createTab(details = {}) {
          const ctx = ctxForSession(ses, details.windowId)
            || deps.createWindow({ incognito: ses !== deps.session.defaultSession });
          if (!ctx || !ctx.win) throw new Error('tamago: window not found');
          const url = typeof details.url === 'string' && details.url
            ? details.url
            : deps.startPageUrl();
          const tab = deps.createTab(ctx, url, {
            activate: details.active !== false,
            pinned: Boolean(details.pinned),
          });
          deps.ensureView(ctx, tab);
          return [tab.view.webContents, ctx.win];
        },
        // chrome.tabs.update({active:true}) 等
        selectTab(wc) {
          if (suppressSelectCallback) return;
          const found = findCtxTabByWebContents(wc);
          if (found) deps.activateTab(found.ctx, found.tab.id);
        },
        // chrome.tabs.remove
        removeTab(wc) {
          if (suppressRemoveCallback) return;
          const found = findCtxTabByWebContents(wc);
          if (found) deps.closeTab(found.ctx, found.tab.id);
        },
        // chrome.windows.create
        async createWindow(details = {}) {
          const urls = Array.isArray(details.url)
            ? details.url.filter((u) => typeof u === 'string' && u)
            : (typeof details.url === 'string' && details.url ? [details.url] : []);
          const ctx = deps.createWindow({
            incognito: Boolean(details.incognito),
            initialUrls: urls,
          });
          if (!ctx || !ctx.win) throw new Error('tamago: window not created');
          return ctx.win;
        },
        // chrome.windows.remove
        removeWindow(win) {
          if (win && !win.isDestroyed()) win.close();
        },
        // chrome.permissions.request は、ユーザーが明示的に追加した
        // 拡張だけが読み込まれている前提で許可する
        async requestPermissions() {
          return true;
        },
        // chrome.tabs のタブ詳細にtamago側の状態を反映する
        assignTabDetails(details, wc) {
          const found = findCtxTabByWebContents(wc);
          if (!found) return;
          const { ctx, tab } = found;
          details.index = [...ctx.tabs.keys()].indexOf(tab.id);
          details.pinned = Boolean(tab.pinned);
          details.incognito = Boolean(ctx.incognito);
          details.discarded = Boolean(tab.sleeping);
          details.audible = Boolean(tab.audible);
          details.mutedInfo = { muted: Boolean(tab.muted) };
          if (tab.favicons && tab.favicons.length > 0) {
            details.favIconUrl = tab.favicons[0];
          }
        },
      });
    } catch (error) {
      diag('chrome-extensions-init-failed', {
        error: String(error && error.message ? error.message : error).slice(0, 300),
      });
      api = null;
    }
    bySession.set(ses, api);
    return api;
  }

  // タブのViewができたときに呼ぶ。chrome.tabs から見えるようにする。
  function trackTab(ctx, tab) {
    if (!ctx || !tab || !tab.view || !ctx.win || ctx.win.isDestroyed()) return;
    const wc = tab.view.webContents;
    if (!wc || wc.isDestroyed()) return;
    const api = ensureChromeExtensions(ctx.session);
    if (!api) return;
    try {
      api.addTab(wc, ctx.win);
      if (tab.id === ctx.activeTabId) selectTab(ctx, tab);
    } catch (error) {
      diag('chrome-extensions-add-tab-failed', {
        error: String(error && error.message ? error.message : error).slice(0, 200),
      });
    }
  }

  // 休止・クローズ・クラッシュでViewを破棄する前に呼ぶ。
  function untrackTab(ctx, wc) {
    if (!ctx || !wc) return;
    const api = bySession.get(ctx.session);
    if (!api) return;
    suppressRemoveCallback = true;
    try {
      api.removeTab(wc);
    } catch { /* 既に無い等は無視 */ } finally {
      suppressRemoveCallback = false;
    }
  }

  // アクティブタブが変わったときに呼ぶ（tabs.onActivated 通知）。
  function selectTab(ctx, tab) {
    if (!ctx || !tab || !tab.view) return;
    const wc = tab.view.webContents;
    if (!wc || wc.isDestroyed()) return;
    const api = bySession.get(ctx.session);
    if (!api) return;
    suppressSelectCallback = true;
    try {
      api.selectTab(wc);
    } catch { /* 未追跡タブ等は無視 */ } finally {
      suppressSelectCallback = false;
    }
  }

  // chrome.contextMenus の項目をページ右クリックメニューへ足すための取得。
  // 拡張が読み込まれていない／項目が無い場合は空配列。
  function contextMenuItems(ctx, tab, params) {
    if (!ctx || !tab || !tab.view) return [];
    const wc = tab.view.webContents;
    if (!wc || wc.isDestroyed()) return [];
    const api = bySession.get(ctx.session);
    if (!api) return [];
    try {
      const items = api.getContextMenuItems(wc, params);
      return Array.isArray(items) ? items : [];
    } catch {
      return [];
    }
  }

  return {
    ensureChromeExtensions,
    trackTab,
    untrackTab,
    selectTab,
    contextMenuItems,
    // テスト・診断用: ライブラリが読み込めているか
    isAvailable: () => Boolean(ElectronChromeExtensions),
  };
}

module.exports = { createChromeExtensionsHost };
