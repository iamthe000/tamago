// devtools-host.js: main.js から目的別に切り出したモジュール（挙動は従来通り）。
// main.js 側の状態・関数は deps（host）経由で受け取る。
const path = require('path');
const { WebContentsView } = require('electron');

function createDevtoolsHost(deps) {
  const { getSettings, layout, contentRect, activateTab, ensureView } = deps;

  const DEVTOOLS_BAR_HEIGHT = 34;

  // ---------- 開発者ツール（ドッキング） ----------
  // 別ウィンドウではなく、tamagoウィンドウ内のコンテンツ領域の下部／
  // 右側にドッキング表示する。上部にはtamagoらしいバー（卵色・卵
  // アイコン・閉じる／ドック切替）を付ける。DevTools内部の見た目は
  // Chromium標準のまま（変えられない）。
  // 開閉状態はウィンドウ単位で、開いている間はアクティブタブに追従する
  // （タブごとにDevTools用Viewを持ち、切り替えるとそのタブのものが出る）。
  function ensureDevToolsBarView(ctx) {
    if (ctx.devtoolsBarView && !ctx.devtoolsBarView.webContents.isDestroyed()) {
      return ctx.devtoolsBarView;
    }
    const view = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        ...(ctx.partition ? { partition: ctx.partition } : {}),
      },
    });
    const wc = view.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (event, targetUrl) => {
      if (!targetUrl.startsWith('file://')) event.preventDefault();
    });
    attachDevToolsShortcuts(ctx, wc);
    ctx.devtoolsBarView = view;
    ctx.devtoolsBarReady = wc.loadFile(
      path.join(__dirname, 'renderer', 'devtools-bar.html'),
    ).catch(() => {});
    return view;
  }

  function sendDevToolsBarInit(ctx) {
    if (!ctx.devtoolsBarView || ctx.devtoolsBarView.webContents.isDestroyed()) return;
    const active = ctx.tabs.get(ctx.activeTabId);
    ctx.devtoolsBarView.webContents.send('devtools-bar:init', {
      dock: ctx.devtools.dock,
      incognito: ctx.incognito,
      bgColor: getSettings().bgColor,
      title: active ? active.title : '',
    });
  }

  // DevTools表示中でもF12／Ctrl+Shift+Iで閉じられるようにする
  function attachDevToolsShortcuts(ctx, wc) {
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const mod = input.control || input.meta;
      const key = (input.key || '').toLowerCase();
      if (key === 'f12' || (mod && input.shift && key === 'i')) {
        event.preventDefault();
        toggleDevTools(ctx, ctx.tabs.get(ctx.activeTabId));
      }
    });
  }

  function ensureTabDevToolsView(ctx, tab) {
    if (tab.devtoolsView && !tab.devtoolsView.webContents.isDestroyed()) {
      return tab.devtoolsView;
    }
    ensureView(ctx, tab);
    const view = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        ...(ctx.partition ? { partition: ctx.partition } : {}),
      },
    });
    tab.devtoolsView = view;
    attachDevToolsShortcuts(ctx, view.webContents);
    // DevTools側で閉じられたら（×等）ドッキングも閉じる
    tab.view.webContents.once('devtools-closed', () => {
      if (tab.devtoolsView === view) destroyTabDevTools(ctx, tab);
      if (ctx.devtools.open && tab.id === ctx.activeTabId) {
        ctx.devtools.open = false;
        syncDevToolsView(ctx);
        layout(ctx);
      }
    });
    tab.view.webContents.setDevToolsWebContents(view.webContents);
    return view;
  }

  function destroyTabDevTools(ctx, tab) {
    if (!tab || !tab.devtoolsView) return;
    const view = tab.devtoolsView;
    tab.devtoolsView = null;
    if (ctx.win && !ctx.win.isDestroyed()
      && ctx.win.contentView.children.includes(view)) {
      ctx.win.contentView.removeChildView(view);
    }
    try {
      if (tab.view && !tab.view.webContents.isDestroyed()
        && tab.view.webContents.isDevToolsOpened()) {
        tab.view.webContents.closeDevTools();
      }
    } catch { /* 既に閉じている等は無視 */ }
    try { view.webContents.close(); } catch { /* 後始末 */ }
  }

  // ドッキング状態に合わせてDevTools Viewとバーを付け外しする。
  // 開いていればアクティブタブのDevToolsを開き、閉じていれば外す。
  function syncDevToolsView(ctx) {
    if (!ctx.win || ctx.win.isDestroyed()) return;
    const children = ctx.win.contentView.children;
    const active = ctx.tabs.get(ctx.activeTabId);
    // 非アクティブタブのDevTools Viewは画面から外す（状態は保持）
    for (const tab of ctx.tabs.values()) {
      if (tab !== active && tab.devtoolsView && children.includes(tab.devtoolsView)) {
        ctx.win.contentView.removeChildView(tab.devtoolsView);
      }
    }
    if (!ctx.devtools.open || !active) {
      if (ctx.devtoolsBarView && children.includes(ctx.devtoolsBarView)) {
        ctx.win.contentView.removeChildView(ctx.devtoolsBarView);
      }
      if (active && active.devtoolsView && children.includes(active.devtoolsView)) {
        ctx.win.contentView.removeChildView(active.devtoolsView);
      }
      return;
    }
    ensureView(ctx, active);
    const devtoolsView = ensureTabDevToolsView(ctx, active);
    const barView = ensureDevToolsBarView(ctx);
    for (const view of [devtoolsView, barView]) {
      if (ctx.win.contentView.children.includes(view)) ctx.win.contentView.removeChildView(view);
      const suggestIndex = ctx.addressSuggestView
        ? ctx.win.contentView.children.indexOf(ctx.addressSuggestView)
        : -1;
      if (suggestIndex >= 0) ctx.win.contentView.addChildView(view, suggestIndex);
      else ctx.win.contentView.addChildView(view);
    }
    const wc = active.view.webContents;
    if (!wc.isDevToolsOpened()) {
      wc.openDevTools({ mode: 'detach', activate: false });
    }
    Promise.resolve(ctx.devtoolsBarReady).then(() => sendDevToolsBarInit(ctx));
  }

  function toggleDevTools(ctx, tab) {
    if (!ctx || !tab || !ctx.win || ctx.win.isDestroyed()) return;
    // 対象タブがアクティブでなければ、まずそのタブへ切り替えて開く
    if (tab.id !== ctx.activeTabId) {
      ctx.devtools.open = true;
      activateTab(ctx, tab.id);
      return;
    }
    ctx.devtools.open = !ctx.devtools.open;
    if (!ctx.devtools.open) {
      // 閉じたらDevTools自体も閉じてViewを捨てる（次回は作り直す）。
      // レイアウトは元のコンテンツ領域へ正確に戻る。
      destroyTabDevTools(ctx, tab);
      syncDevToolsView(ctx);
      layout(ctx);
      if (tab.view && !tab.view.webContents.isDestroyed()) {
        tab.view.webContents.focus();
      }
      return;
    }
    syncDevToolsView(ctx);
    layout(ctx);
  }

  function setDevToolsDock(ctx, dock) {
    if (dock !== 'bottom' && dock !== 'right') return;
    ctx.devtools.dock = dock;
    layout(ctx);
    sendDevToolsBarInit(ctx);
  }

  // バーのドラッグで境界をリサイズする（deltaはドラッグ開始からの累積）
  function resizeDevTools(ctx, deltaX, deltaY, startSize) {
    const rect = contentRect(ctx);
    if (ctx.devtools.dock === 'right') {
      ctx.devtools.rightSize = Math.round(Math.min(
        Math.max(240, startSize - deltaX),
        Math.max(240, rect.width - 320),
      ));
    } else {
      ctx.devtools.bottomSize = Math.round(Math.min(
        Math.max(160, startSize - deltaY),
        Math.max(160, rect.height - DEVTOOLS_BAR_HEIGHT - 160),
      ));
    }
    layout(ctx);
  }


  return { sendDevToolsBarInit, destroyTabDevTools, syncDevToolsView, toggleDevTools, setDevToolsDock, resizeDevTools };
}

module.exports = { createDevtoolsHost, DEVTOOLS_BAR_HEIGHT: 34 };
