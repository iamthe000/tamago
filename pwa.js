// pwa.js: PWA（Webアプリマニフェスト）の判定と、アプリ追加に使う
// 純粋ロジック。取得・保存・ショートカット作成は main.js 側。
// beforeinstallprompt は Electron で使えないため、manifest を自前で読む。
const crypto = require('crypto');

const INSTALLABLE_DISPLAYS = ['standalone', 'minimal-ui', 'fullscreen', 'window-controls-overlay'];

function isSecurePageUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:'
      && (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]');
  } catch {
    return false;
  }
}

// ショートカット名・ファイル名に使える形へ。パス区切りや制御文字、
// Windows の予約名・末尾のドット/空白を潰す。
function sanitizeAppName(name, fallback = 'Webアプリ') {
  const cleaned = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ')
    .split(/\s+/)
    .filter((token) => token && !/^\.+$/.test(token))
    .join(' ')
    .trim()
    .replace(/^[. ]+/, '')
    .replace(/[. ]+$/, '');
  const sliced = Array.from(cleaned).slice(0, 60).join('').trim()
    .replace(/^[. ]+/, '').replace(/[. ]+$/, '');
  if (!sliced) return fallback;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(sliced)) return `${sliced} アプリ`;
  return sliced;
}

function validThemeColor(value) {
  const text = String(value || '').trim();
  return /^#[0-9a-f]{3,8}$/i.test(text) ? text : '';
}

function parseIconSizes(sizes) {
  if (typeof sizes !== 'string') return [];
  if (/\bany\b/i.test(sizes)) return [512];
  const out = [];
  for (const match of sizes.matchAll(/(\d+)x(\d+)/gi)) {
    out.push(Math.min(Number(match[1]), Number(match[2])));
  }
  return out.filter((n) => Number.isFinite(n) && n > 0);
}

// manifest の icons から一番使いやすいものを選ぶ。
// PNG 優先（.ico 化と .desktop の両方に使える）、次に大きい順。
// maskable は切り抜かれる前提の絵なので any を優先する。
function pickIcon(icons, manifestUrl) {
  if (!Array.isArray(icons)) return null;
  const candidates = [];
  for (const icon of icons) {
    if (!icon || typeof icon.src !== 'string' || !icon.src) continue;
    let url;
    try {
      url = new URL(icon.src, manifestUrl);
    } catch {
      continue;
    }
    if (!/^https?:$/i.test(url.protocol)) continue;
    const sizes = parseIconSizes(icon.sizes);
    const size = sizes.length ? Math.max(...sizes) : 0;
    const type = String(icon.type || '').toLowerCase();
    const isPng = type.includes('png') || /\.png($|\?)/i.test(url.pathname + url.search);
    const purpose = String(icon.purpose || 'any').toLowerCase();
    candidates.push({
      url: url.href,
      size,
      isPng,
      maskableOnly: purpose.includes('maskable') && !purpose.includes('any'),
    });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    if (a.isPng !== b.isPng) return a.isPng ? -1 : 1;
    if (a.maskableOnly !== b.maskableOnly) return a.maskableOnly ? 1 : -1;
    // 512 以上は大きすぎても困らないが、192〜512 を最優先にする
    const score = (c) => (c.size >= 192 && c.size <= 512 ? 2 : c.size > 512 ? 1 : 0);
    if (score(a) !== score(b)) return score(b) - score(a);
    return b.size - a.size;
  });
  return candidates[0];
}

// manifest JSON を検証して、追加に必要な形へ正規化する。
// インストール可能でなければ null。
function parseManifest(manifest, manifestUrl, pageUrl) {
  if (!manifest || typeof manifest !== 'object') return null;
  if (!isSecurePageUrl(pageUrl)) return null;
  let manifestBase;
  try {
    manifestBase = new URL(manifestUrl);
  } catch {
    return null;
  }
  if (!isSecurePageUrl(manifestBase.href)) return null;

  const name = sanitizeAppName(manifest.name || manifest.short_name, '');
  if (!name) return null;
  const shortName = sanitizeAppName(manifest.short_name || manifest.name, name);

  const display = String(manifest.display || '').toLowerCase();
  const displayOverride = Array.isArray(manifest.display_override)
    ? manifest.display_override.map((d) => String(d).toLowerCase())
    : [];
  const effectiveDisplay = [display, ...displayOverride]
    .find((d) => INSTALLABLE_DISPLAYS.includes(d));
  if (!effectiveDisplay) return null;

  let startUrl;
  try {
    startUrl = new URL(manifest.start_url || '.', manifestBase.href);
  } catch {
    return null;
  }
  if (!isSecurePageUrl(startUrl.href)) return null;
  // start_url は manifest と同じオリジン（Chrome の要件に合わせる）
  if (startUrl.origin !== manifestBase.origin) return null;

  let scope = '';
  try {
    scope = new URL(manifest.scope || '.', manifestBase.href).href;
    if (new URL(scope).origin !== manifestBase.origin) scope = '';
  } catch {
    scope = '';
  }

  const icon = pickIcon(manifest.icons, manifestBase.href);
  if (!icon) return null;
  // アイコンが小さすぎるものは Chrome でもインストール対象にならない
  if (icon.size > 0 && icon.size < 144) return null;

  return {
    name,
    shortName,
    startUrl: startUrl.href,
    scope,
    display: effectiveDisplay,
    themeColor: validThemeColor(manifest.theme_color),
    backgroundColor: validThemeColor(manifest.background_color),
    iconUrl: icon.url,
    iconSize: icon.size,
    manifestUrl: manifestBase.href,
  };
}

