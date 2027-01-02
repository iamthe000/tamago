const { app, BrowserWindow, WebContentsView, ipcMain, Menu, shell, session, screen, dialog, protocol, clipboard, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { nextWheelZoom } = require('./zoom');
const { createPasskeyHost } = require('./passkey-host');
const { createUpdater } = require('./updater');
const { createWebstoreHost } = require('./webstore-host');
const { createDevtoolsHost, DEVTOOLS_BAR_HEIGHT } = require('./devtools-host');
const { createExtensionPopup } = require('./extension-popup');
const { createTranslateHost } = require('./translate-host');
const { createExtensionHost } = require('./extension-host');
const { createChromeExtensionsHost } = require('./chrome-extensions-host');
const { PIP_TOGGLE_SOURCE } = require('./pip');
const { sanitizeExtensionEntries } = require('./extensions');
const { sanitizeTranslateLang } = require('./translate');
const { createCrashReporter } = require('./crash-reporter');
const { normalizeVolume } = require('./audio-volume');
const { stableUserAgent } = require('./user-agent');
const { webstoreDetailId } = require('./webstore');
const { parseBookmarksHtml, parsePasswordsCsv } = require('./import-data');
const {
  formatBookmarkShortcut,
  validateBookmarkShortcut,
  sanitizeBookmarkShortcut,
} = require('./bookmark-shortcut');
const { READER_EXTRACT_SOURCE, readerIsDark } = require('./reader');
const { screenshotFilename, pdfFilename, isPdfUrl } = require('./page-capture');
const {
  parseManifest,
  sanitizeAppName,
  sanitizePwaApps,
  appIdFor,
  appIdFromArgv,
  icoFromPng,
  desktopEntryContent,
  isSecurePageUrl,
  isPwaOpenableUrl,
  pwaOriginLabel,
  pwaTitlebarColors,
  pwaTitlebarLayout,
} = require('./pwa');
const {
  sidebarOverlayEligible,
  sidebarLayoutWidth,
  sidebarOverlayBounds,
  SIDEBAR_OVERLAY_HOLDING_SCRIPT,
} = require('./sidebar-overlay');
const {
  boundsEqual,
  maximizedBoundsFor: maximizedBoundsForDisplays,
  restoreBoundsWithinWorkAreas,
} = require('./window-bounds');

app.setName('tamago');

// tamago:// の内部ページ用カスタムプロトコル。
// standard + secure にして、通常のWebページと同じ扱いで表示する。
// 配信するのはホワイトリストのファイルだけ（setupTamagoProtocol 参照）。
protocol.registerSchemesAsPrivileged([
  { scheme: 'tamago', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// レイアウト定数。renderer/style.css の値と必ず一致させること。
// サイドバー幅だけは設定で変わる（settings.sidebarWidth）。
const TITLEBAR_HEIGHT = 40;
const OUTER_MARGIN = 14;
const SIDEBAR_COLLAPSED_WIDTH = 64;
const PANEL_GAP = 14;
const SIDE_PANEL_WIDTH = 300;
const TOPBAR_HEIGHT = 42;
// コンテンツパネルの枠線（1.5px。100% DPIでは1px描画）の内側いっぱいにViewを広げる。
// 枠線はサイドバー等と同じ1.5pxのまま、2pxインセットで出る白い領域の隙間を無くす。
// 角は setBorderRadius で丸く切り、パネル内径（26px - 1px = 25px）に合わせる。
const PANEL_BORDER_INSET = 1;
const CONTENT_RADIUS = 25;
const CONTENT_TOP = TITLEBAR_HEIGHT + PANEL_BORDER_INSET + TOPBAR_HEIGHT;

// スタートページも tamago://newtab として配信する（実ファイルパスを見せない）
const START_PAGE_BASE = 'tamago://newtab';

// tamago:// の内部ページ。ホスト名 → 配信ファイルのホワイトリスト。
// ここに無いホストはエラー案内ページ（internal.js が一覧を出す）。
const INTERNAL_PAGES = {
  settings: 'internal.html',
  history: 'internal.html',
  bookmarks: 'internal.html',
  downloads: 'internal.html',
  about: 'internal.html',
  version: 'internal.html',
  error: 'internal.html',
  newtab: 'start.html',
  typing: 'typing.html',
  reader: 'reader.html',
};
const INTERNAL_ASSETS = {
  '/internal.css': ['internal.css', 'text/css; charset=utf-8'],
  '/internal.js': ['internal.js', 'text/javascript; charset=utf-8'],
  '/typing.js': ['typing.js', 'text/javascript; charset=utf-8'],
  '/start.css': ['start.css', 'text/css; charset=utf-8'],
  '/start.js': ['start.js', 'text/javascript; charset=utf-8'],
  '/egg.svg': ['egg.svg', 'image/svg+xml'],
  '/reader.css': ['reader.css', 'text/css; charset=utf-8'],
  '/reader.js': ['reader.js', 'text/javascript; charset=utf-8'],
};
const EGG_FAVICON = 'tamago://assets/egg.svg';

function isTamagoUrl(url) {
  return typeof url === 'string' && /^tamago:/i.test(url);
}
function tamagoHost(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

// 真っ白問題などの診断ログ。プライバシーのため、URLは tamago:// の
// ホスト名だけを残し、外部サイトはスキームだけにする（パスやクエリは残さない）。
function diagUrl(url) {
  if (isTamagoUrl(url)) return `tamago://${tamagoHost(url) || '(unknown)'}`;
  try {
    return new URL(url).protocol.replace(':', '');
  } catch {
    return '(invalid)';
  }
}
function diag(event, details = {}) {
  try {
    console.warn('[tamago]', event, details);
  } catch {
    // ログで落とさない
  }
}

const SEARCH_ENGINES = {
  duckduckgo: { label: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  google: { label: 'Google', url: 'https://www.google.com/search?q=' },
  bing: { label: 'Bing', url: 'https://www.bing.com/search?q=' },
};

const DEFAULT_SETTINGS = {
  // 設定形式の版。2で「ダウンロード確認は既定オフ」を徹底するため、
  // 旧設定から引き継がれてオンになっていた確認ダイアログを一度オフに戻す
  settingsVersion: 2,
  searchEngine: 'duckduckgo',
  startupMode: 'restore', // 'restore' | 'start' | 'url'
  startupUrl: '',
  homeUrl: '',
  // 外観
  bgColor: '#f6df9a', // 背景（卵色）
  topbarColor: '#8a7d4f', // オリーブバー
  activeTabColor: '#fbeec0', // アクティブタブ
  sidebarWidth: 212,
  tabHeight: 34,
  tabFontSize: 13,
  // 動作
  tabSleepMinutes: 30, // 0で無効
  maximizeBottomMargin: 48, // workAreaがタスクバーを除いていない環境での下余白
  // ダウンロード
  downloadDir: '', // 空ならOSのダウンロードフォルダ
  // ダウンロード時にファイル名を設定できるようにする（保存ダイアログを出す。
  // フォルダの変更もそのダイアログでできる）。既定はオフ。
  downloadAskFilename: false,
  // ページ
  defaultZoom: 1,
  fontSize: 16,
  // 自動アップデート確認（インストーラー版のみ。npm版では確認しない）
  autoUpdateCheck: true,
  // URL補完（履歴・ブックマーク）。既定オン、設定でオフにできる
  addressSuggest: true,
  // UIの小さなアニメーション。既定オン、設定でオフにできる
  animations: true,
  // 起動時（新規ウィンドウ含む）から縦タブを折りたたんでおく。既定オフ。
  // 手動の開閉はこの設定を書き換えない
  startSidebarCollapsed: false,
  // タブ右側の状態アイコン。既定は右クリック操作を優先して非表示
  showTabAudioIndicator: false,
  showTabPinIndicator: false,
  // Chrome拡張をシークレットウィンドウでも有効にするか。既定オフ
  // （拡張は閲覧内容を見られるため、シークレットでは止めるのが無難）
  extensionsInIncognito: false,
  // Chromeウェブストアの詳細ページに「tamago対応」判定バッジを出す。既定オン
  webstoreBadge: true,
  // 内蔵翻訳の翻訳先言語。既定は日本語
  translateLang: 'ja',
  // リーダーモード。既定は横書き、明暗はテーマ追従（auto）
  readerVertical: false,
  readerTheme: 'auto', // 'auto' | 'light' | 'dark'
};

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function validColor(value, fallback) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;
}

// 設定の検証。壊れた・範囲外の値は既定値や範囲内に丸める。
function sanitizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = { ...DEFAULT_SETTINGS };
  if (Object.hasOwn(SEARCH_ENGINES, src.searchEngine)) out.searchEngine = src.searchEngine;
  if (['restore', 'start', 'url'].includes(src.startupMode)) out.startupMode = src.startupMode;
  // 起動/ホームURLに javascript: 等を保存させない（入力はアドレスバー判定を通すが念のため）
  const safePageUrl = (value) => (typeof value === 'string'
    && !/^\s*(javascript|data|vbscript):/i.test(value) ? value.slice(0, 2048) : '');
  out.startupUrl = safePageUrl(src.startupUrl);
  out.homeUrl = safePageUrl(src.homeUrl);
  out.bgColor = validColor(src.bgColor, DEFAULT_SETTINGS.bgColor);
  out.topbarColor = validColor(src.topbarColor, DEFAULT_SETTINGS.topbarColor);
  out.activeTabColor = validColor(src.activeTabColor, DEFAULT_SETTINGS.activeTabColor);
  out.sidebarWidth = Math.round(clampNumber(src.sidebarWidth, 160, 320, DEFAULT_SETTINGS.sidebarWidth));
  out.tabHeight = Math.round(clampNumber(src.tabHeight, 28, 48, DEFAULT_SETTINGS.tabHeight));
  out.tabFontSize = Math.round(clampNumber(src.tabFontSize, 11, 16, DEFAULT_SETTINGS.tabFontSize));
  out.tabSleepMinutes = Math.round(clampNumber(src.tabSleepMinutes, 0, 240, DEFAULT_SETTINGS.tabSleepMinutes));
  out.maximizeBottomMargin = Math.round(
    clampNumber(src.maximizeBottomMargin, 0, 200, DEFAULT_SETTINGS.maximizeBottomMargin),
  );
  if (typeof src.downloadDir === 'string') out.downloadDir = src.downloadDir.slice(0, 1024);
  // ダウンロード確認ダイアログは、明示的にオンにした人だけに出す。
  // 旧設定 downloadAsk（保存前に保存先を確認する）からは引き継がない。
  // さらに、旧設定からの移行で downloadAskFilename がオンとして
  // 保存されてしまったプロファイルも、設定形式2への移行時に一度オフへ
  // 戻す（Chrome式に、既定は確認なしで勝手にダウンロードする）。
  // 移行後に設定画面でオンにし直したものは、そのまま尊重する。
  const settingsVersion = Number(src.settingsVersion) || 1;
  out.settingsVersion = DEFAULT_SETTINGS.settingsVersion;
  out.downloadAskFilename = settingsVersion >= 2
    ? Boolean(src.downloadAskFilename)
    : false;
  out.defaultZoom = clampNumber(src.defaultZoom, 0.5, 2, DEFAULT_SETTINGS.defaultZoom);
  out.fontSize = Math.round(clampNumber(src.fontSize, 12, 20, DEFAULT_SETTINGS.fontSize));
  // 明示的にオフにしたときだけ止める（未保存の旧設定では既定オン）
  out.autoUpdateCheck = src.autoUpdateCheck !== false;
  out.addressSuggest = src.addressSuggest !== false;
  out.animations = src.animations !== false;
  out.startSidebarCollapsed = Boolean(src.startSidebarCollapsed);
  out.showTabAudioIndicator = Boolean(src.showTabAudioIndicator);
  out.showTabPinIndicator = Boolean(src.showTabPinIndicator);
  out.extensionsInIncognito = Boolean(src.extensionsInIncognito);
  out.webstoreBadge = src.webstoreBadge !== false;
  out.translateLang = sanitizeTranslateLang(src.translateLang);
  out.readerVertical = Boolean(src.readerVertical);
  out.readerTheme = ['auto', 'light', 'dark'].includes(src.readerTheme) ? src.readerTheme : 'auto';
  return out;
}

// ---------- userData へのJSON保存 ----------
function dataPath(name) {
  return path.join(app.getPath('userData'), name);
}

function readJson(name, fallback) {
  const file = dataPath(name);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return fallback; // ファイルが無いのは通常
  }
  try {
    const parsed = JSON.parse(text);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    // 壊れたJSONを次の保存で黙って上書きしないよう退避しておく
    try { fs.renameSync(file, `${file}.bak`); } catch { /* 退避失敗でも続行 */ }
    diag('corrupt-json-backed-up', { name });
    return fallback;
  }
}

function writeJson(name, value) {
  try {
    const file = dataPath(name);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
    fs.renameSync(tmp, file);
  } catch (error) {
    // 保存に失敗してもブラウザ自体は止めないが、痕跡は残す
    diag('write-json-failed', {
      name,
      error: String(error && error.message ? error.message : error).slice(0, 200),
    });
  }
}

let settings = { ...DEFAULT_SETTINGS };
let bookmarks = []; // { id, title, url, createdAt, favicon, shortcut? } shortcut は任意（旧データ互換）
let history = []; // { id, title, url, visitedAt } 新しい順
let downloads = []; // 通常ウィンドウのダウンロード記録
let typingBest = null; // タイピングゲームのベスト { score, accuracy, wpm, date }
// Chrome拡張（展開済みフォルダ）。{ path, enabled, name, version, popup }
// に実行時の id / error を足して持つ。保存するのは id/error 以外。
let extensions = [];
// インポートしたパスワード。password は safeStorage で暗号化した base64 だけを持つ
let passwords = []; // { id, name, url, username, encrypted, createdAt }
let pwaApps = []; // 「アプリとして追加」したPWA。sanitizePwaApps 参照
const downloadItems = new Map(); // id -> { item, ctx, entry }
let nextDataId = 1;
let crashReporterHost = null;
let e2eReadyReported = false;


function loadData() {
  settings = sanitizeSettings(readJson('settings.json', {}));

  // 保存データの型・上限・IDを正規化する。壊れたデータで表示や削除が
  // 破綻しないよう、文字列化・切り詰め・IDの振り直しまでここでやる。
  const seenIds = new Set();
  const normalizeId = (item) => {
    let id = Number(item && item.id);
    if (!Number.isFinite(id) || id <= 0 || seenIds.has(id)) {
      id = 1;
      while (seenIds.has(id)) id += 1;
    }
    seenIds.add(id);
    return id;
  };
  const asText = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');

  const savedBookmarks = readJson('bookmarks.json', []);
  const seenShortcuts = new Set();
  bookmarks = Array.isArray(savedBookmarks)
    ? savedBookmarks
        .filter((b) => b && isOpenableUrl(b.url))
        .slice(0, 1000)
        .map((b) => {
          // shortcut は後から足した任意フィールド。無い旧データはそのまま、
          // 壊れた値・既存キーとの衝突・重複（先勝ち）は落として読む。
          const shortcut = sanitizeBookmarkShortcut(b.shortcut, seenShortcuts);
          return {
            id: normalizeId(b),
            title: asText(b.title, 500) || b.url,
            url: b.url.slice(0, 4096),
            createdAt: Number(b.createdAt) || 0,
            favicon: asText(b.favicon, 2048),
            ...(shortcut ? { shortcut } : {}),
          };
        })
    : [];
  const savedHistory = readJson('history.json', []);
  history = Array.isArray(savedHistory)
    ? savedHistory
        .filter((h) => h && isOpenableUrl(h.url))
        .slice(0, 500)
        .map((h) => ({
          id: normalizeId(h),
          title: asText(h.title, 500) || h.url,
          url: h.url.slice(0, 4096),
          visitedAt: Number(h.visitedAt) || 0,
          visitCount: Math.max(1, Math.round(Number(h.visitCount) || 1)),
          favicon: asText(h.favicon, 2048),
        }))
    : [];
  const savedDownloads = readJson('downloads.json', []);
  downloads = Array.isArray(savedDownloads)
    ? savedDownloads
        .filter((d) => d && typeof d.filename === 'string')
        .slice(0, 100)
        .map((d) => ({
          id: normalizeId(d),
          filename: d.filename.slice(0, 255),
          path: asText(d.path, 4096),
          url: asText(d.url, 4096),
          total: Math.max(0, Number(d.total) || 0),
          received: Math.max(0, Number(d.received) || 0),
          // 前回終了時に進行中だったものは中断として扱う
          state: ['completed', 'cancelled', 'interrupted'].includes(d.state)
            ? d.state
            : 'interrupted',
          finished: true,
          startedAt: Number(d.startedAt) || 0,
          windowId: null,
        }))
    : [];

  const savedBest = readJson('typing.json', null);
  typingBest = savedBest && Number.isFinite(Number(savedBest.score))
    ? {
      score: Math.max(0, Math.round(Number(savedBest.score))),
      accuracy: clampNumber(savedBest.accuracy, 0, 100, 0),
      wpm: Math.max(0, Math.round(Number(savedBest.wpm) || 0)),
      date: Number(savedBest.date) || 0,
    }
    : null;

  extensions = sanitizeExtensionEntries(readJson('extensions.json', []))
    .map((entry) => {
      // manifestが読めれば表示情報（アイコン・ポップアップ等）を最新化する
      // （固定表示のアイコン取得や、拡張側の更新に追従するため）
      const info = readExtensionManifest(entry.path);
      return {
        ...entry,
        ...(info ? {
          name: info.name || entry.name,
          version: info.version || entry.version,
          popup: info.popup,
          icon: info.icon,
          title: info.title,
        } : {}),
        id: '',
        error: '',
      };
    });

  const savedPasswords = readJson('passwords.json', []);
  passwords = Array.isArray(savedPasswords)
    ? savedPasswords
        .filter((entry) => entry && /^https?:/i.test(entry.url || '')
          && typeof entry.encrypted === 'string' && entry.encrypted)
        .slice(0, 5000)
        .map((entry) => ({
          id: normalizeId(entry),
          name: asText(entry.name, 200),
          url: entry.url.slice(0, 4096),
          username: asText(entry.username, 500),
          encrypted: entry.encrypted,
          createdAt: Number(entry.createdAt) || 0,
        }))
    : [];

  pwaApps = sanitizePwaApps(readJson('pwa-apps.json', []));

  const ids = [...bookmarks, ...history, ...downloads, ...passwords]
    .map((item) => Number(item.id) || 0);
  nextDataId = Math.max(0, ...ids) + 1;
}

function saveSettings() { writeJson('settings.json', settings); }
function saveBookmarks() { writeJson('bookmarks.json', bookmarks); }
function savePasswords() { writeJson('passwords.json', passwords); }
function savePwaApps() { writeJson('pwa-apps.json', pwaApps); }
function publicPwaApps() {
  return pwaApps.map((entry) => ({
    id: entry.id,
    name: entry.name,
    shortName: entry.shortName,
    startUrl: entry.startUrl,
    themeColor: entry.themeColor,
    createdAt: entry.createdAt,
  }));
}
// 設定画面へ渡すのはメタ情報だけ。暗号文も平文も渡さない
function publicPasswords() {
  return passwords.map(({ id, name, url, username }) => ({ id, name, url, username }));
}
function saveDownloads() { writeJson('downloads.json', downloads.slice(0, 100)); }
function saveExtensions() {
  writeJson('extensions.json', extensions.map((entry) => ({
    path: entry.path,
    enabled: entry.enabled,
    pinned: Boolean(entry.pinned),
    name: entry.name,
    version: entry.version,
    popup: entry.popup,
    icon: entry.icon || '',
    title: entry.title || '',
  })));
}

// 履歴は遷移のたびに書くと同期書き込みが嵩むので間引く
let historySaveTimer = null;
function saveHistory() {
  if (historySaveTimer) return;
  historySaveTimer = setTimeout(() => {
    historySaveTimer = null;
    writeJson('history.json', history.slice(0, 500));
  }, 800);
}
function flushHistory() {
  if (historySaveTimer) {
    clearTimeout(historySaveTimer);
    historySaveTimer = null;
  }
  writeJson('history.json', history.slice(0, 500));
}

// ---------- ウィンドウごとの状態 ----------
// 通常ウィンドウとシークレットウィンドウを同時に持てるよう、
// タブ・パネル・最大化などの状態はすべて ctx（ウィンドウ単位）に持つ。
const windows = new Set();
let nextWindowId = 1;
let nextTabId = 1;

// ---------- 目的別モジュール（host配線） ----------
// 後付け機能は目的別モジュールに切り出してある。main.js側の状態と
// 関数は host 経由で渡し、モジュール同士の参照（toast等）は
// 生成後に host へ足して遅延解決する。
const host = {
  app,
  session,
  TITLEBAR_HEIGHT,
  TOPBAR_HEIGHT,
  windows,
  diag,
  getSettings: () => settings,
  getExtensions: () => extensions,
  saveExtensions,
  sendDataState,
  sendState,
  flushHistory,
  writeSession,
  layout,
  contentRect,
  activateTab,
  ensureView,
  createTab,
  closeTab,
  createWindow,
  startPageUrl,
  confirmOpenExternal,
  isTamagoUrl,
  getSearchEngine: currentSearchEngine,
  searchUrl,
};
const {
  loadWinPasskey,
  injectPasskeyShim,
  configureWebAuthnIfAvailable,
  passkeyStatus,
} = createPasskeyHost(host);
const {
  checkForUpdates,
  restartToUpdate,
  scheduleUpdateChecks,
  getUpdateState,
  isUpdateRestarting,
} = createUpdater(host);
const webstoreHost = createWebstoreHost(host);
const { fetchWithTimeout, webstoreAssess, webstoreAdd, webstoreCtxFromSender } = webstoreHost;
const {
  sendDevToolsBarInit,
  destroyTabDevTools,
  syncDevToolsView,
  toggleDevTools,
  setDevToolsDock,
  resizeDevTools,
} = createDevtoolsHost(host);
const extensionPopup = createExtensionPopup(host);
const { positionExtensionPopup, closeExtensionPopup, openExtensionPopup } = extensionPopup;
const {
  togglePageTranslation,
  positionTranslatePopup,
  closeTranslatePopup,
  showPageContextMenu,
} = createTranslateHost(host);
const extensionHost = createExtensionHost(host);
const {
  publicExtensions,
  loadedMapFor,
  loadExtensionInto,
  syncExtensionsForSession,
  syncAllExtensionSessions,
  readExtensionManifest,
  toast,
  pickExtensionDir,
  setExtensionEnabled,
  setExtensionPinned,
  removeExtensionEntry,
} = extensionHost;
const chromeExtensionsHost = createChromeExtensionsHost(host);
const {
  ensureChromeExtensions,
  trackTab: trackChromeExtensionTab,
  untrackTab: untrackChromeExtensionTab,
  selectTab: selectChromeExtensionTab,
  contextMenuItems: chromeExtensionContextMenuItems,
} = chromeExtensionsHost;
// モジュール同士の遅延参照を解決する
host.chromeContextMenuItems = chromeExtensionContextMenuItems;
host.toast = toast;
host.readExtensionManifest = readExtensionManifest;
host.syncAllExtensionSessions = syncAllExtensionSessions;
host.loadExtensionInto = loadExtensionInto;
host.loadedMapFor = loadedMapFor;
host.closeExtensionPopup = closeExtensionPopup;
host.fetchWithTimeout = fetchWithTimeout;
host.toggleReader = (ctx, tab) => toggleReader(ctx, tab);
host.canReader = (tab) => canReaderTab(tab);
host.passwordMenuItems = (ctx, tab) => passwordMenuItems(ctx, tab);
host.captureMenuItems = (ctx, tab) => captureMenuItems(ctx, tab);
host.pwaMenuItems = (ctx, tab) => pwaMenuItems(ctx, tab);

function ctxFromSender(sender) {
  for (const ctx of windows) {
    if (ctx.win && !ctx.win.isDestroyed() && ctx.win.webContents === sender) return ctx;
    // サイドバーオーバーレイは同じウィンドウのUIとして扱う
    if (ctx.sidebarOverlayView && !ctx.sidebarOverlayView.webContents.isDestroyed()
      && ctx.sidebarOverlayView.webContents === sender) return ctx;
  }
  return null;
}

function ctxFromWebContents(wc) {
  for (const ctx of windows) {
    for (const tab of ctx.tabs.values()) {
      if (tab.view && tab.view.webContents === wc) return ctx;
    }
    if (ctx.win && !ctx.win.isDestroyed() && ctx.win.webContents === wc) return ctx;
  }
  return null;
}

function startPageUrl() {
  // シークレット表示と検索エンジンは、ページ側が実状態から取る
  // （クエリ文字列頼みだと直接遷移で表示がずれるため）
  return START_PAGE_BASE;
}

function isStartPage(url) {
  return typeof url === 'string' && url.startsWith(START_PAGE_BASE);
}

// ブックマーク・履歴・セッション復元など「保存されたURL」を開いてよいか。
// 保存データが壊れたり書き換えられたりしても、変なスキームは開かない。
function isOpenableUrl(url) {
  return typeof url === 'string'
    && (/^(https?|about|file):/i.test(url) || /^tamago:\/\/[a-z][a-z0-9-]*([/?#]\S*)?$/i.test(url));
}

// ---------- favicon ----------
// page-favicon-updated はURLの配列しか渡さない（サイズ情報なし）。
// 以前は先頭だけ使っていたため、16pxのicoが先頭にあるサイトでは
// 大きいPNG/SVGがあっても使えず、逆に先頭が壊れていると地球儀に戻っていた。
// ここでは候補を全部保持し、URLから推測したサイズで並べ替えて、
// renderer側で読み込み失敗時に次候補へ落とせるようにする。
// 外部のfaviconサービスには送らない。サイト自身のfaviconだけを使う。

const FAVICON_MAX_CANDIDATES = 12;
const FAVICON_DATA_URL_MAX = 512 * 1024; // 巨大なdata URLでセッションを膨らませない

function originOf(url) {
  try {
    const parsed = new URL(url);
    return /^https?:$/i.test(parsed.protocol) ? parsed.origin : '';
  } catch {
    return '';
  }
}

// 相対URL・プロトコル相対URLをページURL基準で解決し、
// http/https と画像のdata URLだけを候補にする。
// blob: はUI側のセッションから読めないので候補にしない。
function normalizeFaviconUrl(raw, pageUrl) {
  if (typeof raw !== 'string') return '';
  const text = raw.trim();
  if (!text) return '';
  if (/^data:image\//i.test(text)) {
    return text.length <= FAVICON_DATA_URL_MAX ? text : '';
  }
  // 内部ページの卵faviconだけ許可（外部サイトが tamago:// を名乗っても
  // 配信されるのは卵SVGだけなので安全）
  if (text === EGG_FAVICON) return text;
  try {
    const base = /^https?:/i.test(pageUrl || '') ? pageUrl : undefined;
    const parsed = new URL(text, base);
    if (!/^https?:$/i.test(parsed.protocol)) return '';
    return parsed.href;
  } catch {
    return '';
  }
}

// URLからfaviconの実サイズを推測する。分からなければ形式ごとの目安。
// 表示は16px（Retinaで32px相当）なので、32px以上あれば十分で、
// それより大きいものは縮小表示で綺麗になる。192pxで頭打ちにする。
function faviconScore(url) {
  if (/^data:image\/svg/i.test(url)) return 10000;
  let pathname = '';
  let search = '';
  try {
    const parsed = new URL(url);
    pathname = decodeURIComponent(parsed.pathname).toLowerCase();
    search = parsed.search.toLowerCase();
  } catch {
    pathname = url.toLowerCase();
  }
  if (/\.svg($|[?#])/.test(pathname) || pathname.includes('safari-pinned-tab')) return 10000;

  let size = 0;
  const pair = pathname.match(/(\d{1,4})x(\d{1,4})/);
  if (pair) size = Math.max(Number(pair[1]), Number(pair[2]));
  if (!size) {
    const query = search.match(/[?&](?:sz|size|w|width|h|height)=(\d{1,4})\b/);
    if (query) size = Number(query[1]);
  }
  if (!size) {
    // favicon-32.png / icon_192.png / 180x180 等の単独数字。
    // 年号やIDを拾わないよう、よくあるアイコンサイズだけ認める。
    const known = [16, 24, 32, 48, 57, 60, 64, 72, 76, 96, 114, 120, 128, 144, 150, 152, 180, 192, 256, 512];
    const numbers = pathname.match(/\d{2,4}/g) || [];
    for (const n of numbers) {
      if (known.includes(Number(n))) size = Math.max(size, Number(n));
    }
  }
  if (!size && pathname.includes('apple-touch-icon')) size = 180;
  if (!size && pathname.includes('android-chrome')) size = 192;
  if (!size && pathname.includes('mstile')) size = 150;
  if (size) return Math.min(size, 192);

  // サイズ不明。icoは複数サイズ入りが多くブラウザが選んでくれるので中位、
  // png/webpは大きめのことが多い、gifは小さいことが多い。
  if (/\.ico($|[?#])/.test(pathname)) return 64;
  if (/\.(png|webp|avif|jpe?g)($|[?#])/.test(pathname)) return 48;
  if (/\.gif($|[?#])/.test(pathname)) return 16;
  return 32;
}

function fallbackFaviconUrl(pageUrl) {
  const origin = originOf(pageUrl);
  return origin ? `${origin}/favicon.ico` : '';
}

// 候補を正規化・重複除去・スコア順に並べ、最後に /favicon.ico を足す。
function buildFaviconCandidates(favicons, pageUrl) {
  const seen = new Set();
  const candidates = [];
  for (const raw of Array.isArray(favicons) ? favicons : []) {
    const url = normalizeFaviconUrl(raw, pageUrl);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    candidates.push(url);
  }
  candidates.sort((a, b) => faviconScore(b) - faviconScore(a));
  const fallback = fallbackFaviconUrl(pageUrl);
  if (fallback && !seen.has(fallback)) candidates.push(fallback);
  return candidates.slice(0, FAVICON_MAX_CANDIDATES);
}

function setTabFavicons(tab, candidates) {
  tab.favicons = Array.isArray(candidates) ? candidates.slice(0, FAVICON_MAX_CANDIDATES) : [];
  tab.favicon = tab.favicons[0] || '';
}

// アドレスバー入力をURLに寄せる。ドメインらしいものはURL、それ以外は検索。
// www.example.com / example.co.jp のような複数ラベルもドメインとして扱う。
function normalizeInput(input) {
  const text = String(input || '').trim();
  if (!text) return null; // 空入力はスタートページ（呼び出し側で解決）
  if (/^tamago:/i.test(text)) {
    // tamago:settings / tamago:/settings / tamago:///settings も
    // tamago://settings に寄せる
    return `tamago://${text.replace(/^tamago:\/+/i, '').replace(/^tamago:/i, '')}`;
  }
  if (/^(https?|about|file|data):/i.test(text)) return text;
  // Windowsのパスを直接入れた場合
  if (/^[a-zA-Z]:[\\/]/.test(text)) return pathToFileURL(text).href;
  // mailto: / ftp: 等の外部スキームはそのまま返し、呼び出し側で
  // 外部アプリ確認に回す（https://mailto:… のような壊れたURLにしない）。
  // ホスト:ポート形式（example.com:8080）はここでは拾わない。
  if (/^[a-z][a-z0-9+-]*:/i.test(text) && !/^[^\s/:]+:\d+([/?#]|$)/.test(text)) {
    return text;
  }
  if (!/\s/.test(text)) {
    const hostPart = text.split(/[/?#]/)[0];
    const rest = text.slice(hostPart.length);
    // ブラケットなしIPv6（::1 等）
    if (/^[0-9a-f]*::[0-9a-f:]*$/i.test(hostPart) && hostPart.includes(':')) {
      return `http://[${hostPart}]${rest}`;
    }
    let host = hostPart;
    let port = '';
    const portMatch = hostPart.match(/^(\[[0-9a-f:]+\]|[^:]+):(\d+)$/i);
    if (portMatch) {
      host = portMatch[1];
      port = portMatch[2];
      const portNumber = Number(port);
      if (portNumber < 1 || portNumber > 65535) {
        return searchUrl(text);
      }
    } else if (hostPart.includes(':') && !/^\[[0-9a-f:]+\]$/i.test(hostPart)) {
      return searchUrl(text); // example.com:abc 等は検索へ
    }
    const bareHost = host.replace(/^\[|\]$/g, '').replace(/\.$/, '');
    const isLocal = /^(localhost|[^.]+\.localhost|[^.]+\.local)$/i.test(bareHost);
    const ipv4 = bareHost.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4) {
      if (ipv4.slice(1).every((octet) => Number(octet) <= 255)) {
        return `http://${text}`;
      }
      return searchUrl(text); // 999.999.999.999 等は検索へ
    }
    if (/^\[[0-9a-f:]+\]$/i.test(host) || isLocal) {
      return `http://${text}`;
    }
    // ドメイン判定: ラベルが2つ以上、各ラベルは英数字・ハイフン・
    // アンダースコア・Unicode文字、末尾ラベルは数字だけにしない
    // （3.14 のような数値は検索へ）。末尾ドットも許す。
    const labels = bareHost.split('.');
    const labelOk = (label) => /^[\p{L}\p{N}_](?:[\p{L}\p{N}_-]*[\p{L}\p{N}_])?$/u.test(label);
    if (labels.length >= 2 && labels.every(labelOk)) {
      const tld = labels[labels.length - 1];
      if (/^(?:[a-z]{2,}|xn--[a-z0-9-]+)$/i.test(tld)
        || (/^\p{L}{2,}$/u.test(tld) && !/^[a-z]+$/i.test(tld))) {
        return `https://${text}`;
      }
    }
    // 単一ラベルのホスト:ポート（my_host:8080 等）はLAN内としてhttpで開く
    if (port && labelOk(bareHost)) {
      return `http://${text}`;
    }
  }
  return searchUrl(text);
}

function currentSearchEngine() {
  return Object.hasOwn(SEARCH_ENGINES, settings.searchEngine)
    ? SEARCH_ENGINES[settings.searchEngine]
    : SEARCH_ENGINES.duckduckgo;
}

function searchUrl(text) {
  return currentSearchEngine().url + encodeURIComponent(text);
}

function resolveInput(ctx, input) {
  return normalizeInput(input) || startPageUrl(ctx);
}

function canGoBack(wc) {
  if (!wc) return false;
  if (wc.navigationHistory && wc.navigationHistory.canGoBack) return wc.navigationHistory.canGoBack();
  return wc.canGoBack ? wc.canGoBack() : false;
}

function canGoForward(wc) {
  if (!wc) return false;
  if (wc.navigationHistory && wc.navigationHistory.canGoForward) return wc.navigationHistory.canGoForward();
  return wc.canGoForward ? wc.canGoForward() : false;
}

function goBack(wc) {
  if (!wc) return;
  if (wc.navigationHistory && wc.navigationHistory.goBack) wc.navigationHistory.goBack();
  else if (wc.goBack) wc.goBack();
}

function goForward(wc) {
  if (!wc) return;
  if (wc.navigationHistory && wc.navigationHistory.goForward) wc.navigationHistory.goForward();
  else if (wc.goForward) wc.goForward();
}

// ---------- 状態送信 ----------
function sendState(ctx) {
  if (!ctx.win || ctx.win.isDestroyed()) return;
  const list = [...ctx.tabs.values()].map((tab) => ({
    id: tab.id,
    title: tab.title || '新しいタブ',
    // エラー画面では元のURLを表示する。内部ページは tamago://… のまま
    url: tab.errorUrl || (isStartPage(tab.url) ? 'tamago://newtab' : tab.url),
    favicon: tab.favicon || '',
    favicons: tab.favicons || [],
    loading: tab.loading,
    sleeping: Boolean(tab.sleeping),
    pinned: Boolean(tab.pinned),
    groupId: tab.groupId || '',
    groupName: tab.groupName || '',
    groupCollapsed: Boolean(tab.groupCollapsed),
    workspace: Number.isInteger(tab.workspace) ? tab.workspace : 0,
    muted: Boolean(tab.muted),
    audible: Boolean(tab.audible),
    volume: Number.isFinite(tab.volume) ? tab.volume : 1,
    active: tab.id === ctx.activeTabId,
  }));
  const active = ctx.tabs.get(ctx.activeTabId);
  const wc = active && active.view ? active.view.webContents : null;
  const statePayload = {
    tabs: list,
    activeId: ctx.activeTabId,
    activeWorkspace: ctx.workspace || 0,
    canGoBack: canGoBack(wc),
    canGoForward: canGoForward(wc),
    loading: active ? active.loading : false,
    hasVideo: Boolean(active && active.hasVideo),
    pipActive: Boolean(active && active.pipActive),
    // 内蔵翻訳ボタン用。内部ページでは出さない
    canTranslate: Boolean(active && /^(https?|file):/i.test(active.url || '')),
    translateState: active && active.translating
      ? 'busy'
      : (active && active.translated ? 'on' : 'off'),
    // リーダーモードボタン用。内部ページでは出さず、表示中は戻るボタンになる
    canReader: Boolean(active && (/^(https?|file):/i.test(active.url || '')
      || tamagoHost(active.url) === 'reader')),
    readerActive: Boolean(active && tamagoHost(active.url) === 'reader'),
    // PWA追加ボタン用。インストール可能なページでだけ出す
    // （シークレットでは追加不可なので出さない）
    canInstallPwa: Boolean(!ctx.incognito && active && active.pwa),
    pwaInstalled: Boolean(active && active.pwa
      && pwaApps.some((entry) => entry.id === appIdFor(active.pwa))),
    pwaName: active && active.pwa ? active.pwa.shortName : '',
  };
  ctx.win.webContents.send('tabs:state', statePayload);
  if (ctx.sidebarOverlayView && !ctx.sidebarOverlayView.webContents.isDestroyed()) {
    ctx.sidebarOverlayView.webContents.send('tabs:state', statePayload);
  }
}

function applyTabAudio(tab) {
  if (!tab || !tab.view) return;
  const wc = tab.view.webContents;
  try { wc.setAudioMuted(Boolean(tab.muted)); } catch { /* 古いElectronでは無視 */ }
  try { wc.send('tab:audio-settings', { volume: tab.volume, muted: tab.muted }); } catch { /* 読み込み直後 */ }
}

function switchWorkspace(ctx, delta) {
  const max = Math.max(0, ...[...ctx.tabs.values()].map((tab) => Number(tab.workspace) || 0));
  const total = max + 1;
  const next = (ctx.workspace || 0) + (Number(delta) || 0);
  ctx.workspace = ((next % total) + total) % total;
  const inWorkspace = [...ctx.tabs.values()]
    .filter((tab) => (tab.workspace || 0) === ctx.workspace);
  const first = inWorkspace.find((tab) => isTabVisible(ctx, tab)) || inWorkspace[0];
  if (first) activateTab(ctx, first.id);
  sendState(ctx);
}


// host を渡すと内部ページ向けに、そのページに必要なデータだけに絞る。
// UI（renderer）向けは host なしで全部渡す。
// typing / newtab / error / 未知ホストに履歴やブックマークを渡さない。
function dataStateFor(ctx, host = null, tab = null) {
  const full = {
    settings,
    bookmarks,
    // シークレットでは履歴を渡さない（そもそも記録もしない）
    history: ctx.incognito ? [] : history,
    downloads: ctx.incognito ? ctx.downloads : downloads,
    windowId: ctx.id,
    incognito: ctx.incognito,
    typingBest: ctx.incognito ? null : typingBest,
    extensions: publicExtensions(),
    passwords: publicPasswords(),
    pwaApps: ctx.incognito ? [] : publicPwaApps(),
    update: getUpdateState(),
    passkey: passkeyStatus(),
    versions: {
      tamago: app.getVersion(),
      electron: process.versions.electron || '',
      chrome: process.versions.chrome || '',
      node: process.versions.node || '',
    },
  };
  if (!host) return full;
  const base = {
    windowId: ctx.id,
    incognito: ctx.incognito,
    // テーマ反映と検索エンジンだけは全内部ページで使う
    settings: {
      bgColor: settings.bgColor,
      searchEngine: settings.searchEngine,
      animations: settings.animations !== false,
    },
    bookmarks: [],
    history: [],
    downloads: [],
    typingBest: null,
    extensions: [],
    passwords: [],
    pwaApps: [],
  };
  if (host === 'settings') {
    return {
      ...base,
      settings,
      extensions: full.extensions,
      passwords: full.passwords,
      pwaApps: full.pwaApps,
    };
  }
  if (host === 'reader') {
    const content = tab && tab.reader ? tab.reader : null;
    return {
      ...base,
      reader: {
        title: content ? content.title : '',
        html: content ? content.html : '',
        url: content ? content.url : '',
        dark: readerIsDark({
          readerTheme: settings.readerTheme,
          bgColor: settings.bgColor,
          incognito: ctx.incognito,
        }),
        vertical: Boolean(settings.readerVertical),
      },
    };
  }
  if (host === 'history') return { ...base, history: full.history };
  if (host === 'bookmarks') return { ...base, bookmarks };
  if (host === 'downloads') return { ...base, downloads: full.downloads };
  if (host === 'about' || host === 'version') {
    return { ...base, passkey: full.passkey, versions: full.versions, update: full.update };
  }
  if (host === 'typing') return { ...base, typingBest: full.typingBest };
  return base;
}

function sendDataStateTo(ctx) {
  if (!ctx.win || ctx.win.isDestroyed()) return;
  ctx.win.webContents.send('data:state', dataStateFor(ctx));
  if (ctx.sidebarOverlayView && !ctx.sidebarOverlayView.webContents.isDestroyed()) {
    ctx.sidebarOverlayView.webContents.send('data:state', dataStateFor(ctx));
  }
  // 開いている内部ページ（tamago://…）には、そのページに必要な分だけ流す
  for (const tab of ctx.tabs.values()) {
    if (tab.view && isTamagoUrl(tab.url)) {
      tab.view.webContents.send('internal:data', dataStateFor(ctx, tamagoHost(tab.url), tab));
    }
  }
}

let dataSendTimer = null;
function sendDataState(immediate = false) {
  const send = () => {
    dataSendTimer = null;
    for (const ctx of windows) sendDataStateTo(ctx);
  };
  if (immediate) {
    if (dataSendTimer) clearTimeout(dataSendTimer);
    send();
  } else if (!dataSendTimer) {
    dataSendTimer = setTimeout(send, 200);
  }
}

// ---------- セッション（タブ復元） ----------
// 保存するのは最初の通常ウィンドウだけ。シークレットと追加ウィンドウは
// 復元対象にしない（追加ウィンドウがセッションを上書きしないため）。
function saveSession(ctx) {
  if (ctx.incognito || !ctx.isPrimary) return;
  if (ctx.sessionSaveTimer) return;
  ctx.sessionSaveTimer = setTimeout(() => {
    ctx.sessionSaveTimer = null;
    writeSession(ctx);
  }, 500);
}

function writeSession(ctx) {
  if (ctx.incognito || !ctx.isPrimary) return;
  const list = [...ctx.tabs.values()];
  writeJson('session.json', {
    tabs: list.map((tab) => {
      const rawUrl = tab.errorUrl || tab.pendingUrl || tab.url || '';
      return {
        // エラー画面は元のURLで復元する。内部ページと file: はそのまま保存。
        // data: はサイズが読めないので復元対象にせず、スタートページにする。
        url: isStartPage(rawUrl) || /^data:/i.test(rawUrl) ? '' : rawUrl,
        title: tab.title || '',
        // data URLはセッションを膨らませるので保存しない（復元時に取り直す）
        favicon: tab.favicon && !tab.favicon.startsWith('data:') ? tab.favicon : '',
        favicons: (tab.favicons || []).filter((u) => !u.startsWith('data:')),
        muted: Boolean(tab.muted),
        volume: Number.isFinite(tab.volume) ? tab.volume : 1,
        pinned: Boolean(tab.pinned),
        groupId: tab.groupId || '',
        groupName: tab.groupName || '',
        groupCollapsed: Boolean(tab.groupCollapsed),
        workspace: Number.isInteger(tab.workspace) ? tab.workspace : 0,
      };
    }),
    activeIndex: Math.max(0, list.findIndex((tab) => tab.id === ctx.activeTabId)),
  });
}

// ---------- レイアウト ----------

// コンテンツ領域（パネル内側）の矩形。DevToolsドッキング時は
// その分を差し引いた残りがページ表示領域になる。
function contentRect(ctx) {
  const [width, height] = ctx.win.getContentSize();
  let x = OUTER_MARGIN
    + sidebarLayoutWidth({
      sidebarCollapsed: ctx.sidebarCollapsed,
      sidebarHover: ctx.sidebarHover,
      startSidebarCollapsed: settings.startSidebarCollapsed,
      collapsedWidth: SIDEBAR_COLLAPSED_WIDTH,
      sidebarWidth: settings.sidebarWidth,
    })
    + PANEL_GAP;
  if (ctx.sidePanelOpen) x += SIDE_PANEL_WIDTH + PANEL_GAP;
  x += PANEL_BORDER_INSET;
  const y = CONTENT_TOP;
  return {
    x,
    y,
    width: Math.max(0, width - x - OUTER_MARGIN - PANEL_BORDER_INSET),
    height: Math.max(0, height - y - OUTER_MARGIN - PANEL_BORDER_INSET),
  };
}

// DevTools領域（バー＋本体）の矩形。開いていなければ null。
// 保存したサイズは変えず、表示時だけ画面に収まるよう丸める
// （ウィンドウを戻したら元のサイズに戻る）。
function devtoolsRects(ctx, rect) {
  if (!ctx.devtools.open) return null;
  if (ctx.devtools.dock === 'right') {
    const size = Math.round(Math.min(
      Math.max(240, ctx.devtools.rightSize),
      Math.max(240, rect.width - 320),
    ));
    const x = rect.x + rect.width - size;
    return {
      page: { ...rect, width: Math.max(0, rect.width - size) },
      bar: { x, y: rect.y, width: size, height: DEVTOOLS_BAR_HEIGHT },
      body: {
        x,
        y: rect.y + DEVTOOLS_BAR_HEIGHT,
        width: size,
        height: Math.max(0, rect.height - DEVTOOLS_BAR_HEIGHT),
      },
    };
  }
  const size = Math.round(Math.min(
    Math.max(160, ctx.devtools.bottomSize),
    Math.max(160, rect.height - DEVTOOLS_BAR_HEIGHT - 160),
  ));
  const barY = rect.y + rect.height - DEVTOOLS_BAR_HEIGHT - size;
  return {
    page: { ...rect, height: Math.max(0, rect.height - DEVTOOLS_BAR_HEIGHT - size) },
    bar: { x: rect.x, y: barY, width: rect.width, height: DEVTOOLS_BAR_HEIGHT },
    body: {
      x: rect.x,
      y: barY + DEVTOOLS_BAR_HEIGHT,
      width: rect.width,
      height: size,
    },
  };
}

function layout(ctx) {
  if (!ctx.win || ctx.win.isDestroyed()) return;
  const [width, height] = ctx.win.getContentSize();
  const active = ctx.tabs.get(ctx.activeTabId);
  if (!active || !active.view) return;
  if (width <= 0 || height <= 0) {
    // 起動直後などにサイズが取れないと bounds が0になって真っ白になる。
    // 少し待って一度だけ計算し直す。
    if (!ctx.layoutRetryTimer) {
      ctx.layoutRetryTimer = setTimeout(() => {
        ctx.layoutRetryTimer = null;
        layout(ctx);
      }, 100);
    }
    return;
  }
  if (ctx.htmlFullscreenTabId === active.id) {
    if (typeof active.view.setBorderRadius === 'function') active.view.setBorderRadius(0);
    active.view.setBounds({ x: 0, y: 0, width, height });
    return;
  }
  if (ctx.nativeFullscreen) {
    if (typeof active.view.setBorderRadius === 'function') active.view.setBorderRadius(0);
    active.view.setBounds({ x: 0, y: 0, width, height });
    return;
  }
  if (typeof active.view.setBorderRadius === 'function') active.view.setBorderRadius(CONTENT_RADIUS);
  const rect = contentRect(ctx);
  const docked = devtoolsRects(ctx, rect);
  active.view.setBounds(docked ? docked.page : rect);
  if (docked) {
    if (active.devtoolsView && !active.devtoolsView.webContents.isDestroyed()) {
      active.devtoolsView.setBounds(docked.body);
    }
    if (ctx.devtoolsBarView && !ctx.devtoolsBarView.webContents.isDestroyed()) {
      ctx.devtoolsBarView.setBounds(docked.bar);
    }
  }
  positionWebstoreBadge(ctx);
  positionExtensionPopup(ctx);
  positionTranslatePopup(ctx);
  positionSidebarOverlay(ctx);
}

function stopFind(ctx, tab) {
  if (tab && tab.view) tab.view.webContents.stopFindInPage('clearSelection');
  if (ctx.win && !ctx.win.isDestroyed()) {
    ctx.win.webContents.send('find:result', { active: 0, total: 0 });
  }
}

// ---------- 履歴 ----------
function stripHash(url) {
  const index = url.indexOf('#');
  return index >= 0 ? url.slice(0, index) : url;
}

// 履歴に残す内部ページ（newtab・error・typing は残さない）
const HISTORY_INTERNAL_HOSTS = new Set(['settings', 'history', 'bookmarks', 'downloads', 'about', 'version']);

function recordHistory(ctx, tab) {
  if (ctx.incognito) return; // シークレットでは履歴を残さない
  const url = tab.url;
  const recordable = /^https?:/i.test(url || '')
    || (isTamagoUrl(url) && HISTORY_INTERNAL_HOSTS.has(tamagoHost(url)));
  if (!recordable) return;
  // ハッシュだけの変化（ページ内アンカー）で履歴を増やさない
  if (tab.lastHistoryUrl && stripHash(tab.lastHistoryUrl) === stripHash(url)) {
    tab.lastHistoryUrl = url;
    return;
  }
  tab.lastHistoryUrl = url;
  const now = Date.now();
  const existingIndex = history.findIndex((h) => h.url === url);
  if (existingIndex >= 0) {
    const [entry] = history.splice(existingIndex, 1);
    entry.visitedAt = now;
    entry.visitCount = Math.max(1, Number(entry.visitCount) || 1) + 1;
    if (tab.title) entry.title = tab.title;
    if (tab.favicon && !tab.favicon.startsWith('data:')) entry.favicon = tab.favicon;
    history.unshift(entry);
  } else {
    history.unshift({
      id: nextDataId++,
      title: tab.title || url,
      url,
      visitedAt: now,
      visitCount: 1,
      favicon: tab.favicon && !tab.favicon.startsWith('data:') ? tab.favicon : '',
    });
    history = history.slice(0, 500);
  }
  saveHistory();
  sendDataState();
}

function updateHistoryTitle(ctx, tab) {
  if (ctx.incognito) return;
  const recordable = /^https?:/i.test(tab.url || '')
    || (isTamagoUrl(tab.url) && HISTORY_INTERNAL_HOSTS.has(tamagoHost(tab.url)));
  if (!recordable || !tab.title) return;
  // 直近の該当エントリを更新する（古い同URLの履歴を書き換えない）
  const entry = history.find((h) => h.url === tab.url);
  if (entry && entry.title !== tab.title) {
    entry.title = tab.title;
    saveHistory();
    sendDataState();
  }
}

// ---------- 外部スキーム ----------
// mailto: や steam: 等は、確認してからOS側のアプリに任せる。
async function confirmOpenExternal(ctx, url) {
  if (!ctx.win || ctx.win.isDestroyed()) return;
  // 確認ダイアログの連打で操作不能にならないよう、同時表示は1件まで。
  // 同期ダイアログだとmainプロセス全体が止まるため非同期にする。
  if (ctx.externalDialogOpen) return;
  ctx.externalDialogOpen = true;
  try {
    const result = await dialog.showMessageBox(ctx.win, {
      type: 'question',
      buttons: ['開く', 'キャンセル'],
      defaultId: 1,
      cancelId: 1,
      message: '外部アプリで開きますか？',
      detail: url,
    });
    if (result.response === 0) shell.openExternal(url).catch(() => {});
  } finally {
    ctx.externalDialogOpen = false;
  }
}

function isInternalUrl(url) {
  return /^(https?|about|chrome-extension):/i.test(url) || isTamagoUrl(url);
}

// ---------- タブ ----------
// loadURL は失敗時に reject する。握り潰さず診断ログに残す
// （再読み込み等の自己回復は did-fail-load 側で行う）。
function safeLoad(ctx, tab, url) {
  if (!tab || !tab.view || !url) return;
  tab.loading = true;
  // 遷移世代。遅れて来た失敗イベントや自動再試行が、
  // ユーザーが移動した後の画面を巻き戻さないために使う。
  tab.navGeneration = (tab.navGeneration || 0) + 1;
  const result = tab.view.webContents.loadURL(url);
  if (result && typeof result.catch === 'function') {
    result.catch((error) => {
      diag('load-url-rejected', {
        url: diagUrl(url),
        error: String(error && error.message ? error.message : error).slice(0, 200),
      });
    });
  }
}

function ensureView(ctx, tab, { loadPending = true } = {}) {
  if (tab.view) return tab.view;
  const view = new WebContentsView({
    webPreferences: {
      // tamago:// の内部ページでだけAPIを公開するpreload
      // （外部サイトでは何も公開しない。preload-internal.js 参照）
      preload: path.join(__dirname, 'preload-internal.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Chromium標準のPDFビューア（論文PDF等）を有効にする。
      // これが無いとPDFがダウンロード扱いになったり表示できなかったりする
      plugins: true,
      // シークレットはメモリ上だけのパーティション（persist: を付けない）。
      // Cookie・キャッシュ・localStorage が通常側と分離され、閉じたら消える。
      ...(ctx.partition ? { partition: ctx.partition } : {}),
      defaultFontSize: settings.fontSize,
    },
  });
  // パネルの角丸に合わせてViewの角を丸く切る（Electron 33以降）。
  // 切り欠き部分の背後は renderer 側の #content の背景で埋める。
  if (typeof view.setBorderRadius === 'function') {
    view.setBorderRadius(CONTENT_RADIUS);
  }
  tab.view = view;
  tab.sleeping = false;
  // chrome.tabs 等のAPI層にこのタブを見せる（electron-chrome-extensions）
  trackChromeExtensionTab(ctx, tab);
  tab.zoomApplied = false;
  const wc = view.webContents;
  // 休止・クローズでViewを作り直したあと、古いViewのイベントで
  // 状態を上書きしないためのガード
  const alive = () => tab.view === view && ctx.tabs.has(tab.id);

  wc.on('enter-html-full-screen', () => {
    if (alive()) enterHtmlFullscreen(ctx, tab);
  });
  wc.on('leave-html-full-screen', () => {
    if (alive()) leaveHtmlFullscreen(ctx, tab);
  });

  wc.setWindowOpenHandler(({ url: targetUrl }) => {
    // 外部サイトから tamago:// 内部ページを開かせない
    if (isTamagoUrl(targetUrl) && /^https?:/i.test(wc.getURL())) {
      return { action: 'deny' };
    }
    if (isInternalUrl(targetUrl)) {
      // window.open の連打でタブが無制限に増えないよう上限を付ける
      const now = Date.now();
      ctx.popupTimes = (ctx.popupTimes || []).filter((t) => now - t < 10000);
      if (ctx.popupTimes.length >= 10) {
        diag('popup-rate-limited', { url: diagUrl(targetUrl) });
        return { action: 'deny' };
      }
      ctx.popupTimes.push(now);
      createTab(ctx, targetUrl);
    } else if (!/^(javascript|data|file):/i.test(targetUrl)) {
      confirmOpenExternal(ctx, targetUrl);
    }
    return { action: 'deny' };
  });

  wc.on('will-navigate', (event, targetUrl) => {
    // 外部サイトから tamago:// へ遷移させない
    // （アドレスバー入力や内部ページ内のリンクは通る）
    if (isTamagoUrl(targetUrl) && /^https?:/i.test(wc.getURL())) {
      event.preventDefault();
      return;
    }
    if (isInternalUrl(targetUrl)) return;
    event.preventDefault();
    if (!/^(javascript|data|file):/i.test(targetUrl)) confirmOpenExternal(ctx, targetUrl);
  });
  // リダイレクトで外部スキームへ飛ばされる経路も塞ぐ（確認は出さない）
  wc.on('will-redirect', (event, targetUrl) => {
    // 外部サイトの302で tamago:// 内部ページへ飛ばされないようにする
    if (isTamagoUrl(targetUrl) && /^https?:/i.test(wc.getURL())) {
      event.preventDefault();
      return;
    }
    if (!isInternalUrl(targetUrl)) event.preventDefault();
  });
  // will-navigate はメインフレームだけなので、外部サイトが iframe で
  // tamago://settings 等を埋め込む経路はここで塞ぐ
  // （設定・履歴が外部ページ内に表示される／クリックジャック防止）。
  wc.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame && isTamagoUrl(event.url)) event.preventDefault();
  });

  wc.on('page-title-updated', (_event, title) => {
    if (!alive()) return;
    tab.title = title;
    if (ctx.devtools.open && tab.id === ctx.activeTabId) sendDevToolsBarInit(ctx);
    updateHistoryTitle(ctx, tab);
    sendState(ctx);
    saveSession(ctx);
  });
  wc.on('media-started-playing', () => {
    if (!alive()) return;
    tab.audible = true;
    sendState(ctx);
  });
  wc.on('media-paused', () => {
    if (!alive()) return;
    tab.audible = false;
    sendState(ctx);
  });
  wc.on('page-favicon-updated', (_event, favicons) => {
    if (!alive()) return;
    // 候補が空でも /favicon.ico フォールバックは残す
    setTabFavicons(tab, buildFaviconCandidates(favicons, wc.getURL() || tab.url));
    sendState(ctx);
    saveSession(ctx);
  });
  const onNavigate = (_event, targetUrl) => {
    if (!alive()) return;
    if (ctx.htmlFullscreenTabId === tab.id) requestExitHtmlFullscreen(ctx);
    // 別オリジンへ移ったら前のサイトのfaviconを持ち越さない。
    // 新しい候補が来るまでは /favicon.ico を仮候補にしておく。
    if (originOf(targetUrl) !== originOf(tab.url)) {
      const fallback = fallbackFaviconUrl(targetUrl);
      setTabFavicons(tab, fallback ? [fallback] : []);
      tab.pwa = null; // 前のサイトのPWA判定を持ち越さない
    }
    tab.url = targetUrl;
    tab.pendingUrl = '';
    // 元ページ以外へ移ったらリーダーの本文は捨てる（戻る／進むでは保持）
    if (tab.reader && tamagoHost(targetUrl) !== 'reader' && targetUrl !== tab.reader.url) {
      tab.reader = null;
    }
    // エラー画面以外へ移ったら、表示用の元URLは捨てる
    if (tamagoHost(targetUrl) !== 'error') tab.errorUrl = '';
    if (isStartPage(targetUrl)) {
      tab.title = '新しいタブ';
      setTabFavicons(tab, [EGG_FAVICON]);
    } else if (isTamagoUrl(targetUrl)) {
      setTabFavicons(tab, [EGG_FAVICON]);
    }
    recordHistory(ctx, tab);
    // ウェブストア判定バッジはアクティブタブのURLに追従する
    // （SPA内遷移の did-navigate-in-page もここを通る）
    if (tab.id === ctx.activeTabId) updateWebstoreBadge(ctx);
    // 遷移したらページ内検索の件数表示は無効になる
    if (tab.id === ctx.activeTabId && ctx.win && !ctx.win.isDestroyed()) {
      ctx.win.webContents.send('find:result', { active: 0, total: 0 });
    }
    sendState(ctx);
    saveSession(ctx);
  };
  wc.on('did-navigate', (event, targetUrl) => {
    // フル遷移では動画の有無は仕切り直し（新しいpreloadが報告し直す）。
    // SPA内遷移では動画が残ることがあるのでリセットしない
    tab.hasVideo = false;
    tab.pipActive = false;
    tab.audible = false;
    tab.translated = false;
    tab.translating = false;
    onNavigate(event, targetUrl);
  });
  wc.on('did-navigate-in-page', onNavigate);
  wc.on('did-start-loading', () => {
    if (!alive()) return;
    tab.loading = true;
    sendState(ctx);
  });
  wc.on('did-stop-loading', () => {
    if (!alive()) return;
    tab.loading = false;
    tab.url = wc.getURL();
    if (tab.id === ctx.activeTabId) updateWebstoreBadge(ctx);
    // linkタグが無くてイベントが来なかったサイト向けのフォールバック
    if (!tab.favicons || tab.favicons.length === 0) {
      const fallback = fallbackFaviconUrl(tab.url);
      if (fallback) setTabFavicons(tab, [fallback]);
    }
    sendState(ctx);
    saveSession(ctx);
  });
  wc.on('did-finish-load', () => {
    if (!alive()) return;
    detectPwa(ctx, tab).catch(() => {});
    injectPasskeyShim(wc); // dom-readyで入らなかった場合の保険（冪等）
    tab.internalRetryCount = 0;
    tab.crashCount = 0; // 正常に読み込めたらクラッシュ回数は数え直す
  });
  wc.on('did-fail-load', (_event, errorCode, _desc, validatedURL, isMainFrame) => {
    if (!alive()) return;
    if (!isMainFrame || errorCode === -3) return; // -3 は中止（リダイレクト等）
    tab.loading = false;
    const failedUrl = validatedURL || tab.url;
    diag('did-fail-load', { url: diagUrl(failedUrl), errorCode });
    if (isTamagoUrl(failedUrl)) {
      // 内部ページの読み込み失敗は、そのままだと真っ白で固まる。
      // 一度だけ自動で読み直し、それでもだめならエラー画面へ寄せる
      // （エラー画面自体が失敗した場合はログだけ残して止める）。
      if ((tab.internalRetryCount || 0) < 1) {
        tab.internalRetryCount = (tab.internalRetryCount || 0) + 1;
        const generation = tab.navGeneration || 0;
        setTimeout(() => {
          // 待っている間に別のページへ移動していたら巻き戻さない
          if (alive() && tab.view === view && (tab.navGeneration || 0) === generation) {
            safeLoad(ctx, tab, failedUrl);
          }
        }, 300);
      } else if (tamagoHost(failedUrl) !== 'error') {
        tab.errorUrl = '';
        tab.url = `tamago://error?url=${encodeURIComponent('tamago://' + tamagoHost(failedUrl))}&code=${errorCode}`;
        tab.title = 'ページを開けませんでした';
        safeLoad(ctx, tab, tab.url);
      }
      sendState(ctx);
      saveSession(ctx);
      return;
    }
    // ネットに繋がらない等で開けなかったら、エラー画面＋
    // タイピングゲームへの導線を出す（dino枠）。
    // アドレスバーには元のURLを表示し続ける（tab.errorUrl）。
    if (/^https?:/i.test(failedUrl) && tamagoHost(tab.url) !== 'error') {
      tab.errorUrl = failedUrl;
      tab.url = `tamago://error?url=${encodeURIComponent(failedUrl)}&code=${errorCode}`;
      tab.title = 'ページを開けませんでした';
      setTabFavicons(tab, [EGG_FAVICON]);
      safeLoad(ctx, tab, tab.url);
    } else {
      tab.url = failedUrl;
    }
    sendState(ctx);
    saveSession(ctx);
  });
  wc.on('found-in-page', (_event, result) => {
    if (!alive() || tab.id !== ctx.activeTabId || !ctx.win || ctx.win.isDestroyed()) return;
    ctx.win.webContents.send('find:result', {
      active: result.activeMatchOrdinal || 0,
      total: result.matches || 0,
    });
  });
  wc.on('context-menu', (_event, params) => {
    if (alive()) showPageContextMenu(ctx, tab, params);
  });
  wc.on('dom-ready', () => {
    if (alive()) injectPasskeyShim(wc);
    // ズームはViewごとに一度だけ。手動で変えたタブはその倍率、
    // それ以外は既定ズーム。遷移のたびに戻さない
    if (alive() && !tab.zoomApplied) {
      tab.zoomApplied = true;
      wc.setZoomFactor(tab.zoomFactor || settings.defaultZoom);
    }
    applyTabAudio(tab);
  });
  wc.on('render-process-gone', (_event, details) => {
    if (!alive()) return;
    if (ctx.htmlFullscreenTabId === tab.id) {
      requestExitHtmlFullscreen(ctx, { updateBadge: false });
    }
    // レンダラーが落ちるとViewが真っ白のまま固まる。Viewを作り直して
    // 同じURLを読み直す。短時間に繰り返し落ちる場合は止める。
    diag('render-process-gone', {
      url: diagUrl(tab.url),
      reason: details && details.reason,
      exitCode: details && details.exitCode,
    });
    tab.loading = false;
    const now = Date.now();
    tab.crashCount = now - (tab.lastCrashAt || 0) < 10000 ? (tab.crashCount || 0) + 1 : 1;
    tab.lastCrashAt = now;
    if (tab.crashCount > 3) {
      diag('render-process-gone-giving-up', { url: diagUrl(tab.url), crashCount: tab.crashCount });
      // 死んだViewを残さず、休止タブとして畳む。開き直せば読み直す。
      tab.pendingUrl = tab.url || tab.errorUrl || startPageUrl(ctx);
      tab.sleeping = true;
      if (ctx.win && !ctx.win.isDestroyed()
        && ctx.win.contentView.children.includes(view)) {
        ctx.win.contentView.removeChildView(view);
      }
      tab.view = null;
      untrackChromeExtensionTab(ctx, wc);
      destroyTabDevTools(ctx, tab);
      try { wc.close(); } catch { /* 落ちたレンダラーの後始末 */ }
      sendState(ctx);
      return;
    }
    const wasActive = tab.id === ctx.activeTabId;
    tab.pendingUrl = tab.url || tab.errorUrl || startPageUrl(ctx);
    if (ctx.win && !ctx.win.isDestroyed()
      && ctx.win.contentView.children.includes(view)) {
      ctx.win.contentView.removeChildView(view);
    }
    tab.view = null;
    untrackChromeExtensionTab(ctx, wc);
    destroyTabDevTools(ctx, tab);
    try { wc.close(); } catch { /* 落ちたレンダラーの後始末 */ }
    if (wasActive) {
      activateTab(ctx, tab.id);
    } else {
      tab.sleeping = true;
      sendState(ctx);
    }
  });
  wc.on('unresponsive', () => {
    if (alive()) diag('unresponsive', { url: diagUrl(tab.url) });
  });
  wc.on('responsive', () => {
    if (alive()) diag('responsive', { url: diagUrl(tab.url) });
  });

  attachShortcuts(ctx, wc);

  if (!loadPending) {
    // 遷移先が決まっている経路では旧URLを読み込まない（二重読み込み防止）
    tab.pendingUrl = '';
  } else if (tab.pendingUrl) {
    const url = tab.pendingUrl;
    tab.pendingUrl = '';
    tab.url = url;
    safeLoad(ctx, tab, url);
  } else if (tab.url && tab.url !== 'about:blank') {
    // Viewが無いのに読み込むURLが pending に入っていない経路があると
    // about:blank のまま真っ白になる。タブのURLを読み直す。
    diag('ensure-view-no-pending-url', { url: diagUrl(tab.url) });
    safeLoad(ctx, tab, tab.url);
  }
  return view;
}

// アクティブタブのViewを必ず画面に付け、最前面に持ってくる。
// 以前は「Viewが新規作成されたとき／別タブから切り替えたとき」だけ
// addChildView していたため、復元時に先読みされたアクティブタブ
// （Viewはあるが未アタッチ、前のタブも無い）や、同じタブの再アクティブ化で
// Viewが付かないまま真っ白になる経路があった。
function attachActiveView(ctx) {
  if (!ctx.win || ctx.win.isDestroyed()) return;
  const active = ctx.tabs.get(ctx.activeTabId);
  if (!active) return;
  ensureView(ctx, active);
  const children = ctx.win.contentView.children;
  for (const tab of ctx.tabs.values()) {
    if (tab.id !== active.id && tab.view && children.includes(tab.view)) {
      ctx.win.contentView.removeChildView(tab.view);
    }
  }
  const suggestView = ctx.addressSuggestView && !ctx.addressSuggestView.webContents.isDestroyed()
    ? ctx.addressSuggestView
    : null;
  const suggestIndex = suggestView ? children.indexOf(suggestView) : -1;
  const activeIndex = children.indexOf(active.view);
  if (activeIndex < 0) {
    if (suggestIndex >= 0) ctx.win.contentView.addChildView(active.view, suggestIndex);
    else ctx.win.contentView.addChildView(active.view);
  } else if (suggestIndex >= 0 && activeIndex > suggestIndex) {
    // 常駐している補完候補オーバーレイより前面に回っていたら、その直前へ戻す
    ctx.win.contentView.removeChildView(active.view);
    const nextSuggestIndex = ctx.win.contentView.children.indexOf(suggestView);
    ctx.win.contentView.addChildView(
      active.view,
      nextSuggestIndex >= 0 ? nextSuggestIndex : undefined,
    );
  } else if (suggestIndex < 0 && activeIndex !== children.length - 1) {
    // UI（renderer）より後ろに回っていたら最前面へ
    ctx.win.contentView.removeChildView(active.view);
    ctx.win.contentView.addChildView(active.view);
  }
  // DevTools（ドッキング）はページの直上に付け直す
  syncDevToolsView(ctx);
  layout(ctx);
  // メニュー／ポップアップの表示中ならオーバーレイを
  // 最前面に戻す（補完候補は常駐させているためここでは付け直さない）
  const overlays = [
    [ctx.sidebarOverlayView, Boolean(ctx.sidebarOverlayOpen)],
    [ctx.webstoreBadgeView, Boolean(ctx.webstoreBadgeId)],
    [ctx.extPopupCatcherView, Boolean(ctx.extPopupPath)],
    [ctx.extPopupView, Boolean(ctx.extPopupPath)],
    [ctx.translatePopupView, Boolean(ctx.translatePopupOpen)],
    [ctx.tabMenuView, ctx.tabMenuTargetId !== null],
  ];
  for (const [overlay, showing] of overlays) {
    if (showing && overlay && children.includes(overlay)
      && children[children.length - 1] !== overlay) {
      ctx.win.contentView.removeChildView(overlay);
      ctx.win.contentView.addChildView(overlay);
    }
  }
}

// サイドバーに出ているタブか（現在のワークスペースで、折りたたまれた
// グループの中ではない）。タブ切替・一括で閉じる・並び替え等は
// 隠れているタブを巻き込まないよう、この判定を通す。
function isTabVisible(ctx, tab) {
  return (tab.workspace || 0) === (ctx.workspace || 0)
    && !(tab.groupId && tab.groupCollapsed);
}

function visibleTabs(ctx) {
  return [...ctx.tabs.values()].filter((tab) => isTabVisible(ctx, tab));
}

function activateTab(ctx, id) {
  const tab = ctx.tabs.get(id);
  if (!tab || !ctx.win) return;
  // アクティブタブがサイドバーに出ていない状態を作らない。
  // ワークスペースを合わせ、折りたたまれたグループなら展開する。
  ctx.workspace = tab.workspace || 0;
  if (tab.groupId && tab.groupCollapsed) {
    for (const item of ctx.tabs.values()) {
      if (item.groupId === tab.groupId) item.groupCollapsed = false;
    }
  }
  if (ctx.htmlFullscreenTabId !== null && ctx.htmlFullscreenTabId !== id) {
    requestExitHtmlFullscreen(ctx);
  }
  const prev = ctx.tabs.get(ctx.activeTabId);
  if (prev && prev.id !== id) {
    stopFind(ctx, prev);
    prev.lastActiveAt = Date.now();
  }
  ctx.activeTabId = id;
  tab.lastActiveAt = Date.now();
  closeExtensionPopup(ctx);
  closeTranslatePopup(ctx);
  attachActiveView(ctx); // 遅延読み込み・休止タブはここで読み込む
  selectChromeExtensionTab(ctx, tab);
  updateWebstoreBadge(ctx);
  // 読み込みが始まっておらず about:blank のままなら読み直す
  const wc = tab.view && tab.view.webContents;
  if (wc && !tab.loading && !tab.pendingUrl) {
    const current = wc.getURL();
    if ((!current || current === 'about:blank') && tab.url && tab.url !== 'about:blank') {
      diag('activate-blank-view-reload', { url: diagUrl(tab.url) });
      safeLoad(ctx, tab, tab.url);
    }
  }
  sendState(ctx);
  saveSession(ctx);
}

function createTab(ctx, url, {
  activate = true, lazy = false, title = '', favicon = '', favicons = null,
  muted = false, volume = 1, pinned = false, groupId = '', groupName = '', groupCollapsed = false,
  workspace = null,
} = {}) {
  const id = nextTabId++;
  const target = url || startPageUrl(ctx);
  const tab = {
    id,
    view: null,
    title: title || '新しいタブ',
    url: target,
    favicon: '',
    favicons: [],
    loading: false,
    // 遅延読み込み（復元の非アクティブタブ）は休止タブと同じ表示にする
    sleeping: Boolean(lazy),
    pendingUrl: target,
    errorUrl: '',
    lastActiveAt: Date.now(),
    lastHistoryUrl: '',
    internalRetryCount: 0,
    zoomFactor: null, // 手動ズーム倍率（nullは既定ズーム）
    muted: Boolean(muted),
    audible: false,
    volume: normalizeVolume(volume),
    pinned: Boolean(pinned),
    groupId: String(groupId || ''),
    groupName: String(groupName || ''),
    groupCollapsed: Boolean(groupCollapsed),
    workspace: Math.max(0, Math.round(Number(workspace === null ? ctx.workspace : workspace) || 0)),
    hasVideo: false, // PiPボタンを出すかどうか（preloadが報告）
    pipActive: false,
    translated: false, // 内蔵翻訳で訳文表示中か
    reader: null, // リーダーモードの抽出済み本文 { title, html, url }
    translating: false,
    devtoolsView: null, // ドッキングDevTools用View（タブごと）
    crashCount: 0,
    lastCrashAt: 0,
  };
  if (isTamagoUrl(target) && !title) {
    const titles = {
      settings: '設定', history: '履歴', bookmarks: 'ブックマーク',
      downloads: 'ダウンロード', about: 'tamagoについて', version: 'tamagoについて',
      typing: 'タイピングゲーム', newtab: '新しいタブ', reader: 'リーダーモード',
    };
    const host = tamagoHost(target);
    tab.title = Object.hasOwn(titles, host) ? titles[host] : 'tamago';
  }
  // 復元・閉じたタブを戻すときは保存済み候補をそのまま使う。
  // 無ければ /favicon.ico を仮候補にして、読み込み後に本候補で置き換える。
  const restored = Array.isArray(favicons) && favicons.length > 0
    ? buildFaviconCandidates(favicons, target)
    : (favicon ? buildFaviconCandidates([favicon], target) : []);
  if (isTamagoUrl(target)) {
    setTabFavicons(tab, [EGG_FAVICON]);
  } else if (restored.length > 0) {
    setTabFavicons(tab, restored);
  } else {
    const fallback = fallbackFaviconUrl(target);
    if (fallback) setTabFavicons(tab, [fallback]);
  }
  ctx.tabs.set(id, tab);
  if (tab.pinned) {
    // ピン留めは同じワークスペースのピン留め群の末尾に置く
    // （複製・閉じたタブ復元でも末尾に飛ばないように）
    const tabs = [...ctx.tabs.values()].filter((item) => item !== tab);
    let insertAt = -1;
    tabs.forEach((item, index) => {
      if (item.pinned && (item.workspace || 0) === tab.workspace) insertAt = index + 1;
    });
    if (insertAt < 0) {
      const firstInWorkspace = tabs.findIndex(
        (item) => (item.workspace || 0) === tab.workspace);
      insertAt = firstInWorkspace < 0 ? tabs.length : firstInWorkspace;
    }
    tabs.splice(insertAt, 0, tab);
    ctx.tabs = new Map(tabs.map((item) => [item.id, item]));
  }

  if (activate) {
    activateTab(ctx, id);
  } else if (lazy) {
    sendState(ctx);
  } else {
    ensureView(ctx, tab);
    sendState(ctx);
  }
  saveSession(ctx);
  return tab;
}

function closeTab(ctx, id) {
  const tab = ctx.tabs.get(id);
  if (!tab || !ctx.win) return;
  const ids = [...ctx.tabs.keys()];
  const index = ids.indexOf(id);
  const visibleIndex = visibleTabs(ctx).findIndex((item) => item.id === id);
  const wasActive = id === ctx.activeTabId;

  if (ctx.htmlFullscreenTabId === id) {
    requestExitHtmlFullscreen(ctx, { updateBadge: false });
  }

  // Ctrl+Shift+T で戻せるよう覚えておく（シークレットでもメモリ上だけ）
  const closedUrl = tab.errorUrl || tab.pendingUrl || tab.url;
  if (closedUrl && !isStartPage(closedUrl)) {
    ctx.closedTabs.push({
      url: closedUrl, title: tab.title, favicons: tab.favicons || [],
      pinned: tab.pinned, groupId: tab.groupId, groupName: tab.groupName,
      groupCollapsed: tab.groupCollapsed, workspace: tab.workspace,
      muted: tab.muted, volume: tab.volume,
    });
    ctx.closedTabs = ctx.closedTabs.slice(-20);
  }

  if (wasActive && tab.view) ctx.win.contentView.removeChildView(tab.view);
  destroyTabDevTools(ctx, tab);
  ctx.tabs.delete(id);
  if (tab.view) {
    const view = tab.view;
    tab.view = null;
    untrackChromeExtensionTab(ctx, view.webContents);
    view.webContents.close();
  }

  if (ctx.tabs.size === 0) {
    ctx.activeTabId = null;
    createTab(ctx, startPageUrl(ctx));
    return;
  }
  if (wasActive) {
    // 後継は表示中のタブから選ぶ。表示中が無ければ同じワークスペース、
    // それも無ければ残りの先頭（activateTab がワークスペースを合わせる）
    const remainingVisible = visibleTabs(ctx);
    const remaining = [...ctx.tabs.values()];
    const sameWorkspace = remaining.filter(
      (item) => (item.workspace || 0) === (ctx.workspace || 0));
    const next = remainingVisible.length > 0
      ? remainingVisible[Math.min(Math.max(visibleIndex, 0), remainingVisible.length - 1)]
      : (sameWorkspace[0] || remaining[Math.min(index, remaining.length - 1)]);
    ctx.activeTabId = null;
    activateTab(ctx, next.id);
  } else {
    sendState(ctx);
    saveSession(ctx);
  }
}

// ドラッグによる並び替え。タブの並びはMapの挿入順そのものなので、
// 指定位置へ移した順でMapを組み替える。セッション保存もこの順になる。
function reorderTab(ctx, id, toIndex) {
  // toIndex はサイドバー表示中のタブの中での位置。隠れたタブ
  // （他ワークスペース／折りたたみグループ）の相対順は変えない。
  const moved = ctx.tabs.get(id);
  if (!moved || !isTabVisible(ctx, moved)) return;
  const visible = visibleTabs(ctx);
  const fromIndex = visible.findIndex((tab) => tab.id === id);
  const target = Math.max(0, Math.min(visible.length - 1, Math.round(Number(toIndex) || 0)));
  if (target === fromIndex) return;
  const tabs = [...ctx.tabs.values()].filter((tab) => tab !== moved);
  const visibleWithout = visible.filter((tab) => tab !== moved);
  const reference = visibleWithout[target] || null;
  if (reference) {
    tabs.splice(tabs.indexOf(reference), 0, moved);
  } else if (visibleWithout.length > 0) {
    const last = visibleWithout[visibleWithout.length - 1];
    tabs.splice(tabs.indexOf(last) + 1, 0, moved);
  } else {
    tabs.push(moved);
  }
  ctx.tabs = new Map(tabs.map((tab) => [tab.id, tab]));
  sendState(ctx);
  saveSession(ctx);
}

function setTabMuted(ctx, tab, muted) {
  tab.muted = Boolean(muted);
  applyTabAudio(tab);
  sendState(ctx);
  saveSession(ctx);
}

function setTabVolume(ctx, tab, volume) {
  tab.volume = normalizeVolume(volume);
  if (tab.volume === 0) tab.muted = true;
  else tab.muted = false; // 音量を上げたらミュートも解除する
  applyTabAudio(tab);
  sendState(ctx);
  saveSession(ctx);
}

function toggleTabPinned(ctx, tab) {
  tab.pinned = !tab.pinned;
  const tabs = [...ctx.tabs.values()].filter((item) => item !== tab);
  const pinnedCount = tabs.filter((item) => item.pinned).length;
  tabs.splice(tab.pinned ? pinnedCount : pinnedCount, 0, tab);
  ctx.tabs = new Map(tabs.map((item) => [item.id, item]));
  sendState(ctx);
  saveSession(ctx);
}

function groupTab(ctx, tab, name = '') {
  if (!tab.groupId) {
    tab.groupId = `group-${Date.now()}-${tab.id}`;
    tab.groupName = String(name || 'グループ').slice(0, 40);
  } else if (name) {
    tab.groupName = String(name).slice(0, 40);
  }
  sendState(ctx);
  saveSession(ctx);
}

function ungroupTab(ctx, tab) {
  tab.groupId = '';
  tab.groupName = '';
  tab.groupCollapsed = false;
  sendState(ctx);
  saveSession(ctx);
}

function toggleTabGroup(ctx, tab) {
  if (!tab.groupId) return;
  const collapsed = !tab.groupCollapsed;
  for (const item of ctx.tabs.values()) {
    if (item.groupId === tab.groupId) item.groupCollapsed = collapsed;
  }
  if (collapsed) {
    // アクティブタブを隠す場合は、表示中の別タブへ移る
    // （表示中が他に無ければそのまま。activateTab で展開し直さない）
    const active = ctx.tabs.get(ctx.activeTabId);
    if (active && !isTabVisible(ctx, active)) {
      const next = visibleTabs(ctx)[0];
      if (next) {
        activateTab(ctx, next.id);
        return;
      }
    }
  }
  sendState(ctx);
  saveSession(ctx);
}

function cycleTab(ctx, delta) {
  const ids = visibleTabs(ctx).map((tab) => tab.id);
  if (ids.length < 1) return;
  const index = ids.indexOf(ctx.activeTabId);
  if (index < 0) {
    activateTab(ctx, delta < 0 ? ids[ids.length - 1] : ids[0]);
    return;
  }
  if (ids.length < 2) return;
  activateTab(ctx, ids[(index + delta + ids.length) % ids.length]);
}

// アクティブタブを指定URLへ遷移させる。外部スキームは確認してOSへ。
function navigateActive(ctx, url) {
  const active = ctx.tabs.get(ctx.activeTabId);
  if (!active || !url) return;
  if (!isInternalUrl(url) && !/^(file|data):/i.test(url)) {
    confirmOpenExternal(ctx, url);
    return;
  }
  ensureView(ctx, active, { loadPending: false });
  active.pendingUrl = '';
  active.errorUrl = '';
  safeLoad(ctx, active, url);
}

function openUrl(ctx, url, { newTab = false } = {}) {
  if (!isOpenableUrl(url)) return;
  if (newTab || ctx.activeTabId === null) {
    createTab(ctx, url);
    return;
  }
  navigateActive(ctx, url);
}

// ---------- タブ休止 ----------
// 一定時間見ていない非アクティブタブのViewを破棄してメモリを空ける。
// URLとタイトルだけ残し、開いたときに読み直す（復元の遅延読み込みと同じ形）。
function sleepTab(ctx, tab) {
  if (!tab.view || tab.id === ctx.activeTabId) return;
  if (tab.loading) return;
  if (tab.view.webContents.isCurrentlyAudible()) return; // 音が鳴っているタブは休ませない
  if (tab.pipActive) return; // PiP表示中のタブも休ませない
  if (tab.view.webContents.isDevToolsOpened()) return; // DevTools表示中も休ませない
  tab.pendingUrl = tab.url;
  tab.hasVideo = false;
  tab.pipActive = false;
  tab.sleeping = true;
  const view = tab.view;
  tab.view = null;
  untrackChromeExtensionTab(ctx, view.webContents);
  view.webContents.close();
  sendState(ctx);
}

function checkTabSleep() {
  const minutes = settings.tabSleepMinutes;
  if (!minutes) return;
  const limit = minutes * 60 * 1000;
  const now = Date.now();
  for (const ctx of windows) {
    for (const tab of ctx.tabs.values()) {
      if (tab.view && tab.id !== ctx.activeTabId && now - tab.lastActiveAt > limit) {
        sleepTab(ctx, tab);
      }
    }
  }
}

// ---------- ズーム ----------
// 既定ズーム設定と同じ50〜200%に揃える。手動で変えた倍率はタブごとに
// 覚えておき、休止から復帰したときもその倍率で表示する。
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2;

function setTabZoom(ctx, tab, factor) {
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  const clamped = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, factor));
  // 既定値に戻ったら手動指定は解除する
  tab.zoomFactor = Math.abs(clamped - settings.defaultZoom) < 0.001 ? null : clamped;
  tab.view.webContents.setZoomFactor(clamped);
  if (ctx.win && !ctx.win.isDestroyed()) {
    ctx.win.webContents.send('ui:zoom', {
      percent: Math.round(clamped * 100),
      defaultPercent: Math.round(settings.defaultZoom * 100),
      isDefault: tab.zoomFactor === null,
    });
  }
}

// ---------- ピクチャーインピクチャー ----------
// トップバーのPiPボタン／Alt+Pから、再生中（なければ一番大きい）動画を
// PiP表示する。iframe内の動画にも届くよう全フレームで試す。
// executeJavaScriptの第2引数でユーザー操作として実行する
// （requestPictureInPictureはユーザー操作が要る）。
async function togglePictureInPicture(ctx) {
  const active = ctx.tabs.get(ctx.activeTabId);
  if (!active || !active.view || active.view.webContents.isDestroyed()) return;
  const wc = active.view.webContents;
  const frames = wc.mainFrame ? wc.mainFrame.framesInSubtree : [wc.mainFrame];
  let result = 'none';
  for (const frame of frames) {
    if (!frame) continue;
    try {
      result = await frame.executeJavaScript(PIP_TOGGLE_SOURCE, true);
    } catch {
      result = 'error:execute';
    }
    if (result === 'entered' || result === 'exited') break;
  }
  if (result === 'entered' || result === 'exited') {
    active.pipActive = result === 'entered';
    sendState(ctx);
  } else if (ctx.win && !ctx.win.isDestroyed()) {
    ctx.win.webContents.send('ui:toast',
      result === 'none' ? '再生できる動画が見つかりませんでした' : 'PiP表示できませんでした');
  }
}

// ---------- ショートカット ----------
// ブックマーク管理画面でキー入力をキャプチャ中のWebContents。
// キャプチャ中は既存ショートカットも含めて発火させず、ページ側の
// keydown にそのまま渡す（割り当て済みキーや Ctrl+T を押した瞬間に
// 遷移してしまい、キャプチャできない事故を防ぐ）。
const bookmarkShortcutCaptureWcIds = new Set();

function attachShortcuts(ctx, wc) {
  // キャプチャ中に遷移・破棄されたら抑制を残さない
  wc.on('did-navigate', () => bookmarkShortcutCaptureWcIds.delete(wc.id));
  wc.once('destroyed', () => bookmarkShortcutCaptureWcIds.delete(wc.id));
  // before-input-event はキーボード専用（ホイールは来ない）。
  // Ctrl+ホイールズームはタブ用preloadが拾って 'tab:wheel-zoom' で来る
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (bookmarkShortcutCaptureWcIds.has(wc.id)) return;
    const mod = input.control || input.meta;
    const key = (input.key || '').toLowerCase();
    const sendUi = (channel, arg) => {
      if (ctx.win && !ctx.win.isDestroyed()) ctx.win.webContents.send(channel, arg);
    };
    const leaveFullscreenForUi = () => {
      if (ctx.htmlFullscreenTabId !== null) requestExitHtmlFullscreen(ctx);
    };
    const activeTab = () => ctx.tabs.get(ctx.activeTabId);
    // PDFビューア表示中は、検索とズームをビューア側の操作に譲る
    // （tamagoの検索バー／ページズームより、論文内の検索・拡大が自然なため）
    const isPdfTabSource = () => {
      const active = activeTab();
      return Boolean(active && active.view && active.view.webContents === wc
        && isPdfUrl(active.url));
    };

    if (mod && input.shift && key === 's') {
      event.preventDefault();
      savePageCapture(ctx, activeTab(), 'screenshot');
    } else if (mod && !input.shift && key === 'p') {
      event.preventDefault();
      savePageCapture(ctx, activeTab(), 'pdf');
    } else if (mod && input.shift && key === 'n') {
      event.preventDefault();
      createWindow({ incognito: true });
    } else if (mod && input.shift && key === 't') {
      event.preventDefault();
      const closed = ctx.closedTabs.pop();
      if (closed) {
        createTab(ctx, closed.url, {
          title: closed.title, favicons: closed.favicons,
          pinned: closed.pinned, groupId: closed.groupId,
          groupName: closed.groupName, groupCollapsed: closed.groupCollapsed,
          workspace: closed.workspace, muted: closed.muted, volume: closed.volume,
        });
      }
    } else if (mod && key === 'n') {
      event.preventDefault();
      createWindow({});
    } else if (mod && key === 't') {
      event.preventDefault();
      createTab(ctx, startPageUrl(ctx));
    } else if (mod && key === 'w') {
      event.preventDefault();
      if (ctx.activeTabId !== null) closeTab(ctx, ctx.activeTabId);
    } else if (mod && key === 'l') {
      event.preventDefault();
      leaveFullscreenForUi();
      sendUi('ui:focus-address');
    } else if (mod && key === 'f' && !isPdfTabSource()) {
      event.preventDefault();
      leaveFullscreenForUi();
      sendUi('ui:focus-find');
    } else if (key === 'f11') {
      event.preventDefault();
      toggleWindowFullscreen(ctx);
    } else if (mod && key === 'd') {
      event.preventDefault();
      leaveFullscreenForUi();
      // ブックマークできないページ（新しいタブ等）ではパネルも開かない
      if (toggleCurrentBookmark(ctx)) sendUi('ui:open-panel', 'bookmarks');
    } else if (mod && key === 'h') {
      event.preventDefault();
      leaveFullscreenForUi();
      sendUi('ui:toggle-panel', 'history');
    } else if (mod && key === 'j') {
      event.preventDefault();
      leaveFullscreenForUi();
      sendUi('ui:toggle-panel', 'downloads');
    } else if ((mod && (key === 'r' || key === 'f5'))
      || (key === 'f5' && !input.shift && !input.alt)) {
      event.preventDefault();
      const active = activeTab();
      if (active) {
        ensureView(ctx, active);
        // エラー画面では元のURLを読み直す
        if (active.errorUrl) safeLoad(ctx, active, active.errorUrl);
        else active.view.webContents.reload();
      }
    } else if (mod && (key === '+' || key === '=' || key === ';') && !isPdfTabSource()) {
      event.preventDefault();
      const active = activeTab();
      if (active && active.view) {
        active.zoomSnapped = false;
        setTabZoom(ctx, active, active.view.webContents.getZoomFactor() + 0.1);
      }
    } else if (mod && key === '-' && !isPdfTabSource()) {
      event.preventDefault();
      const active = activeTab();
      if (active && active.view) {
        active.zoomSnapped = false;
        setTabZoom(ctx, active, active.view.webContents.getZoomFactor() - 0.1);
      }
    } else if (mod && key === '0' && !isPdfTabSource()) {
      event.preventDefault();
      const active = activeTab();
      if (active && active.view) { active.zoomSnapped = false; setTabZoom(ctx, active, settings.defaultZoom); }
    } else if (input.control && key === 'tab') {
      event.preventDefault();
      cycleTab(ctx, input.shift ? -1 : 1);
    } else if (mod && input.shift && (key === 'pageup' || key === 'pagedown')) {
      event.preventDefault();
      switchWorkspace(ctx, key === 'pageup' ? -1 : 1);
    } else if (mod && /^[1-9]$/.test(key)) {
      event.preventDefault();
      const ids = visibleTabs(ctx).map((tab) => tab.id);
      const target = key === '9' ? ids[ids.length - 1] : ids[Number(key) - 1];
      if (target !== undefined) activateTab(ctx, target);
    } else if (key === 'f12' || (mod && input.shift && key === 'i')) {
      event.preventDefault();
      leaveFullscreenForUi();
      toggleDevTools(ctx, activeTab());
    } else if (input.alt && !mod && key === 'p') {
      event.preventDefault();
      togglePictureInPicture(ctx);
    } else if (input.alt && key === 'arrowleft') {
      event.preventDefault();
      const active = activeTab();
      if (active && active.view) goBack(active.view.webContents);
    } else if (input.alt && key === 'arrowright') {
      event.preventDefault();
      const active = activeTab();
      if (active && active.view) goForward(active.view.webContents);
    } else if (!ctx.incognito && !input.isAutoRepeat && !input.isComposing) {
      // ブックマークに割り当てたキー。既存ショートカットと衝突する組み合わせは
      // 割り当て自体を禁止しているので、ここは最後でよい。
      // シークレットでは発火させない。開き方はブックマークの通常クリックと
      // 同じ「今のタブで開く」（Ctrl+クリックの新規タブではない）。
      const shortcut = formatBookmarkShortcut(input);
      const bookmark = shortcut
        ? bookmarks.find((b) => b.shortcut === shortcut)
        : null;
      if (bookmark) {
        event.preventDefault();
        leaveFullscreenForUi();
        openUrl(ctx, bookmark.url);
      }
    }
  });
}

// ブックマークへショートカットを割り当てる／解除する（combo が null で解除）。
// 重複・既存キーとの衝突・修飾キー不足は理由付きで弾く。
function setBookmarkShortcut(id, combo) {
  const bookmark = bookmarks.find((b) => b.id === id);
  if (!bookmark) return { ok: false, reason: 'not-found' };
  const result = validateBookmarkShortcut(combo, bookmarks, bookmark.id);
  if (!result.ok) return result;
  if (result.shortcut) bookmark.shortcut = result.shortcut;
  else delete bookmark.shortcut;
  saveBookmarks();
  sendDataState(true);
  return { ok: true, shortcut: result.shortcut };
}

// ---------- ブックマーク ----------
function toggleCurrentBookmark(ctx) {
  const active = ctx.tabs.get(ctx.activeTabId);
  if (!active) return false;
  const url = active.errorUrl || active.pendingUrl || active.url;
  if (!url || isStartPage(url) || tamagoHost(url) === 'error' || !isOpenableUrl(url)) return false;
  const index = bookmarks.findIndex((b) => b.url === url);
  if (index >= 0) {
    bookmarks.splice(index, 1);
  } else {
    bookmarks.unshift({
      id: nextDataId++,
      title: active.title || url,
      url,
      createdAt: Date.now(),
      favicon: active.favicon && !active.favicon.startsWith('data:') ? active.favicon : '',
    });
  }
  saveBookmarks();
  sendDataState(true);
  return true;
}

// ---------- ダウンロード ----------
function downloadDirectory() {
  const dir = settings.downloadDir && settings.downloadDir.trim()
    ? settings.downloadDir.trim()
    : app.getPath('downloads');
  try {
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  } catch {
    return app.getPath('downloads');
  }
}

// ダウンロード中の保存先。存在チェックだけだと、同名を同時に落としたとき
// まだファイルが出来ていない間は同じパスが選ばれて上書き競合する。
const reservedDownloadPaths = new Set();

function sanitizeDownloadFilename(filename) {
  let name = path.basename(String(filename || 'download'))
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/, ''); // Windows は末尾のドット・空白を落とす
  if (!name) name = 'download';
  const ext = path.extname(name);
  let base = path.basename(name, ext);
  // Windows の予約デバイス名は使えない
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base)) base += '_';
  // 255文字上限に収める（拡張子は残す）
  if (base.length + ext.length > 200) {
    base = base.slice(0, Math.max(1, 200 - ext.length));
  }
  return base + ext;
}

function uniquePathInDirectory(dir, filename) {
  const safeName = sanitizeDownloadFilename(filename);
  const ext = path.extname(safeName);
  const base = path.basename(safeName, ext);
  let candidate = path.join(dir, safeName);
  let counter = 1;
  while (fs.existsSync(candidate) || reservedDownloadPaths.has(candidate)) {
    candidate = path.join(dir, `${base} (${counter})${ext}`);
    counter += 1;
  }
  reservedDownloadPaths.add(candidate);
  return candidate;
}

// 保存ダイアログでユーザーが選んだパスをそのまま使う（既存ファイルへの
// 上書き確認はダイアログ側で済んでいるので、勝手に (1) を付けない）。
// ただし進行中のダウンロードが同じパスを予約している場合だけずらす。
function reserveChosenPath(savePath) {
  if (reservedDownloadPaths.has(savePath)) {
    return uniquePathInDirectory(path.dirname(savePath), path.basename(savePath));
  }
  reservedDownloadPaths.add(savePath);
  return savePath;
}

function uniqueDownloadPath(filename) {
  return uniquePathInDirectory(downloadDirectory(), filename);
}

// ---------- スクリーンショット／PDF保存 ----------
// 保存先はダウンロードフォルダ設定に従う。ファイル名設定がオンなら
// ダウンロードと同じく保存ダイアログを出す。記録もダウンロードと
// 同じ扱い（シークレットではメモリ上だけ、ファイル自体は保存される）。
function chooseCapturePath(ctx, filename, kind) {
  if (settings.downloadAskFilename && ctx && ctx.win && !ctx.win.isDestroyed()) {
    const chosen = dialog.showSaveDialogSync(ctx.win, {
      title: kind === 'pdf' ? 'PDFとして保存' : 'スクリーンショットを保存',
      defaultPath: path.join(downloadDirectory(), sanitizeDownloadFilename(filename)),
      buttonLabel: '保存',
      filters: kind === 'pdf'
        ? [{ name: 'PDF', extensions: ['pdf'] }]
        : [{ name: 'PNG画像', extensions: ['png'] }],
    });
    if (!chosen) return null;
    const ext = kind === 'pdf' ? '.pdf' : '.png';
    let savePath = chosen;
    if (path.extname(path.basename(savePath)).toLowerCase() !== ext) {
      savePath += ext;
    }
    const dir = path.dirname(savePath);
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      return uniqueDownloadPath(filename);
    }
    return reserveChosenPath(savePath);
  }
  return uniqueDownloadPath(filename);
}

function recordCaptureDownload(ctx, tab, savePath, size) {
  const entry = {
    id: nextDataId++,
    filename: path.basename(savePath),
    path: savePath,
    url: (() => {
      try {
        const u = new URL(tab && tab.url ? tab.url : '');
        return /^https?:$/i.test(u.protocol) ? u.origin + u.pathname : '';
      } catch {
        return '';
      }
    })(),
    total: size,
    received: size,
    state: 'completed',
    finished: true,
    startedAt: Date.now(),
    windowId: ctx ? ctx.id : null,
  };
  const list = ctx && ctx.incognito ? ctx.downloads : downloads;
  list.unshift(entry);
  if (!(ctx && ctx.incognito)) saveDownloads();
  sendDataState(true);
}

async function savePageCapture(ctx, tab, kind) {
  if (!ctx || !tab || tab.capturing) return;
  ensureView(ctx, tab);
  const wc = tab.view && tab.view.webContents;
  if (!wc || wc.isDestroyed()) return;
  const filename = kind === 'pdf'
    ? pdfFilename(tab.title)
    : screenshotFilename(tab.title);
  const savePath = chooseCapturePath(ctx, filename, kind);
  if (!savePath) return; // 保存ダイアログでキャンセル
  tab.capturing = true;
  let writeStarted = false;
  try {
    let buffer;
    if (kind === 'pdf') {
      buffer = await wc.printToPDF({
        printBackground: true,
        preferCSSPageSize: true,
      });
    } else {
      const image = await wc.capturePage();
      buffer = image.toPNG();
    }
    if (!buffer || buffer.length === 0) throw new Error('empty capture');
    writeStarted = true;
    await fs.promises.writeFile(savePath, buffer);
    recordCaptureDownload(ctx, tab, savePath, buffer.length);
  } catch (error) {
    diag('page-capture-failed', {
      kind,
      error: String(error && error.message ? error.message : error).slice(0, 200),
    });
    // 上書き先に選ばれた既存ファイルを、生成失敗で消さない
    if (writeStarted) {
      try { await fs.promises.unlink(savePath); } catch { /* 部分ファイルが無ければよい */ }
    }
    toast(ctx, kind === 'pdf' ? 'PDFとして保存できませんでした' : 'スクリーンショットを保存できませんでした');
  } finally {
    tab.capturing = false;
    reservedDownloadPaths.delete(savePath);
  }
}

function captureMenuItems(ctx, tab) {
  if (!tab) return [];
  return [
    {
      label: 'スクリーンショットを保存',
      click: () => { savePageCapture(ctx, tab, 'screenshot'); },
    },
    {
      label: 'PDFとして保存',
      click: () => { savePageCapture(ctx, tab, 'pdf'); },
    },
  ];
}

// ---------- PWA（アプリとして追加） ----------
// manifest を読んでインストール可能か判定し、デスクトップ／スタート
// メニューにショートカットを作る。ショートカットは tamago --app=<id>
// で起動し、タブバーの無い専用ウィンドウで start_url を開く。
// シークレットでは検出も追加もしない。
const pwaManifestCache = new Map(); // manifestUrl -> { at, app }
const pwaAppWindows = new Map(); // id -> BrowserWindow
// 専用ウィンドウのChrome風タイトルバーとページViewの状態。
// BrowserWindow -> state（setupPwaTitlebar 参照）。疑似最大化の
// 状態（pseudoMaximized 等）もここに持ち、通常ウィンドウと
// 同じ仕組み（toggleMaximize 等）を layoutWindow /
// notifyMaximized フック経由で使う。
const pwaTitlebars = new Map();

// セッション経由で取る（User-Agent は tamago のまま、ログイン状態も共有）
function fetchPwaResource(ses, url, timeoutMs = 10000) {
  const fetchFn = ses && typeof ses.fetch === 'function'
    ? (u) => ses.fetch(u)
    : (u) => fetch(u);
  return Promise.race([
    fetchFn(url),
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error('timeout')), timeoutMs);
    }),
  ]);
}

async function detectPwa(ctx, tab) {
  if (!ctx || ctx.incognito || !tab || !tab.view) return;
  const wc = tab.view.webContents;
  if (!wc || wc.isDestroyed()) return;
  const pageUrl = wc.getURL();
  if (!isSecurePageUrl(pageUrl)) {
    if (tab.pwa) { tab.pwa = null; sendState(ctx); }
    return;
  }
  let manifestUrl = '';
  try {
    manifestUrl = await wc.executeJavaScript(
      '(() => { const l = document.querySelector(\'link[rel~="manifest"]\'); return l ? l.href : \'\'; })()',
      true,
    );
  } catch {
    return; // 遷移直後等
  }
  if (!manifestUrl || !isSecurePageUrl(manifestUrl)) {
    if (tab.pwa) { tab.pwa = null; sendState(ctx); }
    return;
  }
  const cached = pwaManifestCache.get(manifestUrl);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) {
    tab.pwa = cached.app;
    sendState(ctx);
    return;
  }
  let appInfo = null;
  try {
    const response = await fetchPwaResource(ctx.session, manifestUrl, 10000);
    if (response.ok) {
      const text = await response.text();
      if (text.length <= 512 * 1024) {
        appInfo = parseManifest(JSON.parse(text), manifestUrl, pageUrl);
      }
    }
  } catch {
    appInfo = null;
  }
  pwaManifestCache.set(manifestUrl, { at: Date.now(), app: appInfo });
  // 取得中に別ページへ移っていたら古い判定を付けない
  if (!tab.view || tab.view.webContents !== wc || wc.isDestroyed()
    || originOf(wc.getURL()) !== originOf(pageUrl)) return;
  tab.pwa = appInfo;
  sendState(ctx);
}

function pwaMenuItems(ctx, tab) {
  if (!ctx || ctx.incognito || !tab || !tab.pwa) return [];
  const installed = pwaApps.some((entry) => entry.id === appIdFor(tab.pwa));
  return [{
    label: installed
      ? `「${tab.pwa.shortName}」をアプリとして開く`
      : `「${tab.pwa.shortName}」をアプリとして追加`,
    click: () => { installPwa(ctx, tab).catch(() => {}); },
  }];
}

function pwaIconDir() {
  return path.join(app.getPath('userData'), 'pwa-icons');
}

async function downloadPwaIcon(ctx, appInfo, id) {
  const response = await fetchPwaResource(ctx && ctx.session, appInfo.iconUrl, 15000);
  if (!response.ok) throw new Error(`icon ${response.status}`);
  const length = Number(response.headers.get('content-length')) || 0;
  if (length > 2 * 1024 * 1024) throw new Error('icon too large');
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length === 0 || buffer.length > 2 * 1024 * 1024) {
    throw new Error('icon size');
  }
  const dir = pwaIconDir();
  fs.mkdirSync(dir, { recursive: true });
  const ico = icoFromPng(buffer, appInfo.iconSize || 256);
  if (ico) {
    // Windows の .lnk 用に .ico、Linux / ウィンドウ用に .png の両方を置く
    fs.writeFileSync(path.join(dir, `${id}.png`), buffer);
    fs.writeFileSync(path.join(dir, `${id}.ico`), ico);
    return `${id}.png`;
  }
  const type = String(response.headers.get('content-type') || '').toLowerCase();
  const ext = type.includes('jpeg') ? 'jpg'
    : type.includes('webp') ? 'webp'
      : type.includes('svg') ? 'svg' : '';
  if (!ext) throw new Error('icon type');
  const file = `${id}.${ext}`;
  fs.writeFileSync(path.join(dir, file), buffer);
  return file;
}

function pwaLaunchArgs(id) {
  return app.isPackaged ? [`--app=${id}`] : [app.getAppPath(), `--app=${id}`];
}

function quoteArg(arg) {
  return /[\s"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

// ショートカットを作って、作ったパスの一覧を返す。
// 名前は sanitizeAppName 済み、置き場所は既知のフォルダだけ。
function createPwaShortcuts(entry) {
  const name = sanitizeAppName(entry.shortName || entry.name);
  const args = pwaLaunchArgs(entry.id);
  const iconPath = entry.iconFile ? path.join(pwaIconDir(), entry.iconFile) : '';
  const created = [];
  if (process.platform === 'win32') {
    const icoPath = path.join(pwaIconDir(), `${entry.id}.ico`);
    const dirs = [app.getPath('desktop')];
    try {
      dirs.push(path.join(
        app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs',
      ));
    } catch { /* appData が取れない環境ではデスクトップだけ */ }
    for (const dir of dirs) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        const linkPath = path.join(dir, `${name}.lnk`);
        const ok = shell.writeShortcutLink(linkPath, {
          target: process.execPath,
          args: args.map(quoteArg).join(' '),
          description: `${entry.name}（tamago）`,
          ...(fs.existsSync(icoPath) ? { icon: icoPath, iconIndex: 0 } : {}),
          appUserModelId: `io.github.iamthe000.tamago.pwa.${entry.id}`,
        });
        if (ok) created.push(linkPath);
      } catch { /* 片方失敗してももう片方は残す */ }
    }
    return created;
  }
  if (process.platform === 'darwin') {
    // ~/Applications に最小の .app バンドルを作る（アイコンは未対応）。
    // 実機未確認のため、失敗しても追加自体は成立させる。
    try {
      const bundle = path.join(app.getPath('home'), 'Applications', `${name}.app`);
      const macosDir = path.join(bundle, 'Contents', 'MacOS');
      fs.mkdirSync(macosDir, { recursive: true });
      const plistName = name.replace(/[<>&]/g, '');
      fs.writeFileSync(path.join(bundle, 'Contents', 'Info.plist'), [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0"><dict>',
        `<key>CFBundleName</key><string>${plistName}</string>`,
        `<key>CFBundleIdentifier</key><string>io.github.iamthe000.tamago.pwa.${entry.id}</string>`,
        '<key>CFBundleExecutable</key><string>run</string>',
        '<key>CFBundlePackageType</key><string>APPL</string>',
        '</dict></plist>',
        '',
      ].join('\n'));
      const script = `#!/bin/sh\nexec ${[process.execPath, ...args].map(quoteArg).join(' ')}\n`;
      const runPath = path.join(macosDir, 'run');
      fs.writeFileSync(runPath, script, { mode: 0o755 });
      created.push(bundle);
    } catch { /* 上記コメント参照 */ }
    return created;
  }
  // Linux: アプリ一覧（~/.local/share/applications）とデスクトップ
  const content = desktopEntryContent({
    name,
    execPath: process.execPath,
    args,
    iconPath: fs.existsSync(iconPath) ? iconPath : '',
    comment: `${entry.name}（tamago）`,
  });
  const targets = [
    path.join(app.getPath('home'), '.local', 'share', 'applications', `tamago-pwa-${entry.id}.desktop`),
  ];
  try {
    const desktop = app.getPath('desktop');
    if (desktop && fs.existsSync(desktop)) {
      targets.push(path.join(desktop, `${name}.desktop`));
    }
  } catch { /* デスクトップが無い環境 */ }
  for (const target of targets) {
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, { mode: 0o755 });
      created.push(target);
    } catch { /* 片方失敗しても続行 */ }
  }
  return created;
}

async function installPwa(ctx, tab) {
  if (!ctx || ctx.incognito || !tab || !tab.pwa) return;
  const appInfo = tab.pwa;
  const id = appIdFor(appInfo);
  const existing = pwaApps.find((entry) => entry.id === id);
  if (existing) {
    openPwaApp(existing.id);
    return;
  }
  const choice = dialog.showMessageBoxSync(ctx.win, {
    type: 'question',
    title: 'アプリとして追加',
    message: `「${appInfo.name}」をアプリとして追加しますか？`,
    detail: `${appInfo.startUrl}\nデスクトップ／スタートメニューにショートカットを作り、`
      + 'tamagoの専用ウィンドウで開きます。',
    buttons: ['追加', 'キャンセル'],
    defaultId: 0,
    cancelId: 1,
  });
  if (choice !== 0) return;
  let iconFile = '';
  try {
    iconFile = await downloadPwaIcon(ctx, appInfo, id);
  } catch (error) {
    diag('pwa-icon-failed', {
      error: String(error && error.message ? error.message : error).slice(0, 200),
    });
  }
  const entry = {
    id,
    name: appInfo.name,
    shortName: appInfo.shortName,
    startUrl: appInfo.startUrl,
    scope: appInfo.scope,
    display: appInfo.display,
    themeColor: appInfo.themeColor,
    backgroundColor: appInfo.backgroundColor,
    manifestUrl: appInfo.manifestUrl,
    iconFile,
    shortcuts: [],
    createdAt: Date.now(),
  };
  entry.shortcuts = createPwaShortcuts(entry);
  pwaApps = [entry, ...pwaApps.filter((e) => e.id !== id)];
  savePwaApps();
  sendDataState(true);
  for (const c of windows) sendState(c);
  toast(ctx, entry.shortcuts.length > 0
    ? `「${entry.shortName}」をアプリとして追加しました`
    : `「${entry.shortName}」を追加しました（ショートカットは作れませんでした）`);
}

function removePwaApp(id) {
  const entry = pwaApps.find((e) => e.id === id);
  if (!entry) return;
  const home = app.getPath('home');
  for (const shortcut of entry.shortcuts || []) {
    // 保存データが細工されていても、ホーム配下のショートカット以外は消さない
    const resolved = path.resolve(shortcut);
    if (!resolved.startsWith(path.resolve(home) + path.sep)) continue;
    if (!/\.(lnk|desktop|app)$/i.test(resolved)) continue;
    try {
      fs.rmSync(resolved, { recursive: true, force: true });
    } catch { /* 既に消えていればよい */ }
  }
  if (entry.iconFile) {
    for (const file of [entry.iconFile, `${entry.id}.ico`, `${entry.id}.png`]) {
      try { fs.unlinkSync(path.join(pwaIconDir(), path.basename(file))); } catch { /* 無ければよい */ }
    }
  }
  pwaApps = pwaApps.filter((e) => e.id !== id);
  savePwaApps();
  sendDataState(true);
  for (const c of windows) sendState(c);
}

// 通常（非シークレット）のtamagoウィンドウの新しいタブで開き、前面化する。
// 開いていなければ通常ウィンドウを新規作成する。専用ウィンドウは閉じない。
function openUrlInNormalWindow(url) {
  if (!isPwaOpenableUrl(url)) return false;
  const candidates = [...windows].filter(
    (c) => c.win && !c.win.isDestroyed() && !c.incognito,
  );
  const ctx = candidates.find((c) => c.win.isFocused()) || candidates[0];
  if (ctx) {
    if (ctx.win.isMinimized()) ctx.win.restore();
    createTab(ctx, url);
    ctx.win.focus();
  } else {
    createWindow({ initialUrls: [url] });
  }
  return true;
}

// 専用ウィンドウのChrome風タイトルバー。フレームレスにして、
// 上端にタイトルバーView（左に現在ページのオリジン、右に三点
// メニューと最小化・最大化／復元・閉じる）、その下にページViewを
// 置く。背景は manifest の theme_color（無ければtamagoの背景色）、
// 文字色は読める方を pwaTitlebarColors が選ぶ。
// メニューを開いたときだけタイトルバーViewを全面に広げて
// 外側クリックを受ける（ページの位置は変えず、メニューが重なる）。
// メニューは外側クリック・Esc・遷移・ウィンドウ／タイトルバーの
// blurで閉じる。フルスクリーン（HTML／ウィンドウ）中はバーを消す。
function layoutPwaWindow(state) {
  const { win, pageView, titlebarView } = state;
  if (!win || win.isDestroyed()) return;
  const [width, height] = win.getContentSize();
  const bounds = pwaTitlebarLayout(width, height, {
    fullscreen: win.isFullScreen(),
    htmlFullscreen: state.htmlFullscreen,
    menuOpen: state.menuOpen,
  });
  if (!pageView.webContents.isDestroyed()) pageView.setBounds(bounds.page);
  if (!titlebarView.webContents.isDestroyed()) {
    // メニュー展開中は全面に広がるので透明にしてページを見せ、
    // 通常時はバー色で塗って初期表示のちらつきを防ぐ
    titlebarView.setBackgroundColor(
      state.menuOpen && bounds.barHeight > 0 ? '#00000000' : state.colors.background,
    );
    titlebarView.setBounds(bounds.titlebar);
  }
}

function sendPwaTitlebarState(state) {
  const { win, pageView, titlebarView } = state;
  if (!win || win.isDestroyed() || titlebarView.webContents.isDestroyed()) return;
  const url = pageView.webContents.isDestroyed()
    ? '' : (pageView.webContents.getURL() || state.entry.startUrl);
  titlebarView.webContents.send('pwa-titlebar:state', {
    origin: pwaOriginLabel(url, state.entry.name),
    canOpenInTamago: isPwaOpenableUrl(url),
    maximized: isMaximizedLike(state),
    colors: state.colors,
  });
}

function closePwaMenu(state, { focusPage = false } = {}) {
  if (!state.menuOpen) return;
  state.menuOpen = false;
  if (!state.titlebarView.webContents.isDestroyed()) {
    state.titlebarView.webContents.send('pwa-titlebar:close-menu');
  }
  layoutPwaWindow(state);
  if (focusPage && state.win && !state.win.isDestroyed() && state.win.isFocused()
    && !state.pageView.webContents.isDestroyed()) {
    state.pageView.webContents.focus();
  }
}

function setupPwaTitlebar(win, entry, pageView) {
  const colors = pwaTitlebarColors(entry.themeColor, settings.bgColor);
  const titlebarView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const titlebarWc = titlebarView.webContents;
  titlebarWc.setWindowOpenHandler(() => ({ action: 'deny' }));
  titlebarWc.on('will-navigate', (event, targetUrl) => {
    if (!targetUrl.startsWith('file://')) event.preventDefault();
  });
  const state = {
    win,
    entry,
    pageView,
    titlebarView,
    colors,
    htmlFullscreen: false,
    // trackWindowBounds が通常ウィンドウと共通で見るフィールド。
    // HTMLフルスクリーン中は画面boundsを通常サイズとして保存しない
    htmlFullscreenTabId: null,
    menuOpen: false,
    // 疑似最大化（通常ウィンドウと共通の仕組みを使う）
    pseudoMaximized: false,
    restoreBounds: null,
    maximizedBounds: null,
    lastNormalBounds: win.getBounds(),
    suppressUnmaximize: false,
    boundsChange: null,
    layoutWindow: () => layoutPwaWindow(state),
    notifyMaximized: () => sendPwaTitlebarState(state),
  };
  pwaTitlebars.set(win, state);
  // ページが下、タイトルバーが上（メニュー展開時にページへ重なる）
  win.contentView.addChildView(pageView);
  win.contentView.addChildView(titlebarView);
  layoutPwaWindow(state);

  win.on('resize', () => { trackWindowBounds(state); layoutPwaWindow(state); });
  win.on('move', () => trackWindowBounds(state));
  win.on('maximize', () => handleNativeMaximize(state));
  win.on('unmaximize', () => {
    if (state.suppressUnmaximize) return;
    if (state.pseudoMaximized) {
      // 疑似最大化中にOS側の復元が来たら、保存済みの復元先へ戻す
      exitPseudoMaximize(state);
      return;
    }
    layoutPwaWindow(state);
    sendPwaTitlebarState(state);
  });
  win.on('restore', () => {
    layoutPwaWindow(state);
    sendPwaTitlebarState(state);
  });
  win.on('enter-full-screen', () => {
    closePwaMenu(state);
    layoutPwaWindow(state);
  });
  win.on('leave-full-screen', () => layoutPwaWindow(state));
  win.on('blur', () => closePwaMenu(state));
  titlebarWc.on('blur', () => closePwaMenu(state));
  const pageWc = pageView.webContents;
  pageWc.on('enter-html-full-screen', () => {
    state.htmlFullscreen = true;
    state.htmlFullscreenTabId = 'pwa';
    closePwaMenu(state);
    layoutPwaWindow(state);
  });
  pageWc.on('leave-html-full-screen', () => {
    state.htmlFullscreen = false;
    state.htmlFullscreenTabId = null;
    layoutPwaWindow(state);
  });
  // 遷移したらメニューは閉じ、オリジン表示を追従させる。
  // 「tamagoで開く」先はその時点の現在URLにする
  const onNavigate = () => {
    closePwaMenu(state);
    sendPwaTitlebarState(state);
  };
  pageWc.on('did-navigate', onNavigate);
  pageWc.on('did-navigate-in-page', onNavigate);
  pageWc.on('did-finish-load', () => sendPwaTitlebarState(state));
  // Escで閉じる（タイトルバー側でも拾うが、ページにフォーカスが
  // ある場合に備えて両方に付ける）
  const onEscape = (_event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') {
      closePwaMenu(state, { focusPage: true });
    }
  };
  pageWc.on('before-input-event', onEscape);
  titlebarWc.on('before-input-event', onEscape);

  titlebarWc.loadFile(path.join(__dirname, 'renderer', 'pwa-titlebar.html'))
    .then(() => {
      layoutPwaWindow(state);
      sendPwaTitlebarState(state);
      // 起動直後のキー入力はページへ（メニュー操作中は奪わない）
      if (!state.menuOpen && win.isFocused() && !pageWc.isDestroyed()) {
        pageWc.focus();
      }
    })
    .catch((error) => {
      diag('pwa-titlebar-load-failed', {
        error: String(error && error.message ? error.message : error).slice(0, 200),
      });
    });
  return state;
}

// IPCの送信元が専用ウィンドウのタイトルバーなら state を返す。
// それ以外（通常UI・ページ等）は null。
function pwaTitlebarFromEvent(event) {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return null;
  for (const state of pwaTitlebars.values()) {
    if (!state.titlebarView.webContents.isDestroyed()
      && state.titlebarView.webContents === event.sender) {
      return state;
    }
  }
  return null;
}

// タブバーの無い専用ウィンドウで開く。ログイン状態は通常ウィンドウと共有。
function openPwaApp(id) {
  const entry = pwaApps.find((e) => e.id === id);
  if (!entry) return null;
  const existing = pwaAppWindows.get(id);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return existing;
  }
  const iconPath = entry.iconFile ? path.join(pwaIconDir(), entry.iconFile) : '';
  const colors = pwaTitlebarColors(entry.themeColor, settings.bgColor);
  const win = new BrowserWindow({
    width: 1100,
    height: 780,
    minWidth: 480,
    minHeight: 360,
    title: entry.name,
    frame: false,
    backgroundColor: colors.background,
    autoHideMenuBar: true,
    ...(iconPath && fs.existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  Menu.setApplicationMenu(null);
  // ウィンドウ自体のWebContentsは使わない（タイトルバーとページは
  // それぞれWebContentsView）。自前ページ以外へは遷移させない
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  const pageView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload-internal.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      plugins: true,
    },
  });
  pageView.setBackgroundColor(entry.backgroundColor || entry.themeColor || settings.bgColor);
  const pageWc = pageView.webContents;
  pwaAppWindows.set(id, win);
  win.on('closed', () => {
    pwaAppWindows.delete(id);
    const state = pwaTitlebars.get(win);
    pwaTitlebars.delete(win);
    if (state) {
      clearBoundsChange(state);
      for (const view of [state.titlebarView, state.pageView]) {
        if (!view.webContents.isDestroyed()) view.webContents.close();
      }
    }
  });
  pageWc.on('page-title-updated', (event) => {
    event.preventDefault();
    if (!win.isDestroyed()) win.setTitle(entry.name);
  });
  const inScope = (url) => {
    try {
      const target = new URL(url);
      const start = new URL(entry.startUrl);
      if (target.origin !== start.origin) return false;
      if (!entry.scope) return true;
      return target.href.startsWith(entry.scope);
    } catch {
      return false;
    }
  };
  pageWc.setWindowOpenHandler(({ url }) => {
    if (inScope(url)) {
      pageWc.loadURL(url).catch(() => {});
    } else if (/^https?:/i.test(url)) {
      // 範囲外は通常のtamagoウィンドウのタブで開く
      openUrlInNormalWindow(url);
    }
    return { action: 'deny' };
  });
  const state = setupPwaTitlebar(win, entry, pageView);
  // 専用ウィンドウでも最低限の操作は効くようにする。
  // タイトルバーにフォーカスがあるときも同じ操作が効くよう、
  // タイトルバー側にも付ける
  const onBeforeInput = (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = String(input.key || '').toLowerCase();
    if (key === 'f5' || ((input.control || input.meta) && key === 'r')) {
      event.preventDefault();
      pageWc.reload();
    } else if ((input.control || input.meta) && key === 'w') {
      event.preventDefault();
      win.close();
    } else if (key === 'f11') {
      event.preventDefault();
      win.setFullScreen(!win.isFullScreen());
    } else if (key === 'escape' && win.isFullScreen() && !state.htmlFullscreen) {
      // HTMLフルスクリーンのEscはページ側の解除に任せる
      event.preventDefault();
      win.setFullScreen(false);
    }
  };
  pageWc.on('before-input-event', onBeforeInput);
  state.titlebarView.webContents.on('before-input-event', onBeforeInput);
  pageWc.loadURL(entry.startUrl).catch(() => {});
  pageWc.focus();
  return win;
}

const sessionsWithHandlers = new WeakSet();
const sessionsWithProtocol = new WeakSet();

// tamago:// の配信。ホワイトリストのファイルだけを返し、
// それ以外（任意のファイルパス等）は一切読めない。
// 未知のホストは案内ページ（internal.html）を返し、JSが一覧を出す。
function setupTamagoProtocol(ses) {
  if (sessionsWithProtocol.has(ses)) return;
  sessionsWithProtocol.add(ses);
  ses.protocol.handle('tamago', async (request) => {
    let url;
    try {
      url = new URL(request.url);
    } catch {
      return new Response('bad request', { status: 400 });
    }
    const host = url.hostname.toLowerCase();
    let file = null;
    let contentType = 'text/html; charset=utf-8';
    // アセットはページと同じホストの絶対パス（/internal.css 等）で配信する。
    // 別ホスト（tamago://assets/…）だとページのCSP 'self' に引っかかって
    // CSS/JSが読み込めず、表示が崩れる。旧URL互換のため assets ホストも残す。
    if (Object.hasOwn(INTERNAL_ASSETS, url.pathname)) {
      // アセットは既知の内部ページホスト（と旧 assets ホスト）配下だけ。
      // 外部サイトが <script src="tamago://…/internal.js"> 等で
      // 内部アセットを読み込む経路も、参照元が http/https なら塞ぐ。
      const knownHost = Object.hasOwn(INTERNAL_PAGES, host) || host === 'assets';
      const referrer = request.referrer || '';
      if (!knownHost || /^https?:/i.test(referrer)) {
        return new Response('not found', { status: 404 });
      }
      [file, contentType] = INTERNAL_ASSETS[url.pathname];
    } else if (host === 'assets') {
      return new Response('not found', { status: 404 });
    } else {
      file = Object.hasOwn(INTERNAL_PAGES, host) ? INTERNAL_PAGES[host] : 'internal.html';
    }
    try {
      const body = await fs.promises.readFile(path.join(__dirname, 'pages', file));
      // 未知の tamago://xxxx も案内ページ（internal.html）を返す。
      // 404ステータスだとメインフレームでエラー扱いになり、
      // 案内が出ずに真っ白になることがあるため200で返す。
      return new Response(body, {
        status: 200,
        headers: {
          'content-type': contentType,
          'cache-control': 'no-store',
          // iframe埋め込み禁止はmeta CSPでは指定できないためヘッダで付ける
          'content-security-policy': "frame-ancestors 'none'",
          'x-content-type-options': 'nosniff',
        },
      });
    } catch (error) {
      diag('tamago-protocol-read-failed', {
        host,
        file,
        error: String(error && error.message ? error.message : error).slice(0, 200),
      });
      return new Response('tamago: ページを読み込めませんでした。再読み込みしてみてください。', {
        status: 500,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      });
    }
  });
}

function setupSessionHandlers(ses, fixedCtx) {
  setupTamagoProtocol(ses);
  if (sessionsWithHandlers.has(ses)) return;
  sessionsWithHandlers.add(ses);

  // UAからバージョン番号を落とす。既定UAは更新のたびに変わるため、
  // UAでセッションを束縛するサイト（Discord等）ではアップデートの
  // たびに再ログインさせられる。tamago表記自体は維持する。
  try {
    const ua = stableUserAgent(ses.getUserAgent());
    if (ua) ses.setUserAgent(ua);
  } catch { /* UAを変えられなくても通常動作は続ける */ }

  // カメラ・マイク・通知などの許可要求は全部断る。ただしHTML全画面とPiPは
  // 許可し、パスキー（WebAuthn）の publickey-credentials-get/createだけは
  // https（またはlocalhost）のオリジンに限って許可する。ここを塞ぐと
  // Windows Hello等のOS認証に進めず、パスキーが壊れる。
  const webAuthnPermissions = new Set([
    'publickey-credentials-get',
    'publickey-credentials-create',
  ]);
  const isSecureWebAuthnOrigin = (value) => {
    try {
      const url = new URL(value);
      if (url.protocol === 'https:') return true;
      return url.protocol === 'http:'
        && (url.hostname === 'localhost' || url.hostname.endsWith('.localhost')
          || ['127.0.0.1', '[::1]'].includes(url.hostname));
    } catch {
      return false;
    }
  };
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const requestingUrl = (details && details.requestingUrl)
      || (wc && !wc.isDestroyed() ? wc.getURL() : '');
    callback((permission === 'fullscreen' && details && details.isMainFrame)
      || permission === 'picture-in-picture'
      || (webAuthnPermissions.has(permission) && isSecureWebAuthnOrigin(requestingUrl)));
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    const origin = requestingOrigin
      || (details && details.requestingUrl)
      || (wc && !wc.isDestroyed() ? wc.getURL() : '');
    return (permission === 'fullscreen' && details && details.isMainFrame)
      || permission === 'picture-in-picture'
      || (webAuthnPermissions.has(permission) && isSecureWebAuthnOrigin(origin));
  });
  if (ses.setDisplayMediaRequestHandler) {
    ses.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  }

  ses.on('will-download', (_event, item, webContents) => {
    // ダウンロード元タブのウィンドウを特定する（通常セッションは共有のため）
    const ctx = fixedCtx || ctxFromWebContents(webContents);
    const filename = item.getFilename() || 'download';

    let savePath;
    if (settings.downloadAskFilename && ctx && ctx.win && !ctx.win.isDestroyed()) {
      // ファイル名を設定できるようにする設定がオンのときだけダイアログを出す。
      // ファイル名の編集が主眼で、保存先フォルダの変更も同じダイアログでできる。
      // キャンセルしたらダウンロードしない。
      // 既定名の提示では予約しない（予約すると自分の予約とぶつかって
      // 常に (1) 付きになり、キャンセル時にも予約が残る）
      savePath = dialog.showSaveDialogSync(ctx.win, {
        title: 'ファイル名を設定して保存',
        defaultPath: path.join(downloadDirectory(), sanitizeDownloadFilename(filename)),
        buttonLabel: '保存',
      });
      if (!savePath) {
        item.cancel();
        return;
      }
      // 拡張子を消してしまったら元の拡張子を補う。
      // パス区切りや禁止文字はOSの保存ダイアログ側で弾かれるが、
      // 保存先フォルダの外に出る形になっていないか最後に確認する。
      const originalExt = path.extname(path.basename(filename));
      if (originalExt && !path.extname(path.basename(savePath))) {
        savePath += originalExt;
      }
      const dir = path.dirname(savePath);
      savePath = path.join(dir, sanitizeDownloadFilename(savePath));
      try {
        fs.mkdirSync(dir, { recursive: true });
        savePath = reserveChosenPath(savePath);
      } catch {
        savePath = uniqueDownloadPath(filename);
      }
    } else {
      savePath = uniqueDownloadPath(filename);
    }
    item.setSavePath(savePath);

    const entry = {
      id: nextDataId++,
      filename: path.basename(savePath),
      path: savePath,
      url: (() => {
        try {
          const u = new URL(item.getURL());
          return u.origin + u.pathname;
        } catch {
          return '';
        }
      })(),
      total: item.getTotalBytes(),
      received: 0,
      state: 'progressing',
      finished: false,
      startedAt: Date.now(),
      // 完了トーストはダウンロードを始めたウィンドウにだけ出す
      windowId: ctx ? ctx.id : null,
    };
    // シークレットのダウンロード記録はメモリ上だけ（ファイル自体は保存される）
    const list = ctx && ctx.incognito ? ctx.downloads : downloads;
    list.unshift(entry);
    downloadItems.set(entry.id, { item, ctx, entry });
    if (!(ctx && ctx.incognito)) saveDownloads();
    // Chrome式に、ダウンロードは裏で進める。パネルは自動で開かず、
    // トップバーのダウンロードアイコンのバッジ／進捗リングで知らせる。
    sendDataState(true);

    item.on('updated', (_e, state) => {
      entry.received = item.getReceivedBytes();
      entry.total = item.getTotalBytes();
      entry.state = state === 'interrupted' ? 'interrupted' : 'progressing';
      sendDataState();
    });
    item.once('done', (_e, state) => {
      entry.received = item.getReceivedBytes();
      entry.total = item.getTotalBytes();
      entry.state = state;
      entry.finished = true;
      reservedDownloadPaths.delete(savePath);
      downloadItems.delete(entry.id);
      if (!(ctx && ctx.incognito)) saveDownloads();
      sendDataState(true);
    });
  });
}

