'use strict';

// アドレスバー補完候補（透明オーバーレイViewの中で動く）。
// 入力とキー操作はアドレスバー側が持ち、ここは表示とクリックだけを担う。

const api = window.browserAPI;
const box = document.getElementById('address-suggest');

function inkFor(hex) {
  const match = /^#([0-9a-f]{6})$/i.exec(hex || '');
  if (!match) return null;
  const n = parseInt(match[1], 16);
  const luminance = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return luminance > 0.6 ? '#4a3f14' : '#fff8dd';
}

function isDarkColor(hex) {
  const match = /^#([0-9a-f]{6})$/i.exec(hex || '');
  if (!match) return false;
  const n = parseInt(match[1], 16);
  const luminance = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return luminance < 0.45;
}

api.onAddressSuggestInit((init) => {
  document.body.classList.toggle('animations', init.animations !== false);
  document.body.classList.toggle('incognito', Boolean(init.incognito));
  document.body.classList.toggle('dark-theme', isDarkColor(init.bgColor));
  if (init.bgColor) document.documentElement.style.setProperty('--bg', init.bgColor);
  if (init.activeTabColor) {
    document.documentElement.style.setProperty('--active-tab', init.activeTabColor);
    const ink = inkFor(init.activeTabColor);
    if (ink) document.documentElement.style.setProperty('--active-tab-ink', ink);
  }

  box.replaceChildren();
  (init.items || []).forEach((item, index) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'address-suggest-item' + (index === init.selectedIndex ? ' selected' : '');
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', index === init.selectedIndex ? 'true' : 'false');
    if (item.favicon) {
      const img = document.createElement('img');
      img.className = 'address-suggest-icon';
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.src = item.favicon;
      img.addEventListener('error', () => { img.remove(); });
      row.appendChild(img);
    }
    const texts = document.createElement('span');
    texts.className = 'address-suggest-texts';
    const title = document.createElement('span');
    title.className = 'address-suggest-title';
    title.textContent = item.title || item.url;
    const url = document.createElement('span');
    url.className = 'address-suggest-url';
    url.textContent = item.url;
    texts.append(title, url);
    row.appendChild(texts);
    if (item.source === 'bookmark') {
      const badge = document.createElement('span');
      badge.className = 'address-suggest-badge';
      badge.textContent = 'ブックマーク';
      row.appendChild(badge);
    }
    row.addEventListener('mouseenter', () => {
      for (const other of box.querySelectorAll('.address-suggest-item.selected')) {
        other.classList.remove('selected');
        other.setAttribute('aria-selected', 'false');
      }
      row.classList.add('selected');
      row.setAttribute('aria-selected', 'true');
    });
    row.addEventListener('mousedown', (event) => {
      event.preventDefault();
      api.chooseAddressSuggestion(item.url);
    });
    box.appendChild(row);
  });

  box.style.left = `${Math.max(0, Number(init.centerX) || 0)}px`;
  box.style.top = `${Math.max(0, Number(init.top) || 0)}px`;
  box.classList.toggle('animate', Boolean(init.animate));
  box.hidden = false;
  if (init.animate) {
    // ポップアニメーションを最初から再生させる
    box.classList.remove('animate');
    void box.offsetWidth;
    box.classList.add('animate');
  }
});

api.onAddressSuggestClear(() => {
  box.hidden = true;
  box.replaceChildren();
});

// 候補外のクリック・右クリック・ホイールで閉じる。オーバーレイが
// トップバーより下を覆っているので、ページ側に届いて誤作動しない。
// pointerdown を preventDefault してオーバーレイ側へフォーカスを移さない。
document.addEventListener('pointerdown', (event) => {
  if (!box.contains(event.target)) {
    event.preventDefault();
    api.closeAddressSuggestOverlay();
  }
}, true);
document.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  if (!box.contains(event.target)) api.closeAddressSuggestOverlay();
}, true);
document.addEventListener('wheel', () => api.closeAddressSuggestOverlay(), { passive: true });
