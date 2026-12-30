'use strict';

// 疑似最大化まわりのbounds計算（純粋関数）。
// Electronのscreenには依存せず、ディスプレイ情報は呼び出し側から渡す。
// display: { bounds: {x,y,width,height}, workArea: {x,y,width,height} }

function boundsEqual(a, b, tolerance = 0) {
  return Boolean(a && b)
    && Math.abs(a.x - b.x) <= tolerance
    && Math.abs(a.y - b.y) <= tolerance
    && Math.abs(a.width - b.width) <= tolerance
    && Math.abs(a.height - b.height) <= tolerance;
}

function intersectionArea(a, b) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

// boundsと一番重なるディスプレイ。どれとも重ならなければnull。
function displayMatching(bounds, displays) {
  let best = null;
  let bestArea = 0;
  for (const display of displays || []) {
    const area = intersectionArea(bounds, display.bounds);
    if (area > bestArea) {
      best = display;
      bestArea = area;
    }
  }
  return best;
}

// 最大化先のbounds。workAreaが画面全体と一致する（タスクバー分が
// 引かれていない）環境では、下端に余白を残す。
function maximizedBoundsFor(bounds, displays, primaryDisplay, bottomMargin) {
  const display = (bounds && displayMatching(bounds, displays)) || primaryDisplay;
  if (!display) return bounds ? { ...bounds } : null;
  const area = { ...display.workArea };
  if (boundsEqual(area, display.bounds)) {
    area.height = Math.max(200, area.height - (bottomMargin || 0));
  }
  return area;
}

// 復元先のbounds。原則として最大化前の位置・サイズをそのまま返す。
// 以前は常時作業領域へclampしていたため、画面端からはみ出していた
// ウィンドウや作業領域より大きいウィンドウは、復元するたびに
// 位置・サイズが変わってしまっていた。
// 作業領域に十分見えている（掴める部分が残る）場合はそのまま、
// ほぼ画面外（モニタ構成変更後など）の場合だけ作業領域へ収める。
function restoreBoundsWithinWorkAreas(bounds, displays, primaryDisplay) {
  if (!bounds) return bounds;
  const exact = { ...bounds };
  for (const display of displays || []) {
    const area = display.workArea;
    const visibleWidth = Math.min(exact.x + exact.width, area.x + area.width)
      - Math.max(exact.x, area.x);
    const visibleHeight = Math.min(exact.y + exact.height, area.y + area.height)
      - Math.max(exact.y, area.y);
    // タイトルバーが掴める程度に見えていれば元の位置のまま戻す
    if (visibleWidth >= Math.min(160, exact.width) && visibleHeight >= 40
      && exact.y < area.y + area.height && exact.y + 40 > area.y) {
      return exact;
    }
  }
  const display = displayMatching(exact, displays) || primaryDisplay;
  if (!display) return exact;
  const area = display.workArea;
  const width = Math.min(exact.width, area.width);
  const height = Math.min(exact.height, area.height);
  return {
    x: Math.min(Math.max(exact.x, area.x), area.x + area.width - width),
    y: Math.min(Math.max(exact.y, area.y), area.y + area.height - height),
    width,
    height,
  };
}

module.exports = {
  boundsEqual,
  displayMatching,
  maximizedBoundsFor,
  restoreBoundsWithinWorkAreas,
};
