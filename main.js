const { app, BrowserWindow, WebContentsView, ipcMain, Menu, shell, session, screen, dialog, protocol, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { shimSource: passkeyShimSource } = require('./webauthn-shim');
const { installerSizeBytes, requiredStorage, evaluateStorage } = require('./update-guard');
const { nextWheelZoom } = require('./zoom');
const { PIP_TOGGLE_SOURCE } = require('./pip');
const {
  extensionPathKey,
  sanitizeExtensionEntries,
  manifestInfo,
  clampPopupSize,
} = require('./extensions');
const {
  sanitizeTranslateLang,
  translateLangLabel,
  chunkTexts,
  joinBatch,
  splitBatch,
  parseGtxResponse,
  gtxUrl,
  parseMyMemoryResponse,
  myMemoryUrl,
  guessSourceLang,
  COLLECT_TEXT_SOURCE,
  applyTranslationsSource,
  RESTORE_TEXT_SOURCE,
} = require('./translate');
const {
  assessManifest,
  isValidExtensionId,
  webstoreDetailId,
  crxZipOffset,
  readZipEntries,
  extractZipEntry,
  isSafeEntryName,
} = require('./webstore');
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
// コンテンツパネルの枠線（1.5px）の内側いっぱいにViewを広げる。
// 以前は内側に8pxの余白を持たせていたが、白い隙間として見えたため廃止。
// 角は setBorderRadius で丸く切り、パネルの角丸（26px）に合わせる。
const PANEL_BORDER_INSET = 2;
const CONTENT_RADIUS = 24;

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
};
const INTERNAL_ASSETS = {
  '/internal.css': ['internal.css', 'text/css; charset=utf-8'],
  '/internal.js': ['internal.js', 'text/javascript; charset=utf-8'],
  '/typing.js': ['typing.js', 'text/javascript; charset=utf-8'],
  '/start.css': ['start.css', 'text/css; charset=utf-8'],
  '/start.js': ['start.js', 'text/javascript; charset=utf-8'],
  '/egg.svg': ['egg.svg', 'image/svg+xml'],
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
  // Chrome拡張をシークレットウィンドウでも有効にするか。既定オフ
  // （拡張は閲覧内容を見られるため、シークレットでは止めるのが無難）
  extensionsInIncognito: false,
  // Chromeウェブストアの詳細ページに「tamago対応」判定バッジを出す。既定オン
  webstoreBadge: true,
  // 内蔵翻訳の翻訳先言語。既定は日本語
  translateLang: 'ja',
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
  out.extensionsInIncognito = Boolean(src.extensionsInIncognito);
  out.webstoreBadge = src.webstoreBadge !== false;
  out.translateLang = sanitizeTranslateLang(src.translateLang);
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
let bookmarks = []; // { id, title, url, createdAt }
let history = []; // { id, title, url, visitedAt } 新しい順
let downloads = []; // 通常ウィンドウのダウンロード記録
let typingBest = null; // タイピングゲームのベスト { score, accuracy, wpm, date }
// Chrome拡張（展開済みフォルダ）。{ path, enabled, name, version, popup }
// に実行時の id / error を足して持つ。保存するのは id/error 以外。
let extensions = [];
const downloadItems = new Map(); // id -> { item, ctx, entry }
let nextDataId = 1;

// 自動アップデートの状態。status:
// 'idle' | 'checking' | 'latest' | 'downloading' | 'ready' | 'storage' | 'error' | 'unsupported'
// storage は空き容量不足で更新を保留中（storagePhase: 'download' | 'install'）。
// unsupported は npm版・開発実行など、パッケージ版でないとき。
let updateState = { status: 'idle', version: '', percent: 0 };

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
  bookmarks = Array.isArray(savedBookmarks)
    ? savedBookmarks
        .filter((b) => b && isOpenableUrl(b.url))
        .slice(0, 1000)
        .map((b) => ({
          id: normalizeId(b),
          title: asText(b.title, 500) || b.url,
          url: b.url.slice(0, 4096),
          createdAt: Number(b.createdAt) || 0,
          favicon: asText(b.favicon, 2048),
        }))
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

  const ids = [...bookmarks, ...history, ...downloads].map((item) => Number(item.id) || 0);
  nextDataId = Math.max(0, ...ids) + 1;
}

function saveSettings() { writeJson('settings.json', settings); }
function saveBookmarks() { writeJson('bookmarks.json', bookmarks); }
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

function ctxFromSender(sender) {
  for (const ctx of windows) {
    if (ctx.win && !ctx.win.isDestroyed() && ctx.win.webContents === sender) return ctx;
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

function searchUrl(text) {
  const engine = Object.hasOwn(SEARCH_ENGINES, settings.searchEngine)
    ? SEARCH_ENGINES[settings.searchEngine]
    : SEARCH_ENGINES.duckduckgo;
  return engine.url + encodeURIComponent(text);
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
    active: tab.id === ctx.activeTabId,
  }));
  const active = ctx.tabs.get(ctx.activeTabId);
  const wc = active && active.view ? active.view.webContents : null;
  ctx.win.webContents.send('tabs:state', {
    tabs: list,
    activeId: ctx.activeTabId,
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
  });
}


