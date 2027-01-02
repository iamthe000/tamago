'use strict';

// PWA専用ウィンドウのChrome風タイトルバー（タイトルバーView側）。
// オリジン表示・配色・最大化状態はmainから受け取る。開くURLは
// 送らない。main側が専用ウィンドウの現在のURLを読み、送信元が
// このタイトルバーであることを確認してから実行する。
// メニューの開閉はmainへ知らせて、タイトルバーViewの大きさを
// 合わせてもらう（開いている間は全面に広がって外側クリックを
// 受ける。ページの位置は変わらない）。

const originEl = document.getElementById('pwa-origin');
const menuButton = document.getElementById('pwa-menu-button');
const menu = document.getElementById('pwa-menu');
const maximizeButton = document.getElementById('pwa-win-maximize');
let open = false;

function setOpen(next, { notifyMain = true } = {}) {
  if (open === next) return;
  open = next;
  menu.hidden = !open;
  document.body.classList.toggle('menu-open', open);
  menuButton.setAttribute('aria-expanded', String(open));
  if (notifyMain) window.browserAPI.pwaTitlebarMenuState(open);
}

menuButton.addEventListener('click', () => setOpen(!open));

menu.addEventListener('click', (event) => {
  const item = event.target.closest('[data-action]');
  if (!item || item.disabled) return;
  const action = item.dataset.action;
  setOpen(false);
  window.browserAPI.pwaTitlebarMenuAction(action);
});

// メニュー外のクリックで閉じる。開いている間はViewが全面を覆うので
// このクリックはページには届かない。ウィンドウ外へ出た場合等は
// ウィンドウのblurでmain側が閉じる（main.js 参照）。
document.addEventListener('pointerdown', (event) => {
  if (open && !menuButton.contains(event.target) && !menu.contains(event.target)) {
    setOpen(false);
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && open) setOpen(false);
});

document.getElementById('pwa-win-minimize')
  .addEventListener('click', () => window.browserAPI.pwaTitlebarWindowAction('minimize'));
maximizeButton
  .addEventListener('click', () => window.browserAPI.pwaTitlebarWindowAction('toggle-maximize'));
document.getElementById('pwa-win-close')
  .addEventListener('click', () => window.browserAPI.pwaTitlebarWindowAction('close'));

// main側から閉じられたとき（遷移・フルスクリーン・blur等）
window.browserAPI.onPwaTitlebarCloseMenu(() => setOpen(false, { notifyMain: false }));

window.browserAPI.onPwaTitlebarState((state) => {
  if (!state) return;
  if (typeof state.origin === 'string') {
    originEl.textContent = state.origin;
    originEl.title = state.origin;
  }
  if (state.colors) {
    const style = document.body.style;
    style.setProperty('--pwa-bar-bg', state.colors.background);
    style.setProperty('--pwa-bar-fg', state.colors.foreground);
    style.setProperty('--pwa-bar-hover', state.colors.hover);
    style.setProperty('--pwa-bar-circle', state.colors.circle);
  }
  document.body.classList.toggle('maximized', Boolean(state.maximized));
  maximizeButton.title = state.maximized ? '元に戻す' : '最大化';
  maximizeButton.setAttribute('aria-label', maximizeButton.title);
  // about:blank 等、通常ウィンドウで開けないページでは
  // 「tamagoで開く」「URLをコピー」を無効にする（再読み込みは可）
  for (const item of menu.querySelectorAll('[data-action]')) {
    if (item.dataset.action !== 'reload') item.disabled = !state.canOpenInTamago;
  }
});

// 初期状態（オリジン・配色・最大化）をmainから受け取る
window.browserAPI.pwaTitlebarReady();