// ---------- 最大化（疑似最大化） ----------
// frame:false のウィンドウをOSの最大化に任せると、WSLg 等の環境で
// 位置がずれて右・下にはみ出すことがあるため、作業領域にぴったり
// setBounds する疑似最大化にする。
//
// ただし WSLg では workArea が画面全体を返し、タスクバーまで覆ってしまう。
// workArea が画面全体（bounds）と一致する＝タスクバー分が引かれていない
// 場合は、下端に設定の余白（既定48px）を残して最大化する。
// workArea が正しくタスクバーを除いている環境では余分な余白は作らない。
function maximizedBoundsFor(bounds) {
  return maximizedBoundsForDisplays(
    bounds,
    screen.getAllDisplays(),
    screen.getPrimaryDisplay(),
    settings.maximizeBottomMargin,
  );
}

// 復元先は最大化前の位置・サイズそのまま（ほぼ画面外のときだけ収める）
function restoreBoundsFor(bounds) {
  return restoreBoundsWithinWorkAreas(
    bounds,
    screen.getAllDisplays(),
    screen.getPrimaryDisplay(),
  );
}

function isMaximizedLike(ctx) {
  return ctx.pseudoMaximized
    || Boolean(ctx.win && !ctx.win.isDestroyed() && ctx.win.isMaximized());
}

