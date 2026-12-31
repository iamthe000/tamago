'use strict';

// タブ右クリックメニュー（透明オーバーレイViewの中で動く）。
// 項目と見た目は従来のrenderer内メニューと同じ。

const api = window.browserAPI;
const tabMenu = document.getElementById('tab-menu');

const TAB_MENU_ITEMS = [
  {
    action: 'new-tab',
    label: '新規タブ',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>',
  },
  {
    action: 'new-window',
    label: '新規ウィンドウ',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="13" height="13" rx="3"></rect><path d="M16.5 8.5 h1 a3 3 0 0 1 3 3 v7 a3 3 0 0 1-3 3 h-7 a3 3 0 0 1-3-3 v-1"></path></svg>',
  },
  {
    action: 'reload',
    label: '再読み込み',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12 a8 8 0 1 1-2.3-5.6"></path><polyline points="20.5,3.5 20,8.5 15,8"></polyline></svg>',
  },
  {
    action: 'reload-no-cache',
    label: 'キャッシュを削除して再読み込み',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12 a8 8 0 1 1-2.3-5.6"></path><polyline points="20.5,3.5 20,8.5 15,8"></polyline><line x1="9" y1="9" x2="15" y2="15"></line><line x1="15" y1="9" x2="9" y2="15"></line></svg>',
  },
  {
    action: 'duplicate',
    label: 'タブを複製',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="7" y="7" width="12" height="12" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>',
  },
  { separator: true },
  { action: 'mute', label: 'ミュート切替', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 9v6h4l5 4V5L8 9H4z"></path><path d="M17 9l4 6M21 9l-4 6"></path></svg>' },
  { action: 'volume:25', label: '音量 25%', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 9v6h4l5 4V5L8 9H4z"></path><path d="M17 9c1.5 1.5 1.5 4.5 0 6"></path></svg>' },
  { action: 'volume:50', label: '音量 50%', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 9v6h4l5 4V5L8 9H4z"></path><path d="M17 7c3 3 3 7 0 10"></path></svg>' },
  { action: 'volume:100', label: '音量 100%', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 9v6h4l5 4V5L8 9H4z"></path><path d="M17 5c5 4 5 10 0 14"></path></svg>' },
  { separator: true },
  { action: 'pin', label: 'ピン留め切替', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 3h8l-1 6 3 3v2H6v-2l3-3-1-6z"></path><path d="M12 14v7"></path></svg>' },
  { action: 'group-new', label: 'タブグループに入れる', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="5" width="18" height="14" rx="3"></rect><path d="M7 9h10M7 13h6"></path></svg>' },
  { action: 'group-join-active', label: '現在のグループに追加', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="5" width="18" height="14" rx="3"></rect><path d="M12 9v6M9 12h6"></path></svg>' },
  { action: 'group-remove', label: 'グループから外す', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="5" width="18" height="14" rx="3"></rect><path d="M8 12h8"></path></svg>' },
  { action: 'group-toggle', label: 'グループを折りたたむ／展開', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 9l6 6 6-6"></path></svg>' },
  { action: 'workspace-next', label: '次のワークスペースへ移動', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="5" width="7" height="14" rx="2"></rect><rect x="14" y="5" width="7" height="14" rx="2"></rect><path d="M11 12h3"></path></svg>' },
  { separator: true },
  {
    action: 'close-others',
    label: 'これ以外のタブを閉じる',
    // タブが1つだけのときは無効化する
    disabledWhenSingleTab: true,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="3"></rect><line x1="3" y1="3" x2="6" y2="6"></line><line x1="6" y1="3" x2="3" y2="6"></line><line x1="18" y1="3" x2="21" y2="6"></line><line x1="21" y1="3" x2="18" y2="6"></line><line x1="3" y1="18" x2="6" y2="21"></line><line x1="6" y1="18" x2="3" y2="21"></line><line x1="18" y1="18" x2="21" y2="21"></line><line x1="21" y1="18" x2="18" y2="21"></line></svg>',
  },
  { action: 'close-left', label: '左側のタブを閉じる', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 6l6 6-6 6"></path><path d="M13 6h6M13 12h6M13 18h6"></path></svg>' },
  { action: 'close-right', label: '右側のタブを閉じる', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M19 6l-6 6 6 6"></path><path d="M5 6h6M5 12h6M5 18h6"></path></svg>' },
  { separator: true },
  {
    action: 'devtools',
    label: '開発者ツール',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="8,7 3.5,12 8,17"></polyline><polyline points="16,7 20.5,12 16,17"></polyline><line x1="13.5" y1="4.5" x2="10.5" y2="19.5"></line></svg>',
  },
  {
    action: 'copy-url',
    label: 'URLをコピー',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8.5" y="8.5" width="11" height="11" rx="2.5"></rect><path d="M15.5 8.5 v-2 a2.5 2.5 0 0 0-2.5-2.5 h-6 A2.5 2.5 0 0 0 4.5 6.5 v6 a2.5 2.5 0 0 0 2.5 2.5 h1.5"></path></svg>',
  },
];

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

api.onTabMenuInit((init) => {
  document.body.classList.toggle('animations', init.animations !== false);
  document.body.classList.toggle('incognito', Boolean(init.incognito));
  document.body.classList.toggle('dark-theme', isDarkColor(init.bgColor));
  if (init.bgColor) document.documentElement.style.setProperty('--bg', init.bgColor);
  if (init.activeTabColor) {
    document.documentElement.style.setProperty('--active-tab', init.activeTabColor);
    const ink = inkFor(init.activeTabColor);
    if (ink) document.documentElement.style.setProperty('--active-tab-ink', ink);
  }

  tabMenu.hidden = true;
  tabMenu.replaceChildren();
  for (const item of TAB_MENU_ITEMS) {
    if (item.separator) {
      const separator = document.createElement('div');
      separator.className = 'tab-menu-separator';
      separator.setAttribute('role', 'separator');
      tabMenu.appendChild(separator);
      continue;
    }
    const button = document.createElement('button');
    button.className = 'tab-menu-item';
    button.setAttribute('role', 'menuitem');
    if (item.disabledWhenSingleTab && init.tabCount <= 1) button.disabled = true;
    button.innerHTML = item.icon;
    const label = document.createElement('span');
    label.textContent = item.label;
    button.appendChild(label);
    button.addEventListener('click', () => api.tabMenuAction(item.action));
    tabMenu.appendChild(button);
  }

  void tabMenu.offsetWidth; // ポップアニメーションを最初から再生させる
  tabMenu.hidden = false;
  // 画面端で切れない位置に置く
  const rect = tabMenu.getBoundingClientRect();
  const left = Math.max(8, Math.min(init.x, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(init.y, window.innerHeight - rect.height - 8));
  tabMenu.style.left = `${left}px`;
  tabMenu.style.top = `${top}px`;
  const first = tabMenu.querySelector('.tab-menu-item:not(:disabled)');
  if (first) first.focus();
});

// 外側クリック・右クリック・ホイール（スクロール）で閉じる。
// オーバーレイが全面を覆っているので、ページ側にクリックは届かない。
document.addEventListener('pointerdown', (event) => {
  if (!tabMenu.contains(event.target)) api.closeTabMenu();
}, true);
document.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  if (!tabMenu.contains(event.target)) api.closeTabMenu();
}, true);
document.addEventListener('wheel', () => api.closeTabMenu(), { passive: true });
window.addEventListener('resize', () => api.closeTabMenu());
window.addEventListener('blur', () => api.closeTabMenu());

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault();
    api.closeTabMenu();
    return;
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  const items = [...tabMenu.querySelectorAll('.tab-menu-item:not(:disabled)')];
  if (items.length === 0) return;
  event.preventDefault();
  const index = items.indexOf(document.activeElement);
  const next = event.key === 'ArrowDown'
    ? items[(index + 1) % items.length]
    : items[(index - 1 + items.length) % items.length];
  if (next) next.focus();
});
