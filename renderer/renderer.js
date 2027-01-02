const api = window.browserAPI;

// サイドバー一時展開のオーバーレイViewとして読み込まれた場合。
// 同じUIをサイドバーだけ表示して使う（style.css の body.sidebar-overlay）。
const isSidebarOverlay = new URLSearchParams(location.search).has('sidebarOverlay');
if (isSidebarOverlay) document.body.classList.add('sidebar-overlay');

const tabList = document.getElementById('tab-list');
const address = document.getElementById('address');
const backButton = document.getElementById('back');
const forwardButton = document.getElementById('forward');
const reloadButton = document.getElementById('reload');
const sidebarSearchInput = document.getElementById('sidebar-search-input');
const findInput = document.getElementById('find-input');
const findCount = document.getElementById('find-count');
const sidebarToggle = document.getElementById('sidebar-toggle');
const sidePanel = document.getElementById('side-panel');
const sidePanelTitle = document.getElementById('side-panel-title');
const bookmarkToggleButton = document.getElementById('bookmark-toggle-current');
const historyFilter = document.getElementById('history-filter');
const startupUrlInput = document.getElementById('setting-startup-url');

// アイコンはすべてSVG（絵文字は使わない）
const CLOSE_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true">' +
  '<line x1="5" y1="5" x2="19" y2="19"></line><line x1="19" y1="5" x2="5" y2="19"></line></svg>';
const DEFAULT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="8.5"></circle>' +
  '<path d="M3.5 12h17M12 3.5c2.6 2.3 3.9 5.2 3.9 8.5s-1.3 6.2-3.9 8.5c-2.6-2.3-3.9-5.2-3.9-8.5S9.4 5.8 12 3.5z"></path></svg>';

const SOUND_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 9v6h4l5 4V5L8 9H4z"></path><path d="M17 7c3 3 3 7 0 10"></path></svg>';
const MUTE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 9v6h4l5 4V5L8 9H4z"></path><path d="M17 9l4 6M21 9l-4 6"></path></svg>';
const PIN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 3h8l-1 6 3 3v2H6v-2l3-3-1-6z"></path><path d="M12 14v7"></path></svg>';

const PANEL_TITLES = {
  bookmarks: 'ブックマーク',
  downloads: 'ダウンロード',
  history: '履歴',
  settings: '設定',
};

let lastActiveId = null;
let currentUrl = '';
let addressDirty = false;
let dataState = { settings: {}, bookmarks: [], history: [], downloads: [], extensions: [], passwords: [], pwaApps: [], incognito: false };
let openPanelName = null;
let sidebarCollapsed = false;
let startSidebarCollapsedSetting = false;
let incognito = false;
let tabFilter = '';
let lastTabState = null;
let showTabAudioIndicator = false;
let showTabPinIndicator = false;

// シークレットウィンドウでは卵がサングラスを掛け、背景が暗くなる（CSS側）
api.onMode((mode) => {
  incognito = Boolean(mode && mode.incognito);
  startSidebarCollapsedSetting = Boolean(mode && mode.startSidebarCollapsed);
  // 起動時折りたたみ設定（main側の初期状態に合わせる）。
  // オーバーレイ側は常に展開表示なので格納状態にはしない
  if (!isSidebarOverlay && mode && mode.sidebarCollapsed) setSidebarCollapsed(true);
  document.body.classList.toggle('incognito', incognito);
  document.title = incognito ? 'tamago シークレット' : 'tamago';
});

// ---------- タブ ----------
// ドラッグによる並び替え。少し動かしたらドラッグ開始で、クリック
// （タブ切り替え）・右クリックメニュー・中クリック・×ボタンとは競合しない。
// ドラッグ中は対象タブが浮いてポインターに追従し、挿入位置の分だけ
// 他のタブがずれて隙間が分かる。並び順はドロップ時にmainへ送る。
const tabScroll = document.getElementById('tab-scroll');
let tabDrag = null; // ドラッグ中（開始前含む）の状態
let pendingTabState = null; // ドラッグ中に届いた描画を後回しにする
let suppressTabClickUntil = 0;

function tabDragSlot() {
  const first = tabList.querySelector('.tab');
  if (!first) return 44;
  const margin = parseFloat(getComputedStyle(first).marginBottom) || 0;
  return first.offsetHeight + margin;
}

function updateTabDrag() {
  if (!tabDrag || !tabDrag.active) return;
  const dy = tabDrag.lastY - tabDrag.startY
    + (tabScroll.scrollTop - tabDrag.startScrollTop);
  tabDrag.el.style.transform = `translateY(${dy}px)`;
  const target = Math.max(0, Math.min(
    tabDrag.els.length - 1,
    tabDrag.fromIndex + Math.round(dy / tabDrag.slot),
  ));
  tabDrag.targetIndex = target;
  tabDrag.els.forEach((el, index) => {
    if (el === tabDrag.el) return;
    let shift = 0;
    if (tabDrag.fromIndex < target && index > tabDrag.fromIndex && index <= target) {
      shift = -tabDrag.slot;
    } else if (tabDrag.fromIndex > target && index < tabDrag.fromIndex && index >= target) {
      shift = tabDrag.slot;
    }
    el.style.transform = shift ? `translateY(${shift}px)` : '';
  });
}

function autoScrollTabDrag() {
  if (!tabDrag || !tabDrag.active) return;
  const rect = tabScroll.getBoundingClientRect();
  const edge = 36;
  let delta = 0;
  if (tabDrag.lastY < rect.top + edge) delta = -Math.ceil((rect.top + edge - tabDrag.lastY) / 3);
  else if (tabDrag.lastY > rect.bottom - edge) delta = Math.ceil((tabDrag.lastY - (rect.bottom - edge)) / 3);
  if (delta) {
    tabScroll.scrollTop += delta;
    updateTabDrag();
  }
}

function finishTabDrag(commit) {
  const drag = tabDrag;
  if (!drag) return;
  tabDrag = null;
  if (drag.scrollTimer) clearInterval(drag.scrollTimer);
  document.removeEventListener('keydown', onTabDragKey, true);
  if (!drag.active) return;
  suppressTabClickUntil = Date.now() + 250;
  const reordered = commit && drag.targetIndex !== drag.fromIndex;
  if (reordered) {
    // mainからの再描画が届く前に見た目が戻らないよう、DOMも先に並び替える
    const reference = drag.els[drag.targetIndex + (drag.targetIndex > drag.fromIndex ? 1 : 0)] || null;
    tabList.insertBefore(drag.el, reference);
    api.reorderTab(drag.tabId, drag.targetIndex);
  }
  for (const el of drag.els) el.style.transform = '';
  drag.el.classList.remove('dragging');
  document.body.classList.remove('tab-dragging');
  // 並び替えた場合はmainが新しい順で送り直すので、古い保留分は捨てる
  const pending = pendingTabState;
  pendingTabState = null;
  if (pending && !reordered) renderTabs(pending);
}

function onTabDragKey(event) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    finishTabDrag(false);
  }
}

function startTabDrag(event, tabId, el) {
  if (event.button !== 0 || event.target.closest('button')) return;
  if (tabList.querySelectorAll('.tab').length < 2) return;
  const drag = {
    tabId,
    el,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    lastY: event.clientY,
    startScrollTop: tabScroll.scrollTop,
    active: false,
    els: [],
    fromIndex: 0,
    targetIndex: 0,
    slot: 44,
    scrollTimer: null,
  };
  tabDrag = drag;
  try { el.setPointerCapture(event.pointerId); } catch { /* 掴めなくても続行 */ }

  const onMove = (moveEvent) => {
    if (tabDrag !== drag || moveEvent.pointerId !== drag.pointerId) return;
    drag.lastY = moveEvent.clientY;
    if (!drag.active) {
      if (Math.hypot(moveEvent.clientX - drag.startX, moveEvent.clientY - drag.startY) < 5) return;
      drag.active = true;
      drag.els = [...tabList.querySelectorAll('.tab')];
      drag.fromIndex = drag.els.indexOf(el);
      drag.targetIndex = drag.fromIndex;
      drag.slot = tabDragSlot();
      el.classList.add('dragging');
      document.body.classList.add('tab-dragging');
      document.addEventListener('keydown', onTabDragKey, true);
      drag.scrollTimer = setInterval(autoScrollTabDrag, 16);
    }
    moveEvent.preventDefault();
    updateTabDrag();
  };
  const onUp = (upEvent) => {
    if (upEvent.pointerId !== drag.pointerId) return;
    cleanup();
    finishTabDrag(true);
  };
  const onCancel = (cancelEvent) => {
    if (cancelEvent.pointerId !== drag.pointerId) return;
    cleanup();
    finishTabDrag(false);
  };
  const cleanup = () => {
    el.removeEventListener('pointermove', onMove);
    el.removeEventListener('pointerup', onUp);
    el.removeEventListener('pointercancel', onCancel);
  };
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerup', onUp);
  el.addEventListener('pointercancel', onCancel);
}

