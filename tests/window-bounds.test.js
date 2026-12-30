'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  boundsEqual,
  maximizedBoundsFor,
  restoreBoundsWithinWorkAreas,
} = require('../window-bounds');

const primary = {
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
};
const secondary = {
  bounds: { x: 1920, y: 0, width: 1280, height: 1024 },
  workArea: { x: 1920, y: 0, width: 1280, height: 984 },
};
const displays = [primary, secondary];

test('復元先は最大化前の位置・サイズそのまま', () => {
  const before = { x: 300, y: 200, width: 1280, height: 840 };
  assert.deepEqual(restoreBoundsWithinWorkAreas(before, displays, primary), before);
});

test('画面端からはみ出していても、掴める部分が残ればそのまま戻す', () => {
  // 右端・下端がはみ出した状態で最大化した場合
  const before = { x: 1500, y: 700, width: 1280, height: 840 };
  assert.deepEqual(restoreBoundsWithinWorkAreas(before, displays, primary), before);
  // 作業領域より大きいウィンドウも縮めない
  const big = { x: -100, y: 0, width: 2200, height: 1040 };
  assert.deepEqual(restoreBoundsWithinWorkAreas(big, displays, primary), big);
});

test('ほぼ画面外のときだけ作業領域へ収める', () => {
  const offscreen = { x: 5000, y: 3000, width: 1280, height: 840 };
  const restored = restoreBoundsWithinWorkAreas(offscreen, displays, primary);
  assert.ok(restored.x + restored.width <= primary.workArea.width);
  assert.ok(restored.y + restored.height <= primary.workArea.height);
  assert.equal(restored.width, 1280);
  assert.equal(restored.height, 840);
});

test('セカンダリモニタ上のウィンドウはそのモニタへ戻す', () => {
  const before = { x: 2100, y: 100, width: 1000, height: 700 };
  assert.deepEqual(restoreBoundsWithinWorkAreas(before, displays, primary), before);
  const max = maximizedBoundsFor(before, displays, primary, 48);
  assert.deepEqual(max, secondary.workArea);
});

test('最大化先は作業領域ぴったり、タスクバー未控除なら下余白を残す', () => {
  const before = { x: 100, y: 100, width: 1280, height: 840 };
  assert.deepEqual(maximizedBoundsFor(before, displays, primary, 48), primary.workArea);
  const noTaskbar = [{
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1080 },
  }];
  assert.deepEqual(
    maximizedBoundsFor(before, noTaskbar, noTaskbar[0], 48),
    { x: 0, y: 0, width: 1920, height: 1032 },
  );
});

test('boundsEqualは許容誤差つきで比べる', () => {
  const a = { x: 0, y: 0, width: 1920, height: 1040 };
  assert.equal(boundsEqual(a, { x: 2, y: -1, width: 1918, height: 1041 }, 4), true);
  assert.equal(boundsEqual(a, { x: 10, y: 0, width: 1920, height: 1040 }, 4), false);
  assert.equal(boundsEqual(a, null, 4), false);
});
