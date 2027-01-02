'use strict';

// ブックマークに割り当てるショートカットキーの正規化・検証。
// 保存形式は "Ctrl+Shift+K" のような文字列で、bookmarks.json の各要素に
// 任意フィールド shortcut として持つ（無い旧データはそのまま読める）。
//
// ルール:
// - Ctrl / Alt / Meta のいずれか必須。Shiftだけ・単独キーは不可
//   （Shift+文字は通常の入力そのものなので）。
// - キーは英字・数字・F1〜F12・記号キー（- = [ ] \ ; ' , . / `）だけ。
//   Tab / Esc / 矢印 / Home 等はOSや編集操作とぶつかるため対象外。
// - 既存ショートカット（main.js の attachShortcuts が実際に拾う組み合わせ）と
//   標準の編集キー（Ctrl+C 等）は割り当て不可。
//
// キーの判定は物理キー位置（code: KeyK / Digit1 / Semicolon 等）を優先する。
// Shift併用で key が '!' や ':' に化けても、同じ物理キーとして扱えるため。

const CODE_TO_KEY = {
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
};

// code が取れない環境向けに、Shiftで化けた記号を元のキーへ戻す
const SHIFTED_SYMBOL_TO_KEY = {
  '!': '1', '@': '2', '#': '3', '$': '4', '%': '5',
  '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
  '_': '-', '+': '=', '{': '[', '}': ']', '|': '\\',
  ':': ';', '"': "'", '<': ',', '>': '.', '?': '/', '~': '`',
};

const PUNCTUATION_KEYS = new Set(Object.values(CODE_TO_KEY));

function isAllowedKey(key) {
  return /^[a-z0-9]$/.test(key)
    || /^f(?:[1-9]|1[0-2])$/.test(key)
    || PUNCTUATION_KEYS.has(key);
}

// 入力イベント（Electron の before-input-event / ブラウザの KeyboardEvent）
// から物理キーを取り出す。修飾キー単独や対象外キーは null。
function keyFromInput(input) {
  if (!input || typeof input !== 'object') return null;
  const code = typeof input.code === 'string' ? input.code : '';
  let key = null;
  const letter = /^Key([A-Z])$/.exec(code);
  const digit = /^Digit([0-9])$/.exec(code);
  const fn = /^F([1-9]|1[0-2])$/.exec(code);
  if (letter) key = letter[1].toLowerCase();
  else if (digit) key = digit[1];
  else if (fn) key = `f${fn[1]}`;
  else if (Object.hasOwn(CODE_TO_KEY, code)) key = CODE_TO_KEY[code];
  else if (typeof input.key === 'string' && input.key.length <= 12) {
    const raw = input.key.toLowerCase();
    if (isAllowedKey(raw)) key = raw;
    else if (Object.hasOwn(SHIFTED_SYMBOL_TO_KEY, input.key)) {
      key = SHIFTED_SYMBOL_TO_KEY[input.key];
    }
  }
  return key && isAllowedKey(key) ? key : null;
}

function partsFromInput(input) {
  if (!input || typeof input !== 'object') return null;
  const key = keyFromInput(input);
  if (!key) return null;
  return {
    ctrl: Boolean(input.control || input.ctrl),
    alt: Boolean(input.alt),
    shift: Boolean(input.shift),
    meta: Boolean(input.meta),
    key,
  };
}

function hasRequiredModifier(parts) {
  return Boolean(parts && (parts.ctrl || parts.alt || parts.meta));
}

function formatParts(parts) {
  const mods = [];
  if (parts.ctrl) mods.push('Ctrl');
  if (parts.alt) mods.push('Alt');
  if (parts.shift) mods.push('Shift');
  if (parts.meta) mods.push('Meta');
  const key = /^[a-z]$/.test(parts.key) || /^f\d+$/.test(parts.key)
    ? parts.key.toUpperCase()
    : parts.key;
  return [...mods, key].join('+');
}

// 入力イベントを保存形式の文字列にする。修飾キー不足・対象外キーは null。
function formatBookmarkShortcut(input) {
  const parts = partsFromInput(input);
  if (!parts || !hasRequiredModifier(parts)) return null;
  return formatParts(parts);
}

const MODIFIER_ALIASES = {
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  shift: 'shift',
  meta: 'meta',
  cmd: 'meta',
  command: 'meta',
  super: 'meta',
};

