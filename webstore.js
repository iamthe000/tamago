'use strict';

// Chromeウェブストアの拡張がtamago（Electron）で動きそうかの推定と、
// CRXファイル（ZIP）の読み取り。判定はあくまで推定で、実際に動くかは
// 読み込んでみないと分からない。

const zlib = require('zlib');

// 対応状況の前提（0.2.31時点）:
// - Electron 45標準: scripting / storage（local・sync・managed）/
//   webRequest（ブロック含む）/ devtools / management / system.storage /
//   alarms 等が使える
// - electron-chrome-extensions 4.10.0 の補完: tabs / windows /
//   contextMenus / action・browserAction / cookies / notifications /
//   webNavigation / runtime / storage 等。MV3のservice workerと
//   MV2の常駐backgroundもこの範囲で動く
// そのため上記に当たる権限は理由に挙げない。以下は未対応・弱いものだけ。
// 難しそう: 中核機能がまず動かないもの
const HARD_PERMISSIONS = {
  declarativeNetRequest: 'declarativeNetRequest（通信の遮断・書き換え）に未対応',
  declarativeNetRequestWithHostAccess: 'declarativeNetRequestに未対応',
  declarativeNetRequestFeedback: 'declarativeNetRequestに未対応',
  nativeMessaging: 'nativeMessaging（外部アプリ連携）に未対応',
  debugger: 'debugger APIに未対応',
  proxy: 'proxy APIに未対応',
  vpnProvider: 'VPN系APIに未対応',
  enterprise_deviceAttributes: '企業向けAPIに未対応',
  enterprise_platformKeys: '企業向けAPIに未対応',
  enterprise_networkingAttributes: '企業向けAPIに未対応',
  enterprise_hardwarePlatform: '企業向けAPIに未対応',
  tabCapture: 'tabCapture（タブ録画）に未対応',
  desktopCapture: 'desktopCapture（画面共有）に未対応',
  pageCapture: 'pageCaptureに未対応',
  offscreen: 'offscreen文書に未対応',
  sidePanel: 'sidePanelに未対応',
  identity: 'identity（Googleログイン連携）に未対応',
  userScripts: 'userScripts APIに未対応',
};
// 一部制限あり: 本体は動いても一部機能が欠けるもの
const LIMITED_PERMISSIONS = {
  management: 'management APIは対応が限定的',
  history: 'history APIに未対応',
  bookmarks: 'bookmarks APIに未対応',
  downloads: 'downloads APIに未対応',
  browsingData: 'browsingData APIに未対応',
  privacy: 'privacy APIに未対応',
  tabGroups: 'tabGroups APIに未対応',
  sessions: 'sessions APIに未対応',
  topSites: 'topSites APIに未対応',
  search: 'search APIに未対応',
  readingList: 'readingList APIに未対応',
  clipboardRead: 'クリップボード読み取りは制限あり',
  geolocation: '位置情報は許可ダイアログを出さないため使えない',
  contentSettings: 'contentSettings APIに未対応',
  fontSettings: 'fontSettings APIに未対応',
  system_cpu: 'system系APIに未対応',
  system_memory: 'system系APIに未対応',
  system_display: 'system系APIに未対応',
};

// 必須権限（permissions / host_permissions）と任意権限
// （optional_permissions / optional_host_permissions）を分ける。
// 任意権限は無くても本体が動く前提なので、未対応でも「難しそう」
// にはせず、一部制限として数える。
function permissionNames(manifest) {
  const required = [];
  const optional = [];
  const collect = (key, into) => {
    const list = manifest && Array.isArray(manifest[key]) ? manifest[key] : [];
    for (const item of list) {
      if (typeof item === 'string') into.push(item);
    }
  };
  collect('permissions', required);
  collect('host_permissions', required);
  collect('optional_permissions', optional);
  collect('optional_host_permissions', optional);
  return { required, optional };
}

// manifestから判定する。戻り値: { level, label, reasons }
// level: 'likely' | 'limited' | 'hard'
function assessManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') return null;
  const hardReasons = [];
  const limitedReasons = [];
  const { required, optional } = permissionNames(manifest);
  for (const name of required) {
    if (Object.hasOwn(HARD_PERMISSIONS, name)) {
      hardReasons.push(HARD_PERMISSIONS[name]);
    } else if (Object.hasOwn(LIMITED_PERMISSIONS, name)) {
      limitedReasons.push(LIMITED_PERMISSIONS[name]);
    }
  }
  for (const name of optional) {
    if (Object.hasOwn(HARD_PERMISSIONS, name)) {
      limitedReasons.push(`${HARD_PERMISSIONS[name]}（任意権限のため本体は動く見込み）`);
    } else if (Object.hasOwn(LIMITED_PERMISSIONS, name)) {
      limitedReasons.push(LIMITED_PERMISSIONS[name]);
    }
  }
  // MV3のservice worker／MV2の常駐backgroundは対応済みなので理由にしない。
  if (manifest.chrome_url_overrides) {
    limitedReasons.push('新しいタブ等の上書き（chrome_url_overrides）には未対応');
  }
  if (manifest.commands && typeof manifest.commands === 'object'
    && Object.keys(manifest.commands).length > 0) {
    limitedReasons.push('キーボードショートカット（commands）には未対応');
  }
  // 難しそうの理由を先に並べる（表示は最大5件）
  const uniqueReasons = [...new Set([...hardReasons, ...limitedReasons])].slice(0, 5);
  if (hardReasons.length > 0) {
    return { level: 'hard', label: 'tamagoでは難しそう', reasons: uniqueReasons };
  }
  if (limitedReasons.length > 0) {
    return { level: 'limited', label: 'tamagoでは一部制限あり', reasons: uniqueReasons };
  }
  return { level: 'likely', label: 'tamagoで動きそう', reasons: uniqueReasons };
}

