'use strict';

// Chrome拡張（展開済みフォルダ）の登録情報まわりの純粋ロジック。
// Electronの session.loadExtension 自体は main.js 側で行う。

function asText(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

// パスの比較用キー。Windowsは大文字小文字を区別しないので寄せる。
function extensionPathKey(value) {
  return String(value || '').trim().replace(/[\\/]+$/, '').toLowerCase();
}

// 拡張フォルダ内の相対パスだけ許可する（スキーム・親参照・絶対パスは弾く）。
function sanitizeRelativePath(value) {
  const rel = asText(value, 512).trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!rel || rel.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(rel)) return '';
  if (rel.split('/').includes('..')) return '';
  return rel;
}

// ポップアップの相対パスだけ許可する。
function sanitizePopupPath(value) {
  return sanitizeRelativePath(value);
}

// 保存済み一覧（extensions.json）の検証。壊れた項目・重複は落とす。
function sanitizeExtensionEntries(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const extPath = asText(item.path, 1024).trim();
    if (!extPath) continue;
    const key = extensionPathKey(extPath);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      path: extPath,
      enabled: item.enabled !== false,
      // トップバー右側への固定表示。既定は固定しない
      pinned: Boolean(item.pinned),
      name: asText(item.name, 200),
      version: asText(item.version, 64),
      popup: sanitizePopupPath(item.popup),
      icon: sanitizeRelativePath(item.icon),
      title: asText(item.title, 200),
    });
    if (out.length >= 50) break;
  }
  return out;
}

// manifest の name が __MSG_xxx__ 形式なら _locales の messages から引く。
function resolveManifestName(manifest, messages) {
  const raw = asText(manifest && manifest.name, 200).trim();
  const match = /^__MSG_([A-Za-z0-9_@]+)__$/.exec(raw);
  if (!match) return raw;
  const entry = messages && typeof messages === 'object' ? messages[match[1]] : null;
  const message = entry && typeof entry === 'object' ? asText(entry.message, 200).trim() : '';
  return message || raw;
}

// アイコンの候補（action.default_icon → manifest.icons）から、
// バー表示（約20px）に合う大きさのものを選ぶ。32px前後を優先し、
// 無ければ大きい順に落とす。相対パスでないものは使わない。
function pickManifestIcon(manifest, action) {
  const candidates = [];
  const collect = (value) => {
    if (typeof value === 'string') {
      candidates.push({ size: 0, path: sanitizeRelativePath(value) });
    } else if (value && typeof value === 'object') {
      for (const [size, iconPath] of Object.entries(value)) {
        candidates.push({
          size: Math.round(Number(size)) || 0,
          path: sanitizeRelativePath(iconPath),
        });
      }
    }
  };
  collect(action && action.default_icon);
  collect(manifest && manifest.icons);
  const usable = candidates.filter((c) => c.path);
  if (usable.length === 0) return '';
  // 32以上で一番小さいもの → 無ければ一番大きいもの → サイズ不明
  const sized = usable.filter((c) => c.size > 0).sort((a, b) => a.size - b.size);
  const atLeast32 = sized.find((c) => c.size >= 32);
  if (atLeast32) return atLeast32.path;
  if (sized.length > 0) return sized[sized.length - 1].path;
  return usable[0].path;
}

// manifest.json の中身から表示・登録に要る情報だけ取り出す。
// 拡張として読めない形なら null。
function manifestInfo(manifest, messages) {
  if (!manifest || typeof manifest !== 'object') return null;
  if (manifest.manifest_version !== 2 && manifest.manifest_version !== 3) return null;
  const action = manifest.action && typeof manifest.action === 'object'
    ? manifest.action
    : (manifest.browser_action && typeof manifest.browser_action === 'object'
      ? manifest.browser_action
      : {});
  const rawTitle = asText(action.default_title, 200).trim();
  return {
    name: resolveManifestName(manifest, messages),
    version: asText(manifest.version, 64).trim(),
    popup: sanitizePopupPath(action.default_popup),
    icon: pickManifestIcon(manifest, action),
    // ツールチップ用。__MSG_ 形式は名前と同じく引く
    title: rawTitle.startsWith('__MSG_')
      ? resolveManifestName({ name: rawTitle }, messages)
      : rawTitle,
  };
}

// トップバーに出す固定拡張。無効・エラー・（シークレットで未許可）は出さない。
function pinnedBarExtensions(entries, { incognito = false, extensionsInIncognito = false } = {}) {
  if (!Array.isArray(entries)) return [];
  if (incognito && !extensionsInIncognito) return [];
  return entries.filter((entry) => entry && entry.pinned && entry.enabled && !entry.error);
}

// ポップアップの表示サイズを、内容の希望サイズと画面の空きに収める。
function clampPopupSize(width, height, availWidth, availHeight) {
  const clamp = (value, min, max, fallback) => {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.min(Math.max(n, min), Math.max(min, max));
  };
  return {
    width: clamp(width, 220, Math.min(800, availWidth || 800), 380),
    height: clamp(height, 140, Math.min(600, availHeight || 600), 480),
  };
}

module.exports = {
  extensionPathKey,
  sanitizeExtensionEntries,
  sanitizePopupPath,
  sanitizeRelativePath,
  resolveManifestName,
  pickManifestIcon,
  manifestInfo,
  pinnedBarExtensions,
  clampPopupSize,
};