function sendMaximized(ctx) {
  if (ctx.win && !ctx.win.isDestroyed()) {
    ctx.win.webContents.send('window:maximized', isMaximizedLike(ctx));
  }
}

// 疑似最大化は通常ウィンドウ（ctx）とPWA専用ウィンドウ（state）で
// 共通。レイアウトと最大化状態の通知先だけが違うので、PWA側は
// layoutWindow / notifyMaximized フックで差し替える。
function layoutWindowOf(ctx) {
  if (ctx.layoutWindow) ctx.layoutWindow();
  else layout(ctx);
}

function notifyMaximizedOf(ctx) {
  if (ctx.notifyMaximized) ctx.notifyMaximized();
  else sendMaximized(ctx);
}

function sendFullscreenUi(ctx) {
  if (ctx.win && !ctx.win.isDestroyed()) {
    ctx.win.webContents.send('window:html-fullscreen', Boolean(
      ctx.htmlFullscreenTabId !== null || ctx.nativeFullscreen,
    ));
  }
}

function exitDocumentFullscreen(tab) {
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  tab.view.webContents.executeJavaScript(
    'if (document.fullscreenElement) document.exitFullscreen().catch(() => {});',
    true,
  ).catch(() => {});
}

// WebContentsViewのHTML FullscreenはBrowserWindowの状態だけでなく、
// tamago側のUIとViewレイアウトも切り替える必要がある。
function enterHtmlFullscreen(ctx, tab) {
  if (!ctx || !tab || !ctx.win || ctx.win.isDestroyed()) return;
  if (tab.id !== ctx.activeTabId) {
    // 非表示タブからの要求は画面を奪わず、そのページだけ解除する。
    exitDocumentFullscreen(tab);
    return;
  }
  if (ctx.htmlFullscreenTabId === tab.id) {
    layout(ctx);
    return;
  }
  if (ctx.htmlFullscreenTabId !== null) return;

  ctx.htmlFullscreenTabId = tab.id;
  ctx.sidebarHover = false;
  hideSidebarOverlay(ctx);
  closeTabMenu(ctx);
  hideAddressSuggest(ctx, true);
  closeExtensionPopup(ctx);
  closeTranslatePopup(ctx);
  hideWebstoreBadge(ctx, 'html-fullscreen');
  if (ctx.devtools.open) {
    ctx.devtools.open = false;
    destroyTabDevTools(ctx, tab);
    syncDevToolsView(ctx);
  }
  sendFullscreenUi(ctx);
  layout(ctx);
}

