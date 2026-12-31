'use strict';
// tamago://reader。main側がタブごとに保持した抽出済み本文を受け取って表示する。
// 本文HTMLは抽出時に掃除済み（スクリプト・フォーム・イベント属性・危険URL除去）。

const titleEl = document.getElementById('reader-title');
const bodyEl = document.getElementById('reader-body');
const emptyEl = document.getElementById('reader-empty');
const sourceEl = document.getElementById('reader-source');
const verticalButton = document.getElementById('reader-vertical');
const themeButton = document.getElementById('reader-theme');
const backButton = document.getElementById('reader-back');

let current = null; // { title, html, url, dark, vertical }

function render() {
  if (!current) return;
  document.body.classList.toggle('dark', Boolean(current.dark));
  document.body.classList.toggle('vertical', Boolean(current.vertical));
  verticalButton.setAttribute('aria-pressed', current.vertical ? 'true' : 'false');
  verticalButton.textContent = current.vertical ? '横書き' : '縦書き';
  themeButton.textContent = current.dark ? '明るく' : '暗く';
  const hasBody = Boolean(current.html);
  emptyEl.hidden = hasBody;
  titleEl.hidden = !hasBody;
  bodyEl.hidden = !hasBody;
  if (hasBody) {
    document.title = current.title || 'リーダーモード';
    titleEl.textContent = current.title || '';
    // 抽出時に掃除済みのHTML。CSPでもスクリプトは止めている
    bodyEl.innerHTML = current.html;
    sourceEl.textContent = current.url || '';
  } else {
    document.title = 'リーダーモード';
    sourceEl.textContent = '';
  }
}

verticalButton.addEventListener('click', () => {
  if (!current) return;
  current.vertical = !current.vertical;
  render();
  window.tamagoAPI.updateSettings({ readerVertical: current.vertical });
});

themeButton.addEventListener('click', () => {
  if (!current) return;
  current.dark = !current.dark;
  render();
  window.tamagoAPI.updateSettings({ readerTheme: current.dark ? 'dark' : 'light' });
});

backButton.addEventListener('click', () => {
  if (current && current.url) window.tamagoAPI.open(current.url, false);
});

function applyState(state) {
  if (!state || !state.reader) return;
  const reader = state.reader;
  // 本文が同じなら再描画しない（スクロール位置を保つ）
  if (current && current.html === reader.html && current.url === reader.url
    && current.dark === reader.dark && current.vertical === reader.vertical) return;
  current = { ...reader };
  render();
}

window.tamagoAPI.onData(applyState);
window.tamagoAPI.getState().then(applyState).catch(() => {});