// 同じアプリを二重に追加しないための安定ID（start_url + manifest）
function appIdFor(app) {
  const key = `${app && app.manifestUrl ? app.manifestUrl : ''}\n${app && app.startUrl ? app.startUrl : ''}`;
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
}

// 保存済みアプリ一覧の正規化。壊れた・細工されたデータで
// 変なパスやURLを開かないよう、ここで全部検証する。
function sanitizePwaApps(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of value.slice(0, 200)) {
    if (!entry || typeof entry !== 'object') continue;
    const id = typeof entry.id === 'string' && /^[0-9a-f]{8,32}$/i.test(entry.id)
      ? entry.id.toLowerCase() : '';
    if (!id || seen.has(id)) continue;
    if (!isSecurePageUrl(entry.startUrl)) continue;
    seen.add(id);
    out.push({
      id,
      name: sanitizeAppName(entry.name),
      shortName: sanitizeAppName(entry.shortName || entry.name),
      startUrl: String(entry.startUrl).slice(0, 4096),
      scope: isSecurePageUrl(entry.scope) ? String(entry.scope).slice(0, 4096) : '',
      display: INSTALLABLE_DISPLAYS.includes(entry.display) ? entry.display : 'standalone',
      themeColor: validThemeColor(entry.themeColor),
      backgroundColor: validThemeColor(entry.backgroundColor),
      manifestUrl: isSecurePageUrl(entry.manifestUrl) ? String(entry.manifestUrl).slice(0, 4096) : '',
      iconFile: typeof entry.iconFile === 'string'
        && /^[0-9a-f]{8,32}\.(png|ico|jpg|jpeg|webp)$/i.test(entry.iconFile)
        ? entry.iconFile : '',
      shortcuts: Array.isArray(entry.shortcuts)
        ? entry.shortcuts.filter((p) => typeof p === 'string' && p.length < 4096).slice(0, 8)
        : [],
      createdAt: Number(entry.createdAt) || 0,
    });
  }
  return out;
}

// PNG をそのまま埋め込んだ .ico（Windows Vista 以降の形式）。
// ショートカットのアイコンに使う。PNG でなければ null。
function icoFromPng(png, size = 256) {
  if (!Buffer.isBuffer(png) || png.length < 24) return null;
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!signature.every((byte, i) => png[i] === byte)) return null;
  // IHDR の幅・高さ（ビッグエンディアン）
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const dim = Math.max(1, Math.min(256, width || size, height || size));
  const header = Buffer.alloc(6 + 16);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // count
  header[6] = dim >= 256 ? 0 : dim;
  header[7] = dim >= 256 ? 0 : dim;
  header[8] = 0; // palette
  header[9] = 0; // reserved
  header.writeUInt16LE(1, 10); // color planes
  header.writeUInt16LE(32, 12); // bits per pixel
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(header.length, 18);
  return Buffer.concat([header, png]);
}

function desktopEscape(value) {
  return String(value || '').replace(/[\r\n]/g, ' ').trim();
}