// ---------- パスキー（WebAuthn） ----------
// ElectronにはWindowsのWebAuthn delegateが無く、権限を許可しても
// Windows Helloの画面は出ない。そのためWindowsではページ側シム
// （webauthn-shim.js）で navigator.credentials を横取りし、
// webauthn.dll を直接呼ぶ（webauthn-win.js）。
// macOSは app.configureWebAuthn があれば呼ぶ。
// Linux/WSL2にはネイティブ経路が無いので、そこでは利用できない。
let winPasskey = null;
function loadWinPasskey() {
  if (process.platform !== 'win32') return null;
  if (!winPasskey) {
    try { winPasskey = require('./webauthn-win'); } catch { winPasskey = false; }
  }
  return winPasskey || null;
}
function winPasskeyAvailable() {
  const mod = loadWinPasskey();
  try { return Boolean(mod && mod.isAvailable()); } catch { return false; }
}
function injectPasskeyShim(wc) {
  if (process.platform !== 'win32' || !wc || wc.isDestroyed()) return;
  if (!/^https:/i.test(wc.getURL()) && !/^http:\/\/(localhost|127\.0\.0\.1)([:/]|$)/i.test(wc.getURL())) return;
  wc.executeJavaScript(passkeyShimSource, true).catch(() => { /* 遷移直後等は無視 */ });
}
let webAuthnConfigured = false;
let webAuthnConfigureError = '';

function electronMajorVersion() {
  const major = parseInt(String(process.versions.electron || '').split('.')[0], 10);
  return Number.isFinite(major) ? major : 0;
}

function isWsl() {
  if (process.platform !== 'linux') return false;
  if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return true;
  try {
    return /microsoft/i.test(fs.readFileSync('/proc/version', 'utf8'));
  } catch {
    return false;
  }
}

// macOSのTouch ID / プラットフォームパスキー有効化。
// Electron 42以降に app.configureWebAuthn がある（platformPasskeysは
// さらに新しい版）。Touch IDにはコード署名のentitlementと一致する
// keychainAccessGroup が必要なため、環境変数で渡されたときだけ使う。
// 無い場合は platformPasskeys だけ試す（こちらも署名・Associated Domains
// 等の条件が揃わないと実際には使えない）。失敗しても起動は止めない。
function configureWebAuthnIfAvailable() {
  if (process.platform !== 'darwin') return;
  if (typeof app.configureWebAuthn !== 'function') return;
  const group = process.env.TAMAGO_WEBAUTHN_KEYCHAIN_ACCESS_GROUP || '';
  try {
    if (group) {
      app.configureWebAuthn({
        touchID: { keychainAccessGroup: group, promptReason: 'sign in to $1' },
      });
      webAuthnConfigured = true;
    } else if (electronMajorVersion() >= 45) {
      app.configureWebAuthn({ platformPasskeys: true });
      webAuthnConfigured = true;
    }
  } catch (error) {
    webAuthnConfigureError = String(error && error.message ? error.message : error);
  }
}

function passkeyStatus() {
  const testUrl = 'https://webauthn.io/';
  if (process.platform === 'win32') {
    return {
      platform: 'Windows',
      status: winPasskeyAvailable() ? '利用できます' : '利用できません',
      detail: 'httpsのサイトで、Windows Helloによるパスキーの作成・サインインが使えます'
        + '（webauthn.dll を直接呼ぶ橋渡しを内蔵）。'
        + 'サイト側がパスキーに対応していることと、Windows Helloの設定が必要です。'
        + 'autofill（conditional mediation）には対応していません。',
      testUrl,
    };
  }
  if (process.platform === 'darwin') {
    if (webAuthnConfigured) {
      return {
        platform: 'macOS',
        status: '設定済みです（条件付き）',
        detail: 'app.configureWebAuthn を呼びました。実際に使えるかは、コード署名と'
          + 'entitlement（keychain-access-groups / Associated Domains）が揃っているかによります。',
        testUrl,
      };
    }
    return {
      platform: 'macOS',
      status: 'このビルドでは未設定です',
      detail: 'macOSのTouch IDパスキーにはElectron 42以降と app.configureWebAuthn、'
        + 'さらにコード署名のentitlementが必要です。'
        + (webAuthnConfigureError ? `設定時にエラーになりました: ${webAuthnConfigureError}` : ''),
      testUrl,
    };
  }
  if (process.platform === 'linux') {
    return {
      platform: isWsl() ? 'Linux（WSL2）' : 'Linux',
      status: 'この環境では利用できません',
      detail: 'Linux/WSL2にはパスキーのネイティブ経路がありません。'
        + 'Windows側でtamagoを実行すると、Windows Helloでパスキーが使えます。',
      testUrl,
    };
  }
  return {
    platform: process.platform,
    status: '対応状況は不明です',
    detail: 'このプラットフォームでのパスキー対応は確認できていません。',
    testUrl,
  };
}

