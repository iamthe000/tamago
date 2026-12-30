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
      name: asText(item.name, 200),
      version: asText(item.version, 64),
      popup: sanitizePopupPath(item.popup),
    });
    if (out.length >= 50) break;
  }
  return out;
}

// ポップアップの相対パスだけ許可する（スキーム・親参照・絶対パスは弾く）。
function sanitizePopupPath(value) {
  const popup = asText(value, 512).trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!popup || popup.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(popup)) return '';
  if (popup.split('/').includes('..')) return '';
  return popup;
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
  return {
    name: resolveManifestName(manifest, messages),
    version: asText(manifest.version, 64).trim(),
    popup: sanitizePopupPath(action.default_popup),
  };
}

module.exports = {
  extensionPathKey,
  sanitizeExtensionEntries,
  sanitizePopupPath,
  resolveManifestName,
  manifestInfo,
};
