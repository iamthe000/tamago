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
  document.body.classList.toggle(
    'animations', !state.settings || state.settings.animations !== false,
  );
  // SVGの<g>では hidden プロパティが属性に反映されないため、属性を直接切り替える
  document.getElementById('sunglasses').toggleAttribute('hidden', !incognito);
  document.getElementById('incognito-note').hidden = !incognito;

  // 背景はテーマ色に合わせず白に固定する（元のデザイン通り）。
  // シークレットだけ暗い色調にして区別する。
  document.documentElement.style.setProperty('--tamago-bg', incognito ? '#4a4230' : '#fffdf4');
  document.documentElement.style.setProperty('--tamago-text', incognito ? '#f5f0dd' : '#333');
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
