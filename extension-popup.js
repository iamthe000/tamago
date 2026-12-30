// extension-popup.js: main.js から目的別に切り出したモジュール（挙動は従来通り）。
// main.js 側の状態・関数は deps（host）経由で受け取る。
const path = require('path');
const { WebContentsView } = require('electron');
const { clampPopupSize } = require('./extensions');

function createExtensionPopup(deps) {
  const { TITLEBAR_HEIGHT, TOPBAR_HEIGHT, getSettings, getExtensions, diag, sendDataState, createTab, confirmOpenExternal, isTamagoUrl, session } = deps;
  const toast = (...args) => deps.toast(...args);
  const loadExtensionInto = (...args) => deps.loadExtensionInto(...args);
  const loadedMapFor = (...args) => deps.loadedMapFor(...args);

  // ---------- 固定拡張のポップアップ ----------
  // トップバー右側の固定アイコンから、ポップアップをトップバーの下に
  // オーバーレイ表示する（メイン部分は押し込まない）。外側クリック／
  // Esc／タブ切替で閉じる。サイズは内容に追従し、上限で丸める。
  // バッジ（chrome.action.setBadgeText）はElectron側にホストへ
  // 伝える経路が無いため未対応。
  const EXT_POPUP_MEASURE_SOURCE = `(() => {
    const body = document.body;
    if (!body) return null;
    let width = 0;
    let height = 0;
    for (const el of body.children) {
      const rect = el.getBoundingClientRect();
      width = Math.max(width, rect.right);
      height = Math.max(height, rect.bottom);
    }
    const style = getComputedStyle(body);
    width += parseFloat(style.marginRight) || 0;
    height += parseFloat(style.marginBottom) || 0;
    return {
      width: Math.ceil(width),
      height: Math.ceil(height),
      scrollWidth: body.scrollWidth,
      scrollHeight: body.scrollHeight,
    };
  })()`;

  function ensureExtensionPopupViews(ctx) {
    if (!ctx.extPopupCatcherView || ctx.extPopupCatcherView.webContents.isDestroyed()) {
      const catcher = new WebContentsView({
        webPreferences: {
          preload: path.join(__dirname, 'preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          ...(ctx.partition ? { partition: ctx.partition } : {}),
        },
      });
      catcher.setBackgroundColor('#00000000');
      catcher.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      catcher.webContents.on('will-navigate', (event, targetUrl) => {
        if (!targetUrl.startsWith('file://')) event.preventDefault();
      });
      catcher.webContents.loadFile(
        path.join(__dirname, 'renderer', 'popup-catcher.html'),
      ).catch(() => {});
      ctx.extPopupCatcherView = catcher;
    }
    if (!ctx.extPopupView || ctx.extPopupView.webContents.isDestroyed()) {
      const view = new WebContentsView({
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          ...(ctx.partition ? { partition: ctx.partition } : {}),
        },
      });
      const wc = view.webContents;
      wc.setWindowOpenHandler(({ url: targetUrl }) => {
        // ポップアップ内リンクは新しいタブで開いてポップアップを閉じる
        if (/^https?:/i.test(targetUrl)) {
          closeExtensionPopup(ctx);
          createTab(ctx, targetUrl);
        } else if (!/^(javascript|data|file):/i.test(targetUrl)
          && !isTamagoUrl(targetUrl)) {
          confirmOpenExternal(ctx, targetUrl);
        }
        return { action: 'deny' };
      });
      wc.on('will-navigate', (event, targetUrl) => {
        if (/^chrome-extension:/i.test(targetUrl)) return; // 拡張内遷移は許可
        event.preventDefault();
        if (/^https?:/i.test(targetUrl)) {
          closeExtensionPopup(ctx);
          createTab(ctx, targetUrl);
        } else if (!/^(javascript|data|file):/i.test(targetUrl)
          && !isTamagoUrl(targetUrl)) {
          confirmOpenExternal(ctx, targetUrl);
        }
      });
      wc.on('before-input-event', (event, input) => {
        if (input.type === 'keyDown' && (input.key || '') === 'Escape') {
          event.preventDefault();
          closeExtensionPopup(ctx);
        }
      });
      wc.on('did-finish-load', () => {
        if (ctx.extPopupPath) measureExtensionPopup(ctx);
      });
      ctx.extPopupView = view;
    }
    return ctx.extPopupView;
  }

  function positionExtensionPopup(ctx) {
    if (!ctx || !ctx.extPopupPath || !ctx.win || ctx.win.isDestroyed()) return;
    const [winWidth, winHeight] = ctx.win.getContentSize();
    const top = TITLEBAR_HEIGHT + TOPBAR_HEIGHT;
    if (ctx.extPopupCatcherView
      && !ctx.extPopupCatcherView.webContents.isDestroyed()) {
      ctx.extPopupCatcherView.setBounds({
        x: 0,
        y: top,
        width: winWidth,
        height: Math.max(0, winHeight - top),
      });
    }
    if (!ctx.extPopupView || ctx.extPopupView.webContents.isDestroyed()) return;
    const size = clampPopupSize(
      ctx.extPopupSize.width,
      ctx.extPopupSize.height,
      winWidth - 24,
      winHeight - top - 16,
    );
    const anchorX = ctx.extPopupAnchor && Number.isFinite(ctx.extPopupAnchor.centerX)
      ? ctx.extPopupAnchor.centerX
      : winWidth - 60;
    const x = Math.round(Math.min(
      Math.max(8, anchorX - size.width + 20),
      Math.max(8, winWidth - size.width - 8),
    ));
    ctx.extPopupView.setBounds({ x, y: top + 4, width: size.width, height: size.height });
  }

  // ポップアップ内容の大きさを測ってViewを合わせる（上限あり）。
  // 内容が後から育つ拡張もあるため、開いている間は定期的に測り直す。
  async function measureExtensionPopup(ctx) {
    if (!ctx.extPopupPath || !ctx.extPopupView
      || ctx.extPopupView.webContents.isDestroyed()) return;
    try {
      const measured = await ctx.extPopupView.webContents.executeJavaScript(
        EXT_POPUP_MEASURE_SOURCE,
      );
      if (!measured || !ctx.extPopupPath) return;
      const [winWidth, winHeight] = ctx.win.getContentSize();
      const top = TITLEBAR_HEIGHT + TOPBAR_HEIGHT;
      // scrollWidthはView幅に引っ張られるため、子要素の実寸を優先する
      const wantedWidth = measured.width > 0 ? measured.width : measured.scrollWidth;
      const wantedHeight = measured.height > 0 ? measured.height : measured.scrollHeight;
      const size = clampPopupSize(wantedWidth, wantedHeight, winWidth - 24, winHeight - top - 16);
      if (Math.abs(size.width - ctx.extPopupSize.width) > 4
        || Math.abs(size.height - ctx.extPopupSize.height) > 4) {
        ctx.extPopupSize = size;
        positionExtensionPopup(ctx);
      }
    } catch { /* 遷移中などは無視 */ }
  }

  function closeExtensionPopup(ctx) {
    if (!ctx) return;
    const wasOpen = Boolean(ctx.extPopupPath);
    ctx.extPopupPath = '';
    ctx.extPopupAnchor = null;
    if (ctx.extPopupMeasureTimer) {
      clearInterval(ctx.extPopupMeasureTimer);
      ctx.extPopupMeasureTimer = null;
    }
    if (ctx.win && !ctx.win.isDestroyed()) {
      for (const view of [ctx.extPopupView, ctx.extPopupCatcherView]) {
        if (view && ctx.win.contentView.children.includes(view)) {
          ctx.win.contentView.removeChildView(view);
        }
      }
      if (wasOpen) ctx.win.webContents.send('extension-popup:closed');
    }
  }

  // 固定アイコン／一覧ボタンからポップアップを開く（同じ拡張なら閉じる）。
  // ポップアップが無い拡張は設定の拡張一覧を開いて知らせる。
  async function openExtensionPopup(ctx, extPath, anchor = null) {
    const entry = getExtensions().find(
      (e) => extensionPathKey(e.path) === extensionPathKey(extPath),
    );
    if (!entry || !ctx.win || ctx.win.isDestroyed()) return;
    if (ctx.extPopupPath
      && extensionPathKey(ctx.extPopupPath) === extensionPathKey(entry.path)) {
      closeExtensionPopup(ctx);
      return;
    }
    if (!entry.enabled) {
      toast(ctx, `拡張が無効です: ${entry.name}`);
      return;
    }
    if (ctx.incognito && !getSettings().extensionsInIncognito) {
      toast(ctx, 'シークレットでは拡張が無効です（設定で有効にできます）');
      return;
    }
    if (!entry.popup) {
      toast(ctx, `ポップアップが無い拡張です: ${entry.name}`);
      ctx.win.webContents.send('ui:open-panel', 'settings');
      return;
    }
    const ses = ctx.incognito && ctx.session ? ctx.session : session.defaultSession;
    if (!(await loadExtensionInto(ses, entry))) {
      toast(ctx, `拡張を読み込めませんでした: ${entry.name}`);
      sendDataState(true);
      return;
    }
    const loadedId = loadedMapFor(ses).get(extensionPathKey(entry.path)) || entry.id;
    if (!loadedId) {
      toast(ctx, `拡張を読み込めませんでした: ${entry.name}`);
      return;
    }
    const view = ensureExtensionPopupViews(ctx);
    ctx.extPopupPath = entry.path;
    ctx.extPopupAnchor = anchor;
    ctx.extPopupSize = { width: 380, height: 480 };
    const children = ctx.win.contentView.children;
    for (const overlay of [ctx.extPopupCatcherView, view]) {
      if (children.includes(overlay)) ctx.win.contentView.removeChildView(overlay);
      ctx.win.contentView.addChildView(overlay);
    }
    positionExtensionPopup(ctx);
    // 現在タブの文脈で動くよう、読み込み前にアクティブタブへ
    // フォーカスを置く（chrome.tabs.query の active 判定対策。
    // ポップアップ自体はクリックされるまでフォーカスを奪わない）。
    const active = ctx.tabs.get(ctx.activeTabId);
    if (active && active.view && !active.view.webContents.isDestroyed()) {
      active.view.webContents.focus();
    }
    view.webContents.loadURL(`chrome-extension://${loadedId}/${entry.popup}`)
      .catch((error) => {
        diag('extension-popup-load-failed', {
          error: String(error && error.message ? error.message : error).slice(0, 200),
        });
        toast(ctx, `ポップアップを開けませんでした: ${entry.name}`);
        closeExtensionPopup(ctx);
      });
    if (ctx.extPopupMeasureTimer) clearInterval(ctx.extPopupMeasureTimer);
    ctx.extPopupMeasureTimer = setInterval(() => measureExtensionPopup(ctx), 800);
  }


  return { positionExtensionPopup, closeExtensionPopup, openExtensionPopup };
}

module.exports = { createExtensionPopup };
