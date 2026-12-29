'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { nextWheelZoom } = require('../zoom');

test('既定値の近くを通ったらぴったり吸着する', () => {
  // 110%から拡大方向の逆（縮小）で100%付近へ
  const r = nextWheelZoom({ current: 1.1, delta: 60, defaultZoom: 1, snapped: false });
  assert.equal(r.factor, 1);
  assert.equal(r.snapped, true);
  // 92%から拡大して帯（96〜104%）に入る
  const r2 = nextWheelZoom({ current: 0.92, delta: -40, defaultZoom: 1, snapped: false });
  assert.equal(r2.factor, 1);
  assert.equal(r2.snapped, true);
});

test('帯の外では通常通り拡大縮小する', () => {
  const r = nextWheelZoom({ current: 1.2, delta: -100, defaultZoom: 1, snapped: false });
  assert.ok(r.factor > 1.2);
  assert.equal(r.snapped, false);
});

test('最初から既定値にいるときは止めない', () => {
  const r = nextWheelZoom({ current: 1, delta: -100, defaultZoom: 1, snapped: false });
  assert.ok(r.factor > 1.1);
  assert.equal(r.snapped, false);
});

test('吸着後は回し続ければ抜けられる', () => {
  let state = { current: 1, snapped: true, accumulatedDelta: 0 };
  // 1ノッチ（100）ではまだ止まる
  let r = nextWheelZoom({ ...state, delta: -100, defaultZoom: 1 });
  assert.equal(r.factor, 1);
  assert.equal(r.snapped, true);
  // もう少し回すと抜ける
  r = nextWheelZoom({ current: r.factor, delta: -100, defaultZoom: 1, snapped: r.snapped, accumulatedDelta: r.accumulatedDelta });
  assert.ok(r.factor > 1);
  assert.equal(r.snapped, false);
});

test('吸着中に逆向きへ回すと累積は仕切り直し', () => {
  let r = nextWheelZoom({ current: 1, delta: -100, defaultZoom: 1, snapped: true, accumulatedDelta: 0 });
  r = nextWheelZoom({ current: 1, delta: 100, defaultZoom: 1, snapped: true, accumulatedDelta: r.accumulatedDelta });
  assert.equal(r.factor, 1);
  assert.equal(r.accumulatedDelta, 100);
});

test('既定ズームが100%以外ならそちらに吸着する', () => {
  const r = nextWheelZoom({ current: 1.32, delta: 60, defaultZoom: 1.25, snapped: false });
  assert.equal(r.factor, 1.25);
  assert.equal(r.snapped, true);
});