let knownTabIds = null; // 初回描画では弾ませず、後から増えたタブだけ弾ませる
function renderTabs(state) {
  lastTabState = state;
  // ドラッグ中に描き直すと掴んでいる要素が消えるので、終わるまで保留する
  if (tabDrag && tabDrag.active) {
    pendingTabState = state;
    return;
  }
  tabList.replaceChildren();
  const query = tabFilter.toLowerCase();
  const workspace = Number.isInteger(state.activeWorkspace) ? state.activeWorkspace : 0;
  const workspaceButton = document.getElementById('workspace-cycle');
  if (workspaceButton) workspaceButton.textContent = `W${workspace + 1}`;
  const visibleTabs = state.tabs.filter((tab) => (tab.workspace || 0) === workspace && (!query
    || `${tab.title} ${tab.url} ${tab.groupName}`.toLowerCase().includes(query)));
  let lastGroupId = null;
  for (const tab of visibleTabs) {
    if (tab.groupId && tab.groupId !== lastGroupId) {
      const header = document.createElement('button');
      header.className = 'tab-group-header';
      header.textContent = `${tab.groupCollapsed ? '▸' : '▾'} ${tab.groupName || 'グループ'}`;
      header.title = 'クリックでグループを折りたたむ／展開';
      header.addEventListener('click', () => api.tabContextAction(tab.id, 'group-toggle'));
      tabList.appendChild(header);
      lastGroupId = tab.groupId;
    }
    if (tab.groupId && tab.groupCollapsed) continue;
    const el = document.createElement('div');
    el.className = 'tab' + (tab.active ? ' active' : '') + (tab.sleeping ? ' sleeping' : '')
      + (tab.pinned ? ' pinned' : '') + (tab.audible ? ' audible' : '') + (tab.muted ? ' muted' : '')
      + (knownTabIds && !knownTabIds.has(tab.id) ? ' tab-new' : '');
    el.title = tab.sleeping ? `${tab.title}（休止中）` : tab.title;

    const icon = document.createElement('span');
    icon.className = 'tab-icon';
    if (tab.loading) {
      const spinner = document.createElement('span');
      spinner.className = 'spinner';
      icon.appendChild(spinner);
    } else if ((tab.favicons && tab.favicons.length > 0) || tab.favicon) {
      // 候補を順に試す。壊れている・1pxの透明画像等は次候補へ落とし、
      // 全部だめなら地球儀に戻す（壊れた画像アイコンは出さない）。
      const candidates = tab.favicons && tab.favicons.length > 0 ? tab.favicons : [tab.favicon];
      const img = document.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      let index = 0;
      const tryNext = () => {
        if (index >= candidates.length) {
          icon.innerHTML = DEFAULT_ICON;
          return;
        }
        img.src = candidates[index++];
      };
      img.onerror = tryNext;
      img.onload = () => {
        if (img.naturalWidth <= 1 || img.naturalHeight <= 1) tryNext();
      };
      icon.appendChild(img);
      tryNext();
    } else {
      icon.innerHTML = DEFAULT_ICON;
    }

    const title = document.createElement('span');
    title.className = 'tab-title';
    title.textContent = tab.title;

    const close = document.createElement('button');
    close.className = 'tab-close';
    close.innerHTML = CLOSE_ICON;
    close.title = 'タブを閉じる (Ctrl+W)';
    close.addEventListener('click', (event) => {
      event.stopPropagation();
      api.closeTab(tab.id);
    });

    const audio = document.createElement('button');
    audio.className = 'tab-audio';
    audio.hidden = !showTabAudioIndicator;
    audio.innerHTML = tab.muted ? MUTE_ICON : SOUND_ICON;
    audio.title = tab.muted ? 'ミュートを解除' : 'このタブをミュート';
    audio.addEventListener('click', (event) => {
      event.stopPropagation();
      api.tabContextAction(tab.id, 'mute');
    });
    const pin = document.createElement('span');
    pin.className = 'tab-pin';
    pin.innerHTML = PIN_ICON;
    pin.hidden = !showTabPinIndicator || !tab.pinned;
    el.append(icon, title, audio, pin, close);
    el.dataset.tabId = String(tab.id);
    el.addEventListener('pointerdown', (event) => startTabDrag(event, tab.id, el));
    el.addEventListener('click', () => {
      if (Date.now() < suppressTabClickUntil) return; // ドラッグ直後のクリックは無視
      api.activateTab(tab.id);
      // オーバーレイでタブを選んだら折りたたみに戻る
      if (isSidebarOverlay) api.setSidebarHover(false);
    });
    el.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      openTabMenu(tab.id, event.clientX, event.clientY);
    });
    // 中クリックで閉じる
    el.addEventListener('auxclick', (event) => {
      if (event.button === 1 && !event.target.closest('button')) api.closeTab(tab.id);
    });
    tabList.appendChild(el);
  }

  knownTabIds = new Set(state.tabs.map((tab) => tab.id));
  const active = state.tabs.find((tab) => tab.active);
  currentUrl = active ? active.url : '';
  if (state.activeId !== lastActiveId) {
    const activeEl = tabList.querySelector('.tab.active');
    if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
  }
  // 編集中は、フォーカスが一瞬別Viewへ移っても入力を上書きしない
  if (active && !addressDirty) {
    address.value = active.url;
  }
  // タブが切り替わったらページ内検索を新しいタブで掛け直す
  if (state.activeId !== lastActiveId) {
    lastActiveId = state.activeId;
    findCount.textContent = '';
    if (findInput.value) api.find(findInput.value, { forward: true, findNext: false });
  }
  backButton.disabled = !state.canGoBack;
  forwardButton.disabled = !state.canGoForward;
  reloadButton.classList.toggle('loading', state.loading);
  reloadButton.title = state.loading ? '読み込みを中止' : '再読み込み (Ctrl+R)';
  reloadButton.dataset.loading = state.loading ? '1' : '';
  // 動画のあるページでだけPiPボタンを出す
  const pipButton = document.getElementById('icon-pip');
  pipButton.hidden = !state.hasVideo;
  pipButton.classList.toggle('active', Boolean(state.pipActive));
  pipButton.title = state.pipActive
    ? 'ピクチャーインピクチャーを終了 (Alt+P)'
    : 'ピクチャーインピクチャー (Alt+P)';
  // 翻訳ボタンはWebページでだけ出す（内部ページでは無効）。
  // 外国語かどうかは判定せず常時出す（日本語ページを他言語へも訳せる）。
  const translateButton = document.getElementById('icon-translate');
  translateButton.hidden = !state.canTranslate;
  translateButton.classList.toggle('active', state.translateState === 'on');
  translateButton.classList.toggle('busy', state.translateState === 'busy');
  const readerButton = document.getElementById('icon-reader');
  readerButton.hidden = !state.canReader;
  readerButton.classList.toggle('active', Boolean(state.readerActive));
  readerButton.title = state.readerActive ? '元のページへ戻る' : 'リーダーモード';
  const pwaButton = document.getElementById('icon-pwa');
  pwaButton.hidden = !state.canInstallPwa;
  pwaButton.classList.toggle('active', Boolean(state.pwaInstalled));
  pwaButton.title = state.pwaInstalled
    ? `「${state.pwaName}」をアプリとして開く`
    : `「${state.pwaName}」をアプリとして追加`;
  translateButton.title = state.translateState === 'busy'
    ? '翻訳しています…'
    : state.translateState === 'on'
      ? '原文に戻す'
      : 'ページを翻訳';
  renderBookmarkToggle();
}

// ---------- タブ右クリックメニュー ----------
// メニュー自体はmain側がコンテンツの上に重ねる透明オーバーレイで出す
// （メイン部分をずらさないため）。ここでは対象タブに目印を付けて開くだけ。
let tabMenuTargetId = null;

function clearTabMenuTarget() {
  tabMenuTargetId = null;
  for (const el of tabList.querySelectorAll('.tab.menu-target')) {
    el.classList.remove('menu-target');
  }
}

function openTabMenu(tabId, x, y) {
  tabMenuTargetId = tabId;
  for (const el of tabList.querySelectorAll('.tab')) {
    el.classList.toggle('menu-target', Number(el.dataset.tabId) === tabId);
  }
  api.openTabMenu(tabId, x, y);
}

api.onTabMenuClosed(() => {
  clearTabMenuTarget();
  // メニュー表示中にポインターが離れていたらオーバーレイも閉じる
  if (isSidebarOverlay && !sidebar.matches(':hover')) api.setSidebarHover(false);
});

// ---------- 短い通知とズーム表示 ----------
const uiToast = document.getElementById('ui-toast');
let uiToastTimer = null;
function popAgain(el) {
  el.classList.remove('pop-again');
  void el.offsetWidth; // アニメーションを最初から再生させる
  el.classList.add('pop-again');
}
api.onToast((text) => {
  uiToast.textContent = text;
  uiToast.hidden = false;
  popAgain(uiToast);
  if (uiToastTimer) clearTimeout(uiToastTimer);
  uiToastTimer = setTimeout(() => { uiToast.hidden = true; }, 2000);
});