function leaveHtmlFullscreen(ctx, tab, { updateBadge = true } = {}) {
  if (!ctx || ctx.htmlFullscreenTabId === null) return;
  if (tab && tab.id !== ctx.htmlFullscreenTabId) return;
  ctx.htmlFullscreenTabId = null;
  sendFullscreenUi(ctx);
  layout(ctx);
  if (updateBadge) updateWebstoreBadge(ctx);
}

function requestExitHtmlFullscreen(ctx, { updateBadge = true } = {}) {
  if (!ctx || ctx.htmlFullscreenTabId === null) return false;
  const tab = ctx.tabs.get(ctx.htmlFullscreenTabId);
  exitDocumentFullscreen(tab);
  leaveHtmlFullscreen(ctx, tab, { updateBadge });
  if (ctx.win && !ctx.win.isDestroyed() && ctx.win.isFullScreen()) {
    ctx.win.setFullScreen(false);
  }
  return true;
}

function toggleWindowFullscreen(ctx) {
  if (!ctx || !ctx.win || ctx.win.isDestroyed()) return;
  // F11はサイトのFullscreenも含めて解除する。
  if (ctx.htmlFullscreenTabId !== null) {
    requestExitHtmlFullscreen(ctx);
    return;
  }
  const next = !(ctx.nativeFullscreen || ctx.win.isFullScreen());
  ctx.nativeFullscreen = next;
  sendFullscreenUi(ctx);
  layout(ctx);
  ctx.win.setFullScreen(next);
}

