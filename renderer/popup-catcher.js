'use strict';

// 固定拡張ポップアップの外側クリックで閉じるための透明オーバーレイ。
document.addEventListener('pointerdown', () => {
  window.browserAPI.closeExtensionPopupOverlay();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.browserAPI.closeExtensionPopupOverlay();
});