const zoomPill = document.getElementById('zoom-pill');
const zoomPillPercent = document.getElementById('zoom-pill-percent');
const zoomPillReset = document.getElementById('zoom-pill-reset');
let zoomPillTimer = null;
api.onZoom((zoom) => {
  zoomPillPercent.textContent = `${zoom.percent}%`;
  // 既定値でないときだけ「100%に戻す」を併記し、クリックで戻せるようにする
  zoomPillReset.hidden = Boolean(zoom.isDefault);
  zoomPillReset.textContent = `${zoom.defaultPercent || 100}%に戻す`;
  zoomPill.title = zoom.isDefault ? '' : `クリックで${zoom.defaultPercent || 100}%に戻す`;
  zoomPill.hidden = false;
  popAgain(zoomPill);
  if (zoomPillTimer) clearTimeout(zoomPillTimer);
  // クリックできるよう、少し長めに出しておく
  zoomPillTimer = setTimeout(() => { zoomPill.hidden = true; }, 2500);
});
zoomPill.addEventListener('click', () => api.resetZoom());

// ---------- サイドバー格納 ----------
function setSidebarCollapsed(collapsed) {
  sidebarCollapsed = collapsed;
  document.body.classList.toggle('sidebar-collapsed', collapsed);
  document.body.classList.remove('sidebar-hovering');
  sidebarToggle.title = collapsed ? '縦タブを展開' : '縦タブを格納';
  api.setSidebarHover(false);
  api.setSidebarCollapsed(collapsed);
}
sidebarToggle.addEventListener('click', () => {
  // オーバーレイの展開ボタンは明示展開。通常レイアウトに組み込む
  if (isSidebarOverlay) {
    api.setSidebarCollapsed(false);
    return;
  }
  setSidebarCollapsed(!sidebarCollapsed);
});
if (isSidebarOverlay) sidebarToggle.title = '縦タブを展開';
// オーバーレイから明示展開されたらメインUI側も格納を解除する
api.onSidebarSetCollapsed((collapsed) => {
  if (!isSidebarOverlay) setSidebarCollapsed(collapsed);
});

// 格納中はタブバーへ入った間だけ一時展開する。明示的な格納状態は維持する。
// 「起動時にタブを折りたたむ」オンのときだけ、メインコンテンツに被さる
// オーバーレイで出し、コンテンツを押し込まない。オフ時は従来通り。
const sidebar = document.getElementById('sidebar');
sidebar.addEventListener('pointerenter', () => {
  if (isSidebarOverlay || !sidebarCollapsed) return;
  if (!startSidebarCollapsedSetting) {
    document.body.classList.add('sidebar-hovering');
  }
  api.setSidebarHover(true);
});
sidebar.addEventListener('pointerleave', () => {
  if (isSidebarOverlay) {
    // 検索入力中・タブメニュー表示中はポインターが離れても閉じない。
    // 展開ボタン等に残ったフォーカスは保持扱いにしない（明示展開→格納の
    // 後も自動で折りたたまれるように）
    if (document.activeElement === sidebarSearchInput) return;
    if (tabMenuTargetId !== null) return;
    api.setSidebarHover(false);
    return;
  }
  if (!sidebarCollapsed) return;
  // オーバーレイ表示中はオーバーレイ側のpointerleaveで閉じる
  if (startSidebarCollapsedSetting) return;
  document.body.classList.remove('sidebar-hovering');
  api.setSidebarHover(false);
});
sidebarSearchInput.addEventListener('blur', () => {
  if (isSidebarOverlay && !sidebar.matches(':hover')) api.setSidebarHover(false);
});

// 格納中は検索ピルを押すと展開してフォーカス
document.getElementById('sidebar-search').addEventListener('click', () => {
  if (sidebarCollapsed) {
    setSidebarCollapsed(false);
    sidebarSearchInput.focus();
  }
});

// ---------- パネル ----------
function setPanel(name) {
  openPanelName = name;
  document.body.classList.toggle('panel-open', Boolean(name));
  // ダウンロード一覧を見たら、完了／失敗のバッジとトーストは消す
  if (name === 'downloads') clearDownloadAttention();
  sidePanel.hidden = !name;
  if (name) {
    sidePanelTitle.textContent = PANEL_TITLES[name] || '';
    for (const page of document.querySelectorAll('.panel-page')) {
      page.classList.toggle('active', page.id === `page-${name}`);
    }
  }
  for (const [key, id] of Object.entries({
    bookmarks: 'icon-bookmarks',
    downloads: 'icon-downloads',
    history: 'icon-history',
    settings: 'icon-settings',
  })) {
    document.getElementById(id).classList.toggle('active', key === name);
  }
  api.setPanelOpen(Boolean(name));
}

function togglePanel(name) {
  setPanel(openPanelName === name ? null : name);
}

document.getElementById('icon-bookmarks').addEventListener('click', () => togglePanel('bookmarks'));
document.getElementById('icon-downloads').addEventListener('click', () => togglePanel('downloads'));
document.getElementById('icon-history').addEventListener('click', () => togglePanel('history'));
document.getElementById('icon-settings').addEventListener('click', () => togglePanel('settings'));
document.getElementById('side-panel-close').addEventListener('click', () => setPanel(null));
api.onOpenPanel((name) => setPanel(name));
api.onTogglePanel((name) => togglePanel(name));

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (isSidebarOverlay) {
    api.setSidebarHover(false);
    return;
  }
  if (tabMenuTargetId !== null) {
    api.closeTabMenu();
    clearTabMenuTarget();
    return;
  }
  const active = document.activeElement;
  if (active && active !== document.body
    && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) {
    active.blur(); // 入力中はまずフォーカスを外すだけ
    return;
  }
  if (openPanelName) setPanel(null);
});

