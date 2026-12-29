'use strict';
// tamago://newtab スタートページ。
// シークレットかどうかと検索エンジンは、クエリ文字列ではなく
// main側の実状態（tamagoAPI.getState）から取る。
// 直接 tamago://newtab を開いても表示がずれないようにするため。

const ENGINES = {
  duckduckgo: 'https://duckduckgo.com/',
  google: 'https://www.google.com/search',
  bing: 'https://www.bing.com/search',
};

function applyState(state) {
  if (!state) return;
  const form = document.getElementById('search');
  const engine = state.settings && state.settings.searchEngine;
  if (Object.hasOwn(ENGINES, engine)) form.action = ENGINES[engine];

  const incognito = Boolean(state.incognito);
  document.getElementById('sunglasses').hidden = !incognito;
  document.getElementById('incognito-note').hidden = !incognito;

  // シェルのテーマ色を背景に反映する。シークレットは暗い色調を優先。
  const bg = incognito
    ? '#4a4230'
    : (/^#[0-9a-f]{6}$/i.test((state.settings || {}).bgColor || '')
      ? state.settings.bgColor
      : '#fffdf4');
  const r = parseInt(bg.slice(1, 3), 16);
  const g = parseInt(bg.slice(3, 5), 16);
  const b = parseInt(bg.slice(5, 7), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  document.documentElement.style.setProperty('--tamago-bg', bg);
  document.documentElement.style.setProperty('--tamago-text', luminance < 0.5 ? '#f5f0dd' : '#333');
}

async function init() {
  if (!window.tamagoAPI) return;
  let received = false;
  window.tamagoAPI.onData((state) => {
    received = true;
    applyState(state);
  });
  try {
    const state = await window.tamagoAPI.getState();
    if (!received) applyState(state);
  } catch {
    // 状態が取れなくても検索自体は使える（既定はDuckDuckGo）
  }
}

init();