// host を渡すと内部ページ向けに、そのページに必要なデータだけに絞る。
// UI（renderer）向けは host なしで全部渡す。
// typing / newtab / error / 未知ホストに履歴やブックマークを渡さない。
function dataStateFor(ctx, host = null) {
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
    update: updateState,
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
    settings: { bgColor: settings.bgColor, searchEngine: settings.searchEngine },
    bookmarks: [],
    history: [],
    downloads: [],
    typingBest: null,
    extensions: [],
  };
  if (host === 'settings') return { ...base, settings, extensions: full.extensions };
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
  // 開いている内部ページ（tamago://…）には、そのページに必要な分だけ流す
  for (const tab of ctx.tabs.values()) {
    if (tab.view && isTamagoUrl(tab.url)) {
      tab.view.webContents.send('internal:data', dataStateFor(ctx, tamagoHost(tab.url)));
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

// ---------- 自動アップデート ----------
// electron-updater + GitHub Releases。インストーラー版（パッケージ版）
// でだけ動かす。npm版・開発実行では確認自体をしないので、
// electron-updater の読み込みもパッケージ版のときだけにする。
// 新版は自動でダウンロードし、トップバーの小さいピルと
// tamago://about で知らせる。再起動はユーザーが押したときだけ。
let autoUpdater = null;
let updateCheckInFlight = false;
let pendingUpdateInfo = null; // 直近に見つかった新版（サイズ判定・再判定用）

function setUpdateState(patch) {
  updateState = { ...updateState, ...patch };
  sendDataState(true);
}

// 空き容量の確認先。キャッシュは electron-updater がインストーラーを
// 置く場所（Windowsでは %LOCALAPPDATA%\tamago-updater）、インストール先は
// 実行ファイルのあるフォルダ。存在しないパスは親を辿って測る。
function updaterCacheDir() {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, 'tamago-updater');
  }
  return path.join(app.getPath('userData'), '..', 'tamago-updater');
}