// ---------- 一覧描画の共通部品 ----------
function makeListItem({ title, sub, onClick, onDelete, deleteTitle }) {
  const li = document.createElement('li');
  li.className = 'list-item';
  li.title = title;

  const main = document.createElement('div');
  main.className = 'list-item-main';
  const titleEl = document.createElement('div');
  titleEl.className = 'list-item-title';
  titleEl.textContent = title;
  const subEl = document.createElement('div');
  subEl.className = 'list-item-sub';
  subEl.textContent = sub;
  main.append(titleEl, subEl);
  li.appendChild(main);

  if (onDelete) {
    const del = document.createElement('button');
    del.className = 'list-item-delete';
    del.innerHTML = CLOSE_ICON;
    del.title = deleteTitle || '削除';
    del.addEventListener('click', (event) => {
      event.stopPropagation();
      onDelete();
    });
    li.appendChild(del);
  }
  if (onClick) {
    li.addEventListener('click', (event) => onClick(event));
    li.addEventListener('auxclick', (event) => {
      if (event.button === 1 && !event.target.closest('button')) onClick(event);
    });
  }
  return li;
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function formatDateTime(timestamp) {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// ---------- ブックマーク ----------
function renderBookmarkToggle() {
  const bookmarked = currentUrl && dataState.bookmarks.some((b) => b.url === currentUrl);
  const host = /^tamago:\/\/([^/?#]+)/i.exec(currentUrl || '');
  const unbookmarkable = !currentUrl || (host && ['newtab', 'error'].includes(host[1].toLowerCase()));
  bookmarkToggleButton.disabled = unbookmarkable;
  bookmarkToggleButton.textContent = bookmarked
    ? '現在のページのブックマークを外す'
    : '現在のページをブックマーク';
}

function renderBookmarks() {
  const list = document.getElementById('bookmark-list');
  list.replaceChildren();
  for (const bookmark of dataState.bookmarks) {
    list.appendChild(makeListItem({
      title: bookmark.title || bookmark.url,
      sub: bookmark.shortcut ? `${bookmark.shortcut} · ${bookmark.url}` : bookmark.url,
      onClick: (event) => api.openBookmark(bookmark.id, event.ctrlKey || event.metaKey || event.button === 1),
      onDelete: () => api.removeBookmark(bookmark.id),
      deleteTitle: 'ブックマークを削除',
    }));
  }
  renderBookmarkToggle();
}
bookmarkToggleButton.addEventListener('click', () => api.toggleCurrentBookmark());

// ---------- ダウンロード ----------
const DOWNLOAD_STATE_LABELS = {
  progressing: 'ダウンロード中',
  completed: '完了',
  cancelled: 'キャンセル',
  interrupted: '中断',
};

function downloadStateLabel(download) {
  if (download.state === 'interrupted' && !download.finished) return '中断中';
  return DOWNLOAD_STATE_LABELS[download.state] || download.state;
}

function renderDownloads() {
  const list = document.getElementById('download-list');
  list.replaceChildren();
  for (const download of dataState.downloads) {
    const label = downloadStateLabel(download);
    const sizeText = download.total > 0
      ? `${formatBytes(download.received)} / ${formatBytes(download.total)}`
      : formatBytes(download.received);
    const li = makeListItem({
      title: download.filename,
      sub: `${label} ・ ${sizeText}`,
      onClick: download.state === 'completed'
        ? () => api.openDownloadFile(download.id)
        : null,
    });

    if (!download.finished) {
      const progress = document.createElement('div');
      progress.className = 'download-progress';
      const bar = document.createElement('div');
      bar.className = 'download-progress-bar';
      const ratio = download.total > 0 ? Math.min(1, download.received / download.total) : 0;
      bar.style.transform = `scaleX(${ratio})`;
      progress.appendChild(bar);
      li.querySelector('.list-item-main').appendChild(progress);
    }

    const actions = document.createElement('div');
    actions.className = 'download-actions';
    if (!download.finished) {
      const cancel = document.createElement('button');
      cancel.textContent = 'キャンセル';
      cancel.addEventListener('click', (event) => {
        event.stopPropagation();
        api.cancelDownload(download.id);
      });
      actions.appendChild(cancel);
    } else if (download.state === 'completed') {
      const openFolder = document.createElement('button');
      openFolder.textContent = 'フォルダを開く';
      openFolder.addEventListener('click', (event) => {
        event.stopPropagation();
        api.openDownloadFolder(download.id);
      });
      actions.appendChild(openFolder);
    }
    if (actions.childElementCount > 0) {
      li.querySelector('.list-item-main').appendChild(actions);
    }
    list.appendChild(li);
  }
}
document.getElementById('download-clear').addEventListener('click', () => api.clearFinishedDownloads());

// ---------- ダウンロードの控えめな通知 ----------
// パネルは自動で開かない。進行中はアイコン周りのリングと件数バッジ、
// 完了／失敗はバッジの変化とトップバー内の小さなトーストで知らせる。
const downloadButton = document.getElementById('icon-downloads');
const downloadBadge = document.getElementById('download-badge');
const downloadRingBar = downloadButton.querySelector('.download-ring-bar');
const downloadToast = document.getElementById('download-toast');
const downloadToastText = document.getElementById('download-toast-text');
const CHECK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<polyline points="4.5,12.5 10,18 19.5,6"></polyline></svg>';
const ALERT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" aria-hidden="true">' +
  '<line x1="12" y1="4.5" x2="12" y2="14"></line><line x1="12" y1="18.6" x2="12" y2="19"></line></svg>';

let downloadStatesSeen = null; // id -> state（初回は過去分を通知しない）
let downloadAttention = null; // 'completed' | 'failed' | null
let downloadAttentionTimer = null;
let downloadToastTimer = null;

function hideDownloadToast() {
  downloadToast.hidden = true;
  if (downloadToastTimer) clearTimeout(downloadToastTimer);
  downloadToastTimer = null;
}

function clearDownloadAttention() {
  downloadAttention = null;
  if (downloadAttentionTimer) clearTimeout(downloadAttentionTimer);
  downloadAttentionTimer = null;
  hideDownloadToast();
  updateDownloadIndicator(dataState.downloads || [], false);
}

function showDownloadToast(download, failed) {
  if (openPanelName === 'downloads') return;
  downloadToastText.textContent = failed
    ? `${download.filename} のダウンロードに失敗しました`
    : `${download.filename} をダウンロードしました`;
  downloadToast.title = downloadToastText.textContent;
  downloadToast.classList.toggle('failed', failed);
  downloadToast.hidden = false;
  if (downloadToastTimer) clearTimeout(downloadToastTimer);
  downloadToastTimer = setTimeout(hideDownloadToast, 4500);
}

downloadToast.addEventListener('click', () => setPanel('downloads'));

function noteDownloadFinished(download, state) {
  // 一覧を開いて見ている最中なら、バッジもトーストも要らない
  if (openPanelName === 'downloads') return;
  const failed = state === 'interrupted';
  // 失敗は一覧を見るまでバッジを残し、完了はしばらくしたら消す。
  // 完了が未確認の失敗バッジを上書きしない。
  if (!failed && downloadAttention === 'failed') {
    showDownloadToastIfOwn(download, false);
    return;
  }
  downloadAttention = failed ? 'failed' : 'completed';
  if (downloadAttentionTimer) clearTimeout(downloadAttentionTimer);
  downloadAttentionTimer = failed
    ? null
    : setTimeout(() => {
      if (downloadAttention === 'completed') {
        downloadAttention = null;
        updateDownloadIndicator(dataState.downloads || [], false);
      }
    }, 6000);
  showDownloadToastIfOwn(download, failed);
}

// トーストはダウンロードを始めたウィンドウにだけ出す
function showDownloadToastIfOwn(download, failed) {
  if (download.windowId === undefined || download.windowId === null
    || download.windowId === dataState.windowId) {
    showDownloadToast(download, failed);
  }
}

function updateDownloadIndicator(downloads, detectTransitions = true) {
  const list = Array.isArray(downloads) ? downloads : [];

  if (detectTransitions) {
    if (downloadStatesSeen === null) {
      // 起動直後の過去分は通知しない
      downloadStatesSeen = new Map(list.map((d) => [d.id, { state: d.state, finished: d.finished }]));
    } else {
      for (const download of list) {
        const previous = downloadStatesSeen.get(download.id);
        // interrupted は再開して completed になることがあるため、
        // finished になった瞬間だけ通知する
        const finishedNow = download.finished
          && (download.state === 'completed' || download.state === 'interrupted')
          && (!previous || !previous.finished);
        if (finishedNow) noteDownloadFinished(download, download.state);
        downloadStatesSeen.set(download.id, { state: download.state, finished: download.finished });
      }
      const currentIds = new Set(list.map((d) => d.id));
      for (const id of [...downloadStatesSeen.keys()]) {
        if (!currentIds.has(id)) downloadStatesSeen.delete(id);
      }
    }
  }

  if (downloadAttention === 'failed'
    && !list.some((d) => d.finished && d.state === 'interrupted')) {
    downloadAttention = null;
  }
  const progressing = list.filter((d) => !d.finished);
  const downloading = progressing.length > 0;
  downloadButton.classList.toggle('downloading', downloading);

  if (downloading) {
    const known = progressing.filter((d) => d.total > 0);
    const indeterminate = known.length === 0;
    downloadButton.classList.toggle('indeterminate', indeterminate);
    if (!indeterminate) {
      const received = known.reduce((sum, d) => sum + Math.min(d.received, d.total), 0);
      const total = known.reduce((sum, d) => sum + d.total, 0);
      const ratio = total > 0 ? Math.min(1, received / total) : 0;
      downloadRingBar.style.strokeDashoffset = String(62.83 * (1 - ratio));
    }
    downloadBadge.hidden = false;
    downloadBadge.className = '';
    downloadBadge.textContent = progressing.length > 1 ? String(progressing.length) : '';
    downloadButton.title = `ダウンロード中（${progressing.length}件） (Ctrl+J)`;
  } else if (downloadAttention) {
    downloadButton.classList.remove('indeterminate');
    downloadBadge.hidden = false;
    downloadBadge.className = downloadAttention;
    downloadBadge.innerHTML = downloadAttention === 'failed' ? ALERT_ICON : CHECK_ICON;
    downloadButton.title = downloadAttention === 'failed'
      ? 'ダウンロードに失敗しました (Ctrl+J)'
      : 'ダウンロードが完了しました (Ctrl+J)';
  } else {
    downloadButton.classList.remove('indeterminate');
    downloadBadge.hidden = true;
    downloadBadge.className = '';
    downloadBadge.textContent = '';
    downloadButton.title = 'ダウンロード (Ctrl+J)';
  }
}

// ---------- 履歴 ----------
function renderHistory() {
  const list = document.getElementById('history-list');
  const query = historyFilter.value.trim().toLowerCase();
  list.replaceChildren();
  list.classList.toggle('filtered-empty', Boolean(query) && dataState.history.length > 0);
  for (const entry of dataState.history) {
    if (query && !`${entry.title} ${entry.url}`.toLowerCase().includes(query)) continue;
    list.appendChild(makeListItem({
      title: entry.title || entry.url,
      sub: `${formatDateTime(entry.visitedAt)} ・ ${entry.url}`,
      onClick: (event) => api.openHistory(entry.id, event.ctrlKey || event.metaKey || event.button === 1),
      onDelete: () => api.removeHistory(entry.id),
      deleteTitle: '履歴から削除',
    }));
  }
}
historyFilter.addEventListener('input', renderHistory);
document.getElementById('history-filter-form').addEventListener('submit', (event) => event.preventDefault());
document.getElementById('history-clear').addEventListener('click', () => {
  if (window.confirm('履歴をすべて消しますか？')) api.clearHistory();
});

// ---------- 拡張機能 ----------
function renderExtensions() {
  const list = document.getElementById('extension-list');
  if (!list) return;
  list.replaceChildren();
  for (const ext of dataState.extensions || []) {
    const li = document.createElement('li');
    li.className = 'list-item extension-item';
    const main = document.createElement('div');
    main.className = 'list-item-main';
    const titleEl = document.createElement('div');
    titleEl.className = 'list-item-title';
    titleEl.textContent = ext.version ? `${ext.name} ${ext.version}` : ext.name;
    const subEl = document.createElement('div');
    subEl.className = 'list-item-sub';
    subEl.textContent = ext.error ? `読み込みエラー: ${ext.error}` : ext.path;
    subEl.title = subEl.textContent;
    main.append(titleEl, subEl);
    if (ext.popup && ext.enabled) {
      const actions = document.createElement('div');
      actions.className = 'download-actions';
      const popupButton = document.createElement('button');
      popupButton.type = 'button';
      popupButton.textContent = 'ポップアップを開く';
      popupButton.addEventListener('click', () => api.openExtensionPopup(ext.path));
      actions.appendChild(popupButton);
      main.appendChild(actions);
    }
    const pinRow = document.createElement('label');
    pinRow.className = 'extension-pin-row';
    const pinToggle = document.createElement('input');
    pinToggle.type = 'checkbox';
    pinToggle.checked = Boolean(ext.pinned);
    pinToggle.setAttribute('aria-label', `${ext.name}をバーに固定する`);
    pinToggle.addEventListener('change', () => {
      api.setExtensionPinned(ext.path, pinToggle.checked);
    });
    const pinLabel = document.createElement('span');
    pinLabel.textContent = 'バーに固定';
    pinRow.append(pinToggle, pinLabel);
    main.appendChild(pinRow);
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.className = 'extension-toggle';
    toggle.checked = Boolean(ext.enabled);
    toggle.title = ext.enabled ? '無効にする' : '有効にする';
    toggle.setAttribute('aria-label', `${ext.name}を有効にする`);
    toggle.addEventListener('change', () => api.setExtensionEnabled(ext.path, toggle.checked));
    const del = document.createElement('button');
    del.className = 'list-item-delete extension-delete';
    del.innerHTML = CLOSE_ICON;
    del.title = '削除';
    del.addEventListener('click', () => api.removeExtension(ext.path));
    li.append(main, toggle, del);
    list.appendChild(li);
  }
  renderPinnedExtensions();
}

// ---------- トップバーの固定拡張アイコン ----------
// 「バーに固定」した有効な拡張だけを右側に並べる。シークレットでは
// シークレット有効化されている場合だけ。狭いウィンドウでは表示数を
// 絞り、残りは「+N」ボタンから設定一覧へ誘導する（アドレスバーを
// 圧迫しないため）。
const PINNED_EGG_ICON =
  '<svg class="pinned-egg" viewBox="0 0 24 30" aria-hidden="true">'
  + '<path d="M12 1.5 C7 1.5 2.8 12 2.8 19 a9.2 9.2 0 0 0 18.4 0 '
  + 'C21.2 12 17 1.5 12 1.5 Z" fill="#fffdf4" stroke="#4a3f14" stroke-width="1.6"/>'
  + '<circle cx="12" cy="19" r="5" fill="#f6c453" stroke="#4a3f14" stroke-width="1.2"/></svg>';
let openPinnedPath = '';

function pinnedLimit() {
  // ウィンドウ幅に応じて0〜8個。最小幅付近ではアイコンを出さず+Nだけ
  return Math.max(0, Math.min(8, Math.floor((window.innerWidth - 980) / 34)));
}

function renderPinnedExtensions() {
  const container = document.getElementById('pinned-extensions');
  if (!container) return;
  const settings = dataState.settings || {};
  const pinned = (incognito && !settings.extensionsInIncognito)
    ? []
    : (dataState.extensions || []).filter(
      (ext) => ext.pinned && ext.enabled && !ext.error,
    );
  container.replaceChildren();
  const limit = pinnedLimit();
  const visible = pinned.slice(0, limit);
  for (const ext of visible) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'pinned-extension'
      + (openPinnedPath === ext.path ? ' active' : '');
    button.title = ext.title || ext.name;
    if (!ext.popup) button.title += '（ポップアップなし）';
    button.setAttribute('aria-label', ext.name);
    if (ext.iconUrl) {
      const img = document.createElement('img');
      img.alt = '';
      img.src = ext.iconUrl;
      img.onerror = () => { button.innerHTML = PINNED_EGG_ICON; };
      button.appendChild(img);
    } else {
      button.innerHTML = PINNED_EGG_ICON;
    }
    button.addEventListener('click', () => {
      const rect = button.getBoundingClientRect();
      openPinnedPath = openPinnedPath === ext.path ? '' : ext.path;
      renderPinnedExtensions();
      api.openPinnedExtension(ext.path, rect.left + rect.width / 2);
    });
    container.appendChild(button);
  }
  const hiddenCount = pinned.length - visible.length;
  if (hiddenCount > 0) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'pinned-more';
    more.textContent = `+${hiddenCount}`;
    more.title = '固定した拡張が他にもあります（設定で確認）';
    more.addEventListener('click', () => setPanel('settings'));
    container.appendChild(more);
  }
}

api.onExtensionPopupClosed(() => {
  openPinnedPath = '';
  renderPinnedExtensions();
});
window.addEventListener('resize', () => renderPinnedExtensions());

// ---------- 設定 ----------
// スライダーや色の連続変更はまとめて送る
let pendingSettings = {};
let settingsSendTimer = null;
function queueSettings(partial) {
  pendingSettings = { ...pendingSettings, ...partial };
  if (settingsSendTimer) return;
  settingsSendTimer = setTimeout(() => {
    settingsSendTimer = null;
    const toSend = pendingSettings;
    pendingSettings = {};
    api.updateSettings(toSend);
  }, 150);
}

function inkFor(hex) {
  // 背景の明るさで文字色を切り替える（暗いテーマでも読めるように）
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

function applyVisualSettings(settings) {
  const root = document.documentElement.style;
  if (settings.bgColor) {
    root.setProperty('--bg', settings.bgColor);
    const ink = inkFor(settings.bgColor);
    if (ink) root.setProperty('--title-ink', ink);
    // 暗い背景ではパネル・タブ等の面色も暗くする（style.cssのbody.dark-theme）
    document.body.classList.toggle('dark-theme', isDarkColor(settings.bgColor));
  }
  if (settings.topbarColor) {
    root.setProperty('--topbar', settings.topbarColor);
    const ink = inkFor(settings.topbarColor);
    if (ink) root.setProperty('--topbar-ink', ink);
  }
  if (settings.activeTabColor) {
    root.setProperty('--active-tab', settings.activeTabColor);
    const ink = inkFor(settings.activeTabColor);
    if (ink) root.setProperty('--active-tab-ink', ink);
  }
  if (settings.sidebarWidth) root.setProperty('--sidebar-width', `${settings.sidebarWidth}px`);
  if (settings.tabHeight) root.setProperty('--tab-height', `${settings.tabHeight}px`);
  if (settings.tabFontSize) root.setProperty('--tab-font-size', `${settings.tabFontSize}px`);
}

function setInputValue(el, value) {
  if (el && document.activeElement !== el) el.value = value;
}

const settingEls = {
  bgColor: document.getElementById('setting-bg-color'),
  topbarColor: document.getElementById('setting-topbar-color'),
  activeColor: document.getElementById('setting-active-color'),
  sidebarWidth: document.getElementById('setting-sidebar-width'),
  tabHeight: document.getElementById('setting-tab-height'),
  tabFont: document.getElementById('setting-tab-font'),
  tabSleep: document.getElementById('setting-tab-sleep'),
  maxMargin: document.getElementById('setting-max-margin'),
  zoom: document.getElementById('setting-zoom'),
  fontSize: document.getElementById('setting-font-size'),
  downloadDirLabel: document.getElementById('setting-download-dir-label'),
  downloadAskFilename: document.getElementById('setting-download-ask'),
  autoUpdateCheck: document.getElementById('setting-auto-update'),
  addressSuggest: document.getElementById('setting-address-suggest'),
  animations: document.getElementById('setting-animations'),
  startSidebarCollapsed: document.getElementById('setting-start-sidebar-collapsed'),
  tabAudioIndicator: document.getElementById('setting-tab-audio-indicator'),
  tabPinIndicator: document.getElementById('setting-tab-pin-indicator'),
  extensionsInIncognito: document.getElementById('setting-extensions-incognito'),
  webstoreBadge: document.getElementById('setting-webstore-badge'),
  translateLang: document.getElementById('setting-translate-lang'),
  readerVertical: document.getElementById('setting-reader-vertical'),
  readerTheme: document.getElementById('setting-reader-theme'),
  homeUrl: document.getElementById('setting-home-url'),
};

function renderSettings() {
  const settings = dataState.settings || {};
  applyVisualSettings(settings);
  for (const radio of document.querySelectorAll('input[name="search-engine"]')) {
    radio.checked = radio.value === settings.searchEngine;
  }
  for (const radio of document.querySelectorAll('input[name="startup-mode"]')) {
    radio.checked = radio.value === settings.startupMode;
  }
  setInputValue(startupUrlInput, settings.startupUrl || '');
  startupUrlInput.disabled = settings.startupMode !== 'url';
  setInputValue(settingEls.homeUrl, settings.homeUrl || '');
  setInputValue(settingEls.bgColor, settings.bgColor || '#f6df9a');
  setInputValue(settingEls.topbarColor, settings.topbarColor || '#8a7d4f');
  setInputValue(settingEls.activeColor, settings.activeTabColor || '#fbeec0');
  setInputValue(settingEls.sidebarWidth, settings.sidebarWidth ?? 212);
  setInputValue(settingEls.tabHeight, settings.tabHeight ?? 34);
  setInputValue(settingEls.tabFont, settings.tabFontSize ?? 13);
  setInputValue(settingEls.tabSleep, settings.tabSleepMinutes ?? 30);
  setInputValue(settingEls.maxMargin, settings.maximizeBottomMargin ?? 48);
  setInputValue(settingEls.zoom, Math.round((settings.defaultZoom ?? 1) * 100));
  setInputValue(settingEls.fontSize, settings.fontSize ?? 16);
  settingEls.downloadDirLabel.textContent = settings.downloadDir
    ? `保存先: ${settings.downloadDir}`
    : '保存先: ダウンロードフォルダ';
  if (document.activeElement !== settingEls.downloadAskFilename) {
    settingEls.downloadAskFilename.checked = Boolean(settings.downloadAskFilename);
  }
  if (document.activeElement !== settingEls.autoUpdateCheck) {
    settingEls.autoUpdateCheck.checked = settings.autoUpdateCheck !== false;
  }
  if (document.activeElement !== settingEls.addressSuggest) {
    settingEls.addressSuggest.checked = settings.addressSuggest !== false;
  }
  if (settings.addressSuggest === false) closeAddressSuggest();
  if (document.activeElement !== settingEls.animations) {
    settingEls.animations.checked = settings.animations !== false;
  }
  document.body.classList.toggle('animations', settings.animations !== false);
  if (settingEls.startSidebarCollapsed
    && document.activeElement !== settingEls.startSidebarCollapsed) {
    settingEls.startSidebarCollapsed.checked = Boolean(settings.startSidebarCollapsed);
  }
  if (!isSidebarOverlay) {
    const nextStartCollapsed = Boolean(settings.startSidebarCollapsed);
    // オン→オフに切り替えたら表示中のオーバーレイを閉じる
    if (startSidebarCollapsedSetting && !nextStartCollapsed && sidebarCollapsed) {
      api.setSidebarHover(false);
    }
    startSidebarCollapsedSetting = nextStartCollapsed;
  }
  showTabAudioIndicator = Boolean(settings.showTabAudioIndicator);
  showTabPinIndicator = Boolean(settings.showTabPinIndicator);
  if (settingEls.tabAudioIndicator && document.activeElement !== settingEls.tabAudioIndicator) {
    settingEls.tabAudioIndicator.checked = showTabAudioIndicator;
  }
  if (settingEls.tabPinIndicator && document.activeElement !== settingEls.tabPinIndicator) {
    settingEls.tabPinIndicator.checked = showTabPinIndicator;
  }
  if (lastTabState) renderTabs(lastTabState);
  if (settingEls.extensionsInIncognito
    && document.activeElement !== settingEls.extensionsInIncognito) {
    settingEls.extensionsInIncognito.checked = Boolean(settings.extensionsInIncognito);
  }
  if (settingEls.webstoreBadge && document.activeElement !== settingEls.webstoreBadge) {
    settingEls.webstoreBadge.checked = settings.webstoreBadge !== false;
  }
  if (settingEls.translateLang
    && document.activeElement !== settingEls.translateLang) {
    settingEls.translateLang.value = settings.translateLang || 'ja';
  }
  if (settingEls.readerVertical
    && document.activeElement !== settingEls.readerVertical) {
    settingEls.readerVertical.checked = Boolean(settings.readerVertical);
  }
  if (settingEls.readerTheme
    && document.activeElement !== settingEls.readerTheme) {
    settingEls.readerTheme.value = settings.readerTheme || 'auto';
  }
  // シークレット有効化の切替で固定アイコンの表示も変わる
  renderPinnedExtensions();
  updateSettingValueLabels(settings);
}

function updateSettingValueLabels(settings) {
  const s = settings || dataState.settings || {};
  const set = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  set('value-sidebar-width', `${s.sidebarWidth ?? 212}px`);
  set('value-tab-height', `${s.tabHeight ?? 34}px`);
  set('value-tab-font', `${s.tabFontSize ?? 13}px`);
  set('value-tab-sleep', (s.tabSleepMinutes ?? 30) === 0 ? '無効' : `${s.tabSleepMinutes}分`);
  set('value-max-margin', `${s.maximizeBottomMargin ?? 48}px`);
  set('value-zoom', `${Math.round((s.defaultZoom ?? 1) * 100)}%`);
  set('value-font-size', `${s.fontSize ?? 16}px`);
}

for (const radio of document.querySelectorAll('input[name="search-engine"]')) {
  radio.addEventListener('change', () => {
    if (radio.checked) api.updateSettings({ searchEngine: radio.value });
  });
}
for (const radio of document.querySelectorAll('input[name="startup-mode"]')) {
  radio.addEventListener('change', () => {
    if (radio.checked) api.updateSettings({ startupMode: radio.value });
  });
}
function bindTextSetting(el, key) {
  let timer = null;
  const save = () => api.updateSettings({ [key]: el.value.trim() });
  el.addEventListener('input', () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(save, 600);
  });
  el.addEventListener('change', () => {
    if (timer) clearTimeout(timer);
    save();
  });
}
bindTextSetting(startupUrlInput, 'startupUrl');
bindTextSetting(settingEls.homeUrl, 'homeUrl');

// テーマプリセット
for (const preset of document.querySelectorAll('#theme-presets .preset')) {
  preset.addEventListener('click', () => {
    api.updateSettings({
      bgColor: preset.dataset.bg,
      topbarColor: preset.dataset.topbar,
      activeTabColor: preset.dataset.active,
    });
  });
}
settingEls.bgColor.addEventListener('input', () => queueSettings({ bgColor: settingEls.bgColor.value }));
settingEls.topbarColor.addEventListener('input', () => queueSettings({ topbarColor: settingEls.topbarColor.value }));
settingEls.activeColor.addEventListener('input', () => queueSettings({ activeTabColor: settingEls.activeColor.value }));

// スライダー類。表示ラベルはその場で更新し、保存はまとめて送る
function bindRange(el, key, transform) {
  el.addEventListener('input', () => {
    const value = transform ? transform(Number(el.value)) : Number(el.value);
    updateSettingValueLabels({ ...dataState.settings, ...pendingSettings, [key]: value });
    // 見た目に効くものは保存を待たずその場で反映する
    applyVisualSettings({ ...dataState.settings, ...pendingSettings, [key]: value });
    queueSettings({ [key]: value });
  });
}
bindRange(settingEls.sidebarWidth, 'sidebarWidth');
bindRange(settingEls.tabHeight, 'tabHeight');
bindRange(settingEls.tabFont, 'tabFontSize');
bindRange(settingEls.tabSleep, 'tabSleepMinutes');
bindRange(settingEls.maxMargin, 'maximizeBottomMargin');
bindRange(settingEls.zoom, 'defaultZoom', (v) => v / 100);
bindRange(settingEls.fontSize, 'fontSize');

document.getElementById('setting-download-dir-pick').addEventListener('click', () => {
  api.pickDownloadDir();
});
document.getElementById('setting-download-dir-clear').addEventListener('click', () => {
  api.clearDownloadDir();
});
settingEls.downloadAskFilename.addEventListener('change', () => {
  api.updateSettings({ downloadAskFilename: settingEls.downloadAskFilename.checked });
});
settingEls.autoUpdateCheck.addEventListener('change', () => {
  api.updateSettings({ autoUpdateCheck: settingEls.autoUpdateCheck.checked });
});
settingEls.startSidebarCollapsed.addEventListener('change', () => {
  api.updateSettings({ startSidebarCollapsed: settingEls.startSidebarCollapsed.checked });
});
settingEls.animations.addEventListener('change', () => {
  document.body.classList.toggle('animations', settingEls.animations.checked);
  api.updateSettings({ animations: settingEls.animations.checked });
});
settingEls.tabAudioIndicator.addEventListener('change', () => {
  showTabAudioIndicator = settingEls.tabAudioIndicator.checked;
  api.updateSettings({ showTabAudioIndicator: showTabAudioIndicator });
  if (lastTabState) renderTabs(lastTabState);
});
settingEls.tabPinIndicator.addEventListener('change', () => {
  showTabPinIndicator = settingEls.tabPinIndicator.checked;
  api.updateSettings({ showTabPinIndicator: showTabPinIndicator });
  if (lastTabState) renderTabs(lastTabState);
});
document.getElementById('setting-extension-pick').addEventListener('click', () => {
  api.pickExtension();
});
if (settingEls.readerVertical) {
  settingEls.readerVertical.addEventListener('change', () => {
    api.updateSettings({ readerVertical: settingEls.readerVertical.checked });
  });
}
if (settingEls.readerTheme) {
  settingEls.readerTheme.addEventListener('change', () => {
    api.updateSettings({ readerTheme: settingEls.readerTheme.value });
  });
}
// インポート結果は設定パネル内に件数を出す（トーストと二重に確認できる）
function showImportResult(label, result) {
  const note = document.getElementById('import-result');
  if (!note || !result || result.cancelled) return;
  note.hidden = false;
  note.textContent = result.ok
    ? `${label}を${result.added}件追加しました（${result.skipped}件スキップ）`
    : `${label}を取り込めませんでした`;
}
document.getElementById('setting-import-bookmarks').addEventListener('click', async () => {
  showImportResult('ブックマーク', await api.importBookmarks().catch(() => null));
});
document.getElementById('setting-import-passwords').addEventListener('click', async () => {
  showImportResult('パスワード', await api.importPasswords().catch(() => null));
});
function renderPasswords() {
  const list = document.getElementById('password-list');
  if (!list) return;
  list.replaceChildren();
  for (const entry of dataState.passwords || []) {
    const li = document.createElement('li');
    li.className = 'list-item';
    const main = document.createElement('div');
    main.className = 'list-item-main';
    const titleEl = document.createElement('div');
    titleEl.className = 'list-item-title';
    titleEl.textContent = entry.name || entry.url;
    const subEl = document.createElement('div');
    subEl.className = 'list-item-sub';
    subEl.textContent = entry.username ? `${entry.username} / ${entry.url}` : entry.url;
    subEl.title = subEl.textContent;
    main.append(titleEl, subEl);
    const del = document.createElement('button');
    del.className = 'list-item-delete';
    del.innerHTML = CLOSE_ICON;
    del.title = '削除';
    del.addEventListener('click', () => api.removePassword(entry.id));
    li.append(main, del);
    list.appendChild(li);
  }
}
function renderPwaApps() {
  const list = document.getElementById('pwa-list');
  if (!list) return;
  list.replaceChildren();
  for (const entry of dataState.pwaApps || []) {
    const li = document.createElement('li');
    li.className = 'list-item';
    const main = document.createElement('div');
    main.className = 'list-item-main';
    const titleEl = document.createElement('div');
    titleEl.className = 'list-item-title';
    titleEl.textContent = entry.name;
    const subEl = document.createElement('div');
    subEl.className = 'list-item-sub';
    subEl.textContent = entry.startUrl;
    subEl.title = subEl.textContent;
    const actions = document.createElement('div');
    actions.className = 'download-actions';
    const openButton = document.createElement('button');
    openButton.type = 'button';
    openButton.textContent = '開く';
    openButton.addEventListener('click', () => api.openPwaApp(entry.id));
    actions.appendChild(openButton);
    main.append(titleEl, subEl, actions);
    const del = document.createElement('button');
    del.className = 'list-item-delete';
    del.innerHTML = CLOSE_ICON;
    del.title = '削除';
    del.addEventListener('click', () => api.removePwaApp(entry.id));
    li.append(main, del);
    list.appendChild(li);
  }
}
document.getElementById('setting-crash-issue').addEventListener('click', () => {
  api.openCrashIssue();
});
settingEls.extensionsInIncognito.addEventListener('change', () => {
  api.updateSettings({ extensionsInIncognito: settingEls.extensionsInIncognito.checked });
});
settingEls.webstoreBadge.addEventListener('change', () => {
  api.updateSettings({ webstoreBadge: settingEls.webstoreBadge.checked });
});
const TRANSLATE_LANGUAGES = [
  ['ja', '日本語'], ['en', '英語'], ['zh-CN', '中国語（簡体字）'],
  ['zh-TW', '中国語（繁体字）'], ['ko', '韓国語'], ['fr', 'フランス語'],
  ['de', 'ドイツ語'], ['es', 'スペイン語'], ['pt', 'ポルトガル語'],
  ['ru', 'ロシア語'], ['it', 'イタリア語'], ['id', 'インドネシア語'],
  ['vi', 'ベトナム語'], ['th', 'タイ語'], ['ar', 'アラビア語'],
  ['hi', 'ヒンディー語'],
];
if (settingEls.translateLang) {
  for (const [code, label] of TRANSLATE_LANGUAGES) {
    const option = document.createElement('option');
    option.value = code;
    option.textContent = label;
    settingEls.translateLang.appendChild(option);
  }
  settingEls.translateLang.addEventListener('change', () => {
    api.updateSettings({ translateLang: settingEls.translateLang.value });
  });
}
settingEls.addressSuggest.addEventListener('change', () => {
  if (!settingEls.addressSuggest.checked) closeAddressSuggest();
  api.updateSettings({ addressSuggest: settingEls.addressSuggest.checked });
});

// ---------- アップデートの控えめな通知 ----------
// ダウンロード中・再起動待ち・空き容量不足で保留中のときだけピルを出す。
// 閉じたらこのセッションでは出さない（tamago://about からは再起動できる）
const updatePill = document.getElementById('update-pill');
const updatePillText = document.getElementById('update-pill-text');
const updateRestartButton = document.getElementById('update-restart');
let updatePillDismissedFor = '';

function formatUpdateBytes(bytes) {
  if (bytes === null || bytes === undefined) return '不明';
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return '不明';
  if (value >= 1024 * 1024 * 1024) return `約${(value / (1024 * 1024 * 1024)).toFixed(1)}GB`;
  return `約${Math.ceil(value / (1024 * 1024))}MB`;
}

function renderUpdatePill(update) {
  const u = update || {};
  const key = `${u.status}:${u.version || ''}`;
  if ((u.status !== 'downloading' && u.status !== 'ready' && u.status !== 'storage')
    || updatePillDismissedFor === key) {
    updatePill.hidden = true;
    return;
  }
  updatePillText.textContent = u.status === 'ready'
    ? `新しいtamago ${u.version} の準備ができました`
    : u.status === 'storage'
      ? `空き容量不足のため更新を保留中（必要 ${formatUpdateBytes(u.storageRequiredBytes)} / 空き ${formatUpdateBytes(u.storageFreeBytes)}）`
      : `新しいtamago ${u.version} をダウンロード中… ${u.percent || 0}%`;
  updatePill.title = updatePillText.textContent;
  updateRestartButton.hidden = u.status !== 'ready';
  updatePill.hidden = false;
}
updateRestartButton.addEventListener('click', () => api.restartToUpdate());
document.getElementById('update-dismiss').addEventListener('click', () => {
  const u = dataState.update || {};
  updatePillDismissedFor = `${u.status}:${u.version || ''}`;
  updatePill.hidden = true;
});

// 設定の初期化。確認ダイアログはメイン側で出す。
// 直前のスライダー変更が遅れて届いて初期化を上書きしないよう、未送信分は捨てる
document.getElementById('setting-reset').addEventListener('click', async () => {
  const pending = pendingSettings;
  if (settingsSendTimer) {
    clearTimeout(settingsSendTimer);
    settingsSendTimer = null;
  }
  pendingSettings = {};
  let done = false;
  try {
    done = await api.resetSettings();
  } catch {
    done = false;
  }
  if (!done) {
    // キャンセルされたら、捨てた未送信の変更を送り直して表示も合わせる
    if (Object.keys(pending).length > 0) api.updateSettings(pending);
    renderSettings();
  }
});

// ---------- データ状態 ----------
// ダウンロード進捗のたびに全パネルを描き直さないよう、変わったものだけ描く
const lastRendered = {};
function renderIfChanged(key, value, render) {
  const signature = JSON.stringify(value);
  if (lastRendered[key] === signature) return;
  lastRendered[key] = signature;
  render();
}

api.onDataState((state) => {
  dataState = state;
  if (state.incognito !== undefined && state.incognito !== incognito) {
    incognito = Boolean(state.incognito);
    document.body.classList.toggle('incognito', incognito);
    // サングラスボタンはシークレット側でも同じくシークレットウィンドウを開く
    const incognitoButton = document.getElementById('new-incognito');
    const label = incognito
      ? 'もう1つシークレットウィンドウを開く (Ctrl+Shift+N)'
      : 'シークレットウィンドウを開く (Ctrl+Shift+N)';
    incognitoButton.title = label;
    incognitoButton.setAttribute('aria-label', label);
  }
  document.getElementById('history-note').hidden = !incognito;
  document.getElementById('bookmark-note').hidden = !incognito;
  document.getElementById('settings-incognito-note').hidden = !incognito;
  document.getElementById('history-clear').disabled = incognito;
  document.getElementById('download-note').textContent = incognito
    ? 'シークレットモードではダウンロードの記録は残りません（ファイルは保存されます）。'
    : '保存先は設定のダウンロードフォルダです。';
  renderIfChanged('bookmarks', state.bookmarks, renderBookmarks);
  renderIfChanged('downloads', state.downloads, renderDownloads);
  updateDownloadIndicator(state.downloads);
  renderIfChanged('history', state.history, renderHistory);
  renderIfChanged('settings', state.settings, renderSettings);
  renderIfChanged('extensions', state.extensions, renderExtensions);
  renderIfChanged('passwords', state.passwords, renderPasswords);
  renderIfChanged('pwaApps', state.pwaApps, renderPwaApps);
  if (document.body.classList.contains('booting')) {
    // 起動時だけ、トップバーがコンテンツパネルの下から滑り出てくる。
    // アニメーション設定オフのときは最初から定位置に出す。
    document.body.classList.remove('booting');
    if (state.settings && state.settings.animations !== false) {
      document.body.classList.add('startup-anim');
      setTimeout(() => document.body.classList.remove('startup-anim'), 600);
    }
  }
  renderUpdatePill(state.update);
});

// ---------- ウィンドウ操作 ----------
document.getElementById('win-minimize').addEventListener('click', () => api.minimizeWindow());
document.getElementById('win-maximize').addEventListener('click', () => api.toggleMaximizeWindow());
document.getElementById('win-close').addEventListener('click', () => api.closeWindow());
api.onMaximized((maximized) => {
  document.body.classList.toggle('maximized', maximized);
  document.getElementById('win-maximize').title = maximized ? '元のサイズに戻す' : '最大化';
});
api.onHtmlFullscreen((active) => {
  document.body.classList.toggle('html-fullscreen', active);
});

// ---------- ナビゲーション ----------
api.onState(renderTabs);
api.onFocusAddress(() => {
  // Ctrl/Cmd+L は明示的な全選択ショートカット
  address.focus();
  address.select();
});
api.onRefocusAddress(() => {
  // 補完Viewがフォーカスを奪ったときだけ戻す。
  // select()はしない（入力中の文字列を次の1文字で置き換えないため）。
  selectAddressOnFocus = false;
  refocusingAddress = true;
  address.focus({ preventScroll: true });
  refocusingAddress = false;
});
api.onFocusFind(() => {
  findInput.focus();
  findInput.select();
});
api.onFindResult(({ active, total }) => {
  findCount.textContent = total > 0 ? `${active}/${total}` : (findInput.value ? '0件' : '');
});

document.getElementById('new-tab').addEventListener('click', () => {
  api.createTab();
  if (isSidebarOverlay) api.setSidebarHover(false);
});
document.getElementById('workspace-cycle').addEventListener('click', () => api.cycleWorkspace(1));
document.getElementById('new-incognito').addEventListener('click', () => {
  api.newIncognitoWindow();
  if (isSidebarOverlay) api.setSidebarHover(false);
});
document.getElementById('home').addEventListener('click', () => api.home());
document.getElementById('icon-pip').addEventListener('click', () => api.togglePip());
document.getElementById('icon-translate').addEventListener('click', () => api.toggleTranslate());
document.getElementById('icon-reader').addEventListener('click', () => api.toggleReader());
document.getElementById('icon-pwa').addEventListener('click', () => api.installPwa());
backButton.addEventListener('click', () => api.back());
forwardButton.addEventListener('click', () => api.forward());
reloadButton.addEventListener('click', () => {
  if (reloadButton.dataset.loading) api.stop();
  else api.reload();
});

// ---------- アドレスバー補完 ----------
// 履歴とブックマークから候補を出す。設定でオフにでき、
// シークレットでは履歴候補を出さない。候補を選ばなければ従来通り。
let addressSuggestions = [];
let addressSuggestIndex = -1;
let addressSuggestOpen = false;
let addressBlurTimer = null;
let refocusingAddress = false;
let selectAddressOnFocus = false;

function closeAddressSuggest() {
  if (!addressSuggestOpen && addressSuggestions.length === 0) return;
  addressSuggestOpen = false;
  addressSuggestions = [];
  addressSuggestIndex = -1;
  api.hideAddressSuggest();
}

function openAddressSuggestion(item) {
  if (addressBlurTimer) clearTimeout(addressBlurTimer);
  addressBlurTimer = null;
  const url = typeof item === 'string' ? item : item.url;
  closeAddressSuggest();
  addressDirty = false;
  address.value = url;
  api.go(url);
  address.blur();
}

// 候補はコンテンツの上に重ねる透明オーバーレイViewで出す。
// renderer内で描くとコンテンツViewに覆われ、寄せるとメイン部分が
// ずれて見えるため。入力とキー操作はアドレスバー側に残る。
function renderAddressSuggest() {
  if (addressSuggestions.length === 0) {
    closeAddressSuggest();
    return;
  }
  const rect = document.getElementById('address-form').getBoundingClientRect();
  const animate = !addressSuggestOpen;
  addressSuggestOpen = true;
  api.showAddressSuggest({
    centerX: rect.left + rect.width / 2,
    top: rect.bottom + 6,
    selectedIndex: addressSuggestIndex,
    animate,
    items: addressSuggestions.map((item) => ({
      title: item.title || '',
      url: item.url,
      favicon: item.favicon || '',
      source: item.source || '',
    })),
  });
}

api.onAddressSuggestChoose((url) => {
  if (typeof url === 'string' && url) openAddressSuggestion(url);
});
api.onAddressSuggestClosed(() => {
  // オーバーレイ側の外側クリック等で閉じた。アドレスバーの編集も終える
  addressSuggestOpen = false;
  addressSuggestions = [];
  addressSuggestIndex = -1;
  if (document.activeElement === address) address.blur();
});

function updateAddressSuggest() {
  const settings = dataState.settings || {};
  if (settings.addressSuggest === false || document.activeElement !== address) {
    closeAddressSuggest();
    return;
  }
  addressSuggestions = window.TamagoAddressSuggest.suggest(address.value, {
    history: dataState.history,
    bookmarks: dataState.bookmarks,
    incognito,
    enabled: settings.addressSuggest !== false,
    limit: 8,
  });
  addressSuggestIndex = -1;
  renderAddressSuggest();
}

document.getElementById('address-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const selected = addressSuggestions[addressSuggestIndex];
  if (selected) {
    openAddressSuggestion(selected);
    return;
  }
  if (!address.value.trim()) return; // 空Enterでは遷移しない
  closeAddressSuggest();
  addressDirty = false;
  api.go(address.value);
  address.blur();
});
address.addEventListener('input', () => {
  addressDirty = true;
  updateAddressSuggest();
});
address.addEventListener('pointerdown', () => {
  // ユーザーが未フォーカスのアドレスバーをクリックしたときだけ
  // 現在URLを全選択する。候補表示などのプログラムmaticなfocusでは
  // select()せず、入力中の選択範囲と文字列をそのまま保つ。
  selectAddressOnFocus = document.activeElement !== address;
});
address.addEventListener('focus', () => {
  if (addressBlurTimer) clearTimeout(addressBlurTimer);
  addressBlurTimer = null;
  if (refocusingAddress) return;
  if (selectAddressOnFocus) {
    selectAddressOnFocus = false;
    address.select();
  }
});
address.addEventListener('blur', () => {
  // 候補クリックは別Viewから届くため、blurで即閉じると選択が
  // 間に合わないことがある。少しだけ待ってから閉じる
  if (addressBlurTimer) clearTimeout(addressBlurTimer);
  addressBlurTimer = setTimeout(() => {
    addressBlurTimer = null;
    if (document.activeElement === address) return;
    // 候補Viewの追加・更新などによる一時的なblurでは、編集内容を
    // 現在URLへ戻さない。別のUI要素へ移動した場合は通常どおり閉じる。
    if (addressSuggestOpen && addressDirty && document.activeElement === document.body) {
      selectAddressOnFocus = false;
      refocusingAddress = true;
      address.focus({ preventScroll: true });
      refocusingAddress = false;
      return;
    }
    closeAddressSuggest();
    addressDirty = false;
    address.value = currentUrl; // 編集をやめたら現在のURLに戻す
  }, 150);
});
address.addEventListener('keydown', (event) => {
  if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && addressSuggestions.length > 0) {
    event.preventDefault();
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    addressSuggestIndex = addressSuggestIndex < 0
      ? (delta > 0 ? 0 : addressSuggestions.length - 1)
      : (addressSuggestIndex + delta + addressSuggestions.length) % addressSuggestions.length;
    renderAddressSuggest();
    return;
  }
  if (event.key === 'Escape') {
    event.stopPropagation();
    if (addressSuggestOpen) {
      closeAddressSuggest(); // まず候補だけ閉じる
      return;
    }
    addressDirty = false;
    address.value = currentUrl;
    address.blur();
  }
});
window.addEventListener('resize', closeAddressSuggest);

