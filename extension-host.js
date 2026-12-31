// extension-host.js: main.js から目的別に切り出したモジュール（挙動は従来通り）。
// main.js 側の状態・関数は deps（host）経由で受け取る。
const fs = require('fs');
const path = require('path');
const { dialog, session } = require('electron');
const { extensionPathKey, manifestInfo } = require('./extensions');

function createExtensionHost(deps) {
  const { diag, getSettings, getExtensions, saveExtensions, sendDataState, windows } = deps;
  const closeExtensionPopup = (...args) => deps.closeExtensionPopup(...args);

  // ---------- Chrome拡張 ----------
  // Electronの session.loadExtension で、展開済みフォルダ
  // （manifest.jsonのあるフォルダ）だけを読み込む。Chromeウェブストア
  // からの直接インストールはできない。対応APIはElectron標準＋
  // electron-chrome-extensions（chrome-extensions-host.js）による補完
  // だが、Chrome完全互換ではなく動かない拡張もある。読み込むのはユーザーが設定画面で明示的に
  // 選んだフォルダだけ。tamago:// 内部ページにはcontent scriptの
  // マッチパターンが当たらない（http/https/file向けのため）うえ、
  // 内部APIは送信元URLで二重に守っている。
  // シークレットセッションには既定で読み込まず、設定
  // 「シークレットでも拡張を有効にする」をオンにしたときだけ読み込む。
  const loadedExtensionsBySession = new WeakMap(); // ses -> Map<pathKey, extensionId>

  const extensionIconCache = new Map(); // path|icon|mtime -> data URL

  // manifestのアイコンをdata URLでUIへ渡す（file:// はCSPで読めないため）。
  // 拡張フォルダの外は読まない。大きすぎる・読めない場合は空（卵アイコン）。
  function extensionIconDataUrl(entry) {
    if (!entry.icon) return '';
    const ext = path.extname(entry.icon).toLowerCase();
    const mime = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.gif': 'image/gif',
      '.webp': 'image/webp',
      '.svg': 'image/svg+xml',
      '.ico': 'image/x-icon',
    }[ext];
    if (!mime) return '';
    try {
      const file = path.resolve(entry.path, entry.icon);
      const root = path.resolve(entry.path);
      if (file !== root && !file.startsWith(root + path.sep)) return '';
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > 512 * 1024) return '';
      const cacheKey = `${file}|${stat.mtimeMs}|${stat.size}`;
      const cached = extensionIconCache.get(cacheKey);
      if (cached) return cached;
      const dataUrl = `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
      if (extensionIconCache.size > 100) extensionIconCache.clear();
      extensionIconCache.set(cacheKey, dataUrl);
      return dataUrl;
    } catch {
      return '';
    }
  }

  function publicExtensions() {
    return getExtensions().map((entry) => ({
      path: entry.path,
      enabled: entry.enabled,
      pinned: Boolean(entry.pinned),
      name: entry.name || entry.path,
      version: entry.version,
      popup: entry.popup,
      title: entry.title || '',
      iconUrl: extensionIconDataUrl(entry),
      error: entry.error || '',
    }));
  }

  function loadedMapFor(ses) {
    let map = loadedExtensionsBySession.get(ses);
    if (!map) {
      map = new Map();
      loadedExtensionsBySession.set(ses, map);
    }
    return map;
  }

  async function loadExtensionInto(ses, entry) {
    const map = loadedMapFor(ses);
    const key = extensionPathKey(entry.path);
    if (map.has(key)) return true;
    try {
      const loaded = await ses.loadExtension(entry.path, { allowFileAccess: false });
      map.set(key, loaded.id);
      entry.id = loaded.id;
      if (loaded.name) entry.name = String(loaded.name).slice(0, 200);
      if (loaded.version) entry.version = String(loaded.version).slice(0, 64);
      entry.error = '';
      return true;
    } catch (error) {
      entry.error = String(error && error.message ? error.message : error).slice(0, 300);
      diag('extension-load-failed', { error: entry.error });
      return false;
    }
  }

  function removeExtensionFrom(ses, entry) {
    const map = loadedMapFor(ses);
    const key = extensionPathKey(entry.path);
    // そのセッションに実際に読み込んだ拡張だけを外す。読み込んでいない
    // セッション（既定のシークレット等）へ removeExtension を呼ぶと
    // Chromium側で落ちる経路になるため、記録に無いものは触らない。
    if (!map.has(key)) return;
    const id = map.get(key);
    map.delete(key);
    if (!id) return;
    try { ses.removeExtension(id); } catch { /* 既に無い等は無視 */ }
  }

  // セッションの読み込み状態を、登録一覧と設定に合わせる
  async function syncExtensionsForSession(ses, incognito) {
    if (!ses) return;
    const allowed = !incognito || getSettings().extensionsInIncognito;
    for (const entry of getExtensions()) {
      if (allowed && entry.enabled) await loadExtensionInto(ses, entry);
      else removeExtensionFrom(ses, entry);
    }
  }

  async function syncAllExtensionSessions() {
    await syncExtensionsForSession(session.defaultSession, false);
    for (const ctx of windows) {
      if (ctx.incognito && ctx.session) {
        await syncExtensionsForSession(ctx.session, true);
      }
    }
    saveExtensions();
    sendDataState(true);
  }

  // manifest.json を読んで登録情報を作る。読めなければ null。
  function readExtensionManifest(dir) {
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    } catch {
      return null;
    }
    let messages = null;
    const locale = typeof manifest.default_locale === 'string' ? manifest.default_locale : '';
    if (locale && /^[A-Za-z0-9_-]+$/.test(locale)) {
      try {
        messages = JSON.parse(fs.readFileSync(
          path.join(dir, '_locales', locale, 'messages.json'), 'utf8',
        ));
      } catch { /* ロケールが無ければ名前はそのまま */ }
    }
    return manifestInfo(manifest, messages);
  }

  function toast(ctx, text) {
    if (ctx && ctx.win && !ctx.win.isDestroyed()) {
      ctx.win.webContents.send('ui:toast', text);
    }
  }

  // 設定画面から展開済み拡張フォルダを選んで追加する
  async function pickExtensionDir(ctx) {
    if (!ctx || !ctx.win || ctx.win.isDestroyed()) return { ok: false };
    const result = await dialog.showOpenDialog(ctx.win, {
      title: 'Chrome拡張のフォルダを選ぶ（manifest.jsonのあるフォルダ）',
      properties: ['openDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return { ok: false, canceled: true };
    const dir = result.filePaths[0];
    const info = readExtensionManifest(dir);
    if (!info) {
      toast(ctx, 'manifest.jsonが見つからないか、拡張として読めませんでした');
      return { ok: false, reason: 'invalid' };
    }
    if (getExtensions().some((entry) => extensionPathKey(entry.path) === extensionPathKey(dir))) {
      toast(ctx, 'その拡張は既に追加されています');
      return { ok: false, reason: 'duplicate' };
    }
    const entry = {
      path: dir,
      enabled: true,
      pinned: false,
      name: info.name || path.basename(dir),
      version: info.version,
      popup: info.popup,
      icon: info.icon,
      title: info.title,
      id: '',
      error: '',
    };
    getExtensions().push(entry);
    saveExtensions();
    await syncAllExtensionSessions();
    toast(ctx, entry.error
      ? `拡張を読み込めませんでした: ${entry.name}`
      : `拡張を追加しました: ${entry.name}`);
    return { ok: !entry.error };
  }

  async function setExtensionEnabled(extPath, enabled) {
    const entry = getExtensions().find(
      (e) => extensionPathKey(e.path) === extensionPathKey(extPath),
    );
    if (!entry) return;
    entry.enabled = Boolean(enabled);
    if (entry.enabled) entry.error = '';
    if (!entry.enabled) {
      for (const ctx of windows) {
        if (extensionPathKey(ctx.extPopupPath) === extensionPathKey(entry.path)) {
          closeExtensionPopup(ctx);
        }
      }
    }
    saveExtensions();
    await syncAllExtensionSessions();
  }

  function setExtensionPinned(extPath, pinned) {
    const entry = getExtensions().find(
      (e) => extensionPathKey(e.path) === extensionPathKey(extPath),
    );
    if (!entry) return;
    entry.pinned = Boolean(pinned);
    if (!entry.pinned) {
      for (const ctx of windows) {
        if (extensionPathKey(ctx.extPopupPath) === extensionPathKey(entry.path)) {
          closeExtensionPopup(ctx);
        }
      }
    }
    saveExtensions();
    sendDataState(true);
  }

  async function removeExtensionEntry(extPath) {
    const index = getExtensions().findIndex(
      (e) => extensionPathKey(e.path) === extensionPathKey(extPath),
    );
    if (index < 0) return;
    const [entry] = getExtensions().splice(index, 1);
    for (const ctx of windows) {
      if (extensionPathKey(ctx.extPopupPath) === extensionPathKey(entry.path)) {
        closeExtensionPopup(ctx);
      }
    }
    removeExtensionFrom(session.defaultSession, entry);
    for (const ctx of windows) {
      if (ctx.incognito && ctx.session) removeExtensionFrom(ctx.session, entry);
    }
    saveExtensions();
    sendDataState(true);
  }


  return { publicExtensions, loadedMapFor, loadExtensionInto, syncExtensionsForSession, syncAllExtensionSessions, readExtensionManifest, toast, pickExtensionDir, setExtensionEnabled, setExtensionPinned, removeExtensionEntry };
}

module.exports = { createExtensionHost };
