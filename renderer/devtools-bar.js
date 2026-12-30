'use strict';

// ドッキングDevToolsの上部バー（オーバーレイ側）。
// ドラッグで境界をリサイズし、ボタンでドック切替・閉じる。

const bar = document.getElementById('devtools-bar');
const dragArea = document.getElementById('devtools-bar-drag');
const titleEl = document.getElementById('devtools-bar-title');
const dockBottomButton = document.getElementById('devtools-dock-bottom');
const dockRightButton = document.getElementById('devtools-dock-right');
let dock = 'bottom';

function inkFor(hex) {
  const match = /^#([0-9a-f]{6})$/i.exec(hex || '');
  if (!match) return '#4a3f14';
  const n = parseInt(match[1], 16);
  const luminance = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return luminance > 0.6 ? '#4a3f14' : '#fff8dd';
}

window.browserAPI.onDevToolsBarInit((init) => {
  dock = init && init.dock === 'right' ? 'right' : 'bottom';
  document.body.classList.toggle('dock-right', dock === 'right');
  document.body.classList.toggle('incognito', Boolean(init && init.incognito));
  const bg = init && init.incognito ? '#4a4230' : ((init && init.bgColor) || '#f6df9a');
  bar.style.background = bg;
  bar.style.color = inkFor(bg);
  titleEl.textContent = init && init.title ? `— ${init.title}` : '';
  dockBottomButton.classList.toggle('active', dock === 'bottom');
  dockRightButton.classList.toggle('active', dock === 'right');
});

dockBottomButton.addEventListener('click', () => {
  window.browserAPI.devToolsBarAction('dock-bottom');
});
dockRightButton.addEventListener('click', () => {
  window.browserAPI.devToolsBarAction('dock-right');
});
document.getElementById('devtools-close').addEventListener('click', () => {
  window.browserAPI.devToolsBarAction('close');
});

// バーをドラッグして境界を動かす。開始時点のサイズはmain側が
// 現在値で補うため、ここでは開始からの移動量だけ送る。
// ただし連続ドラッグで基準がずれないよう、開始サイズは
// ドラッグ開始時にmainへ問い合わせず、移動量の累積を送り続ける。
let drag = null;
dragArea.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  drag = {
    pointerId: event.pointerId,
    startX: event.screenX,
    startY: event.screenY,
    startSize: null, // main側で現在サイズを基準にする（初回のみ）
  };
  try { dragArea.setPointerCapture(event.pointerId); } catch { /* 続行 */ }
  event.preventDefault();
});
dragArea.addEventListener('pointermove', (event) => {
  if (!drag || event.pointerId !== drag.pointerId) return;
  window.browserAPI.devToolsBarResize({
    deltaX: event.screenX - drag.startX,
    deltaY: event.screenY - drag.startY,
    startSize: drag.startSize,
  });
  // 2回目以降はmain側の現在サイズを基準にし直すと二重に動くため、
  // 開始位置を現在位置へ寄せて増分だけ送る形に切り替える
  drag.startX = event.screenX;
  drag.startY = event.screenY;
  drag.startSize = null;
});
const endDrag = (event) => {
  if (drag && event.pointerId === drag.pointerId) drag = null;
};
dragArea.addEventListener('pointerup', endDrag);
dragArea.addEventListener('pointercancel', endDrag);
