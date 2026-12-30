'use strict';

// Chromeウェブストア対応判定バッジ（オーバーレイ側）。
// mainから対象の拡張IDを受け取り、判定を依頼して結果を表示する。
// 判定取得に失敗してもバッジ自体は「判定できません」で残す。

const badge = document.getElementById('webstore-badge');
let currentId = '';

const EGG_SVG = '<svg width="18" height="22" viewBox="0 0 24 30" aria-hidden="true">'
  + '<path d="M12 1.5 C7 1.5 2.8 12 2.8 19 a9.2 9.2 0 0 0 18.4 0 C21.2 12 17 1.5 12 1.5 Z" fill="#fffdf4" stroke="#4a3f14" stroke-width="1.6"/>'
  + '<circle cx="12" cy="19" r="5" fill="#f6c453" stroke="#4a3f14" stroke-width="1.2"/></svg>';

function reportHeight() {
  // バッジの高さに合わせてオーバーレイViewを縮め、
  // 空き部分がページのクリックを奪わないようにする
  requestAnimationFrame(() => {
    const height = badge.hidden ? 0 : Math.ceil(badge.getBoundingClientRect().height);
    window.browserAPI.webstoreBadgeHeight(height);
  });
}

function renderLoading() {
  badge.replaceChildren();
  const head = document.createElement('div');
  head.className = 'webstore-badge-head';
  head.innerHTML = EGG_SVG;
  const text = document.createElement('span');
  text.textContent = 'tamago対応を判定中…';
  head.appendChild(text);
  badge.appendChild(head);
  badge.hidden = false;
  reportHeight();
}

function renderResult(id, result) {
  badge.replaceChildren();
  const colors = { likely: '#3d7a2e', limited: '#b07d10', hard: '#b03a2e' };
  const ok = Boolean(result && result.ok);
  const head = document.createElement('div');
  head.className = 'webstore-badge-head webstore-badge-head-strong';
  head.innerHTML = EGG_SVG;
  const label = document.createElement('span');
  label.style.color = ok ? (colors[result.level] || '#4a3f14') : '#777';
  label.textContent = ok ? result.label : '判定できません';
  const estimate = document.createElement('span');
  estimate.className = 'webstore-badge-estimate';
  estimate.textContent = '（推定）';
  head.append(label, estimate);
  badge.appendChild(head);

  const reasons = ok && Array.isArray(result.reasons) ? result.reasons : [];
  if (reasons.length > 0) {
    const list = document.createElement('ul');
    list.className = 'webstore-badge-reasons';
    for (const reason of reasons) {
      const item = document.createElement('li');
      item.textContent = reason;
      list.appendChild(item);
    }
    badge.appendChild(list);
  }
  if (!ok) {
    const note = document.createElement('div');
    note.className = 'webstore-badge-note';
    note.textContent = 'manifestを取得できませんでした。';
    badge.appendChild(note);
    badge.hidden = false;
    reportHeight();
    return;
  }

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'webstore-badge-button';
  if (result.alreadyAdded) {
    button.textContent = 'tamagoに追加済み';
    button.disabled = true;
  } else {
    button.textContent = 'tamagoに追加';
    button.addEventListener('click', async () => {
      button.disabled = true;
      button.textContent = '追加中…';
      let added;
      try {
        added = await window.browserAPI.webstoreAdd(id);
      } catch {
        added = { ok: false };
      }
      if (currentId !== id) return;
      button.textContent = added && added.ok ? 'tamagoに追加済み' : '追加できませんでした';
    });
  }
  badge.appendChild(button);
  badge.hidden = false;
  reportHeight();
}

window.browserAPI.onWebstoreBadgeInit(async (init) => {
  const id = init && typeof init.id === 'string' ? init.id : '';
  if (!id) {
    currentId = '';
    badge.hidden = true;
    reportHeight();
    return;
  }
  if (id === currentId && !badge.hidden) return; // 同じ拡張なら描き直さない
  currentId = id;
  renderLoading();
  let result;
  try {
    result = await window.browserAPI.webstoreAssess(id);
  } catch {
    result = { ok: false, reason: 'fetch-failed' };
  }
  if (currentId !== id) return; // 判定中に別ページへ移った
  renderResult(id, result);
});