// サイドバーの検索ピルは新しいタブで開く
document.getElementById('sidebar-search').addEventListener('submit', (event) => {
  event.preventDefault();
  const text = sidebarSearchInput.value.trim();
  if (!text) return;
  api.createTabWith(text);
  sidebarSearchInput.value = '';
  sidebarSearchInput.blur();
  if (isSidebarOverlay) api.setSidebarHover(false);
});
sidebarSearchInput.addEventListener('input', () => {
  tabFilter = sidebarSearchInput.value.trim();
  // 入力中はタブ検索として使い、Enter時だけ従来どおりWeb検索を開く。
  const active = document.querySelector('.tab.active');
  if (tabFilter && active) active.scrollIntoView({ block: 'nearest' });
  // 最新stateは再送を待たず、現在のDOMを軽く絞り込むためUI側で再描画を要求する。
  if (lastTabState) renderTabs(lastTabState);
});

// トップバーの小さい検索ピルはページ内検索
findInput.addEventListener('input', () => {
  api.find(findInput.value, { forward: true, findNext: false });
});
document.getElementById('find-form').addEventListener('submit', (event) => {
  event.preventDefault();
  api.find(findInput.value, { forward: !event.shiftKey, findNext: true });
});
findInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && event.shiftKey) {
    event.preventDefault();
    api.find(findInput.value, { forward: false, findNext: true });
  } else if (event.key === 'Escape') {
    event.stopPropagation(); // パネルまで閉じない
    findInput.value = '';
    findCount.textContent = '';
    api.findStop();
    findInput.blur();
  }
});

if (isSidebarOverlay) api.sidebarOverlayReady();
else api.ready();
