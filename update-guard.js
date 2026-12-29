'use strict';

// 自動アップデートの空き容量ガード（純粋ロジック）。
// インストーラーは約80MB（圧縮）、展開後のアプリは約250MB前後。
// 更新中はダウンロード済みインストーラー・展開用の一時ファイル・
// 新旧アプリが同時に存在しうるが、過剰に止めないよう必要量は
// インストール先で約300MBを目安にする。そこで:
//   ダウンロード前: キャッシュ側に インストーラー×2＋100MiB
//                   （本体＋差分/blockmap/一時ファイル分、約260MB）
//                   インストール先に インストーラー×2＋140MiB
//                   （展開後のアプリ＋一時ファイル分の余裕、約300MB）
//   インストール前: キャッシュ側に インストーラー×1＋50MiB
//                   インストール先に インストーラー×2＋140MiB
// を要求する。空きが取れない（判定不能）場所はブロックしない。
const MIB = 1024 * 1024;
const FALLBACK_INSTALLER_BYTES = 85 * MIB;
const DOWNLOAD_CACHE_MULTIPLIER = 2;
const DOWNLOAD_CACHE_MARGIN_BYTES = 100 * MIB;
const INSTALL_CACHE_MULTIPLIER = 1;
const INSTALL_CACHE_MARGIN_BYTES = 50 * MIB;
const INSTALL_MULTIPLIER = 2;
const INSTALL_MARGIN_BYTES = 140 * MIB;

// electron-updater の UpdateInfo からインストーラーのサイズを取り出す。
// files[].size が無い／不正な場合は実績値ベースのフォールバックを使う。
function installerSizeBytes(info) {
  const files = info && Array.isArray(info.files) ? info.files : [];
  let largest = 0;
  for (const file of files) {
    const size = Number(file && file.size);
    if (Number.isFinite(size) && size > largest) largest = size;
  }
  return largest > 0 ? largest : FALLBACK_INSTALLER_BYTES;
}

// phase: 'download' | 'install' に対して各場所の必要量を返す。
function requiredStorage(installerBytes, phase) {
  const size = Number.isFinite(installerBytes) && installerBytes > 0
    ? installerBytes
    : FALLBACK_INSTALLER_BYTES;
  if (phase === 'install') {
    return {
      cacheBytes: size * INSTALL_CACHE_MULTIPLIER + INSTALL_CACHE_MARGIN_BYTES,
      installBytes: size * INSTALL_MULTIPLIER + INSTALL_MARGIN_BYTES,
    };
  }
  return {
    cacheBytes: size * DOWNLOAD_CACHE_MULTIPLIER + DOWNLOAD_CACHE_MARGIN_BYTES,
    installBytes: size * INSTALL_MULTIPLIER + INSTALL_MARGIN_BYTES,
  };
}

// entries: [{ label, freeBytes|null, requiredBytes }]
// freeBytes が null（判定不能）の場所は無視する。
// 不足があれば最も不足量の大きい場所を返す。
function evaluateStorage(entries) {
  let worst = null;
  for (const entry of entries || []) {
    if (!entry || entry.freeBytes === null || entry.freeBytes === undefined) continue;
    const free = Number(entry.freeBytes);
    const required = Number(entry.requiredBytes);
    if (!Number.isFinite(free) || !Number.isFinite(required)) continue;
    if (free >= required) continue;
    const shortfall = required - free;
    if (!worst || shortfall > worst.shortfallBytes) {
      worst = {
        label: String(entry.label || ''),
        freeBytes: free,
        requiredBytes: required,
        shortfallBytes: shortfall,
      };
    }
  }
  return worst
    ? { ok: false, ...worst }
    : { ok: true, label: '', freeBytes: null, requiredBytes: null, shortfallBytes: 0 };
}

function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return '不明';
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return '不明';
  if (value >= 1024 * MIB) return `約${(value / (1024 * MIB)).toFixed(1)}GB`;
  return `約${Math.ceil(value / MIB)}MB`;
}

module.exports = {
  FALLBACK_INSTALLER_BYTES,
  DOWNLOAD_CACHE_MULTIPLIER,
  DOWNLOAD_CACHE_MARGIN_BYTES,
  INSTALL_CACHE_MULTIPLIER,
  INSTALL_CACHE_MARGIN_BYTES,
  INSTALL_MULTIPLIER,
  INSTALL_MARGIN_BYTES,
  installerSizeBytes,
  requiredStorage,
  evaluateStorage,
  formatBytes,
};
