'use strict';

// 選択テキスト翻訳ポップアップ（オーバーレイ側）。
// 原文と訳文を表示し、外側クリック（blur）／Esc／×で閉じる。

const popup = document.getElementById('translate-popup');

const EGG_SVG = '<svg width="16" height="20" viewBox="0 0 24 30" aria-hidden="true">'
  + '<path d="M12 1.5 C7 1.5 2.8 12 2.8 19 a9.2 9.2 0 0 0 18.4 0 C21.2 12 17 1.5 12 1.5 Z" fill="#fffdf4" stroke="#4a3f14" stroke-width="1.6"/>'
  + '<circle cx="12" cy="19" r="5" fill="#f6c453" stroke="#4a3f14" stroke-width="1.2"/></svg>';

function reportHeight() {
  requestAnimationFrame(() => {
    const height = popup.hidden ? 0 : Math.ceil(popup.getBoundingClientRect().height);
    if (height > 0) window.browserAPI.translatePopupHeight(height);
  });
}

window.browserAPI.onTranslatePopupInit((init) => {
  popup.replaceChildren();
  popup.classList.toggle('incognito', Boolean(init && init.incognito));

  const head = document.createElement('div');
  head.className = 'translate-popup-head';
  head.innerHTML = EGG_SVG;
  const label = document.createElement('span');
  label.textContent = `${(init && init.targetLabel) || '日本語'}への翻訳`;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'translate-popup-close';
  close.title = '閉じる';
  close.setAttribute('aria-label', '閉じる');
  close.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" '
    + 'stroke-width="2.4" stroke-linecap="round" aria-hidden="true">'
    + '<line x1="6" y1="6" x2="18" y2="18"></line>'
    + '<line x1="18" y1="6" x2="6" y2="18"></line></svg>';
  close.addEventListener('click', () => window.browserAPI.closeTranslatePopup());
  head.append(label, close);

  const translated = document.createElement('div');
  translated.className = 'translate-popup-text';
  translated.textContent = (init && init.translated) || '翻訳しています…';

  const original = document.createElement('div');
  original.className = 'translate-popup-original';
  original.textContent = (init && init.original) || '';

  popup.append(head, translated, original);
  popup.hidden = false;
  reportHeight();
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.browserAPI.closeTranslatePopup();
});
