'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  FALLBACK_INSTALLER_BYTES,
  installerSizeBytes,
  requiredStorage,
  evaluateStorage,
  formatBytes,
} = require('../update-guard');

const MIB = 1024 * 1024;

test('インストーラーサイズは files の最大値を取る', () => {
  assert.equal(installerSizeBytes({ files: [{ size: 100 }, { size: 250 }] }), 250);
  assert.equal(installerSizeBytes({ files: [] }), FALLBACK_INSTALLER_BYTES);
  assert.equal(installerSizeBytes(null), FALLBACK_INSTALLER_BYTES);
  assert.equal(installerSizeBytes({ files: [{ size: 'x' }, {}] }), FALLBACK_INSTALLER_BYTES);
});

test('必要量はダウンロード前とインストール前で変わる', () => {
  const size = 80 * MIB;
  assert.deepEqual(requiredStorage(size, 'download'), {
    cacheBytes: 80 * 2 * MIB + 100 * MIB,
    installBytes: 80 * 2 * MIB + 140 * MIB,
  });
  assert.deepEqual(requiredStorage(size, 'install'), {
    cacheBytes: 80 * MIB + 50 * MIB,
    installBytes: 80 * 2 * MIB + 140 * MIB,
  });
  // 不正なサイズはフォールバックで計算する
  assert.equal(
    requiredStorage(0, 'download').installBytes,
    FALLBACK_INSTALLER_BYTES * 2 + 140 * MIB,
  );
});

test('空きが足りていれば通す', () => {
  const result = evaluateStorage([
    { label: 'cache', freeBytes: 500 * MIB, requiredBytes: 260 * MIB },
    { label: 'install', freeBytes: 500 * MIB, requiredBytes: 300 * MIB },
  ]);
  assert.equal(result.ok, true);
});

test('不足していれば最も不足量の大きい場所を返す', () => {
  const result = evaluateStorage([
    { label: 'cache', freeBytes: 200 * MIB, requiredBytes: 260 * MIB },
    { label: 'install', freeBytes: 100 * MIB, requiredBytes: 300 * MIB },
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.label, 'install');
  assert.equal(result.freeBytes, 100 * MIB);
  assert.equal(result.requiredBytes, 300 * MIB);
  assert.equal(result.shortfallBytes, 200 * MIB);
});

test('判定不能（null）の場所はブロックしない', () => {
  assert.equal(evaluateStorage([
    { label: 'cache', freeBytes: null, requiredBytes: 260 * MIB },
    { label: 'install', freeBytes: undefined, requiredBytes: 300 * MIB },
  ]).ok, true);
  assert.equal(evaluateStorage([]).ok, true);
  // 片方だけ判定できて不足していれば止める
  assert.equal(evaluateStorage([
    { label: 'cache', freeBytes: null, requiredBytes: 260 * MIB },
    { label: 'install', freeBytes: 10 * MIB, requiredBytes: 300 * MIB },
  ]).ok, false);
});

test('容量表示', () => {
  assert.equal(formatBytes(300 * MIB), '約300MB');
  assert.equal(formatBytes(1536 * MIB), '約1.5GB');
  assert.equal(formatBytes(null), '不明');
});