function isValidExtensionId(id) {
  return typeof id === 'string' && /^[a-p]{32}$/.test(id);
}

// CRXヘッダを飛ばしてZIP部分の開始位置を返す。CRXでなければ0（素のZIP）。
function crxZipOffset(buffer) {
  if (!buffer || buffer.length < 16) return -1;
  if (buffer.toString('ascii', 0, 4) !== 'Cr24') return 0;
  const version = buffer.readUInt32LE(4);
  if (version === 3) {
    const headerSize = buffer.readUInt32LE(8);
    const offset = 12 + headerSize;
    return offset < buffer.length ? offset : -1;
  }
  if (version === 2) {
    const publicKeyLength = buffer.readUInt32LE(8);
    const signatureLength = buffer.readUInt32LE(12);
    const offset = 16 + publicKeyLength + signatureLength;
    return offset < buffer.length ? offset : -1;
  }
  return -1;
}

// ZIPのセントラルディレクトリを読む。戻り値: エントリ配列 or null
function readZipEntries(buffer, zipOffset = 0) {
  if (!buffer || zipOffset < 0 || zipOffset >= buffer.length) return null;
  // End of central directory record を末尾から探す
  let eocd = -1;
  const minPos = Math.max(zipOffset, buffer.length - 22 - 65536);
  for (let i = buffer.length - 22; i >= minPos; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = buffer.readUInt16LE(eocd + 10);
  let pos = zipOffset + buffer.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n += 1) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== 0x02014b50) return null;
    const method = buffer.readUInt16LE(pos + 10);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const uncompressedSize = buffer.readUInt32LE(pos + 24);
    const nameLength = buffer.readUInt16LE(pos + 28);
    const extraLength = buffer.readUInt16LE(pos + 30);
    const commentLength = buffer.readUInt16LE(pos + 32);
    const localOffset = zipOffset + buffer.readUInt32LE(pos + 42);
    const name = buffer.toString('utf8', pos + 46, pos + 46 + nameLength);
    entries.push({ name, method, compressedSize, uncompressedSize, localOffset });
    pos += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

// エントリ1件を展開する。store(0)とdeflate(8)のみ対応。
function extractZipEntry(buffer, entry) {
  const pos = entry.localOffset;
  if (pos + 30 > buffer.length || buffer.readUInt32LE(pos) !== 0x04034b50) {
    throw new Error('zip local headerが壊れています');
  }
  const nameLength = buffer.readUInt16LE(pos + 26);
  const extraLength = buffer.readUInt16LE(pos + 28);
  const dataStart = pos + 30 + nameLength + extraLength;
  const compressed = buffer.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.method === 0) return Buffer.from(compressed);
  if (entry.method === 8) return zlib.inflateRawSync(compressed);
  throw new Error(`未対応のzip圧縮方式です: ${entry.method}`);
}

// 展開先として安全な相対パスか（zip slip対策）
function isSafeEntryName(name) {
  if (typeof name !== 'string' || !name) return false;
  const normalized = name.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-z]:/i.test(normalized)) return false;
  return !normalized.split('/').includes('..');
}

// Chromeウェブストアの拡張詳細ページURLから拡張IDを取り出す。
// 実URLは /detail/<名前スラッグ>/<32文字ID>（名前なし・末尾スラッシュ・
// クエリ付きもある）。詳細ページでなければ ''。
function webstoreDetailId(urlString) {
  let url;
  try {
    url = new URL(String(urlString || ''));
  } catch {
    return '';
  }
  if (url.protocol !== 'https:' || url.hostname !== 'chromewebstore.google.com') {
    return '';
  }
  const match = /^\/detail\/(?:[^/]+\/)?([a-p]{32})(?:\/|$)/.exec(url.pathname);
  return match ? match[1] : '';
}

module.exports = {
  assessManifest,
  isValidExtensionId,
  webstoreDetailId,
  crxZipOffset,
  readZipEntries,
  extractZipEntry,
  isSafeEntryName,
};