async function freeBytesAt(target) {
  let dir = target;
  for (let i = 0; i < 12; i += 1) {
    try {
      const stat = await fs.promises.statfs(dir);
      const free = Number(stat.bavail) * Number(stat.bsize);
      return Number.isFinite(free) && free >= 0 ? free : null;
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  }
  return null;
}

// phase: 'download'（ダウンロード開始前）| 'install'（インストール直前）
// 判定不能な場所はブロックしない（update-guard.js 参照）。
async function checkUpdateStorage(phase, info) {
  const size = installerSizeBytes(info || pendingUpdateInfo);
  const required = requiredStorage(size, phase);
  const [cacheFree, installFree] = await Promise.all([
    freeBytesAt(updaterCacheDir()),
    freeBytesAt(path.dirname(app.getPath('exe'))),
  ]);
  const result = evaluateStorage([
    { label: 'cache', freeBytes: cacheFree, requiredBytes: required.cacheBytes },
    { label: 'install', freeBytes: installFree, requiredBytes: required.installBytes },
  ]);
  return { ...result, installerBytes: size };
}

function setStorageBlockedState(phase, version, check) {
  diag('updater-storage-blocked', {
    phase,
    label: check.label,
    freeBytes: check.freeBytes,
    requiredBytes: check.requiredBytes,
  });
  setUpdateState({
    status: 'storage',
    version: String(version || updateState.version || ''),
    percent: 0,
    storagePhase: phase,
    storageFreeBytes: check.freeBytes,
    storageRequiredBytes: check.requiredBytes,
    installerBytes: check.installerBytes,
  });
}

function getAutoUpdater() {
  if (autoUpdater) return autoUpdater;
  if (!app.isPackaged) return null;
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch (error) {
    diag('updater-load-failed', {
      error: String(error && error.message ? error.message : error).slice(0, 200),
    });
    return null;
  }
  // ダウンロード前に空き容量を確認するため、自動ダウンロードは切って
  // update-available で判定してから downloadUpdate() を呼ぶ。
  autoUpdater.autoDownload = false;
  // 終了時に勝手に当てない。「再起動して更新」を押したときだけ
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.on('checking-for-update', () => {
    if (updateState.status !== 'storage') setUpdateState({ status: 'checking' });
  });
  autoUpdater.on('update-available', async (info) => {
    pendingUpdateInfo = info;
    const version = String(info.version || '');
    const check = await checkUpdateStorage('download', info);
    if (!check.ok) {
      setStorageBlockedState('download', version, check);
      return;
    }
    setUpdateState({
      status: 'downloading', version, percent: 0,
      storagePhase: '', storageFreeBytes: null, storageRequiredBytes: null,
      installerBytes: check.installerBytes,
    });
    try {
      await autoUpdater.downloadUpdate();
    } catch (error) {
      diag('updater-download-failed', {
        error: String(error && error.message ? error.message : error).slice(0, 200),
      });
      if (updateState.status !== 'ready' && updateState.status !== 'storage') {
        setUpdateState({ status: 'error', percent: 0 });
      }
    }
  });
  autoUpdater.on('update-not-available', () => {
    pendingUpdateInfo = null;
    setUpdateState({
      status: 'latest', version: '', percent: 0,
      storagePhase: '', storageFreeBytes: null, storageRequiredBytes: null,
    });
  });
  autoUpdater.on('download-progress', (progress) => {
    setUpdateState({
      status: 'downloading',
      percent: Math.max(0, Math.min(100, Math.round(progress.percent || 0))),
    });
  });
  autoUpdater.on('update-downloaded', async (info) => {
    pendingUpdateInfo = info;
    const version = String(info.version || '');
    // ダウンロード完了後にもインストール分の空きを確認し、
    // 足りなければ再起動待ちにせず保留として知らせる。
    const check = await checkUpdateStorage('install', info);
    if (!check.ok) {
      setStorageBlockedState('install', version, check);
      return;
    }
    setUpdateState({
      status: 'ready', version, percent: 100,
      storagePhase: '', storageFreeBytes: null, storageRequiredBytes: null,
      installerBytes: check.installerBytes,
    });
  });
  autoUpdater.on('error', (error) => {
    // オフライン等で確認に失敗しても騒がしくしない。about表示とログだけ
    diag('updater-error', {
      error: String(error && error.message ? error.message : error).slice(0, 200),
    });
    if (updateState.status !== 'ready' && updateState.status !== 'storage') {
      setUpdateState({ status: 'error', percent: 0 });
    }
  });
  return autoUpdater;
}

async function checkForUpdates() {
  if (!app.isPackaged) {
    setUpdateState({ status: 'unsupported', version: '', percent: 0 });
    return;
  }
  if (updateCheckInFlight
    || updateState.status === 'downloading'
    || updateState.status === 'ready') return;
  // インストール段階で保留中なら、ダウンロード済みインストーラーは
  // そのままに空き容量だけ再判定する。回復していれば再起動待ちへ。
  if (updateState.status === 'storage' && updateState.storagePhase === 'install') {
    const check = await checkUpdateStorage('install', pendingUpdateInfo);
    if (!check.ok) {
      setStorageBlockedState('install', updateState.version, check);
      return;
    }
    setUpdateState({
      status: 'ready', percent: 100,
      storagePhase: '', storageFreeBytes: null, storageRequiredBytes: null,
      installerBytes: check.installerBytes,
    });
    return;
  }
  const updater = getAutoUpdater();
  if (!updater) {
    setUpdateState({ status: 'error', percent: 0 });
    return;
  }
  updateCheckInFlight = true;
  try {
    await updater.checkForUpdates();
  } catch (error) {
    diag('updater-check-failed', {
      error: String(error && error.message ? error.message : error).slice(0, 200),
    });
    if (updateState.status !== 'ready' && updateState.status !== 'storage') {
      setUpdateState({ status: 'error', percent: 0 });
    }
  } finally {
    updateCheckInFlight = false;
  }
}

let updateRestarting = false;

async function restartToUpdate() {
  if (updateState.status !== 'ready' || updateRestarting) return;
  const updater = getAutoUpdater();
  if (!updater) return;
  // インストール直前にもう一度空き容量を確認する。ダウンロード後に
  // 空きが減っていたら、ウィンドウを閉じる前に保留へ戻す。
  const check = await checkUpdateStorage('install', pendingUpdateInfo);
  if (!check.ok) {
    setStorageBlockedState('install', updateState.version, check);
    return;
  }
  if (updateState.status !== 'ready' || updateRestarting) return;
  updateRestarting = true;
  // インストーラーが既存ファイルを書き換える前に、tamagoのプロセスを
  // 全部終わらせる。ウィンドウやタブの子プロセスが残っていると
  // 「ファイル作成エラー-Uninstall tamago.exe」で失敗することがある。
  // まず保存を済ませてから、全ウィンドウを破棄する。
  flushHistory();
  for (const ctx of [...windows]) {
    writeSession(ctx);
    if (ctx.sessionSaveTimer) {
      clearTimeout(ctx.sessionSaveTimer);
      ctx.sessionSaveTimer = null;
    }
    for (const tab of ctx.tabs.values()) {
      if (tab.view && !tab.view.webContents.isDestroyed()) {
        tab.view.webContents.close();
      }
    }
    if (ctx.win && !ctx.win.isDestroyed()) ctx.win.destroy();
  }
  // 子プロセスの終了を少し待ってからインストーラーを起動する。
  // サイレント実行＋更新後に自動で再起動する形にして、
  // インストーラー画面の操作待ちの間に競合しないようにする。
  setTimeout(() => {
    try {
      app.releaseSingleInstanceLock();
    } catch { /* 解放できなくても更新は続ける */ }
    updater.quitAndInstall(true, true);
  }, 500);
}

// 起動の少し後と、起動中は6時間ごとに確認する（設定でオフにできる）
function scheduleUpdateChecks() {
  if (!app.isPackaged) {
    updateState = { status: 'unsupported', version: '', percent: 0 };
    return;
  }
  setTimeout(() => {
    if (settings.autoUpdateCheck) checkForUpdates();
  }, 10 * 1000);
  setInterval(() => {
    if (settings.autoUpdateCheck) checkForUpdates();
  }, 6 * 60 * 60 * 1000);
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
      };
    }),
    activeIndex: Math.max(0, list.findIndex((tab) => tab.id === ctx.activeTabId)),
  });
}

