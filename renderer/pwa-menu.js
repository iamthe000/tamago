'use strict';

// PWA専用ウィンドウ右上の三点リーダーメニュー（オーバーレイ側）。
// 開くURLは送らない。main側が専用ウィンドウの現在のURLを読み、
// 送信元がこのオーバーレイであることを確認してから実行する。
// メニューの開閉はmainへ知らせて、オーバーレイViewの大きさを
// 合わせてもらう（閉じている間は三点ボタンだけがページに重なる）。

const button = document.getElementById('pwa-menu-button');
const menu = document.getElementById('pwa-menu');
let open = false;

function setOpen(next, { notifyMain = true } = {}) {
  if (open === next) return;
  open = next;
  menu.hidden = !open;
  document.body.classList.toggle('menu-open', open);
  button.setAttribute('aria-expanded', String(open));
  if (notifyMain) window.browserAPI.pwaMenuState(open);
}

button.addEventListener('click', () => setOpen(!open));

menu.addEventListener('click', (event) => {
  const item = event.target.closest('[data-action]');
  if (!item) return;
  const action = item.dataset.action;
  setOpen(false);
  window.browserAPI.pwaMenuAction(action);
});

// メニュー外のクリックで閉じる。開いている間はViewが全面を覆うので
// このクリックはページには届かない。ウィンドウ外へ出た場合等は
// オーバーレイのblurでmain側が閉じる（main.js 参照）。
document.addEventListener('pointerdown', (event) => {
  if (open && !button.contains(event.target) && !menu.contains(event.target)) {
    setOpen(false);
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && open) setOpen(false);
});

// main側から閉じられたとき（外側クリック・遷移・フルスクリーン等）
window.browserAPI.onPwaMenuClose(() => setOpen(false, { notifyMain: false }));