// プログラム側のsetBoundsで発生するresize/moveを、ユーザーのドラッグと
// 誤認しないための猶予。以前は最大化直後のイベント（途中のboundsや、
// DPIスケーリング・見えない枠の分だけ目標とずれたbounds）を
// 「動かされた」と判定して疑似最大化を即解除し、restoreBoundsまで
// 捨てていた。そのため次に最大化ボタンを押すと最大化中のboundsが
// 復元先として保存され、元のサイズに戻らなくなっていた。
const BOUNDS_CHANGE_GRACE_MS = 400;

function clearBoundsChange(ctx) {
  if (ctx.boundsChange && ctx.boundsChange.timer) {
    clearTimeout(ctx.boundsChange.timer);
  }
  ctx.boundsChange = null;
}

// kind: 'maximize' | 'restore' | 'convert'
// 猶予が過ぎても目標と一致しない場合は、DPI等の丸めでずれた実boundsを
// 正として受け入れる（最大化状態は維持する）。
function setWindowBoundsProgrammatically(ctx, bounds, kind) {
  if (!ctx.win || ctx.win.isDestroyed() || !bounds) return;
  clearBoundsChange(ctx);
  const expected = { ...bounds };
  const change = { expected, kind, timer: null };
  ctx.boundsChange = change;
  change.timer = setTimeout(() => {
    if (ctx.boundsChange !== change) return;
    ctx.boundsChange = null;
    if (!ctx.win || ctx.win.isDestroyed()) return;
    if (kind === 'maximize' && ctx.pseudoMaximized) {
      ctx.maximizedBounds = ctx.win.getBounds();
    } else if (kind === 'restore') {
      // 実boundsが丸めで1pxずれていても、次回最大化の復元先は
      // 元のboundsのままにして、繰り返しでずれていかないようにする
      ctx.lastNormalBounds = expected;
    }
    layoutWindowOf(ctx);
  }, BOUNDS_CHANGE_GRACE_MS);
  if (change.timer.unref) change.timer.unref();
  ctx.win.setBounds(expected);
}

function enterPseudoMaximize(ctx, fromBounds) {
  if (!ctx.win || ctx.win.isDestroyed()) return;
  const current = ctx.win.getBounds();
  // 復元直後など、現在boundsが直前の通常boundsとほぼ同じ場合は
  // 丸めでずれた実boundsではなく保存済みの通常boundsを復元先にする
  const base = fromBounds
    || (ctx.lastNormalBounds && boundsEqual(current, ctx.lastNormalBounds, 2)
      ? ctx.lastNormalBounds
      : current);
  ctx.restoreBounds = { ...base };
  ctx.lastNormalBounds = { ...base };
  ctx.pseudoMaximized = true;
  ctx.maximizedBounds = maximizedBoundsFor(ctx.restoreBounds);
  setWindowBoundsProgrammatically(ctx, ctx.maximizedBounds, 'maximize');
  layoutWindowOf(ctx);
  notifyMaximizedOf(ctx);
}

function exitPseudoMaximize(ctx) {
  if (!ctx.win || ctx.win.isDestroyed()) return;
  const target = ctx.restoreBounds ? restoreBoundsFor(ctx.restoreBounds) : null;
  ctx.pseudoMaximized = false;
  ctx.maximizedBounds = null;
  ctx.restoreBounds = null;
  if (target) {
    ctx.lastNormalBounds = { ...target };
    setWindowBoundsProgrammatically(ctx, target, 'restore');
  }
  layoutWindowOf(ctx);
  notifyMaximizedOf(ctx);
}

function toggleMaximize(ctx) {
  if (!ctx.win || ctx.win.isDestroyed()) return;
  if (ctx.pseudoMaximized) {
    exitPseudoMaximize(ctx);
  } else if (ctx.win.isMaximized()) {
    ctx.win.unmaximize();
  } else {
    enterPseudoMaximize(ctx);
  }
}

// OS側の最大化（ダブルクリック、スナップ等）の扱い。
// 目標の最大化boundsにぴったり収まっていればネイティブ最大化のまま使い、
// ずれている／タスクバーを覆っている場合だけ疑似最大化に変換する。
function handleNativeMaximize(ctx) {
  if (!ctx.win || ctx.win.isDestroyed() || ctx.pseudoMaximized) return;
  const current = ctx.win.getBounds();
  const target = maximizedBoundsFor(current);
  if (boundsEqual(current, target, 4)) {
    layoutWindowOf(ctx);
    notifyMaximizedOf(ctx);
    return;
  }
  const fromBounds = ctx.lastNormalBounds ? { ...ctx.lastNormalBounds } : current;
  ctx.suppressUnmaximize = true;
  // unmaximizeに伴うresize/moveでlastNormalBoundsを上書きさせない
  clearBoundsChange(ctx);
  ctx.boundsChange = { expected: fromBounds, kind: 'convert', timer: null };
  ctx.win.unmaximize();
  setImmediate(() => {
    ctx.suppressUnmaximize = false;
    if (!ctx.win || ctx.win.isDestroyed()) return;
    enterPseudoMaximize(ctx, fromBounds);
  });
}

function trackWindowBounds(ctx) {
  if (!ctx.win || ctx.win.isDestroyed() || ctx.win.isMaximized()) return;
  // HTML Fullscreen中の画面boundsを通常サイズとして保存しない。
  if (ctx.htmlFullscreenTabId !== null || ctx.win.isFullScreen()) {
    layoutWindowOf(ctx);
    return;
  }
  const bounds = ctx.win.getBounds();
  if (ctx.boundsChange) {
    // プログラム側の変更の途中。目標に届いたら実boundsを受け入れて終了、
    // 届くまでは最大化状態も復元先も触らない
    if (boundsEqual(bounds, ctx.boundsChange.expected, 4)) {
      const { kind, expected } = ctx.boundsChange;
      clearBoundsChange(ctx);
      if (kind === 'maximize' && ctx.pseudoMaximized) {
        ctx.maximizedBounds = bounds;
      } else if (kind === 'restore') {
        ctx.lastNormalBounds = { ...expected };
      }
    }
    layoutWindowOf(ctx);
    return;
  }
  if (ctx.pseudoMaximized) {
    if (!boundsEqual(bounds, ctx.maximizedBounds, 4)) {
      // ドラッグ等で動かされたら疑似最大化を解除したものとして扱う。
      // 動かした先のboundsがそのまま通常boundsになる
      ctx.pseudoMaximized = false;
      ctx.maximizedBounds = null;
      ctx.restoreBounds = null;
      ctx.lastNormalBounds = bounds;
      notifyMaximizedOf(ctx);
    }
  } else {
    ctx.lastNormalBounds = bounds;
  }
  layoutWindowOf(ctx);
}