// Linux の .desktop ファイル内容。Exec は引数をクォートして渡す。
function desktopEntryContent({ name, execPath, args = [], iconPath = '', comment = '' }) {
  const quote = (text) => `"${String(text).replace(/(["$`\\])/g, '\\$1')}"`;
  const exec = [execPath, ...args].map(quote).join(' ');
  const lines = [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${desktopEscape(name)}`,
    `Exec=${exec}`,
    'Terminal=false',
    'Categories=Network;',
    'StartupWMClass=tamago',
  ];
  if (iconPath) lines.splice(4, 0, `Icon=${desktopEscape(iconPath)}`);
  if (comment) lines.push(`Comment=${desktopEscape(comment)}`);
  return `${lines.join('\n')}\n`;
}

// 通常のtamagoウィンドウのタブで開いてよいURLか。
// 専用ウィンドウ内を遷移した先が about:blank や内部スキームなら出さない。
function isPwaOpenableUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

// 専用ウィンドウのChrome風タイトルバー（main.js /
// renderer/pwa-titlebar.html 参照）。左に現在ページのオリジン、
// 右に三点メニューと最小化・最大化／復元・閉じる。ページは
// バーの下に置き（押し込まないオーバーレイにはしない）、
// メニューを開いたときだけタイトルバーViewを全面に広げて
// 外側クリックを受ける（メニュー自体はページに重なる）。
// ここの高さは renderer/style.css の .pwa-titlebar と一致させること。
const PWA_TITLEBAR_HEIGHT = 40;

// タイトルバー左に出すオリジン表示。http/https はホスト名
// （ポート付きならポートも）。それ以外（about:blank・内部
// スキーム・file: 等）はパス等を晒さず fallback（アプリ名）を出す。
function pwaOriginLabel(url, fallback = '') {
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.host;
  } catch { /* fallback へ */ }
  return String(fallback || '');
}

function parseHexColor(value) {
  const match = /^#([0-9a-f]{3,8})$/i.exec(String(value || '').trim());
  if (!match) return null;
  let hex = match[1];
  if (hex.length === 3 || hex.length === 4) {
    hex = [...hex].map((c) => c + c).join('');
  }
  if (hex.length !== 6 && hex.length !== 8) return null;
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
    a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
  };
}

// タイトルバーの配色。背景は manifest の theme_color、無ければ
// fallbackColor（tamagoの背景色）。半透明の theme_color は
// 白に重ねた色に均して、文字が読める不透明なバーにする。
// 文字・アイコン色は背景とのコントラストが高い方（濃色／白）を選ぶ。
function pwaTitlebarColors(themeColor, fallbackColor = '') {
  const parsed = parseHexColor(themeColor)
    || parseHexColor(fallbackColor)
    || parseHexColor('#f6df9a');
  const mix = (channel) => Math.round(channel * parsed.a + 255 * (1 - parsed.a));
  const bg = { r: mix(parsed.r), g: mix(parsed.g), b: mix(parsed.b) };
  const linear = (channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * linear(bg.r) + 0.7152 * linear(bg.g) + 0.0722 * linear(bg.b);
  const contrastWith = (other) => (Math.max(luminance, other) + 0.05)
    / (Math.min(luminance, other) + 0.05);
  // 濃色 #202124 の相対輝度は約0.015、白は1
  const onDark = contrastWith(1) >= contrastWith(0.015);
  const hex = (channel) => channel.toString(16).padStart(2, '0');
  return {
    background: `#${hex(bg.r)}${hex(bg.g)}${hex(bg.b)}`,
    foreground: onDark ? '#ffffff' : '#202124',
    // ボタンのホバー背景と、三点ボタンの丸背景（Chromeと同じ薄い円）
    hover: onDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(32, 33, 36, 0.08)',
    circle: onDark ? 'rgba(255, 255, 255, 0.18)' : 'rgba(32, 33, 36, 0.10)',
  };
}

// タイトルバーViewとページViewの bounds。ページはバーの下。
// フルスクリーン（HTML／ウィンドウ）中はバーを消してページ全面。
// メニューが開いている間はタイトルバーViewだけ全面に広げ、
// ページの bounds は変えない（メニューがページに重なる）。
function pwaTitlebarLayout(contentWidth, contentHeight, {
  fullscreen = false,
  htmlFullscreen = false,
  menuOpen = false,
} = {}) {
  const width = Math.max(0, Math.round(Number(contentWidth) || 0));
  const height = Math.max(0, Math.round(Number(contentHeight) || 0));
  const barHeight = fullscreen || htmlFullscreen
    ? 0
    : Math.min(PWA_TITLEBAR_HEIGHT, height);
  return {
    barHeight,
    titlebar: {
      x: 0,
      y: 0,
      width,
      height: menuOpen && barHeight > 0 ? height : barHeight,
    },
    page: { x: 0, y: barHeight, width, height: height - barHeight },
  };
}

// 起動引数からアプリIDを取り出す（--app=<id>）。
function appIdFromArgv(argv) {
  if (!Array.isArray(argv)) return '';
  for (const arg of argv) {
    const match = /^--app=([0-9a-f]{8,32})$/i.exec(String(arg || ''));
    if (match) return match[1].toLowerCase();
  }
  return '';
}

module.exports = {
  INSTALLABLE_DISPLAYS,
  isSecurePageUrl,
  sanitizeAppName,
  validThemeColor,
  parseIconSizes,
  pickIcon,
  parseManifest,
  appIdFor,
  sanitizePwaApps,
  icoFromPng,
  desktopEntryContent,
  appIdFromArgv,
  isPwaOpenableUrl,
  PWA_TITLEBAR_HEIGHT,
  pwaOriginLabel,
  pwaTitlebarColors,
  pwaTitlebarLayout,
};
