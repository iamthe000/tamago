'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  formatBookmarkShortcut,
  parseBookmarkShortcut,
  isReservedBookmarkShortcut,
  validateBookmarkShortcut,
  sanitizeBookmarkShortcut,
} = require('../bookmark-shortcut');

const root = path.join(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

test('format: 修飾キー付きの組み合わせを正規形にする', () => {
  assert.equal(formatBookmarkShortcut({ control: true, key: 'k', code: 'KeyK' }), 'Ctrl+K');
  assert.equal(
    formatBookmarkShortcut({ control: true, shift: true, key: 'K', code: 'KeyK' }),
    'Ctrl+Shift+K',
  );
  assert.equal(formatBookmarkShortcut({ alt: true, key: 'k', code: 'KeyK' }), 'Alt+K');
  assert.equal(formatBookmarkShortcut({ meta: true, key: 'k', code: 'KeyK' }), 'Meta+K');
  assert.equal(
    formatBookmarkShortcut({ control: true, alt: true, shift: true, key: 'K', code: 'KeyK' }),
    'Ctrl+Alt+Shift+K',
  );
  assert.equal(formatBookmarkShortcut({ control: true, key: 'F9', code: 'F9' }), 'Ctrl+F9');
});

test('format: 物理キー（code）優先で、Shiftで化けた記号も同じキーになる', () => {
  // Ctrl+Shift+1 は key が '!' になるが Digit1 として扱う
  assert.equal(
    formatBookmarkShortcut({ control: true, shift: true, key: '!', code: 'Digit1' }),
    'Ctrl+Shift+1',
  );
  assert.equal(
    formatBookmarkShortcut({ control: true, shift: true, key: ':', code: 'Semicolon' }),
    'Ctrl+Shift+;',
  );
  // code が無ければ key から戻す
  assert.equal(formatBookmarkShortcut({ control: true, shift: true, key: '!' }), 'Ctrl+Shift+1');
});

test('format: 修飾キー不足・単独キー・対象外キーは null', () => {
  assert.equal(formatBookmarkShortcut({ key: 'k', code: 'KeyK' }), null);
  assert.equal(formatBookmarkShortcut({ shift: true, key: 'K', code: 'KeyK' }), null);
  assert.equal(formatBookmarkShortcut({ control: true, key: 'Control', code: 'ControlLeft' }), null);
  assert.equal(formatBookmarkShortcut({ control: true, key: 'Tab', code: 'Tab' }), null);
  assert.equal(formatBookmarkShortcut({ control: true, key: 'Escape', code: 'Escape' }), null);
  assert.equal(formatBookmarkShortcut({ alt: true, key: 'ArrowLeft', code: 'ArrowLeft' }), null);
  assert.equal(formatBookmarkShortcut(null), null);
  assert.equal(formatBookmarkShortcut({ control: true, key: 'あ' }), null);
});

test('parse: 保存形式を検証して正規形へ、壊れた値は null', () => {
  assert.equal(parseBookmarkShortcut('Ctrl+Shift+K'), 'Ctrl+Shift+K');
  assert.equal(parseBookmarkShortcut('shift+ctrl+k'), 'Ctrl+Shift+K');
  assert.equal(parseBookmarkShortcut('Alt+;'), 'Alt+;');
  assert.equal(parseBookmarkShortcut('K'), null);
  assert.equal(parseBookmarkShortcut('Shift+K'), null);
  assert.equal(parseBookmarkShortcut('Ctrl+Ctrl+K'), null);
  assert.equal(parseBookmarkShortcut('Ctrl+Tab'), null);
  assert.equal(parseBookmarkShortcut('Ctrl+'), null);
  assert.equal(parseBookmarkShortcut(''), null);
  assert.equal(parseBookmarkShortcut(undefined), null);
  assert.equal(parseBookmarkShortcut(42), null);
});

test('reserved: 既存ショートカットは割り当て不可', () => {
  for (const value of [
    'Ctrl+T', 'Meta+T', 'Ctrl+Shift+T', 'Ctrl+Alt+T', // Alt併用でも新しいタブが開く
    'Ctrl+N', 'Ctrl+Shift+N', 'Ctrl+W', 'Ctrl+L', 'Ctrl+F', 'Ctrl+D',
    'Ctrl+H', 'Ctrl+J', 'Ctrl+R', 'Ctrl+P', 'Ctrl+Shift+S', 'Ctrl+Shift+I',
    'Ctrl+1', 'Ctrl+9', 'Ctrl+0', 'Ctrl+-', 'Ctrl+=', 'Ctrl+;',
    'Ctrl+Shift+;', 'Ctrl+Shift+=', // Shift付きでもズームが拾う
    'Alt+P', 'Alt+Shift+P', 'Ctrl+F5', 'Alt+F11', 'Ctrl+F12',
  ]) {
    assert.equal(isReservedBookmarkShortcut(value), true, value);
  }
});

test('reserved: 標準の編集キーは割り当て不可、Alt併用は可', () => {
  for (const value of ['Ctrl+A', 'Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+Z', 'Ctrl+Shift+Z', 'Meta+V']) {
    assert.equal(isReservedBookmarkShortcut(value), true, value);
  }
  assert.equal(isReservedBookmarkShortcut('Ctrl+Alt+C'), false);
  assert.equal(isReservedBookmarkShortcut('Alt+C'), false);
});

test('reserved: 空いている組み合わせは割り当て可', () => {
  for (const value of [
    'Ctrl+K', 'Ctrl+B', 'Ctrl+E', 'Ctrl+G', 'Ctrl+M', 'Ctrl+O', 'Ctrl+S',
    'Ctrl+U', 'Ctrl+I', 'Ctrl+Shift+P', 'Ctrl+Alt+Shift+P', 'Ctrl+Shift+1',
    'Ctrl+Shift+-', 'Alt+K', 'Ctrl+Alt+K', 'Ctrl+F9',
  ]) {
    assert.equal(isReservedBookmarkShortcut(value), false, value);
  }
});

test('validate: 割り当て・変更・解除と重複防止', () => {
  const bookmarks = [
    { id: 1, title: 'A', url: 'https://a.example/', shortcut: 'Ctrl+K' },
    { id: 2, title: 'B', url: 'https://b.example/' },
  ];
  assert.deepEqual(
    validateBookmarkShortcut({ control: true, key: 'b', code: 'KeyB' }, bookmarks, 2),
    { ok: true, shortcut: 'Ctrl+B' },
  );
  // 自分に割り当て済みのキーを再設定するのは可
  assert.deepEqual(
    validateBookmarkShortcut({ control: true, key: 'k', code: 'KeyK' }, bookmarks, 1),
    { ok: true, shortcut: 'Ctrl+K' },
  );
  const dup = validateBookmarkShortcut({ control: true, key: 'k', code: 'KeyK' }, bookmarks, 2);
  assert.equal(dup.ok, false);
  assert.equal(dup.reason, 'duplicate');
  assert.equal(dup.conflictTitle, 'A');
  assert.deepEqual(validateBookmarkShortcut(null, bookmarks, 1), { ok: true, shortcut: null });
});

test('validate: 理由付きで弾く', () => {
  assert.equal(
    validateBookmarkShortcut({ key: 'k', code: 'KeyK' }, [], 1).reason,
    'modifier-required',
  );
  assert.equal(
    validateBookmarkShortcut({ shift: true, key: 'K', code: 'KeyK' }, [], 1).reason,
    'modifier-required',
  );
  assert.equal(
    validateBookmarkShortcut({ control: true, key: 't', code: 'KeyT' }, [], 1).reason,
    'reserved',
  );
  assert.equal(
    validateBookmarkShortcut({ control: true, key: 'Tab', code: 'Tab' }, [], 1).reason,
    'invalid-key',
  );
});

test('sanitize: 旧データ（shortcut無し）と壊れた値を落とす、重複は先勝ち', () => {
  const seen = new Set();
  assert.equal(sanitizeBookmarkShortcut(undefined, seen), null);
  assert.equal(sanitizeBookmarkShortcut('Ctrl+K', seen), 'Ctrl+K');
  assert.equal(sanitizeBookmarkShortcut('Ctrl+K', seen), null);
  assert.equal(sanitizeBookmarkShortcut('Ctrl+T', seen), null);
  assert.equal(sanitizeBookmarkShortcut('garbage', seen), null);
  assert.equal(sanitizeBookmarkShortcut('Alt+B', seen), 'Alt+B');
});

test('配線: mainはシークレットで発火させず、キャプチャ中は抑制する', () => {
  const main = read('main.js');
  assert.match(main, /!ctx\.incognito && !input\.isAutoRepeat/);
  assert.match(main, /bookmarkShortcutCaptureWcIds\.has\(wc\.id\)/);
  assert.match(main, /internal:set-bookmark-shortcut/);
  assert.match(main, /sanitizeBookmarkShortcut\(b\.shortcut, seenShortcuts\)/);
  const internal = read('pages/internal.js');
  assert.match(internal, /setBookmarkShortcutCapture\(true\)/);
  assert.match(internal, /event\.key === 'Escape'/);
  const preload = read('preload-internal.js');
  assert.match(preload, /setBookmarkShortcut:/);
});

test('配線: 新モジュールが配布ファイル一覧に入っている', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.files.includes('bookmark-shortcut.js'));
  assert.ok(pkg.build.files.includes('bookmark-shortcut.js'));
});