// 保存済み文字列を検証して正規形へ。壊れている・修飾キー不足は null。
function parseBookmarkShortcut(value) {
  if (typeof value !== 'string' || value.length > 40) return null;
  const tokens = value.split('+').map((token) => token.trim().toLowerCase());
  if (tokens.length < 2 || tokens.some((token) => !token)) return null;
  const parts = { ctrl: false, alt: false, shift: false, meta: false, key: null };
  for (const token of tokens.slice(0, -1)) {
    const mod = MODIFIER_ALIASES[token];
    if (!mod || parts[mod]) return null;
    parts[mod] = true;
  }
  const key = tokens[tokens.length - 1];
  if (!isAllowedKey(key)) return null;
  parts.key = key;
  if (!hasRequiredModifier(parts)) return null;
  return formatParts(parts);
}

function partsFromCanonical(canonical) {
  const tokens = canonical.split('+');
  const parts = { ctrl: false, alt: false, shift: false, meta: false, key: null };
  for (const token of tokens.slice(0, -1)) {
    parts[MODIFIER_ALIASES[token.toLowerCase()]] = true;
  }
  parts.key = tokens[tokens.length - 1].toLowerCase();
  return parts;
}

// 既存ショートカットと衝突するか。main.js の attachShortcuts は多くの分岐で
// Alt / Shift を見ていない（例: Ctrl+Alt+T でも新しいタブが開く）ため、
// 「理想の組み合わせ」ではなく実際に拾われる条件で判定する。
function isReservedParts(parts) {
  const mod = parts.ctrl || parts.meta;
  const { key } = parts;
  // F5 / F11 / F12 は修飾キー付きでも既存動作（リロード・全画面・DevTools）
  if (key === 'f5' || key === 'f11' || key === 'f12') return true;
  if (mod) {
    // Alt / Shift を見ずに拾うもの
    if (['t', 'n', 'w', 'l', 'f', 'd', 'h', 'j', 'r'].includes(key)) return true;
    // ズーム: Ctrl+;（日本語キーボードの+）/ Ctrl+= は Shift 付きでも拾う
    if (key === ';' || key === '=') return true;
    if (parts.shift && ['s', 'i'].includes(key)) return true;
    if (!parts.shift && key === 'p') return true; // PDF保存（Ctrl+Shift+P は空き）
    if (!parts.shift && key === '-') return true; // ズームアウト
    // Ctrl+0（ズームリセット）と Ctrl+1〜9（タブ切替）。
    // Shift 付きは key が記号に化けて拾われないので空き。
    if (!parts.shift && /^[0-9]$/.test(key)) return true;
    // 標準の編集キー。Alt 併用（Ctrl+Alt+C 等）は編集操作ではないので空き。
    if (!parts.alt && ['a', 'c', 'v', 'x', 'z', 'y'].includes(key)) return true;
  }
  // Alt+P はピクチャーインピクチャー（Ctrl/Meta 併用時は上の PDF 保存側）
  if (parts.alt && !mod && key === 'p') return true;
  return false;
}

function isReservedBookmarkShortcut(value) {
  const canonical = typeof value === 'string'
    ? parseBookmarkShortcut(value)
    : formatBookmarkShortcut(value);
  if (!canonical) return false;
  return isReservedParts(partsFromCanonical(canonical));
}

// 割り当て可否を判定する。input が null / undefined なら解除。
// bookmarks は既存一覧、selfId は対象ブックマーク自身（同じキーの再設定は可）。
function validateBookmarkShortcut(input, bookmarks, selfId) {
  if (input === null || input === undefined) return { ok: true, shortcut: null };
  const parts = partsFromInput(input);
  if (!parts) return { ok: false, reason: 'invalid-key' };
  if (!hasRequiredModifier(parts)) return { ok: false, reason: 'modifier-required' };
  if (isReservedParts(parts)) return { ok: false, reason: 'reserved' };
  const shortcut = formatParts(parts);
  const conflict = (Array.isArray(bookmarks) ? bookmarks : [])
    .find((b) => b && b.id !== selfId && b.shortcut === shortcut);
  if (conflict) {
    return { ok: false, reason: 'duplicate', conflictId: conflict.id, conflictTitle: conflict.title || '' };
  }
  return { ok: true, shortcut };
}

// 保存データ読み込み時の正規化。壊れた値・予約キー・重複（先勝ち）は落とす。
function sanitizeBookmarkShortcut(value, seen) {
  const canonical = parseBookmarkShortcut(value);
  if (!canonical) return null;
  if (isReservedParts(partsFromCanonical(canonical))) return null;
  if (seen) {
    if (seen.has(canonical)) return null;
    seen.add(canonical);
  }
  return canonical;
}

module.exports = {
  formatBookmarkShortcut,
  parseBookmarkShortcut,
  isReservedBookmarkShortcut,
  validateBookmarkShortcut,
  sanitizeBookmarkShortcut,
};