// ---------- レイアウト ----------
const DEVTOOLS_BAR_HEIGHT = 34;

// コンテンツ領域（パネル内側）の矩形。DevToolsドッキング時は
// その分を差し引いた残りがページ表示領域になる。
function contentRect(ctx) {
  const [width, height] = ctx.win.getContentSize();
  let x = OUTER_MARGIN
    + (ctx.sidebarCollapsed ? SIDEBAR_COLLAPSED_WIDTH : settings.sidebarWidth)
    + PANEL_GAP;
  if (ctx.sidePanelOpen) x += SIDE_PANEL_WIDTH + PANEL_GAP;
  x += PANEL_BORDER_INSET;
  const y = TITLEBAR_HEIGHT + TOPBAR_HEIGHT;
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
  tab.zoomApplied = false;
  const wc = view.webContents;
  // 休止・クローズでViewを作り直したあと、古いViewのイベントで
  // 状態を上書きしないためのガード
  const alive = () => tab.view === view && ctx.tabs.has(tab.id);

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
  wc.on('page-favicon-updated', (_event, favicons) => {
    if (!alive()) return;
    // 候補が空でも /favicon.ico フォールバックは残す
    setTabFavicons(tab, buildFaviconCandidates(favicons, wc.getURL() || tab.url));
    sendState(ctx);
    saveSession(ctx);
  });
  const onNavigate = (_event, targetUrl) => {
    if (!alive()) return;
    // 別オリジンへ移ったら前のサイトのfaviconを持ち越さない。
    // 新しい候補が来るまでは /favicon.ico を仮候補にしておく。
    if (originOf(targetUrl) !== originOf(tab.url)) {
      const fallback = fallbackFaviconUrl(targetUrl);
      setTabFavicons(tab, fallback ? [fallback] : []);
    }
    tab.url = targetUrl;
    tab.pendingUrl = '';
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
  });
  wc.on('render-process-gone', (_event, details) => {
    if (!alive()) return;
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
  if (!children.includes(active.view)) {
    ctx.win.contentView.addChildView(active.view);
  } else if (children[children.length - 1] !== active.view) {
    // UI（renderer）より後ろに回っていたら最前面へ
    ctx.win.contentView.removeChildView(active.view);
    ctx.win.contentView.addChildView(active.view);
  }
  // DevTools（ドッキング）はページの直上に付け直す
  syncDevToolsView(ctx);
  layout(ctx);
  // メニュー／補完候補／ポップアップの表示中ならオーバーレイを
  // 最前面に戻す（コンテンツに埋もれさせない）
  const overlays = [
    [ctx.webstoreBadgeView, Boolean(ctx.webstoreBadgeId)],
    [ctx.addressSuggestView, ctx.addressSuggestOpen],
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

function activateTab(ctx, id) {
  const tab = ctx.tabs.get(id);
  if (!tab || !ctx.win) return;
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

function createTab(ctx, url, { activate = true, lazy = false, title = '', favicon = '', favicons = null } = {}) {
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
    hasVideo: false, // PiPボタンを出すかどうか（preloadが報告）
    pipActive: false,
    translated: false, // 内蔵翻訳で訳文表示中か
    translating: false,
    devtoolsView: null, // ドッキングDevTools用View（タブごと）
    crashCount: 0,
    lastCrashAt: 0,
  };
  if (isTamagoUrl(target) && !title) {
    const titles = {
      settings: '設定', history: '履歴', bookmarks: 'ブックマーク',
      downloads: 'ダウンロード', about: 'tamagoについて', version: 'tamagoについて',
      typing: 'タイピングゲーム', newtab: '新しいタブ',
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
  const wasActive = id === ctx.activeTabId;

  // Ctrl+Shift+T で戻せるよう覚えておく（シークレットでもメモリ上だけ）
  const closedUrl = tab.errorUrl || tab.pendingUrl || tab.url;
  if (closedUrl && !isStartPage(closedUrl)) {
    ctx.closedTabs.push({ url: closedUrl, title: tab.title, favicons: tab.favicons || [] });
    ctx.closedTabs = ctx.closedTabs.slice(-20);
  }

  if (wasActive && tab.view) ctx.win.contentView.removeChildView(tab.view);
  destroyTabDevTools(ctx, tab);
  ctx.tabs.delete(id);
  if (tab.view) {
    const view = tab.view;
    tab.view = null;
    view.webContents.close();
  }

  if (ctx.tabs.size === 0) {
    ctx.activeTabId = null;
    createTab(ctx, startPageUrl(ctx));
    return;
  }
  if (wasActive) {
    const remaining = [...ctx.tabs.keys()];
    const nextId = remaining[Math.min(index, remaining.length - 1)];
    ctx.activeTabId = null;
    activateTab(ctx, nextId);
  } else {
    sendState(ctx);
    saveSession(ctx);
  }
}

// ドラッグによる並び替え。タブの並びはMapの挿入順そのものなので、
// 指定位置へ移した順でMapを組み替える。セッション保存もこの順になる。
function reorderTab(ctx, id, toIndex) {
  const tabs = [...ctx.tabs.values()];
  const fromIndex = tabs.findIndex((tab) => tab.id === id);
  if (fromIndex < 0) return;
  const target = Math.max(0, Math.min(tabs.length - 1, Math.round(Number(toIndex) || 0)));
  if (target === fromIndex) return;
  const [moved] = tabs.splice(fromIndex, 1);
  tabs.splice(target, 0, moved);
  ctx.tabs = new Map(tabs.map((tab) => [tab.id, tab]));
  sendState(ctx);
  saveSession(ctx);
}

function cycleTab(ctx, delta) {
  const ids = [...ctx.tabs.keys()];
  if (ids.length < 2) return;
  const index = ids.indexOf(ctx.activeTabId);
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
  const alreadyAdded = extensions.some(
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

  const existing = extensions.find(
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
    extensions.push({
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
  const entry = extensions.find(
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
    bgColor: settings.bgColor,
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
    if (children.includes(view)) ctx.win.contentView.removeChildView(view);
    ctx.win.contentView.addChildView(view);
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
  const entry = extensions.find(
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
  if (ctx.incognito && !settings.extensionsInIncognito) {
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
    const targetLang = settings.translateLang;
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
    targetLabel: translateLangLabel(settings.translateLang),
    incognito: ctx.incognito,
    bgColor: settings.bgColor,
  });
  view.webContents.focus();
  const sourceLang = guessSourceLang('', text);
  const translated = sourceLang === settings.translateLang
    ? text
    : await fetchTranslateText(text, settings.translateLang, sourceLang, !ctx.incognito);
  if (!ctx.translatePopupOpen || view.webContents.isDestroyed()) return;
  view.webContents.send('translate-popup:init', {
    original: text,
    translated: translated || '翻訳できませんでした',
    targetLabel: translateLangLabel(settings.translateLang),
    incognito: ctx.incognito,
    bgColor: settings.bgColor,
  });
}

// ページ上の右クリックメニュー（選択テキスト翻訳・ページ翻訳など）
function showPageContextMenu(ctx, tab, params) {
  if (!ctx.win || ctx.win.isDestroyed()) return;
  const selection = String((params && params.selectionText) || '').trim();
  const template = [];
  if (selection) {
    template.push({
      label: `選択テキストを${translateLangLabel(settings.translateLang)}に翻訳`,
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
        : `ページ全体を${translateLangLabel(settings.translateLang)}に翻訳`,
      click: () => { togglePageTranslation(ctx, tab); },
    });
  }
  if (template.length === 0) return;
  Menu.buildFromTemplate(template).popup({ window: ctx.win });
}

// ---------- Chrome拡張 ----------
// Electronの session.loadExtension で、展開済みフォルダ
// （manifest.jsonのあるフォルダ）だけを読み込む。Chromeウェブストア
// からの直接インストールはできない。対応APIはElectronのサブセット
// （content script、tabs、storage、webRequestの一部等）で、
// 動かない拡張もある。読み込むのはユーザーが設定画面で明示的に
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
  return extensions.map((entry) => ({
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
  const allowed = !incognito || settings.extensionsInIncognito;
  for (const entry of extensions) {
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
  if (extensions.some((entry) => extensionPathKey(entry.path) === extensionPathKey(dir))) {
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
  extensions.push(entry);
  saveExtensions();
  await syncAllExtensionSessions();
  toast(ctx, entry.error
    ? `拡張を読み込めませんでした: ${entry.name}`
    : `拡張を追加しました: ${entry.name}`);
  return { ok: !entry.error };
}

async function setExtensionEnabled(extPath, enabled) {
  const entry = extensions.find(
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
  const entry = extensions.find(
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
  const index = extensions.findIndex(
    (e) => extensionPathKey(e.path) === extensionPathKey(extPath),
  );
  if (index < 0) return;
  const [entry] = extensions.splice(index, 1);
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

// ---------- ショートカット ----------
function attachShortcuts(ctx, wc) {
  // before-input-event はキーボード専用（ホイールは来ない）。
  // Ctrl+ホイールズームはタブ用preloadが拾って 'tab:wheel-zoom' で来る
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const mod = input.control || input.meta;
    const key = (input.key || '').toLowerCase();
    const sendUi = (channel, arg) => {
      if (ctx.win && !ctx.win.isDestroyed()) ctx.win.webContents.send(channel, arg);
    };
    const activeTab = () => ctx.tabs.get(ctx.activeTabId);

    if (mod && input.shift && key === 'n') {
      event.preventDefault();
      createWindow({ incognito: true });
    } else if (mod && input.shift && key === 't') {
      event.preventDefault();
      const closed = ctx.closedTabs.pop();
      if (closed) createTab(ctx, closed.url, { title: closed.title, favicons: closed.favicons });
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
      sendUi('ui:focus-address');
    } else if (mod && key === 'f') {
      event.preventDefault();
      sendUi('ui:focus-find');
    } else if (mod && key === 'd') {
      event.preventDefault();
      // ブックマークできないページ（新しいタブ等）ではパネルも開かない
      if (toggleCurrentBookmark(ctx)) sendUi('ui:open-panel', 'bookmarks');
    } else if (mod && key === 'h') {
      event.preventDefault();
      sendUi('ui:toggle-panel', 'history');
    } else if (mod && key === 'j') {
      event.preventDefault();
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
    } else if (mod && (key === '+' || key === '=' || key === ';')) {
      event.preventDefault();
      const active = activeTab();
      if (active && active.view) {
        active.zoomSnapped = false;
        setTabZoom(ctx, active, active.view.webContents.getZoomFactor() + 0.1);
      }
    } else if (mod && key === '-') {
      event.preventDefault();
      const active = activeTab();
      if (active && active.view) {
        active.zoomSnapped = false;
        setTabZoom(ctx, active, active.view.webContents.getZoomFactor() - 0.1);
      }
    } else if (mod && key === '0') {
      event.preventDefault();
      const active = activeTab();
      if (active && active.view) { active.zoomSnapped = false; setTabZoom(ctx, active, settings.defaultZoom); }
    } else if (input.control && key === 'tab') {
      event.preventDefault();
      cycleTab(ctx, input.shift ? -1 : 1);
    } else if (mod && /^[1-9]$/.test(key)) {
      event.preventDefault();
      const ids = [...ctx.tabs.keys()];
      const target = key === '9' ? ids[ids.length - 1] : ids[Number(key) - 1];
      if (target !== undefined) activateTab(ctx, target);
    } else if (key === 'f12' || (mod && input.shift && key === 'i')) {
      event.preventDefault();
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
    }
  });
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

function uniqueDownloadPath(filename) {
  const dir = downloadDirectory();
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

  // カメラ・マイク・通知などの許可要求は全部断る。ただしパスキー
  // （WebAuthn）の publickey-credentials-get/create だけは、https
  // （またはlocalhost）のオリジンに限って許可する。ここを塞ぐと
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
    callback(permission === 'picture-in-picture'
      || (webAuthnPermissions.has(permission) && isSecureWebAuthnOrigin(requestingUrl)));
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    const origin = requestingOrigin
      || (details && details.requestingUrl)
      || (wc && !wc.isDestroyed() ? wc.getURL() : '');
    return permission === 'picture-in-picture'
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
      savePath = dialog.showSaveDialogSync(ctx.win, {
        title: 'ファイル名を設定して保存',
        defaultPath: uniqueDownloadPath(filename),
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
      if (reservedDownloadPaths.has(savePath)) {
        savePath = uniqueDownloadPath(path.basename(savePath));
      } else {
        reservedDownloadPaths.add(savePath);
      }
      try {
        fs.mkdirSync(dir, { recursive: true });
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
    layout(ctx);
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
  layout(ctx);
  sendMaximized(ctx);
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
  layout(ctx);
  sendMaximized(ctx);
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
    layout(ctx);
    sendMaximized(ctx);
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
    layout(ctx);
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
      sendMaximized(ctx);
    }
  } else {
    ctx.lastNormalBounds = bounds;
  }
  layout(ctx);
}

// 疑似最大化中に作業領域が変わった（解像度変更・下余白設定変更）場合の
// 合わせ直し。復元先は変えない
function refitPseudoMaximize(ctx) {
  if (!ctx.pseudoMaximized || !ctx.win || ctx.win.isDestroyed()) return;
  ctx.maximizedBounds = maximizedBoundsFor(ctx.restoreBounds || ctx.win.getBounds());
  setWindowBoundsProgrammatically(ctx, ctx.maximizedBounds, 'maximize');
  layout(ctx);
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
    },
  ));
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
    sidePanelOpen: false,
    sidebarCollapsed: false,
    tabMenuView: null, // タブ右クリックメニューの透明オーバーレイ
    tabMenuTargetId: null,
    addressSuggestView: null, // アドレスバー補完の透明オーバーレイ
    addressSuggestOpen: false,
    addressSuggestGeneration: 0,
    webstoreBadgeView: null, // ウェブストア判定バッジの透明オーバーレイ
    webstoreBadgeId: '', // 表示中の拡張ID（''なら非表示）
    webstoreBadgeHeight: 64,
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
    Math.max(40, height - TITLEBAR_HEIGHT - TOPBAR_HEIGHT - WEBSTORE_BADGE_MARGIN),
  );
  ctx.webstoreBadgeView.setBounds({
    x: Math.max(0, width - OUTER_MARGIN - PANEL_BORDER_INSET
      - WEBSTORE_BADGE_MARGIN - WEBSTORE_BADGE_WIDTH),
    y: Math.max(TITLEBAR_HEIGHT + TOPBAR_HEIGHT,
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
  ctx.addressSuggestView = view;
  ctx.addressSuggestReady = wc.loadFile(
    path.join(__dirname, 'renderer', 'address-suggest.html'),
  ).catch(() => {});
  return view;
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
  const [width, height] = ctx.win.getContentSize();
  const overlayTop = TITLEBAR_HEIGHT + TOPBAR_HEIGHT;
  view.setBounds({
    x: 0,
    y: overlayTop,
    width,
    height: Math.max(0, height - overlayTop),
  });
  const children = ctx.win.contentView.children;
  if (children.includes(view)) ctx.win.contentView.removeChildView(view);
  ctx.win.contentView.addChildView(view); // 最前面へ（フォーカスは奪わない）
  await ctx.addressSuggestReady;
  // 読み込み待ちの間に閉じられた／新しい候補に置き換わっていたら何もしない
  if (generation !== ctx.addressSuggestGeneration || !ctx.addressSuggestOpen
    || !ctx.win || ctx.win.isDestroyed()) return;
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
}

function hideAddressSuggest(ctx, notifyUi = false) {
  if (!ctx) return;
  ctx.addressSuggestGeneration += 1;
  const wasOpen = ctx.addressSuggestOpen;
  ctx.addressSuggestOpen = false;
  if (ctx.win && !ctx.win.isDestroyed() && ctx.addressSuggestView
    && ctx.win.contentView.children.includes(ctx.addressSuggestView)) {
    ctx.win.contentView.removeChildView(ctx.addressSuggestView);
  }
  if (notifyUi && wasOpen && ctx.win && !ctx.win.isDestroyed()) {
    ctx.win.webContents.send('address-suggest:closed');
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
    // 右クリックしたタブ以外をすべて閉じる（休止中も対象）。
    // 閉じたタブは Ctrl+Shift+T で戻せるよう closeTab 経由にする
    for (const otherId of [...ctx.tabs.keys()]) {
      if (otherId !== id) closeTab(ctx, otherId);
    }
    if (ctx.tabs.has(id)) activateTab(ctx, id);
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
  ctx.sidebarCollapsed = false;
  closeTabMenu(ctx);
  hideAddressSuggest(ctx);
  ctx.win.webContents.send('window:mode', { incognito: ctx.incognito });
  // タブはUIの読み込み完了前に作られるため、UI側が後から前面に来て
  // コンテンツを覆う競合があり得る。準備完了時点で付け直して最前面にする。
  attachActiveView(ctx);
  layout(ctx);
  sendState(ctx);
  sendDataStateTo(ctx);
  sendMaximized(ctx);
}));
ipcMain.on('ui:panel', (event, open) => withCtx(event, (ctx) => {
  ctx.sidePanelOpen = Boolean(open);
  layout(ctx);
}));
ipcMain.on('ui:sidebar-collapsed', (event, collapsed) => withCtx(event, (ctx) => {
  ctx.sidebarCollapsed = Boolean(collapsed);
  layout(ctx);
}));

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
  openTabMenu(ctx, tabId, x, y);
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
function applySettings({ zoomChanged = false } = {}) {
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
    refitPseudoMaximize(ctx);
    updateWebstoreBadge(ctx);
    if (ctx.devtools.open) sendDevToolsBarInit(ctx);
  }
  sendDataState(true);
}

function updateSettings(partial) {
  if (!partial || typeof partial !== 'object') return;
  const prevZoom = settings.defaultZoom;
  const prevExtensionsInIncognito = settings.extensionsInIncognito;
  // downloadDir はフォルダ選択ダイアログ／リセット経由でのみ変える
  const { downloadDir: _ignored, ...rest } = partial;
  settings = sanitizeSettings({ ...settings, ...rest });
  saveSettings();
  applySettings({ zoomChanged: settings.defaultZoom !== prevZoom });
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
  settings: ['getState', 'updateSettings', 'resetSettings', 'pickDownloadDir', 'clearDownloadDir', 'open', 'pickExtension', 'setExtensionEnabled', 'removeExtension', 'openExtensionPopup', 'setExtensionPinned'],
  history: ['getState', 'open', 'removeHistory', 'clearHistory'],
  bookmarks: ['getState', 'open', 'addBookmark', 'removeBookmark'],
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
  return ctx ? dataStateFor(ctx, tamagoHost(event.sender.getURL())) : null;
});
ipcMain.on('internal:update-settings', (event, partial) => {
  if (!internalAllowed(event, 'updateSettings')) return;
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
  setupSessionHandlers(session.defaultSession, null);
  // 拡張は最初のページ読み込み前に読み込んでおく（content scriptのため）。
  // 壊れた拡張で起動が止まらないよう、待ち時間に上限を付ける。
  await Promise.race([
    syncExtensionsForSession(session.defaultSession, false).catch(() => {}),
    new Promise((resolve) => { setTimeout(resolve, 5000); }),
  ]);
  screen.on('display-metrics-changed', onDisplayMetricsChanged);
  setInterval(checkTabSleep, 30 * 1000);
  createWindow({ restore: true, initialUrls: cliUrlsFromArgv(process.argv) });
  scheduleUpdateChecks();
});

app.on('window-all-closed', () => {
  flushHistory();
  // 更新再起動の途中は、インストーラー起動前に終了しない
  if (updateRestarting) return;
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow({ restore: true });
});
