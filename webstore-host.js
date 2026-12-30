// webstore-host.js: main.js から目的別に切り出したモジュール（挙動は従来通り）。
// main.js 側の状態・関数は deps（host）経由で受け取る。
const fs = require('fs');
const path = require('path');
const { assessManifest, isValidExtensionId, webstoreDetailId, crxZipOffset, readZipEntries, extractZipEntry, isSafeEntryName } = require('./webstore');

function createWebstoreHost(deps) {
  const { app, getExtensions, saveExtensions, windows } = deps;
  const toast = (...args) => deps.toast(...args);
  const readExtensionManifest = (...args) => deps.readExtensionManifest(...args);
  const syncAllExtensionSessions = (...args) => deps.syncAllExtensionSessions(...args);

  // ---------- Chromeウェブストアの対応判定 ----------
  // 詳細ページを開いたとき、拡張IDから正規の更新エンドポイント
  // （clients2.google.com の update2）でCRXを取得し、manifestの
  // 要求権限等をElectronの対応範囲と照合して「動きそう／一部制限／
  // 難しそう」を推定する。取得したCRXはキャッシュし、バッジの
  // 「tamagoに追加」を押したときだけ展開して登録する。
  // シークレットではバッジを出さない（判定のための通信もしない）。
  const WEBSTORE_MAX_CRX_BYTES = 100 * 1024 * 1024;
  const webstoreCache = new Map(); // id -> { version, manifest, crxPath }

  function webstoreCacheDir() {
    return path.join(app.getPath('userData'), 'webstore-cache');
  }

  async function fetchWithTimeout(url, timeoutMs = 20000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { signal: controller.signal, redirect: 'follow' });
    } finally {
      clearTimeout(timer);
    }
  }

  // 更新チェックで最新版とCRXのURLを取る
  async function webstoreUpdateInfo(id) {
    const prodversion = process.versions.chrome || '131.0.0.0';
    const params = new URLSearchParams({
      response: 'updatecheck',
      prodversion,
      acceptformat: 'crx2,crx3',
      x: `id=${id}&installsource=ondemand&uc`,
    });
    const response = await fetchWithTimeout(
      `https://clients2.google.com/service/update2/crx?${params}`,
    );
    if (!response.ok) return null;
    const xml = await response.text();
    const codebase = /codebase="([^"]+)"/.exec(xml);
    const version = /<updatecheck[^>]*\bversion="([^"]+)"/.exec(xml)
      || /\bversion="([^"]+)"/.exec(xml);
    if (!codebase) return null;
    return {
      codebase: codebase[1].replace(/&amp;/g, '&'),
      version: version ? version[1] : '',
    };
  }

  async function downloadCrx(id, codebase) {
    const response = await fetchWithTimeout(codebase, 60000);
    if (!response.ok) throw new Error(`ダウンロードに失敗しました (${response.status})`);
    const length = Number(response.headers.get('content-length')) || 0;
    if (length > WEBSTORE_MAX_CRX_BYTES) throw new Error('拡張が大きすぎます');
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > WEBSTORE_MAX_CRX_BYTES) throw new Error('拡張が大きすぎます');
    const dir = webstoreCacheDir();
    fs.mkdirSync(dir, { recursive: true });
    const crxPath = path.join(dir, `${id}.crx`);
    fs.writeFileSync(crxPath, buffer);
    return { buffer, crxPath };
  }

  function manifestFromCrx(buffer) {
    const offset = crxZipOffset(buffer);
    if (offset < 0) return null;
    const entries = readZipEntries(buffer, offset);
    if (!entries) return null;
    const manifestEntry = entries.find((entry) => entry.name === 'manifest.json');
    if (!manifestEntry) return null;
    try {
      return JSON.parse(extractZipEntry(buffer, manifestEntry).toString('utf8'));
    } catch {
      return null;
    }
  }

  async function webstoreAssess(id) {
    if (!isValidExtensionId(id)) return { ok: false, reason: 'invalid-id' };
    const alreadyAdded = getExtensions().some(
      (entry) => extensionPathKey(entry.path).endsWith(id),
    );
    const cached = webstoreCache.get(id);
    if (cached && cached.manifest) {
      return {
        ok: true,
        version: cached.version,
        alreadyAdded,
        ...assessManifest(cached.manifest),
      };
    }
    const info = await webstoreUpdateInfo(id);
    if (!info) return { ok: false, reason: 'not-found' };
    const { buffer, crxPath } = await downloadCrx(id, info.codebase);
    const manifest = manifestFromCrx(buffer);
    if (!manifest) return { ok: false, reason: 'bad-manifest' };
    webstoreCache.set(id, { version: info.version, manifest, crxPath });
    const assessment = assessManifest(manifest);
    if (!assessment) return { ok: false, reason: 'bad-manifest' };
    return { ok: true, version: info.version, alreadyAdded, ...assessment };
  }

  // CRXを展開して拡張として登録する（バッジのボタン明示操作時のみ）
  async function webstoreAdd(ctx, id) {
    if (!isValidExtensionId(id)) return { ok: false, reason: 'invalid-id' };
    let cached = webstoreCache.get(id);
    if (!cached || !cached.crxPath || !fs.existsSync(cached.crxPath)) {
      const assessed = await webstoreAssess(id);
      if (!assessed.ok) return assessed;
      cached = webstoreCache.get(id);
    }
    const buffer = fs.readFileSync(cached.crxPath);
    const offset = crxZipOffset(buffer);
    const entries = offset >= 0 ? readZipEntries(buffer, offset) : null;
    if (!entries || entries.length === 0 || entries.length > 5000) {
      return { ok: false, reason: 'bad-crx' };
    }
    const totalSize = entries.reduce((sum, entry) => sum + entry.uncompressedSize, 0);
    if (totalSize > 200 * 1024 * 1024) return { ok: false, reason: 'too-large' };

    const destDir = path.join(app.getPath('userData'), 'extensions-store', id);
    fs.rmSync(destDir, { recursive: true, force: true });
    fs.mkdirSync(destDir, { recursive: true });
    for (const entry of entries) {
      if (!isSafeEntryName(entry.name)) continue;
      const dest = path.join(destDir, entry.name);
      if (entry.name.endsWith('/')) {
        fs.mkdirSync(dest, { recursive: true });
        continue;
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, extractZipEntry(buffer, entry));
    }
    const info = readExtensionManifest(destDir);
    if (!info) return { ok: false, reason: 'bad-manifest' };

    const existing = getExtensions().find(
      (entry) => extensionPathKey(entry.path) === extensionPathKey(destDir),
    );
    if (existing) {
      existing.enabled = true;
      existing.name = info.name || existing.name;
      existing.version = info.version;
      existing.popup = info.popup;
      existing.icon = info.icon;
      existing.title = info.title;
      existing.error = '';
    } else {
      getExtensions().push({
        path: destDir,
        enabled: true,
        pinned: false,
        name: info.name || id,
        version: info.version,
        popup: info.popup,
        icon: info.icon,
        title: info.title,
        id: '',
        error: '',
      });
    }
    saveExtensions();
    await syncAllExtensionSessions();
    const entry = getExtensions().find(
      (e) => extensionPathKey(e.path) === extensionPathKey(destDir),
    );
    toast(ctx, entry && entry.error
      ? `拡張を読み込めませんでした: ${entry.name}`
      : `tamagoに追加しました: ${entry ? entry.name : id}`);
    return { ok: !(entry && entry.error), alreadyAdded: true };
  }

  // バッジ用IPCの送信元確認。判定バッジのオーバーレイViewだけ受ける。
  // （ページ側からは呼べない。表示中の拡張ID以外も受けない）
  function webstoreCtxFromSender(event, id) {
    const sender = event && event.sender;
    if (!sender || sender.isDestroyed()) return null;
    if (!event.senderFrame || event.senderFrame !== sender.mainFrame) return null;
    for (const ctx of windows) {
      if (ctx.webstoreBadgeView
        && !ctx.webstoreBadgeView.webContents.isDestroyed()
        && ctx.webstoreBadgeView.webContents === sender) {
        return ctx.webstoreBadgeId && ctx.webstoreBadgeId === id ? ctx : null;
      }
    }
    return null;
  }


  return { fetchWithTimeout, webstoreAssess, webstoreAdd, webstoreCtxFromSender };
}

module.exports = { createWebstoreHost };