// 疑似最大化中に作業領域が変わった（解像度変更・下余白設定変更）場合の
// 合わせ直し。復元先は変えない
function refitPseudoMaximize(ctx) {
  if (!ctx.pseudoMaximized || !ctx.win || ctx.win.isDestroyed()) return;
  ctx.maximizedBounds = maximizedBoundsFor(ctx.restoreBounds || ctx.win.getBounds());
  setWindowBoundsProgrammatically(ctx, ctx.maximizedBounds, 'maximize');
  layoutWindowOf(ctx);
}

// ---------- ウィンドウ ----------
function restoreTabs(ctx) {
  if (settings.startupMode === 'start') {
    createTab(ctx, startPageUrl(ctx));
    return;
  }
  if (settings.startupMode === 'url' && settings.startupUrl.trim()) {
    createTab(ctx, resolveInput(ctx, settings.startupUrl));
    return;
  }
  const saved = readJson('session.json', null);
  const rawTabs = saved && Array.isArray(saved.tabs) ? saved.tabs.slice(0, 200) : [];
  // 無効なタブを除いた分だけ activeIndex がずれるため、元の位置を保持する
  const savedTabs = rawTabs
    .map((t, originalIndex) => ({ t, originalIndex }))
    .filter(({ t }) => t && typeof t === 'object' && (!t.url || isOpenableUrl(t.url)));
  if (savedTabs.length === 0) {
    createTab(ctx, startPageUrl(ctx));
    return;
  }
  const wantedActive = Math.max(0, Number(saved.activeIndex) || 0);
  let activeIndex = savedTabs.findIndex(({ originalIndex }) => originalIndex === wantedActive);
  if (activeIndex < 0) {
    // アクティブだったタブが無効なら、その後ろで一番近いタブを開く
    activeIndex = savedTabs.findIndex(({ originalIndex }) => originalIndex > wantedActive);
    if (activeIndex < 0) activeIndex = savedTabs.length - 1;
  }
  const created = savedTabs.map(({ t: savedTab }, index) => createTab(
    ctx,
    savedTab.url ? savedTab.url : startPageUrl(ctx),
    {
      activate: false,
      lazy: index !== activeIndex,
      title: typeof savedTab.title === 'string' ? savedTab.title.slice(0, 500) : '',
      favicon: typeof savedTab.favicon === 'string' ? savedTab.favicon.slice(0, 4096) : '',
      favicons: Array.isArray(savedTab.favicons)
        ? savedTab.favicons.filter((u) => typeof u === 'string').slice(0, 12)
        : null,
      muted: Boolean(savedTab.muted),
      volume: savedTab.volume,
      pinned: Boolean(savedTab.pinned),
      groupId: savedTab.groupId,
      groupName: savedTab.groupName,
      groupCollapsed: Boolean(savedTab.groupCollapsed),
      workspace: savedTab.workspace,
    },
  ));
  ctx.workspace = created[activeIndex].workspace || 0;
  activateTab(ctx, created[activeIndex].id);
}

function createWindow(options = {}) {
  const before = new Set(windows);
  try {
    return createWindowInner(options);
  } catch (error) {
    // シークレット生成等で例外が出てもアプリ全体を落とさない。
    // 作りかけのウィンドウは片付けて、既存ウィンドウへ知らせる。
    diag('create-window-failed', {
      incognito: Boolean(options.incognito),
      error: String(error && error.message ? error.message : error).slice(0, 300),
    });
    for (const ctx of [...windows]) {
      if (before.has(ctx)) continue;
      windows.delete(ctx);
      try {
        if (ctx.win && !ctx.win.isDestroyed()) ctx.win.destroy();
      } catch { /* 片付け失敗は無視 */ }
      ctx.win = null;
    }
    const existing = [...windows].find((c) => c.win && !c.win.isDestroyed());
    if (existing) {
      toast(existing, options.incognito
        ? 'シークレットウィンドウを開けませんでした'
        : 'ウィンドウを開けませんでした');
    }
    return null;
  }
}

function createWindowInner({ incognito = false, restore = false, initialUrls = [] } = {}) {
  const windowId = nextWindowId++;
  // シークレットは persist: を付けないパーティション＝メモリ上だけ。
  // ウィンドウごとに分けて、閉じたら中身を消す。
  const partition = incognito ? `tamago-incognito-${windowId}` : null;
  const ses = partition ? session.fromPartition(partition) : session.defaultSession;

  const ctx = {
    id: windowId,
    win: null,
    incognito,
    partition,
    session: ses,
    isPrimary: restore && !incognito,
    tabs: new Map(),
    activeTabId: null,
    workspace: 0,
    sidePanelOpen: false,
    sidebarCollapsed: Boolean(settings.startSidebarCollapsed),
    sidebarHover: false,
    sidebarOverlayView: null, // 一時展開サイドバーのオーバーレイ
    sidebarOverlayOpen: false,
    sidebarOverlayReady: null,
    tabMenuView: null, // タブ右クリックメニューの透明オーバーレイ
    tabMenuTargetId: null,
    addressSuggestView: null, // アドレスバー補完の透明オーバーレイ
    addressSuggestOpen: false,
    addressSuggestGeneration: 0,
    webstoreBadgeView: null, // ウェブストア判定バッジの透明オーバーレイ
    webstoreBadgeId: '', // 表示中の拡張ID（''なら非表示）
    webstoreBadgeHeight: 64,
    htmlFullscreenTabId: null,
    nativeFullscreen: false,
    extPopupView: null, // 固定拡張のポップアップ（オーバーレイ）
    extPopupCatcherView: null, // ポップアップ外クリックを受ける透明View
    extPopupPath: '', // 表示中の拡張パス（''なら非表示）
    extPopupAnchor: null, // アイコンの位置 { centerX }
    extPopupSize: { width: 380, height: 480 },
    extPopupMeasureTimer: null,
    translatePopupView: null, // 選択テキスト翻訳のポップアップ
    translatePopupOpen: false,
    translatePopupHeight: 160,
    devtools: { open: false, dock: 'bottom', bottomSize: 300, rightSize: 440 },
    devtoolsBarView: null, // DevTools上部のtamagoバー
    devtoolsBarReady: null,
    closedTabs: [],
    downloads: [], // シークレット用（メモリ上だけ）
    pseudoMaximized: false,
    restoreBounds: null,
    maximizedBounds: null,
    lastNormalBounds: null,
    suppressUnmaximize: false,
    boundsChange: null, // プログラム側setBoundsの猶予管理
    sessionSaveTimer: null,
  };
  windows.add(ctx);
  setupSessionHandlers(ses, incognito ? ctx : null);
  // chrome.* API層（electron-chrome-extensions）。拡張自体の読み込みは
  // extension-host 側の既存仕様（シークレット既定オフ）のまま。
  ensureChromeExtensions(ses);
  // シークレットへの拡張読み込みは設定次第（既定オフ）。初期タブは
  // 内部ページなので、読み込み完了を待たずに開いてよい。
  if (incognito) {
    // 拡張の同期失敗でシークレットウィンドウ自体を落とさない
    Promise.resolve()
      .then(() => syncExtensionsForSession(ses, true))
      .then(() => sendDataState(true))
      .catch((error) => {
        diag('incognito-extension-sync-failed', {
          error: String(error && error.message ? error.message : error).slice(0, 200),
        });
      });
  }

  const offset = (windowId - 1) % 6 * 28;
  ctx.win = new BrowserWindow({
    width: 1280,
    height: 840,
    x: undefined,
    y: undefined,
    minWidth: 880,
    minHeight: 520,
    title: incognito ? 'tamago シークレット' : 'tamago',
    backgroundColor: incognito ? '#4a4230' : settings.bgColor,
    frame: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      ...(partition ? { partition } : {}),
    },
  });
  if (offset && !restore) {
    const [x, y] = ctx.win.getPosition();
    ctx.win.setPosition(x + offset, y + offset);
  }
  Menu.setApplicationMenu(null);

  ctx.lastNormalBounds = ctx.win.getBounds();
  ctx.win.on('maximize', () => handleNativeMaximize(ctx));
  ctx.win.on('unmaximize', () => {
    if (ctx.suppressUnmaximize) return;
    if (ctx.pseudoMaximized) {
      // 疑似最大化中にOS側の復元が来たら、保存済みの復元先へ戻す
      exitPseudoMaximize(ctx);
      return;
    }
    layout(ctx);
    sendMaximized(ctx);
  });
  ctx.win.on('resize', () => { closeTabMenu(ctx); trackWindowBounds(ctx); layout(ctx); });
  ctx.win.on('move', () => { closeTabMenu(ctx); trackWindowBounds(ctx); });
  ctx.win.on('blur', () => { closeTabMenu(ctx); hideAddressSuggest(ctx, true); closeExtensionPopup(ctx); closeTranslatePopup(ctx); });
  ctx.win.on('enter-full-screen', () => {
    ctx.nativeFullscreen = true;
    sendFullscreenUi(ctx);
    layout(ctx);
  });
  ctx.win.on('leave-full-screen', () => {
    ctx.nativeFullscreen = false;
    if (ctx.htmlFullscreenTabId !== null) {
      leaveHtmlFullscreen(ctx, ctx.tabs.get(ctx.htmlFullscreenTabId));
    } else {
      sendFullscreenUi(ctx);
      layout(ctx);
    }
  });
  ctx.win.on('restore', () => { attachActiveView(ctx); sendMaximized(ctx); });
  ctx.win.on('focus', () => attachActiveView(ctx));
  ctx.win.on('close', () => {
    writeSession(ctx);
    if (!ctx.incognito) flushHistory();
  });
  ctx.win.on('closed', () => {
    clearBoundsChange(ctx);
    windows.delete(ctx);
    // シークレットの中身は閉じたら消す
    if (incognito) {
      ses.clearStorageData().catch(() => {});
      ses.clearCache().catch(() => {});
    }
    ctx.win = null;
  });

  // UIウィンドウ自体は自前ページ以外へ遷移させない
  ctx.win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  ctx.win.webContents.on('will-navigate', (event, targetUrl) => {
    if (!targetUrl.startsWith('file://')) event.preventDefault();
  });
  ctx.win.webContents.on('will-frame-navigate', (event) => {
    if (!event.url.startsWith('file://')) event.preventDefault();
  });
  ctx.win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  attachShortcuts(ctx, ctx.win.webContents);

  if (restore && !incognito) {
    restoreTabs(ctx);
  } else if (initialUrls.length === 0) {
    createTab(ctx, startPageUrl(ctx));
  }
  // コマンドラインで渡されたURLはタブで開く（最後のものをアクティブに）
  for (const url of initialUrls) {
    createTab(ctx, resolveInput(ctx, url));
  }
  return ctx;
}

// ディスプレイ構成や解像度が変わったら、疑似最大化中は合わせ直す
function onDisplayMetricsChanged() {
  for (const ctx of windows) {
    refitPseudoMaximize(ctx);
  }
  for (const state of pwaTitlebars.values()) {
    refitPseudoMaximize(state);
    layoutPwaWindow(state);
  }
}

// ---------- タブ右クリックメニュー ----------
// 対象は右クリックしたタブ（アクティブでなくても効く）
function tabDisplayUrl(tab) {
  if (tab.errorUrl) return tab.errorUrl;
  if (tab.pendingUrl) return tab.pendingUrl;
  if (tab.view && !tab.view.webContents.isDestroyed()) {
    const current = tab.view.webContents.getURL();
    if (current && current !== 'about:blank') return current;
  }
  return tab.url || '';
}

function reloadTab(ctx, tab, { ignoreCache = false } = {}) {
  const hadView = Boolean(tab.view);
  ensureView(ctx, tab, { loadPending: false });
  const wc = tab.view.webContents;
  if (tab.errorUrl) {
    safeLoad(ctx, tab, tab.errorUrl);
  } else if (!hadView) {
    // 休止中タブは読み直しになる
    tab.pendingUrl = '';
    safeLoad(ctx, tab, tab.url || startPageUrl(ctx));
  } else if (!wc.getURL() || wc.getURL() === 'about:blank') {
    safeLoad(ctx, tab, tab.url || startPageUrl(ctx));
  } else if (ignoreCache) {
    wc.reloadIgnoringCache();
  } else {
    wc.reload();
  }
}

// Chromeウェブストア対応判定バッジは、コンテンツViewの右下に重ねる
// 透明オーバーレイViewで出す。以前はタブ用preloadがページDOMへ
// 注入していたが、ウェブストア側のCSP／Trusted Typesで弾かれて
// 実機で表示されなかったため廃止した。メイン部分は押し込まない。
const WEBSTORE_BADGE_WIDTH = 300;
const WEBSTORE_BADGE_MARGIN = 16;

