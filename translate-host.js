// translate-host.js: main.js から目的別に切り出したモジュール（挙動は従来通り）。
// main.js 側の状態・関数は deps（host）経由で受け取る。
const path = require('path');
const { WebContentsView, Menu, clipboard } = require('electron');
const { sanitizeTranslateLang, translateLangLabel, chunkTexts, joinBatch, splitBatch, parseGtxResponse, gtxUrl, parseMyMemoryResponse, myMemoryUrl, guessSourceLang, COLLECT_TEXT_SOURCE, applyTranslationsSource, RESTORE_TEXT_SOURCE } = require('./translate');

function createTranslateHost(deps) {
  const {
    TITLEBAR_HEIGHT,
    TOPBAR_HEIGHT,
    getSettings,
    diag,
    sendState,
    createTab,
    ensureView,
    getSearchEngine,
    searchUrl,
  } = deps;
  const toast = (...args) => deps.toast(...args);
  const fetchWithTimeout = (...args) => deps.fetchWithTimeout(...args);

  // ---------- 内蔵翻訳 ----------
  // ページ内テキストを抽出して外部エンドポイントで翻訳し、置換する。
  // Google翻訳拡張がElectronで動かない可能性が高いための内蔵機能。
  // ページ内容は翻訳のためにGoogle（失敗時はMyMemory）へ送られる。
  const translateCache = new Map(); // lang|text -> 訳文（メモリ上だけ）

  async function fetchTranslateText(text, targetLang, sourceLang, useCache) {
    const cacheKey = `${targetLang}|${text}`;
    if (useCache && translateCache.has(cacheKey)) return translateCache.get(cacheKey);
    let result = null;
    try {
      const response = await fetchWithTimeout(gtxUrl(text, targetLang), 20000);
      if (response.ok) result = parseGtxResponse(await response.json());
    } catch { /* フォールバックへ */ }
    if (!result && text.length <= 450 && sourceLang && sourceLang !== targetLang) {
      try {
        const response = await fetchWithTimeout(
          myMemoryUrl(text, sourceLang, targetLang), 20000,
        );
        if (response.ok) result = parseMyMemoryResponse(await response.json());
      } catch { /* 失敗として返す */ }
    }
    if (result && useCache) {
      if (translateCache.size > 2000) translateCache.clear();
      translateCache.set(cacheKey, result.text);
    }
    return result ? result.text : null;
  }

  // テキスト一覧をまとめて翻訳する。束ねて送り、区切りが崩れたら
  // その束だけ個別送信へ落とす。失敗した項目は null のまま返す。
  async function translateTexts(texts, targetLang, sourceLang, useCache) {
    const out = new Array(texts.length).fill(null);
    for (const batch of chunkTexts(texts, 1800)) {
      const joined = joinBatch(batch.texts);
      const translated = await fetchTranslateText(joined, targetLang, sourceLang, useCache);
      const parts = translated ? splitBatch(translated, batch.texts.length) : null;
      if (parts) {
        batch.indices.forEach((index, i) => { out[index] = parts[i]; });
        continue;
      }
      // 束ね送信が崩れた／失敗した束は個別に送る（上限を付けて暴走防止）
      for (let i = 0; i < batch.indices.length && i < 60; i += 1) {
        const index = batch.indices[i];
        out[index] = await fetchTranslateText(
          batch.texts[i], targetLang, sourceLang, useCache,
        );
      }
    }
    return out;
  }

  function canTranslateTab(tab) {
    return Boolean(tab && /^(https?|file):/i.test(tab.url || ''));
  }

  // ページ全体の翻訳／原文に戻すを切り替える
  async function togglePageTranslation(ctx, tab) {
    if (!ctx || !tab || !canTranslateTab(tab) || tab.translating) return;
    ensureView(ctx, tab);
    const wc = tab.view.webContents;
    if (wc.isDestroyed()) return;
    if (tab.translated) {
      try { await wc.executeJavaScript(RESTORE_TEXT_SOURCE); } catch { /* 無視 */ }
      tab.translated = false;
      sendState(ctx);
      return;
    }
    tab.translating = true;
    sendState(ctx);
    try {
      const collected = await wc.executeJavaScript(COLLECT_TEXT_SOURCE);
      if (!collected || !Array.isArray(collected.texts) || collected.texts.length === 0) {
        toast(ctx, '翻訳できるテキストが見つかりませんでした');
        return;
      }
      const targetLang = getSettings().translateLang;
      const sourceLang = guessSourceLang(collected.lang, collected.texts.join(' '));
      if (sourceLang === targetLang) {
        toast(ctx, `このページは既に${translateLangLabel(targetLang)}のようです`);
        return;
      }
      toast(ctx, `${translateLangLabel(targetLang)}に翻訳しています…`);
      const translations = await translateTexts(
        collected.texts, targetLang, sourceLang, !ctx.incognito,
      );
      const applied = await wc.executeJavaScript(applyTranslationsSource(translations));
      const okCount = translations.filter((t) => t).length;
      tab.translated = applied > 0;
      if (!tab.translated) {
        toast(ctx, '翻訳できませんでした（通信先に制限されている可能性があります）');
      } else if (okCount < translations.length || collected.truncated) {
        toast(ctx, '一部だけ翻訳しました');
      } else {
        toast(ctx, `${translateLangLabel(targetLang)}に翻訳しました`);
      }
    } catch (error) {
      diag('translate-page-failed', {
        error: String(error && error.message ? error.message : error).slice(0, 200),
      });
      toast(ctx, '翻訳できませんでした');
    } finally {
      tab.translating = false;
      sendState(ctx);
    }
  }

  // 選択テキストの訳文を小さいポップアップで出す
  function ensureTranslatePopupView(ctx) {
    if (ctx.translatePopupView && !ctx.translatePopupView.webContents.isDestroyed()) {
      return ctx.translatePopupView;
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
    view.setBackgroundColor('#00000000');
    const wc = view.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (event, targetUrl) => {
      if (!targetUrl.startsWith('file://')) event.preventDefault();
    });
    wc.on('blur', () => closeTranslatePopup(ctx));
    ctx.translatePopupView = view;
    ctx.translatePopupReady = wc.loadFile(
      path.join(__dirname, 'renderer', 'translate-popup.html'),
    ).catch(() => {});
    return view;
  }

  function positionTranslatePopup(ctx) {
    if (!ctx || !ctx.translatePopupOpen || !ctx.win || ctx.win.isDestroyed()
      || !ctx.translatePopupView
      || ctx.translatePopupView.webContents.isDestroyed()) return;
    const [winWidth, winHeight] = ctx.win.getContentSize();
    const width = Math.min(360, Math.max(240, winWidth - 32));
    const height = Math.min(
      Math.max(80, ctx.translatePopupHeight || 160),
      Math.max(80, winHeight - TITLEBAR_HEIGHT - TOPBAR_HEIGHT - 24),
    );
    ctx.translatePopupView.setBounds({
      x: Math.max(8, winWidth - width - 16),
      y: TITLEBAR_HEIGHT + TOPBAR_HEIGHT + 6,
      width,
      height,
    });
  }

  function closeTranslatePopup(ctx) {
    if (!ctx) return;
    ctx.translatePopupOpen = false;
    if (ctx.win && !ctx.win.isDestroyed() && ctx.translatePopupView
      && ctx.win.contentView.children.includes(ctx.translatePopupView)) {
      ctx.win.contentView.removeChildView(ctx.translatePopupView);
    }
  }

  async function showSelectionTranslation(ctx, tab, selectionText) {
    const text = String(selectionText || '').trim().slice(0, 2000);
    if (!text || !ctx.win || ctx.win.isDestroyed()) return;
    const view = ensureTranslatePopupView(ctx);
    ctx.translatePopupOpen = true;
    ctx.translatePopupHeight = 160;
    const children = ctx.win.contentView.children;
    if (children.includes(view)) ctx.win.contentView.removeChildView(view);
    ctx.win.contentView.addChildView(view);
    positionTranslatePopup(ctx);
    await ctx.translatePopupReady;
    if (!ctx.translatePopupOpen || view.webContents.isDestroyed()) return;
    view.webContents.send('translate-popup:init', {
      original: text,
      translated: '',
      targetLabel: translateLangLabel(getSettings().translateLang),
      incognito: ctx.incognito,
      bgColor: getSettings().bgColor,
    });
    view.webContents.focus();
    const sourceLang = guessSourceLang('', text);
    const translated = sourceLang === getSettings().translateLang
      ? text
      : await fetchTranslateText(text, getSettings().translateLang, sourceLang, !ctx.incognito);
    if (!ctx.translatePopupOpen || view.webContents.isDestroyed()) return;
    view.webContents.send('translate-popup:init', {
      original: text,
      translated: translated || '翻訳できませんでした',
      targetLabel: translateLangLabel(getSettings().translateLang),
      incognito: ctx.incognito,
      bgColor: getSettings().bgColor,
    });
  }

  function formatSearchPreview(text) {
    const collapsed = text.replace(/\s+/g, ' ').trim();
    const chars = Array.from(collapsed);
    const shortened = chars.length > 20 ? `${chars.slice(0, 20).join('')}…` : collapsed;
    // Electron Menu は '&' をアクセスキー扱いするためエスケープする
    return shortened.replace(/&/g, '&&');
  }

  // ページ上の右クリックメニュー（選択テキスト検索・翻訳・ページ翻訳など）
  function showPageContextMenu(ctx, tab, params) {
    if (!ctx.win || ctx.win.isDestroyed()) return;
    const selection = String((params && params.selectionText) || '').trim();
    const template = [];
    if (selection) {
      if (typeof getSearchEngine === 'function' && typeof searchUrl === 'function') {
        const engine = getSearchEngine();
        const query = selection.slice(0, 2000);
        const label = engine && engine.label
          ? `${engine.label}で「${formatSearchPreview(query)}」を検索`
          : `「${formatSearchPreview(query)}」を検索`;
        template.push({
          label,
          click: () => { createTab(ctx, searchUrl(query)); },
        });
      }
      template.push({
        label: `選択テキストを${translateLangLabel(getSettings().translateLang)}に翻訳`,
        click: () => { showSelectionTranslation(ctx, tab, selection); },
      });
      template.push({ label: 'コピー', role: 'copy' });
    }
    if (params && params.isEditable) {
      template.push({ label: '貼り付け', role: 'paste' });
      template.push({ label: '切り取り', role: 'cut' });
      template.push({ label: 'すべて選択', role: 'selectAll' });
    }
    if (params && params.linkURL && /^https?:/i.test(params.linkURL)) {
      template.push({
        label: 'リンクを新しいタブで開く',
        click: () => createTab(ctx, params.linkURL),
      });
      template.push({
        label: 'リンクのURLをコピー',
        click: () => {
          clipboard.writeText(params.linkURL);
          toast(ctx, 'URLをコピーしました');
        },
      });
    }
    if (canTranslateTab(tab)) {
      if (template.length > 0) template.push({ type: 'separator' });
      template.push({
        label: tab.translated
          ? '原文に戻す'
          : `ページ全体を${translateLangLabel(getSettings().translateLang)}に翻訳`,
        click: () => { togglePageTranslation(ctx, tab); },
      });
    }
    if (typeof deps.canReader === 'function' && deps.canReader(tab)
      && typeof deps.toggleReader === 'function') {
      if (template.length > 0) template.push({ type: 'separator' });
      template.push({
        label: 'リーダーモードで開く',
        click: () => { deps.toggleReader(ctx, tab); },
      });
    }
    // 保存したパスワードの入力（オリジンが合うものだけ、シークレットでは出ない）
    if (typeof deps.passwordMenuItems === 'function') {
      const passwordItems = deps.passwordMenuItems(ctx, tab);
      if (passwordItems.length > 0) {
        if (template.length > 0) template.push({ type: 'separator' });
        template.push(...passwordItems);
      }
    }
    // スクリーンショット／PDF保存（表示中ページ。シークレットでも使える）
    if (typeof deps.captureMenuItems === 'function') {
      const captureItems = deps.captureMenuItems(ctx, tab);
      if (captureItems.length > 0) {
        if (template.length > 0) template.push({ type: 'separator' });
        template.push(...captureItems);
      }
    }
    // PWAとして追加できるページだけ（シークレットでは出ない）
    if (typeof deps.pwaMenuItems === 'function') {
      const pwaItems = deps.pwaMenuItems(ctx, tab);
      if (pwaItems.length > 0) {
        if (template.length > 0) template.push({ type: 'separator' });
        template.push(...pwaItems);
      }
    }
    // chrome.contextMenus で拡張が登録した項目も足す
    if (typeof deps.chromeContextMenuItems === 'function') {
      const extItems = deps.chromeContextMenuItems(ctx, tab, params);
      if (extItems.length > 0) {
        if (template.length > 0) template.push({ type: 'separator' });
        template.push(...extItems);
      }
    }
    if (template.length === 0) return;
    Menu.buildFromTemplate(template).popup({ window: ctx.win });
  }


  return { togglePageTranslation, positionTranslatePopup, closeTranslatePopup, showPageContextMenu };
}

module.exports = { createTranslateHost };
