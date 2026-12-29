'use strict';

// Ctrl+ホイールズームの「既定値への吸着」ロジック（純粋関数）。
// 既定値（通常100%）の±4%以内を通ったらぴったり既定値に止める。
// ただし止まりっぱなしにならないよう、吸着後に同じ向きへ
// 一定量（ホイール1ノッチ強）回し続けたら抜けられる。

const SNAP_BAND = 0.04; // 既定値の±4%
const SNAP_ESCAPE_DELTA = 120; // 吸着を抜けるのに必要な累積deltaY

function nextWheelZoom({ current, delta, defaultZoom, snapped, accumulatedDelta }) {
  const base = defaultZoom > 0 ? defaultZoom : 1;
  const target = current * Math.exp(-delta * 0.0015);
  const atDefault = Math.abs(current - base) < 0.001;

  if (snapped && atDefault) {
    // 吸着中。逆向きに回したら累積は仕切り直し
    let accumulated = (accumulatedDelta || 0) + delta;
    if (Math.sign(accumulated) !== Math.sign(delta)) accumulated = delta;
    if (Math.abs(accumulated) <= SNAP_ESCAPE_DELTA) {
      return { factor: base, snapped: true, accumulatedDelta: accumulated };
    }
    // 抜ける分だけを倍率に反映する
    const excess = accumulated - Math.sign(accumulated) * SNAP_ESCAPE_DELTA;
    return {
      factor: base * Math.exp(-excess * 0.0015),
      snapped: false,
      accumulatedDelta: 0,
    };
  }

  // 既定値を跨いだ、または±4%の帯に入ったら吸着する。
  // ただし最初から既定値にいる場合（吸着経由でない）は止めない。
  const crossed = (current - base) * (target - base) <= 0 && !atDefault;
  const inBand = Math.abs(target - base) <= base * SNAP_BAND;
  if (crossed || (inBand && !atDefault)) {
    return { factor: base, snapped: true, accumulatedDelta: 0 };
  }
  return { factor: target, snapped: false, accumulatedDelta: 0 };
}

module.exports = { nextWheelZoom, SNAP_BAND, SNAP_ESCAPE_DELTA };