function ensureWebstoreBadgeView(ctx) {
  if (ctx.webstoreBadgeView && !ctx.webstoreBadgeView.webContents.isDestroyed()) {
    return ctx.webstoreBadgeView;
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
  ctx.webstoreBadgeView = view;
  ctx.webstoreBadgeReady = wc.loadFile(
    path.join(__dirname, 'renderer', 'webstore-badge.html'),
  ).catch((error) => {
    diag('webstore-badge-load-failed', {
      error: String(error && error.message ? error.message : error).slice(0, 200),
    });
  });
  return view;
}

// バッジViewをコンテンツ右下に置く。表示中でなければ何もしない。
function positionWebstoreBadge(ctx) {
  if (!ctx || !ctx.webstoreBadgeId || !ctx.win || ctx.win.isDestroyed()
    || !ctx.webstoreBadgeView
    || ctx.webstoreBadgeView.webContents.isDestroyed()) return;
  const [width, height] = ctx.win.getContentSize();
  const badgeHeight = Math.min(
    Math.max(40, ctx.webstoreBadgeHeight || 64),
    Math.max(40, height - CONTENT_TOP - WEBSTORE_BADGE_MARGIN),
  );
  ctx.webstoreBadgeView.setBounds({
    x: Math.max(0, width - OUTER_MARGIN - PANEL_BORDER_INSET
      - WEBSTORE_BADGE_MARGIN - WEBSTORE_BADGE_WIDTH),
    y: Math.max(CONTENT_TOP,
      height - OUTER_MARGIN - PANEL_BORDER_INSET
        - WEBSTORE_BADGE_MARGIN - badgeHeight),
    width: WEBSTORE_BADGE_WIDTH,
    height: badgeHeight,
  });
}

function hideWebstoreBadge(ctx, reason) {
  if (!ctx) return;
  if (ctx.webstoreBadgeId) {
    diag('webstore-badge-hide', { reason: reason || 'unknown' });
  }
  ctx.webstoreBadgeId = '';
  if (ctx.win && !ctx.win.isDestroyed() && ctx.webstoreBadgeView
    && ctx.win.contentView.children.includes(ctx.webstoreBadgeView)) {
    ctx.win.contentView.removeChildView(ctx.webstoreBadgeView);
  }
}

// アクティブタブのURL・設定・シークレット状態からバッジ表示を決める。
// 判定取得が失敗してもバッジ自体は「判定できません」で残す
// （オーバーレイ側がその表示を担当する）。
async function updateWebstoreBadge(ctx) {
  if (!ctx || !ctx.win || ctx.win.isDestroyed()) return;
  if (ctx.htmlFullscreenTabId !== null) {
    hideWebstoreBadge(ctx, 'html-fullscreen');
    return;
  }
  const active = ctx.tabs.get(ctx.activeTabId);
  const url = active ? (active.errorUrl || active.url || '') : '';
  const id = webstoreDetailId(url);
  if (!id) {
    hideWebstoreBadge(ctx, 'not-detail-page');
    return;
  }
  if (ctx.incognito) {
    hideWebstoreBadge(ctx, 'incognito');
    return;
  }
  if (!settings.webstoreBadge) {
    hideWebstoreBadge(ctx, 'setting-off');
    return;
  }
  if (id === ctx.webstoreBadgeId && ctx.webstoreBadgeView
    && ctx.win.contentView.children.includes(ctx.webstoreBadgeView)) {
    positionWebstoreBadge(ctx);
    return; // 同じ拡張を表示中
  }
  const view = ensureWebstoreBadgeView(ctx);
  ctx.webstoreBadgeId = id;
  ctx.webstoreBadgeHeight = 64; // 判定中表示の高さから始める
  const children = ctx.win.contentView.children;
  if (children.includes(view)) ctx.win.contentView.removeChildView(view);
  ctx.win.contentView.addChildView(view); // コンテンツより前面へ
  positionWebstoreBadge(ctx);
  diag('webstore-badge-show', { id });
  await ctx.webstoreBadgeReady;
  // 読み込み待ちの間に別ページへ移っていたら送らない
  if (ctx.webstoreBadgeId !== id || !ctx.win || ctx.win.isDestroyed()
    || view.webContents.isDestroyed()) return;
  view.webContents.send('webstore-badge:init', { id });
}

// メニューはコンテンツViewの上に重ねる透明オーバーレイViewで出す。
// 以前はrenderer描画のメニューに合わせてコンテンツを右へ寄せていたが、
// メイン部分がずれて見えるため廃止した。オーバーレイが全面を覆うので
// メニュー外のクリックがページに届くこともない。
function ensureTabMenuView(ctx) {
  if (ctx.tabMenuView && !ctx.tabMenuView.webContents.isDestroyed()) {
    return ctx.tabMenuView;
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
  wc.on('blur', () => closeTabMenu(ctx));
  ctx.tabMenuView = view;
  ctx.tabMenuReady = wc.loadFile(path.join(__dirname, 'renderer', 'tab-menu.html'))
    .catch(() => {});
  return view;
}

async function openTabMenu(ctx, tabId, x, y) {
  if (!ctx.win || ctx.win.isDestroyed() || !ctx.tabs.has(tabId)) return;
  const view = ensureTabMenuView(ctx);
  ctx.tabMenuTargetId = tabId;
  const [width, height] = ctx.win.getContentSize();
  view.setBounds({ x: 0, y: 0, width, height });
  const children = ctx.win.contentView.children;
  if (children.includes(view)) ctx.win.contentView.removeChildView(view);
  ctx.win.contentView.addChildView(view); // 最前面へ
  await ctx.tabMenuReady;
  // 読み込み待ちの間に閉じられた／対象が変わっていたら何もしない
  if (ctx.tabMenuTargetId !== tabId || !ctx.win || ctx.win.isDestroyed()) return;
  view.webContents.send('tab-menu:init', {
    x: Number(x) || 0,
    y: Number(y) || 0,
    tabCount: ctx.tabs.size,
    animations: settings.animations !== false,
    incognito: ctx.incognito,
    bgColor: settings.bgColor,
    activeTabColor: settings.activeTabColor,
  });
  view.webContents.focus();
}

function closeTabMenu(ctx) {
  if (!ctx || ctx.tabMenuTargetId === null) return;
  ctx.tabMenuTargetId = null;
  if (ctx.win && !ctx.win.isDestroyed() && ctx.tabMenuView
    && ctx.win.contentView.children.includes(ctx.tabMenuView)) {
    ctx.win.contentView.removeChildView(ctx.tabMenuView);
  }
  if (ctx.win && !ctx.win.isDestroyed()) {
    ctx.win.webContents.send('tab-menu:closed');
    ctx.win.webContents.focus();
  }
}

// アドレスバー補完候補も、コンテンツの上に重ねる透明オーバーレイViewで
// 出す。以前はrenderer描画の候補に合わせてコンテンツを下へ寄せていたが、
// メイン部分が押し込まれてずれるため廃止した。オーバーレイはトップバー
// より下だけを覆うので、アドレスバーの入力・キー操作は奪わず、候補外の
// クリックがページに届くこともない。
function ensureAddressSuggestView(ctx) {
  if (ctx.addressSuggestView && !ctx.addressSuggestView.webContents.isDestroyed()) {
    return ctx.addressSuggestView;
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
  wc.on('focus', () => {
    // 候補Viewは表示とクリック専用で、キーボードフォーカスは持たせない
    if (!ctx.win || ctx.win.isDestroyed() || !ctx.win.isFocused()) return;
    if (typeof ctx.win.webContents.isFocused === 'function'
      && ctx.win.webContents.isFocused()) return;
    ctx.win.webContents.focus();
    if (ctx.addressSuggestOpen) {
      ctx.win.webContents.send('ui:refocus-address');
    }
  });
  ctx.addressSuggestView = view;
  ctx.addressSuggestReady = wc.loadFile(
    path.join(__dirname, 'renderer', 'address-suggest.html'),
  ).catch(() => {});
  return view;
}

// 入力開始時に addChildView すると Electron がフォーカスを候補Viewへ
// 奪ってしまい、入力状態が一瞬キャンセルされる。UI準備完了時に非表示・
// サイズ0のまま一度だけ常駐させておき、表示時は setVisible/setBounds だけ
// 切り替える。
function prepareAddressSuggestView(ctx) {
  if (!ctx || !ctx.win || ctx.win.isDestroyed()) return;
  if (settings.addressSuggest === false) return;
  const view = ensureAddressSuggestView(ctx);
  if (ctx.addressSuggestOpen) return;
  const overlayTop = CONTENT_TOP;
  if (typeof view.setVisible === 'function') view.setVisible(false);
  view.setBounds({ x: 0, y: overlayTop, width: 0, height: 0 });
  if (!ctx.win.contentView.children.includes(view)) {
    ctx.win.contentView.addChildView(view);
    if (ctx.win.isFocused()) ctx.win.webContents.focus();
  }
}

async function showAddressSuggest(ctx, payload) {
  if (!ctx.win || ctx.win.isDestroyed()) return;
  const rawItems = payload && Array.isArray(payload.items) ? payload.items : [];
  const items = rawItems.slice(0, 8).map((item) => ({
    title: String((item && item.title) || '').slice(0, 500),
    url: String((item && item.url) || '').slice(0, 8192),
    favicon: String((item && item.favicon) || '').slice(0, 4096),
    source: item && item.source === 'bookmark' ? 'bookmark' : '',
  })).filter((item) => item.url);
  if (items.length === 0) {
    hideAddressSuggest(ctx);
    return;
  }
  const view = ensureAddressSuggestView(ctx);
  const generation = ++ctx.addressSuggestGeneration;
  ctx.addressSuggestOpen = true;
  const children = ctx.win.contentView.children;
  const viewIdx = children.indexOf(view);
  let added = false;
  if (viewIdx < 0) {
    // 事前常駐されていなかった場合だけ追加する
    ctx.win.contentView.addChildView(view);
    added = true;
  } else {
    const active = ctx.tabs.get(ctx.activeTabId);
    const behindViews = [
      active && active.view,
      active && active.devtoolsView,
      ctx.devtoolsBarView,
    ].filter(Boolean);
    if (behindViews.some((behind) => children.indexOf(behind) > viewIdx)) {
      ctx.win.contentView.addChildView(view);
      added = true;
    }
  }
  await ctx.addressSuggestReady;
  // 読み込み待ちの間に閉じられた／新しい候補に置き換わっていたら何もしない
  if (generation !== ctx.addressSuggestGeneration || !ctx.addressSuggestOpen
    || !ctx.win || ctx.win.isDestroyed()) return;
  const [width, height] = ctx.win.getContentSize();
  const overlayTop = CONTENT_TOP;
  view.setBounds({
    x: 0,
    y: overlayTop,
    width,
    height: Math.max(0, height - overlayTop),
  });
  if (typeof view.setVisible === 'function'
    && (typeof view.getVisible !== 'function' || !view.getVisible())) {
    view.setVisible(true);
  }
  view.webContents.send('address-suggest:init', {
    centerX: Number(payload.centerX) || 0,
    top: Math.max(0, (Number(payload.top) || 0) - overlayTop),
    selectedIndex: Number.isInteger(payload.selectedIndex) ? payload.selectedIndex : -1,
    animate: Boolean(payload.animate),
    items,
    animations: settings.animations !== false,
    incognito: ctx.incognito,
    bgColor: settings.bgColor,
    activeTabColor: settings.activeTabColor,
  });
  // addChildView が走ったフォールバック時だけ、WebContents フォーカスと
  // アドレスバーフォーカスを明示的に戻す
  if (added && ctx.win && !ctx.win.isDestroyed()) {
    if (ctx.win.isFocused()) ctx.win.webContents.focus();
    ctx.win.webContents.send('ui:refocus-address');
  }
}

function hideAddressSuggest(ctx, notifyUi = false) {
  if (!ctx) return;
  ctx.addressSuggestGeneration += 1;
  const wasOpen = ctx.addressSuggestOpen;
  ctx.addressSuggestOpen = false;
  const view = ctx.addressSuggestView;
  if (view && !view.webContents.isDestroyed()) {
    // removeChildView すると次の表示時に addChildView が再発火して
    // フォーカスが奪われるため、非表示＋サイズ0で常駐させたままにする
    view.webContents.send('address-suggest:clear');
    if (typeof view.setVisible === 'function') view.setVisible(false);
    view.setBounds({ x: 0, y: CONTENT_TOP, width: 0, height: 0 });
  }
  if (notifyUi && wasOpen && ctx.win && !ctx.win.isDestroyed()) {
    ctx.win.webContents.send('address-suggest:closed');
  }
}

// 「起動時にタブを折りたたむ」がオンで折りたたみ状態のとき、ホバー等で
// 一時的に展開する分だけ、メインコンテンツに被さるオーバーレイViewで出す
// （ChromeのVertical Tabsのホバー展開のような感じ）。コンテンツViewは
// rendererより前面にあるため、DOMだけでは被せられない。オーバーレイ側は
// renderer/index.html をサイドバー専用モードで読み、タブ一覧・検索・
// 格納ボタン等をそのまま使う。明示的に展開した場合は通常レイアウトに戻る。
function ensureSidebarOverlayView(ctx) {
  if (ctx.sidebarOverlayView && !ctx.sidebarOverlayView.webContents.isDestroyed()) {
    return ctx.sidebarOverlayView;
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
  ctx.sidebarOverlayView = view;
  // オーバーレイにフォーカスがある間も通常ウィンドウのショートカットを効かせる
  attachShortcuts(ctx, wc);
  ctx.sidebarOverlayReady = wc.loadFile(
    path.join(__dirname, 'renderer', 'index.html'),
    { query: { sidebarOverlay: '1' } },
  ).catch((error) => {
    diag('sidebar-overlay-load-failed', {
      error: String(error && error.message ? error.message : error).slice(0, 200),
    });
  });
  return view;
}

// 補完候補オーバーレイと同じく、非表示・サイズ0で事前常駐させておき、
// 表示時は setVisible/setBounds だけ切り替えてフォーカスを奪わない。
function prepareSidebarOverlay(ctx) {
  if (!ctx || !ctx.win || ctx.win.isDestroyed()) return;
  if (!settings.startSidebarCollapsed) return;
  const view = ensureSidebarOverlayView(ctx);
  if (ctx.sidebarOverlayOpen) return;
  if (typeof view.setVisible === 'function') view.setVisible(false);
  view.setBounds({ x: OUTER_MARGIN, y: TITLEBAR_HEIGHT, width: 0, height: 0 });
  if (!ctx.win.contentView.children.includes(view)) {
    ctx.win.contentView.addChildView(view);
    if (ctx.win.isFocused()) ctx.win.webContents.focus();
  }
}

function positionSidebarOverlay(ctx) {
  if (!ctx || !ctx.sidebarOverlayOpen || !ctx.win || ctx.win.isDestroyed()
    || !ctx.sidebarOverlayView
    || ctx.sidebarOverlayView.webContents.isDestroyed()) return;
  const [width, height] = ctx.win.getContentSize();
  ctx.sidebarOverlayView.setBounds(sidebarOverlayBounds({
    windowWidth: width,
    windowHeight: height,
    sidebarWidth: settings.sidebarWidth,
    outerMargin: OUTER_MARGIN,
    titlebarHeight: TITLEBAR_HEIGHT,
  }));
}

function sendSidebarOverlayInit(ctx) {
  const view = ctx.sidebarOverlayView;
  if (!view || view.webContents.isDestroyed()) return;
  view.webContents.send('window:mode', {
    incognito: ctx.incognito,
    sidebarCollapsed: ctx.sidebarCollapsed,
    startSidebarCollapsed: Boolean(settings.startSidebarCollapsed),
  });
  sendState(ctx);
  sendDataStateTo(ctx);
}

function showSidebarOverlay(ctx) {
  if (!ctx || !ctx.win || ctx.win.isDestroyed()) return;
  if (!sidebarOverlayEligible({
    startSidebarCollapsed: settings.startSidebarCollapsed,
    sidebarCollapsed: ctx.sidebarCollapsed,
    sidebarHover: ctx.sidebarHover,
  })) return;
  if (ctx.htmlFullscreenTabId !== null || ctx.nativeFullscreen) return;
  const view = ensureSidebarOverlayView(ctx);
  ctx.sidebarOverlayOpen = true;
  const children = ctx.win.contentView.children;
  if (!children.includes(view)) {
    ctx.win.contentView.addChildView(view);
  } else if (children[children.length - 1] !== view) {
    // コンテンツより前面へ（タブメニュー等が開いていればその下に収まるよう
    // attachActiveView 側の並び直しに任せる）
    ctx.win.contentView.removeChildView(view);
    ctx.win.contentView.addChildView(view);
  }
  positionSidebarOverlay(ctx);
  if (typeof view.setVisible === 'function') view.setVisible(true);
  sendSidebarOverlayInit(ctx);
  startSidebarOverlayWatch(ctx);
}

// オーバーレイは別WebContentsのため、カーソルがコンテンツ側へ移ったときに
// rendererのpointerleaveが届かないことがある。main側でカーソル位置を
// 見張り、オーバーレイの外に出たら確実に閉じる。
// 検索入力中・タブメニュー表示中は閉じない。
function startSidebarOverlayWatch(ctx) {
  stopSidebarOverlayWatch(ctx);
  ctx.sidebarOverlayWatch = setInterval(async () => {
    if (!ctx.sidebarOverlayOpen || !ctx.win || ctx.win.isDestroyed()) {
      stopSidebarOverlayWatch(ctx);
      return;
    }
    if (ctx.tabMenuTargetId !== null) return;
    const cursor = screen.getCursorScreenPoint();
    const winBounds = ctx.win.getContentBounds();
    const [width, height] = ctx.win.getContentSize();
    const rect = sidebarOverlayBounds({
      windowWidth: width,
      windowHeight: height,
      sidebarWidth: settings.sidebarWidth,
      outerMargin: OUTER_MARGIN,
      titlebarHeight: TITLEBAR_HEIGHT,
    });
    const x = cursor.x - winBounds.x;
    const y = cursor.y - winBounds.y;
    const inside = x >= 0 && x < rect.x + rect.width
      && y >= rect.y - TITLEBAR_HEIGHT && y < rect.y + rect.height;
    if (inside) return;
    // 検索入力中は閉じない
    const view = ctx.sidebarOverlayView;
    if (view && !view.webContents.isDestroyed()) {
      try {
        const holding = await view.webContents.executeJavaScript(
          SIDEBAR_OVERLAY_HOLDING_SCRIPT,
        );
        if (holding) return;
      } catch { /* 確認できなければ閉じる側に倒す */ }
    }
    ctx.sidebarHover = false;
    hideSidebarOverlay(ctx);
    layout(ctx);
  }, 150);
}

function stopSidebarOverlayWatch(ctx) {
  if (ctx && ctx.sidebarOverlayWatch) {
    clearInterval(ctx.sidebarOverlayWatch);
    ctx.sidebarOverlayWatch = null;
  }
}

function hideSidebarOverlay(ctx) {
  if (!ctx) return;
  ctx.sidebarOverlayOpen = false;
  stopSidebarOverlayWatch(ctx);
  const view = ctx.sidebarOverlayView;
  if (view && !view.webContents.isDestroyed()) {
    if (typeof view.setVisible === 'function') view.setVisible(false);
    view.setBounds({ x: OUTER_MARGIN, y: TITLEBAR_HEIGHT, width: 0, height: 0 });
  }
}

async function tabContextAction(ctx, id, action) {
  const tab = ctx.tabs.get(id);
  if (!tab) return;
  if (action === 'new-tab') {
    createTab(ctx, startPageUrl(ctx));
  } else if (action === 'new-window') {
    // シークレットウィンドウ内ではシークレットの新規ウィンドウを開く
    // （通常ウィンドウを開くと履歴等が残る側に移ってしまうため）
    createWindow({ incognito: ctx.incognito });
  } else if (action === 'reload') {
    reloadTab(ctx, tab);
  } else if (action === 'reload-no-cache') {
    // HTTPキャッシュだけ消す。Cookie・ログイン状態は消さない。
    // キャッシュはセッション共有なので、同ウィンドウの他タブ分も消える
    const ses = tab.view && !tab.view.webContents.isDestroyed()
      ? tab.view.webContents.session
      : (ctx.partition ? session.fromPartition(ctx.partition) : session.defaultSession);
    try { await ses.clearCache(); } catch { /* 消せなくても再読み込みはする */ }
    if (ctx.tabs.has(id)) reloadTab(ctx, tab, { ignoreCache: true });
  } else if (action === 'close-others') {
    // 表示中のタブのうち、右クリックしたタブ以外を閉じる（休止中も対象）。
    // 他ワークスペース／折りたたみグループのタブは巻き込まない。
    // 閉じたタブは Ctrl+Shift+T で戻せるよう closeTab 経由にする
    for (const other of visibleTabs(ctx)) {
      if (other.id !== id) closeTab(ctx, other.id);
    }
    if (ctx.tabs.has(id)) activateTab(ctx, id);
  } else if (action === 'close-left' || action === 'close-right') {
    const ids = visibleTabs(ctx).map((item) => item.id);
    const index = ids.indexOf(id);
    if (index >= 0) {
      const targets = action === 'close-left' ? ids.slice(0, index) : ids.slice(index + 1);
      for (const otherId of targets) closeTab(ctx, otherId);
    }
  } else if (action === 'duplicate') {
    createTab(ctx, tab.errorUrl || tab.pendingUrl || tab.url, {
      title: tab.title, favicon: tab.favicon, favicons: tab.favicons,
      muted: tab.muted, volume: tab.volume, pinned: tab.pinned,
      groupId: tab.groupId, groupName: tab.groupName,
      groupCollapsed: tab.groupCollapsed, workspace: tab.workspace,
    });
  } else if (action === 'mute') {
    setTabMuted(ctx, tab, !tab.muted);
  } else if (action.startsWith('volume:')) {
    setTabVolume(ctx, tab, Number(action.slice(7)) / 100);
  } else if (action === 'pin') {
    toggleTabPinned(ctx, tab);
  } else if (action.startsWith('group-new')) {
    const name = action.includes(':') ? action.slice(action.indexOf(':') + 1) : 'グループ';
    groupTab(ctx, tab, name);
  } else if (action === 'group-join-active') {
    const active = ctx.tabs.get(ctx.activeTabId);
    if (active && active.groupId) {
      tab.groupId = active.groupId;
      tab.groupName = active.groupName;
      tab.groupCollapsed = false;
      sendState(ctx);
      saveSession(ctx);
    }
  } else if (action === 'group-remove') {
    ungroupTab(ctx, tab);
  } else if (action === 'group-toggle') {
    toggleTabGroup(ctx, tab);
  } else if (action === 'workspace-next') {
    tab.workspace = (tab.workspace || 0) + 1;
    switchWorkspace(ctx, tab.workspace - (ctx.workspace || 0));
    saveSession(ctx);
  } else if (action === 'devtools') {
    toggleDevTools(ctx, tab);
  } else if (action === 'copy-url') {
    const url = tabDisplayUrl(tab);
    if (!url) return;
    clipboard.writeText(url);
    if (ctx.win && !ctx.win.isDestroyed()) {
      ctx.win.webContents.send('ui:toast', 'URLをコピーしました');
    }
  }
}

// ---------- IPC ----------
function withCtx(event, fn) {
  // UIのメインフレームからのIPCだけ受ける
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return;
  const ctx = ctxFromSender(event.sender);
  if (ctx) fn(ctx);
}

ipcMain.on('ui:ready', (event) => withCtx(event, (ctx) => {
  // UIが再読み込みされたら、main側のパネル/格納状態も初期に戻してずれないようにする
  ctx.sidePanelOpen = false;
  ctx.sidebarCollapsed = Boolean(settings.startSidebarCollapsed);
  ctx.sidebarHover = false;
  hideSidebarOverlay(ctx);
  closeTabMenu(ctx);
  hideAddressSuggest(ctx);
  ctx.win.webContents.send('window:mode', {
    incognito: ctx.incognito,
    sidebarCollapsed: ctx.sidebarCollapsed,
    startSidebarCollapsed: Boolean(settings.startSidebarCollapsed),
  });
  // タブはUIの読み込み完了前に作られるため、UI側が後から前面に来て
  // コンテンツを覆う競合があり得る。準備完了時点で付け直して最前面にする。
  attachActiveView(ctx);
  layout(ctx);
  prepareAddressSuggestView(ctx);
  prepareSidebarOverlay(ctx);
  sendState(ctx);
  sendDataStateTo(ctx);
  sendMaximized(ctx);
  sendFullscreenUi(ctx);
  if (!app.isPackaged && process.env.TAMAGO_E2E === '1' && !e2eReadyReported) {
    e2eReadyReported = true;
    console.log('[tamago-e2e] ui-ready');
    setTimeout(() => app.quit(), 100);
  }
}));
ipcMain.on('ui:panel', (event, open) => withCtx(event, (ctx) => {
  ctx.sidePanelOpen = Boolean(open);
  layout(ctx);
}));
ipcMain.on('ui:sidebar-collapsed', (event, collapsed) => withCtx(event, (ctx) => {
  ctx.sidebarCollapsed = Boolean(collapsed);
  ctx.sidebarHover = false;
  hideSidebarOverlay(ctx);
  // オーバーレイの展開ボタンから明示展開されたら、メインUI側の
  // 格納状態も解除して通常レイアウトに組み込む
  if (!ctx.sidebarCollapsed && ctx.sidebarOverlayView
    && event.sender === ctx.sidebarOverlayView.webContents
    && ctx.win && !ctx.win.isDestroyed()) {
    ctx.win.webContents.send('sidebar:set-collapsed', false);
  }
  layout(ctx);
}));
ipcMain.on('ui:sidebar-hover', (event, hover) => withCtx(event, (ctx) => {
  ctx.sidebarHover = Boolean(hover);
  if (ctx.sidebarHover) showSidebarOverlay(ctx);
  else hideSidebarOverlay(ctx);
  layout(ctx);
}));
ipcMain.on('ui:sidebar-overlay-ready', (event) => withCtx(event, (ctx) => {
  sendSidebarOverlayInit(ctx);
}));
ipcMain.on('workspace:cycle', (event, delta) => withCtx(event, (ctx) => switchWorkspace(ctx, delta)));

ipcMain.on('window:minimize', (event) => withCtx(event, (ctx) => ctx.win.minimize()));
ipcMain.on('window:toggle-maximize', (event) => withCtx(event, (ctx) => toggleMaximize(ctx)));
ipcMain.on('window:close', (event) => withCtx(event, (ctx) => ctx.win.close()));
ipcMain.on('window:new-incognito', (event) => withCtx(event, () => createWindow({ incognito: true })));

ipcMain.on('tab:create', (event, input) => withCtx(event, (ctx) => {
  const url = input ? resolveInput(ctx, input) : startPageUrl(ctx);
  if (!isInternalUrl(url) && !/^(file|data):/i.test(url)) {
    confirmOpenExternal(ctx, url);
    return;
  }
  createTab(ctx, url);
}));
ipcMain.on('tab:close', (event, id) => withCtx(event, (ctx) => closeTab(ctx, id)));
ipcMain.on('tab:activate', (event, id) => withCtx(event, (ctx) => activateTab(ctx, id)));
ipcMain.on('tab:reorder', (event, id, toIndex) => withCtx(event, (ctx) => reorderTab(ctx, id, toIndex)));
ipcMain.on('tab:context-action', (event, id, action) => withCtx(event, (ctx) => {
  tabContextAction(ctx, id, String(action || ''));
}));
// Ctrl+ホイールズーム（タブ用preloadから）。送信元が実在するタブの
// WebContentsであることを確認し、そのタブだけを拡大縮小する
ipcMain.on('tab:wheel-zoom', (event, deltaY) => {
  const delta = Math.max(-240, Math.min(240, Number(deltaY) || 0));
  if (!delta) return;
  for (const ctx of windows) {
    const tab = [...ctx.tabs.values()].find(
      (t) => t.view && t.view.webContents === event.sender,
    );
    if (tab) {
      // deltaYは下スクロールで正＝縮小。1ノッチ（約100）で約16%変わり、
      // ピンチの細かい刻みでも滑らかに追従する。既定値（通常100%）の
      // 近くを通ったらぴったり吸着し、回し続けたら抜けられる（zoom.js）
      const next = nextWheelZoom({
        current: event.sender.getZoomFactor(),
        delta,
        defaultZoom: settings.defaultZoom,
        snapped: Boolean(tab.zoomSnapped),
        accumulatedDelta: tab.zoomSnapDelta || 0,
      });
      tab.zoomSnapped = next.snapped;
      tab.zoomSnapDelta = next.accumulatedDelta;
      setTabZoom(ctx, tab, next.factor);
      return;
    }
  }
});
// 動画の有無・PiP状態（タブ用preloadから）。送信元が実在するタブの
// WebContentsであることを確認する（iframe内動画の報告も受ける）
ipcMain.on('tab:video-state', (event, state) => {
  for (const ctx of windows) {
    const tab = [...ctx.tabs.values()].find(
      (t) => t.view && t.view.webContents === event.sender,
    );
    if (tab) {
      tab.hasVideo = Boolean(state && state.hasVideo);
      tab.pipActive = Boolean(state && state.pipActive);
      if (tab.id === ctx.activeTabId) sendState(ctx);
      return;
    }
  }
});
ipcMain.on('nav:toggle-pip', (event) => withCtx(event, (ctx) => {
  togglePictureInPicture(ctx);
}));
ipcMain.on('ui:tab-menu-open', (event, tabId, x, y) => withCtx(event, (ctx) => {
  const fromOverlay = ctx.sidebarOverlayView
    && event.sender === ctx.sidebarOverlayView.webContents;
  openTabMenu(
    ctx,
    tabId,
    (Number(x) || 0) + (fromOverlay ? OUTER_MARGIN : 0),
    (Number(y) || 0) + (fromOverlay ? TITLEBAR_HEIGHT : 0),
  );
}));
// オーバーレイ側からの操作は、送信元がそのウィンドウのメニューView
// であることを確認してから受ける
function withTabMenuCtx(event, fn) {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return;
  for (const ctx of windows) {
    if (ctx.tabMenuView && !ctx.tabMenuView.webContents.isDestroyed()
      && ctx.tabMenuView.webContents === event.sender) {
      fn(ctx);
      return;
    }
  }
}
ipcMain.on('ui:tab-menu-action', (event, action) => withTabMenuCtx(event, (ctx) => {
  const targetId = ctx.tabMenuTargetId;
  closeTabMenu(ctx);
  if (targetId !== null) tabContextAction(ctx, targetId, String(action || ''));
}));
ipcMain.on('ui:tab-menu-close', (event) => {
  // UI側からもオーバーレイ側からも閉じられる
  let handled = false;
  withTabMenuCtx(event, (ctx) => { handled = true; closeTabMenu(ctx); });
  if (!handled) withCtx(event, (ctx) => closeTabMenu(ctx));
});
ipcMain.on('nav:zoom-reset', (event) => withCtx(event, (ctx) => {
  const active = ctx.tabs.get(ctx.activeTabId);
  if (active && active.view) {
    active.zoomSnapped = false;
    setTabZoom(ctx, active, settings.defaultZoom);
  }
}));
ipcMain.on('ui:address-suggest-show', (event, payload) => withCtx(event, (ctx) => {
  showAddressSuggest(ctx, payload);
}));
ipcMain.on('ui:address-suggest-hide', (event) => withCtx(event, (ctx) => {
  hideAddressSuggest(ctx);
}));
// 補完候補オーバーレイ側からの操作は、送信元がそのウィンドウの
// オーバーレイViewであることを確認してから受ける
function withAddressSuggestCtx(event, fn) {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return;
  for (const ctx of windows) {
    if (ctx.addressSuggestView && !ctx.addressSuggestView.webContents.isDestroyed()
      && ctx.addressSuggestView.webContents === event.sender) {
      fn(ctx);
      return;
    }
  }
}
ipcMain.on('ui:address-suggest-choose', (event, url) => withAddressSuggestCtx(event, (ctx) => {
  const value = String(url || '').slice(0, 8192);
  hideAddressSuggest(ctx);
  if (value && ctx.win && !ctx.win.isDestroyed()) {
    ctx.win.webContents.send('address-suggest:choose', value);
  }
}));
ipcMain.on('ui:address-suggest-overlay-close', (event) => withAddressSuggestCtx(event, (ctx) => {
  hideAddressSuggest(ctx, true);
}));

ipcMain.on('nav:go', (event, input) => {
  // 空入力のEnterでは遷移しない（スタートページへ飛ばさない）
  if (!String(input || '').trim()) return;
  withCtx(event, (ctx) => navigateActive(ctx, resolveInput(ctx, input)));
});
ipcMain.on('nav:home', (event) => withCtx(event, (ctx) => {
  const url = settings.homeUrl.trim()
    ? resolveInput(ctx, settings.homeUrl)
    : startPageUrl(ctx);
  navigateActive(ctx, url);
}));
ipcMain.on('nav:back', (event) => withCtx(event, (ctx) => {
  const active = ctx.tabs.get(ctx.activeTabId);
  if (active && active.view) goBack(active.view.webContents);
}));
ipcMain.on('nav:forward', (event) => withCtx(event, (ctx) => {
  const active = ctx.tabs.get(ctx.activeTabId);
  if (active && active.view) goForward(active.view.webContents);
}));
ipcMain.on('nav:reload', (event) => withCtx(event, (ctx) => {
  const active = ctx.tabs.get(ctx.activeTabId);
  if (!active) return;
  ensureView(ctx, active, { loadPending: false });
  if (active.errorUrl) safeLoad(ctx, active, active.errorUrl);
  else if (!active.view.webContents.getURL()
    || active.view.webContents.getURL() === 'about:blank') {
    safeLoad(ctx, active, active.url || startPageUrl(ctx));
  } else active.view.webContents.reload();
}));
ipcMain.on('nav:stop', (event) => withCtx(event, (ctx) => {
  const active = ctx.tabs.get(ctx.activeTabId);
  if (active && active.view) active.view.webContents.stop();
}));
ipcMain.on('find:query', (event, text, options) => withCtx(event, (ctx) => {
  const active = ctx.tabs.get(ctx.activeTabId);
  if (!active || !active.view) return;
  const query = String(text || '');
  if (!query) {
    stopFind(ctx, active);
    return;
  }
  active.view.webContents.findInPage(query, {
    forward: !options || options.forward !== false,
    findNext: Boolean(options && options.findNext),
  });
}));
ipcMain.on('find:stop', (event) => withCtx(event, (ctx) => {
  stopFind(ctx, ctx.tabs.get(ctx.activeTabId));
}));

ipcMain.on('bookmark:toggle-current', (event) => withCtx(event, (ctx) => toggleCurrentBookmark(ctx)));
ipcMain.on('bookmark:remove', (event, id) => withCtx(event, () => {
  bookmarks = bookmarks.filter((b) => b.id !== id);
  saveBookmarks();
  sendDataState(true);
}));
ipcMain.on('bookmark:open', (event, id, options) => withCtx(event, (ctx) => {
  const bookmark = bookmarks.find((b) => b.id === id);
  if (bookmark) openUrl(ctx, bookmark.url, { newTab: Boolean(options && options.newTab) });
}));

ipcMain.on('history:open', (event, id, options) => withCtx(event, (ctx) => {
  if (ctx.incognito) return;
  const entry = history.find((h) => h.id === id);
  if (entry) openUrl(ctx, entry.url, { newTab: Boolean(options && options.newTab) });
}));
ipcMain.on('history:remove', (event, id) => withCtx(event, (ctx) => {
  if (ctx.incognito) return;
  history = history.filter((h) => h.id !== id);
  flushHistory();
  sendDataState(true);
}));
ipcMain.on('history:clear', (event) => withCtx(event, (ctx) => {
  if (ctx.incognito) return;
  history = [];
  flushHistory();
  sendDataState(true);
}));

// 実行ファイル系は、開く前に一度確認する（ダウンロードしただけで実行しない）
const EXECUTABLE_EXTENSIONS = new Set([
  '.exe', '.msi', '.bat', '.cmd', '.com', '.scr', '.ps1', '.vbs', '.js',
  '.jar', '.dmg', '.pkg', '.sh', '.appimage',
]);
async function openDownloadFile(ctx, entry) {
  if (!entry || !entry.path || entry.state !== 'completed') return;
  const ext = path.extname(entry.path).toLowerCase();
  if (EXECUTABLE_EXTENSIONS.has(ext) && ctx.win && !ctx.win.isDestroyed()) {
    const result = await dialog.showMessageBox(ctx.win, {
      type: 'warning',
      buttons: ['開く', 'キャンセル'],
      defaultId: 1,
      cancelId: 1,
      message: '実行ファイルを開きますか？',
      detail: `${entry.filename}
ダウンロード元を信頼できる場合だけ開いてください。`,
    });
    if (result.response !== 0) return;
  }
  shell.openPath(entry.path).catch(() => {});
}

function findDownload(ctx, id) {
  const list = ctx.incognito ? ctx.downloads : downloads;
  return list.find((d) => d.id === id);
}
ipcMain.on('download:open-folder', (event, id) => withCtx(event, (ctx) => {
  const entry = findDownload(ctx, id);
  if (entry && entry.path) shell.showItemInFolder(entry.path);
}));
ipcMain.on('download:open-file', (event, id) => withCtx(event, (ctx) => {
  openDownloadFile(ctx, findDownload(ctx, id));
}));
ipcMain.on('download:cancel', (event, id) => withCtx(event, (ctx) => {
  // 自分のウィンドウから見えるダウンロードだけキャンセルできる
  // （シークレットから通常側のダウンロードを止められないように）
  if (!findDownload(ctx, id)) return;
  const record = downloadItems.get(id);
  if (record) record.item.cancel();
}));
ipcMain.on('download:clear-finished', (event) => withCtx(event, (ctx) => {
  if (ctx.incognito) {
    ctx.downloads = ctx.downloads.filter((d) => !d.finished);
  } else {
    downloads = downloads.filter((d) => !d.finished);
    saveDownloads();
  }
  sendDataState(true);
}));

// 設定変更の即時反映: レイアウト、ズーム、疑似最大化の下余白。
// ズームは既定値が変わったときだけ全タブへ反映する
// （テーマ色等を変えただけで手動ズームが戻らないように）。
function applySettings({ zoomChanged = false, addressSuggestChanged = false } = {}) {
  for (const ctx of windows) {
    if (ctx.win && !ctx.win.isDestroyed()) {
      ctx.win.setBackgroundColor(ctx.incognito ? '#4a4230' : settings.bgColor);
    }
    layout(ctx);
    if (zoomChanged) {
      for (const tab of ctx.tabs.values()) {
        tab.zoomFactor = null;
        if (tab.view) tab.view.webContents.setZoomFactor(settings.defaultZoom);
      }
    }
    if (addressSuggestChanged && settings.addressSuggest !== false) {
      prepareAddressSuggestView(ctx);
    }
    if (settings.startSidebarCollapsed) {
      prepareSidebarOverlay(ctx);
    } else if (ctx.sidebarOverlayOpen) {
      ctx.sidebarHover = false;
      hideSidebarOverlay(ctx);
    }
    refitPseudoMaximize(ctx);
    updateWebstoreBadge(ctx);
    if (ctx.devtools.open) sendDevToolsBarInit(ctx);
  }
  // PWA専用ウィンドウも疑似最大化の下余白と、theme_color が
  // 無い場合のバー色（tamagoの背景色）を追従させる
  for (const state of pwaTitlebars.values()) {
    state.colors = pwaTitlebarColors(state.entry.themeColor, settings.bgColor);
    if (state.win && !state.win.isDestroyed()) {
      state.win.setBackgroundColor(state.colors.background);
    }
    refitPseudoMaximize(state);
    layoutPwaWindow(state);
    sendPwaTitlebarState(state);
  }
  sendDataState(true);
}

function updateSettings(partial) {
  if (!partial || typeof partial !== 'object') return;
  const prevZoom = settings.defaultZoom;
  const prevAddressSuggest = settings.addressSuggest !== false;
  const prevExtensionsInIncognito = settings.extensionsInIncognito;
  // downloadDir はフォルダ選択ダイアログ／リセット経由でのみ変える
  const { downloadDir: _ignored, ...rest } = partial;
  settings = sanitizeSettings({ ...settings, ...rest });
  saveSettings();
  applySettings({
    zoomChanged: settings.defaultZoom !== prevZoom,
    addressSuggestChanged: (settings.addressSuggest !== false) !== prevAddressSuggest,
  });
  if (settings.extensionsInIncognito !== prevExtensionsInIncognito) {
    syncAllExtensionSessions().catch(() => {});
  }
}

ipcMain.on('settings:update', (event, partial) => withCtx(event, () => updateSettings(partial)));

// 設定の初期化。確認を挟み、設定だけを既定値に戻す
// （ブックマーク・履歴・ダウンロード記録・セッションは消さない）
async function resetSettingsWithConfirm(ctx) {
  if (!ctx || !ctx.win || ctx.win.isDestroyed()) return false;
  const result = await dialog.showMessageBox(ctx.win, {
    type: 'question',
    title: '設定の初期化',
    message: '設定をすべて初期化しますか？',
    detail: 'テーマ・サイズ・検索エンジン・起動時・タブ休止・最大化時の余白・'
      + 'ダウンロード先・ズーム・文字サイズが既定値に戻ります。\n'
      + 'ブックマーク・履歴・ダウンロード記録・開いているタブは消えません。',
    buttons: ['初期化する', 'やめる'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (result.response !== 0) return false;
  settings = { ...DEFAULT_SETTINGS };
  saveSettings();
  applySettings({ zoomChanged: true });
  // 拡張の一覧自体は消さないが、シークレットでの有効化は既定オフに戻る
  syncAllExtensionSessions().catch(() => {});
  return true;
}

ipcMain.handle('settings:reset', (event) => {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return false;
  return resetSettingsWithConfirm(ctxFromSender(event.sender));
});

async function pickDownloadDir(ctx) {
  if (!ctx || !ctx.win || ctx.win.isDestroyed()) return null;
  const result = await dialog.showOpenDialog(ctx.win, {
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: settings.downloadDir || app.getPath('downloads'),
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  settings = sanitizeSettings({ ...settings, downloadDir: result.filePaths[0] });
  saveSettings();
  sendDataState(true);
  return settings.downloadDir;
}

ipcMain.handle('settings:pick-download-dir', (event) => {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return null;
  return pickDownloadDir(ctxFromSender(event.sender));
});

function clearDownloadDir() {
  settings = sanitizeSettings({ ...settings, downloadDir: '' });
  saveSettings();
  sendDataState(true);
}
ipcMain.on('settings:clear-download-dir', (event) => withCtx(event, () => clearDownloadDir()));
ipcMain.handle('extensions:pick', (event) => {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return { ok: false };
  return pickExtensionDir(ctxFromSender(event.sender));
});
ipcMain.on('extensions:set-enabled', (event, extPath, enabled) => withCtx(event, () => {
  setExtensionEnabled(String(extPath || ''), Boolean(enabled)).catch(() => {});
}));
ipcMain.on('extensions:remove', (event, extPath) => withCtx(event, () => {
  removeExtensionEntry(String(extPath || '')).catch(() => {});
}));
ipcMain.on('extensions:open-popup', (event, extPath) => withCtx(event, (ctx) => {
  openExtensionPopup(ctx, String(extPath || '')).catch(() => {});
}));
ipcMain.on('extensions:set-pinned', (event, extPath, pinned) => withCtx(event, () => {
  setExtensionPinned(String(extPath || ''), Boolean(pinned));
}));
// トップバーの固定アイコンから。アイコン位置をアンカーとして渡す
ipcMain.on('extensions:open-pinned', (event, extPath, anchor) => withCtx(event, (ctx) => {
  const centerX = anchor && Number.isFinite(Number(anchor.centerX))
    ? Number(anchor.centerX)
    : null;
  openExtensionPopup(
    ctx,
    String(extPath || ''),
    centerX === null ? null : { centerX },
  ).catch(() => {});
}));
ipcMain.on('nav:toggle-translate', (event) => withCtx(event, (ctx) => {
  togglePageTranslation(ctx, ctx.tabs.get(ctx.activeTabId)).catch(() => {});
}));
ipcMain.on('nav:toggle-reader', (event) => withCtx(event, (ctx) => {
  toggleReader(ctx, ctx.tabs.get(ctx.activeTabId)).catch(() => {});
}));
ipcMain.on('nav:install-pwa', (event) => withCtx(event, (ctx) => {
  installPwa(ctx, ctx.tabs.get(ctx.activeTabId)).catch(() => {});
}));
ipcMain.on('pwa:open-app', (event, id) => withCtx(event, (ctx) => {
  if (!ctx.incognito) openPwaApp(String(id || ''));
}));
ipcMain.on('pwa:remove-app', (event, id) => withCtx(event, (ctx) => {
  if (!ctx.incognito) removePwaApp(String(id || ''));
}));
// 専用ウィンドウのChrome風タイトルバー。送信元がその専用
// ウィンドウのタイトルバーである場合だけ受ける。URLはレンダラーから
// 受け取らず、ページViewの現在のURLをそのまま使う。
// 「tamagoで開く」でも専用ウィンドウは閉じない
ipcMain.on('ui:pwa-titlebar-ready', (event) => {
  const state = pwaTitlebarFromEvent(event);
  if (state) sendPwaTitlebarState(state);
});
ipcMain.on('ui:pwa-titlebar-menu-state', (event, open) => {
  const state = pwaTitlebarFromEvent(event);
  if (!state) return;
  state.menuOpen = Boolean(open);
  layoutPwaWindow(state);
});
ipcMain.on('ui:pwa-titlebar-menu-action', (event, action) => {
  const state = pwaTitlebarFromEvent(event);
  if (!state) return;
  closePwaMenu(state, { focusPage: true });
  const { win, pageView } = state;
  if (win.isDestroyed() || pageView.webContents.isDestroyed()) return;
  const url = pageView.webContents.getURL() || state.entry.startUrl;
  if (action === 'open-in-tamago') {
    openUrlInNormalWindow(url);
  } else if (action === 'reload') {
    pageView.webContents.reload();
  } else if (action === 'copy-url' && isPwaOpenableUrl(url)) {
    clipboard.writeText(url);
  }
});
ipcMain.on('ui:pwa-titlebar-window-action', (event, action) => {
  const state = pwaTitlebarFromEvent(event);
  if (!state || state.win.isDestroyed()) return;
  if (action === 'minimize') {
    state.win.minimize();
  } else if (action === 'toggle-maximize') {
    toggleMaximize(state);
  } else if (action === 'close') {
    state.win.close();
  }
});
ipcMain.handle('import:bookmarks', (event) => {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return { ok: false };
  return importBookmarks(ctxFromSender(event.sender));
});
ipcMain.handle('import:passwords', (event) => {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return { ok: false };
  return importPasswords(ctxFromSender(event.sender));
});
ipcMain.on('passwords:remove', (event, id) => withCtx(event, () => removePassword(id)));
// ポップアップ外クリック（透明キャッチャー）と翻訳ポップアップの操作。
// 送信元がそのウィンドウのオーバーレイViewであることを確認する。
function withOverlayCtx(event, viewKey, fn) {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return;
  for (const ctx of windows) {
    const view = ctx[viewKey];
    if (view && !view.webContents.isDestroyed() && view.webContents === event.sender) {
      fn(ctx);
      return;
    }
  }
}
ipcMain.on('ui:extension-popup-close', (event) => {
  withOverlayCtx(event, 'extPopupCatcherView', (ctx) => closeExtensionPopup(ctx));
});
ipcMain.on('ui:translate-popup-close', (event) => {
  withOverlayCtx(event, 'translatePopupView', (ctx) => closeTranslatePopup(ctx));
});
ipcMain.on('ui:translate-popup-height', (event, height) => {
  withOverlayCtx(event, 'translatePopupView', (ctx) => {
    const value = Math.round(Number(height) || 0);
    if (value > 0 && value !== ctx.translatePopupHeight) {
      ctx.translatePopupHeight = Math.min(value, 600);
      positionTranslatePopup(ctx);
    }
  });
});
// DevToolsバーの操作（閉じる／ドック切替／境界ドラッグ）
ipcMain.on('ui:devtools-bar-action', (event, action) => {
  withOverlayCtx(event, 'devtoolsBarView', (ctx) => {
    if (action === 'close') {
      toggleDevTools(ctx, ctx.tabs.get(ctx.activeTabId));
    } else if (action === 'dock-bottom' || action === 'dock-right') {
      setDevToolsDock(ctx, action === 'dock-right' ? 'right' : 'bottom');
    }
  });
});
ipcMain.on('ui:devtools-bar-resize', (event, payload) => {
  withOverlayCtx(event, 'devtoolsBarView', (ctx) => {
    if (!payload) return;
    resizeDevTools(
      ctx,
      Number(payload.deltaX) || 0,
      Number(payload.deltaY) || 0,
      Number(payload.startSize) || (ctx.devtools.dock === 'right'
        ? ctx.devtools.rightSize
        : ctx.devtools.bottomSize),
    );
  });
});
ipcMain.handle('webstore:assess', async (event, id) => {
  const ctx = webstoreCtxFromSender(event, String(id || ''));
  // シークレットではバッジ自体を出さない（判定通信もしない）
  if (!ctx || ctx.incognito || !settings.webstoreBadge) return { ok: false, reason: 'disabled' };
  try {
    return await webstoreAssess(String(id || ''));
  } catch (error) {
    diag('webstore-assess-failed', {
      error: String(error && error.message ? error.message : error).slice(0, 200),
    });
    return { ok: false, reason: 'fetch-failed' };
  }
});
ipcMain.handle('webstore:add', async (event, id) => {
  const ctx = webstoreCtxFromSender(event, String(id || ''));
  if (!ctx || ctx.incognito || !settings.webstoreBadge) return { ok: false, reason: 'disabled' };
  try {
    return await webstoreAdd(ctx, String(id || ''));
  } catch (error) {
    diag('webstore-add-failed', {
      error: String(error && error.message ? error.message : error).slice(0, 200),
    });
    toast(ctx, 'tamagoに追加できませんでした');
    return { ok: false, reason: 'failed' };
  }
});
// バッジの高さ報告を受けてオーバーレイViewを合わせる
// （空き部分がページのクリックを奪わないように）
ipcMain.on('ui:webstore-badge-height', (event, height) => {
  const sender = event && event.sender;
  if (!sender || sender.isDestroyed()) return;
  for (const ctx of windows) {
    if (ctx.webstoreBadgeView
      && !ctx.webstoreBadgeView.webContents.isDestroyed()
      && ctx.webstoreBadgeView.webContents === sender) {
      const value = Math.round(Number(height) || 0);
      if (value > 0 && value !== ctx.webstoreBadgeHeight) {
        ctx.webstoreBadgeHeight = Math.min(value, 600);
        positionWebstoreBadge(ctx);
      }
      return;
    }
  }
});
ipcMain.on('update:check', (event) => withCtx(event, () => checkForUpdates()));
ipcMain.on('update:restart', (event) => withCtx(event, () => restartToUpdate()));
ipcMain.on('crash:open-issue', (event) => withCtx(event, (ctx) => {
  if (!crashReporterHost || !ctx.win || ctx.win.isDestroyed()) return;
  shell.openExternal(crashReporterHost.issueUrl()).catch(() => {});
}));


// ---------- インポート（ブックマーク／パスワード） ----------
// ファイル選択はmain側ダイアログ。解析は import-data.js の純粋関数。
async function pickImportFile(ctx, title, extensions) {
  if (!ctx || !ctx.win || ctx.win.isDestroyed()) return null;
  const result = await dialog.showOpenDialog(ctx.win, {
    title,
    properties: ['openFile'],
    filters: [{ name: title, extensions }, { name: 'すべてのファイル', extensions: ['*'] }],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  try {
    return fs.readFileSync(result.filePaths[0], 'utf8');
  } catch {
    return null;
  }
}

async function importBookmarks(ctx) {
  const text = await pickImportFile(ctx, 'ブックマークHTMLを選ぶ', ['html', 'htm']);
  if (text === null) return { ok: false, cancelled: true };
  const entries = parseBookmarksHtml(text);
  if (entries.length === 0) {
    toast(ctx, 'ブックマークが見つかりませんでした');
    return { ok: false, added: 0, skipped: 0 };
  }
  const known = new Set(bookmarks.map((b) => b.url));
  let added = 0;
  let skipped = 0;
  const fresh = [];
  for (const entry of entries) {
    if (known.has(entry.url) || bookmarks.length + fresh.length >= 1000) {
      skipped += 1;
      continue;
    }
    known.add(entry.url);
    fresh.push({
      id: nextDataId++,
      title: entry.title.slice(0, 500),
      url: entry.url.slice(0, 4096),
      createdAt: Date.now(),
      favicon: '',
    });
    added += 1;
  }
  bookmarks = [...fresh, ...bookmarks];
  saveBookmarks();
  sendDataState(true);
  toast(ctx, `ブックマークを${added}件追加しました（${skipped}件スキップ）`);
  return { ok: true, added, skipped };
}

async function importPasswords(ctx) {
  // 平文保存はしない。OSの暗号化が使えない環境では取り込まない
  const weakBackend = process.platform === 'linux'
    && typeof safeStorage.getSelectedStorageBackend === 'function'
    && safeStorage.getSelectedStorageBackend() === 'basic_text';
  if (!safeStorage.isEncryptionAvailable() || weakBackend) {
    toast(ctx, 'この環境では暗号化保存が使えないため、パスワードを取り込めません');
    return { ok: false, reason: 'encryption-unavailable', added: 0, skipped: 0 };
  }
  const text = await pickImportFile(ctx, 'パスワードCSVを選ぶ', ['csv']);
  if (text === null) return { ok: false, cancelled: true };
  const entries = parsePasswordsCsv(text);
  if (entries.length === 0) {
    toast(ctx, 'パスワードが見つかりませんでした');
    return { ok: false, added: 0, skipped: 0 };
  }
  const keyOf = (url, username) => `${url}\n${username}`;
  const known = new Set(passwords.map((entry) => keyOf(entry.url, entry.username)));
  let added = 0;
  let skipped = 0;
  for (const entry of entries) {
    if (known.has(keyOf(entry.url, entry.username)) || passwords.length >= 5000) {
      skipped += 1;
      continue;
    }
    known.add(keyOf(entry.url, entry.username));
    passwords.push({
      id: nextDataId++,
      name: entry.name.slice(0, 200),
      url: entry.url.slice(0, 4096),
      username: entry.username.slice(0, 500),
      encrypted: safeStorage.encryptString(entry.password).toString('base64'),
      createdAt: Date.now(),
    });
    added += 1;
  }
  savePasswords();
  sendDataState(true);
  toast(ctx, `パスワードを${added}件追加しました（${skipped}件スキップ）`);
  return { ok: true, added, skipped };
}

function removePassword(id) {
  passwords = passwords.filter((entry) => entry.id !== id);
  savePasswords();
  sendDataState(true);
}

// 現在のページのオリジンに合う保存パスワード（自動入力用）
function passwordsForUrl(url) {
  let origin;
  try { origin = new URL(url).origin; } catch { return []; }
  return passwords.filter((entry) => {
    try { return new URL(entry.url).origin === origin; } catch { return false; }
  });
}

// 右クリックメニュー用。シークレットでは出さない（Chromeと同じ扱い）
function passwordMenuItems(ctx, tab) {
  if (!ctx || ctx.incognito || !tab || !/^https?:/i.test(tab.url || '')) return [];
  return passwordsForUrl(tab.url).slice(0, 5).map((entry) => ({
    label: entry.username
      ? `保存したパスワードを入力（${entry.username.replace(/&/g, '&&')}）`
      : '保存したパスワードを入力',
    click: () => { autofillPassword(ctx, tab, entry); },
  }));
}

async function autofillPassword(ctx, tab, entry) {
  if (!tab.view || tab.view.webContents.isDestroyed()) return;
  let password;
  try {
    password = safeStorage.decryptString(Buffer.from(entry.encrypted, 'base64'));
  } catch {
    toast(ctx, 'パスワードを復号できませんでした');
    return;
  }
  const source = `(() => {
    const username = ${JSON.stringify(entry.username)};
    const password = ${JSON.stringify(password)};
    const setValue = (input, value) => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, 'value',
      ).set;
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const passwordInputs = [...document.querySelectorAll('input[type="password"]')]
      .filter((input) => input.offsetParent !== null);
    if (passwordInputs.length === 0) return false;
    const passwordInput = passwordInputs[0];
    const form = passwordInput.form;
    const scope = form || document;
    const usernameInput = [...scope.querySelectorAll(
      'input[type="text"], input[type="email"], input:not([type])',
    )].filter((input) => input.offsetParent !== null).pop();
    if (username && usernameInput) setValue(usernameInput, username);
    setValue(passwordInput, password);
    passwordInput.focus();
    return true;
  })()`;
  try {
    const filled = await tab.view.webContents.executeJavaScript(source);
    toast(ctx, filled ? 'パスワードを入力しました' : '入力欄が見つかりませんでした');
  } catch {
    toast(ctx, 'パスワードを入力できませんでした');
  }
}

// ---------- リーダーモード ----------
function canReaderTab(tab) {
  return Boolean(tab && /^(https?|file):/i.test(tab.url || ''));
}

async function toggleReader(ctx, tab) {
  if (!ctx || !tab) return;
  if (tamagoHost(tab.url) === 'reader') {
    // 表示中なら元のページへ戻る
    if (tab.reader && tab.reader.url) openUrl(ctx, tab.reader.url);
    return;
  }
  if (!canReaderTab(tab)) return;
  ensureView(ctx, tab);
  const wc = tab.view.webContents;
  if (wc.isDestroyed()) return;
  let extracted = null;
  try {
    extracted = await wc.executeJavaScript(READER_EXTRACT_SOURCE);
  } catch { /* 抽出失敗として扱う */ }
  if (!extracted || !extracted.html) {
    toast(ctx, '本文を抽出できませんでした');
    return;
  }
  tab.reader = {
    title: String(extracted.title || tab.title || '').slice(0, 500),
    html: String(extracted.html),
    url: String(extracted.url || tab.url),
  };
  openUrl(ctx, 'tamago://reader');
}

// ---------- 内部ページ（tamago://）用IPC ----------
// 送信元が tamago:// を表示中のタブのメインフレームであることを毎回確認する。
// 外部サイトにはpreloadでAPI自体を公開していないが、二重に守る。
// サブフレーム（iframe埋め込み）からのIPCは、送信元URLが tamago:// でも弾く。
function internalCtxFromSender(event) {
  const sender = event && event.sender;
  if (!sender || sender.isDestroyed()) return null;
  if (!event.senderFrame || event.senderFrame !== sender.mainFrame) return null;
  const ctx = ctxFromWebContents(sender);
  if (!ctx) return null;
  if (!isTamagoUrl(sender.getURL())) return null;
  return ctx;
}

// ホストごとに使える内部APIを絞る。typing / newtab / error / 未知ホストに
// 設定変更や履歴全消去の権限は渡さない。
const INTERNAL_API_ALLOW = {
  settings: ['getState', 'updateSettings', 'resetSettings', 'pickDownloadDir', 'clearDownloadDir', 'open', 'pickExtension', 'setExtensionEnabled', 'removeExtension', 'openExtensionPopup', 'setExtensionPinned', 'importBookmarks', 'importPasswords', 'removePassword', 'openPwaApp', 'removePwaApp'],
  reader: ['getState', 'updateSettings', 'open'],
  history: ['getState', 'open', 'removeHistory', 'clearHistory'],
  bookmarks: ['getState', 'open', 'addBookmark', 'removeBookmark', 'setBookmarkShortcut', 'setBookmarkShortcutCapture'],
  downloads: ['getState', 'open', 'downloadOpenFolder', 'downloadOpenFile', 'downloadCancel', 'downloadClearFinished'],
  about: ['getState', 'open', 'checkUpdate', 'restartUpdate'],
  version: ['getState', 'open', 'checkUpdate', 'restartUpdate'],
  newtab: ['getState', 'open'],
  typing: ['getState', 'typingBest'],
  error: ['getState', 'open'],
};
function internalAllowed(event, action) {
  const ctx = internalCtxFromSender(event);
  if (!ctx) return null;
  const host = tamagoHost(event.sender.getURL());
  const allowed = Object.hasOwn(INTERNAL_API_ALLOW, host)
    ? INTERNAL_API_ALLOW[host]
    : ['getState', 'open']; // 未知ホストの案内ページ
  return allowed.includes(action) ? ctx : null;
}

// パスキー橋渡し。送信元がタブのメインフレームで、https（または
// localhost）であることを確認し、originは送信元URLから取る
// （ページが申告したoriginは信用しない）。
ipcMain.handle('passkey:invoke', async (event, payload) => {
  try {
    const mod = loadWinPasskey();
    if (!mod) return { ok: false, errorName: 'NotAllowedError', message: 'この環境ではパスキーは使えません' };
    const frame = event.senderFrame;
    if (!frame || frame.parent) return { ok: false, errorName: 'NotAllowedError', message: 'サブフレームでは使えません' };
    const ctx = ctxFromWebContents(event.sender);
    if (!ctx || !ctx.win || ctx.win.isDestroyed()) {
      return { ok: false, errorName: 'NotAllowedError', message: 'ウィンドウが見つかりません' };
    }
    const frameUrl = new URL(frame.url);
    const origin = frameUrl.origin;
    const handle = ctx.win.getNativeWindowHandle();
    const hwnd = handle.length >= 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0));
    const args = { hwnd, origin, payload, incognito: ctx.incognito };
    const result = payload && payload.kind === 'create'
      ? await mod.createCredential(args)
      : await mod.getAssertion(args);
    return { ok: true, result };
  } catch (error) {
    diag('passkey-error', {
      error: String(error && error.message ? error.message : error).slice(0, 200),
    });
    return {
      ok: false,
      errorName: (error && error.name) || 'NotAllowedError',
      message: String(error && error.message ? error.message : 'パスキーの操作に失敗しました'),
    };
  }
});

ipcMain.handle('internal:get-state', (event) => {
  const ctx = internalAllowed(event, 'getState');
  if (!ctx) return null;
  const tab = [...ctx.tabs.values()]
    .find((entry) => entry.view && entry.view.webContents === event.sender) || null;
  return dataStateFor(ctx, tamagoHost(event.sender.getURL()), tab);
});
ipcMain.handle('internal:import-bookmarks', (event) => {
  const ctx = internalAllowed(event, 'importBookmarks');
  return ctx ? importBookmarks(ctx) : { ok: false };
});
ipcMain.handle('internal:import-passwords', (event) => {
  const ctx = internalAllowed(event, 'importPasswords');
  return ctx ? importPasswords(ctx) : { ok: false };
});
ipcMain.on('internal:remove-password', (event, id) => {
  if (internalAllowed(event, 'removePassword')) removePassword(id);
});
ipcMain.on('internal:open-pwa-app', (event, id) => {
  const ctx = internalAllowed(event, 'openPwaApp');
  if (ctx && !ctx.incognito) openPwaApp(String(id || ''));
});
ipcMain.on('internal:remove-pwa-app', (event, id) => {
  const ctx = internalAllowed(event, 'removePwaApp');
  if (ctx && !ctx.incognito) removePwaApp(String(id || ''));
});
ipcMain.on('internal:update-settings', (event, partial) => {
  if (!internalAllowed(event, 'updateSettings')) return;
  if (tamagoHost(event.sender.getURL()) === 'reader') {
    const src = partial && typeof partial === 'object' ? partial : {};
    const filtered = {};
    if ('readerVertical' in src) filtered.readerVertical = src.readerVertical;
    if ('readerTheme' in src) filtered.readerTheme = src.readerTheme;
    updateSettings(filtered);
    return;
  }
  updateSettings(partial);
});
ipcMain.handle('internal:reset-settings', (event) => (
  resetSettingsWithConfirm(internalAllowed(event, 'resetSettings'))
));
ipcMain.handle('internal:pick-download-dir', (event) => (
  pickDownloadDir(internalAllowed(event, 'pickDownloadDir'))
));
ipcMain.on('internal:clear-download-dir', (event) => {
  if (internalAllowed(event, 'clearDownloadDir')) clearDownloadDir();
});
ipcMain.handle('internal:pick-extension', (event) => {
  const ctx = internalAllowed(event, 'pickExtension');
  return ctx ? pickExtensionDir(ctx) : { ok: false };
});
ipcMain.on('internal:set-extension-enabled', (event, extPath, enabled) => {
  if (internalAllowed(event, 'setExtensionEnabled')) {
    setExtensionEnabled(String(extPath || ''), Boolean(enabled)).catch(() => {});
  }
});
ipcMain.on('internal:remove-extension', (event, extPath) => {
  if (internalAllowed(event, 'removeExtension')) {
    removeExtensionEntry(String(extPath || '')).catch(() => {});
  }
});
ipcMain.on('internal:open-extension-popup', (event, extPath) => {
  const ctx = internalAllowed(event, 'openExtensionPopup');
  if (ctx) openExtensionPopup(ctx, String(extPath || '')).catch(() => {});
});
ipcMain.on('internal:set-extension-pinned', (event, extPath, pinned) => {
  if (internalAllowed(event, 'setExtensionPinned')) {
    setExtensionPinned(String(extPath || ''), Boolean(pinned));
  }
});
ipcMain.on('internal:open', (event, url, options) => {
  const ctx = internalAllowed(event, 'open');
  if (!ctx) return;
  const target = normalizeInput(url);
  if (target && isOpenableUrl(target)) {
    openUrl(ctx, target, { newTab: Boolean(options && options.newTab) });
  }
});
ipcMain.handle('internal:add-bookmark', (event, title, url) => {
  if (!internalAllowed(event, 'addBookmark')) return { ok: false, reason: 'invalid' };
  const target = normalizeInput(url);
  if (!target || !isOpenableUrl(target)) return { ok: false, reason: 'invalid' };
  if (bookmarks.some((b) => b.url === target)) return { ok: false, reason: 'duplicate' };
  bookmarks.unshift({
    id: nextDataId++,
    title: String(title || '').slice(0, 200) || target,
    url: target,
    createdAt: Date.now(),
  });
  saveBookmarks();
  sendDataState(true);
  return { ok: true };
});
ipcMain.on('internal:remove-bookmark', (event, id) => {
  if (!internalAllowed(event, 'removeBookmark')) return;
  bookmarks = bookmarks.filter((b) => b.id !== id);
  saveBookmarks();
  sendDataState(true);
});
ipcMain.handle('internal:set-bookmark-shortcut', (event, id, combo) => {
  if (!internalAllowed(event, 'setBookmarkShortcut')) return { ok: false, reason: 'invalid' };
  return setBookmarkShortcut(id, combo === undefined ? null : combo);
});
ipcMain.on('internal:bookmark-shortcut-capture', (event, active) => {
  if (!internalAllowed(event, 'setBookmarkShortcutCapture')) return;
  if (active) bookmarkShortcutCaptureWcIds.add(event.sender.id);
  else bookmarkShortcutCaptureWcIds.delete(event.sender.id);
});
ipcMain.on('internal:remove-history', (event, id) => {
  const ctx = internalAllowed(event, 'removeHistory');
  if (!ctx || ctx.incognito) return;
  history = history.filter((h) => h.id !== id);
  flushHistory();
  sendDataState(true);
});
ipcMain.on('internal:clear-history', (event) => {
  const ctx = internalAllowed(event, 'clearHistory');
  if (!ctx || ctx.incognito) return;
  history = [];
  flushHistory();
  sendDataState(true);
});
ipcMain.on('internal:download-open-folder', (event, id) => {
  const ctx = internalAllowed(event, 'downloadOpenFolder');
  if (!ctx) return;
  const entry = findDownload(ctx, id);
  if (entry && entry.path) shell.showItemInFolder(entry.path);
});
ipcMain.on('internal:download-open-file', (event, id) => {
  const ctx = internalAllowed(event, 'downloadOpenFile');
  if (!ctx) return;
  openDownloadFile(ctx, findDownload(ctx, id));
});
ipcMain.on('internal:download-cancel', (event, id) => {
  const ctx = internalAllowed(event, 'downloadCancel');
  if (!ctx || !findDownload(ctx, id)) return;
  const record = downloadItems.get(id);
  if (record) record.item.cancel();
});
ipcMain.on('internal:download-clear-finished', (event) => {
  const ctx = internalAllowed(event, 'downloadClearFinished');
  if (!ctx) return;
  if (ctx.incognito) {
    ctx.downloads = ctx.downloads.filter((d) => !d.finished);
  } else {
    downloads = downloads.filter((d) => !d.finished);
    saveDownloads();
  }
  sendDataState(true);
});
ipcMain.on('internal:open-crash-issue', (event) => {
  if (internalAllowed(event, 'openCrashIssue') && crashReporterHost) {
    shell.openExternal(crashReporterHost.issueUrl()).catch(() => {});
  }
});
ipcMain.on('internal:check-update', (event) => {
  if (internalAllowed(event, 'checkUpdate')) checkForUpdates();
});
ipcMain.on('internal:restart-update', (event) => {
  if (internalAllowed(event, 'restartUpdate')) restartToUpdate();
});
ipcMain.on('internal:typing-best', (event, result) => {
  const ctx = internalAllowed(event, 'typingBest');
  if (!ctx || ctx.incognito) return; // シークレットでは保存しない
  if (!result || !Number.isFinite(Number(result.score))) return;
  const score = Math.max(0, Math.round(Number(result.score)));
  if (typingBest && typingBest.score >= score) return;
  typingBest = {
    score,
    accuracy: clampNumber(result.accuracy, 0, 100, 0),
    wpm: Math.max(0, Math.round(Number(result.wpm) || 0)),
    date: Date.now(),
  };
  writeJson('typing.json', typingBest);
  sendDataState(true);
});

// コマンドライン引数から開くURLを取り出す。
// argv は [electron, アプリのパス, ...引数] の形（パッケージ時は [実行ファイル, ...引数]）。
// フラグ（- で始まるもの）は Electron 側のものとして無視する。
function cliUrlsFromArgv(argv) {
  const args = argv.slice(1);
  if (args.length > 0) {
    const first = args[0];
    const isAppPath = first === __dirname
      || first === '.'
      || first.endsWith(`${path.sep}main.js`)
      || first.endsWith('/main.js');
    if (isAppPath) args.shift();
  }
  return args.filter((a) => typeof a === 'string' && a && !a.startsWith('-')).slice(0, 20);
}

// 多重起動すると同じuserDataを互いに上書きしてしまうため、
// シングルインスタンスにして2回目の起動は既存ウィンドウを前面化する。
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}
app.on('second-instance', (_event, argv) => {
  const pwaId = appIdFromArgv(argv);
  if (pwaId && openPwaApp(pwaId)) return;
  const ctx = [...windows].find((c) => c.win && !c.win.isDestroyed() && !c.incognito)
    || [...windows].find((c) => c.win && !c.win.isDestroyed());
  if (ctx) {
    if (ctx.win.isMinimized()) ctx.win.restore();
    ctx.win.focus();
    for (const url of cliUrlsFromArgv(argv)) {
      createTab(ctx, resolveInput(ctx, url));
    }
  }
});

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  configureWebAuthnIfAvailable();
  loadData();
  crashReporterHost = createCrashReporter({ app, diag });
  crashReporterHost.start();
  setupSessionHandlers(session.defaultSession, null);
  ensureChromeExtensions(session.defaultSession);
  // 拡張は最初のページ読み込み前に読み込んでおく（content scriptのため）。
  // 壊れた拡張で起動が止まらないよう、待ち時間に上限を付ける。
  await Promise.race([
    syncExtensionsForSession(session.defaultSession, false).catch(() => {}),
    new Promise((resolve) => { setTimeout(resolve, 5000); }),
  ]);
  screen.on('display-metrics-changed', onDisplayMetricsChanged);
  setInterval(checkTabSleep, 30 * 1000);
  // ログイン保持（クッキー・localStorage）を定期的にディスクへ。
  setInterval(() => { flushSessionStorage().catch(() => {}); }, 60 * 1000);
  const pwaId = appIdFromArgv(process.argv);
  if (!(pwaId && openPwaApp(pwaId))) {
    createWindow({ restore: true, initialUrls: cliUrlsFromArgv(process.argv) });
  }
  scheduleUpdateChecks();
});

// クッキーとlocalStorage等をディスクへ書き出す。Discordのように
// localStorageのトークンでログインを保持するサイトでは、終了時に
// 書き出しが間に合わないと次回再ログインになることがある。
async function flushSessionStorage() {
  const ses = session.defaultSession;
  const jobs = [];
  try { jobs.push(Promise.resolve(ses.cookies.flushStore())); } catch { /* 無視 */ }
  try { if (ses.flushStorageData) jobs.push(Promise.resolve(ses.flushStorageData())); } catch { /* 無視 */ }
  await Promise.allSettled(jobs);
}

let quitFlushDone = false;
app.on('before-quit', (event) => {
  if (quitFlushDone) return;
  event.preventDefault();
  quitFlushDone = true;
  Promise.race([
    flushSessionStorage(),
    new Promise((resolve) => { setTimeout(resolve, 3000); }),
  ]).finally(() => app.quit());
});

app.on('window-all-closed', () => {
  flushHistory();
  flushSessionStorage().catch(() => {});
  // 更新再起動の途中は、インストーラー起動前に終了しない
  if (isUpdateRestarting()) return;
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow({ restore: true });
});
