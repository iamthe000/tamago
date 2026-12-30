const { contextBridge, ipcRenderer } = require('electron');

// タブ用preload。tamago:// の内部ページでだけAPIを公開する。
// 外部サイト（http/https等）では何も公開しないので、
// Webページから設定や履歴には触れない。
// iframe埋め込み（サブフレーム）でも公開しない。
// メインプロセス側でも送信元がメインフレームでURLが tamago:// か再確認する。
let isTopFrame = false;
try {
  isTopFrame = window.top === window;
} catch {
  isTopFrame = false;
}
if (location.protocol === 'tamago:' && isTopFrame) {
  contextBridge.exposeInMainWorld('tamagoAPI', {
    getState: () => ipcRenderer.invoke('internal:get-state'),
    updateSettings: (partial) => ipcRenderer.send('internal:update-settings', partial),
    resetSettings: () => ipcRenderer.invoke('internal:reset-settings'),
    pickDownloadDir: () => ipcRenderer.invoke('internal:pick-download-dir'),
    clearDownloadDir: () => ipcRenderer.send('internal:clear-download-dir'),
    open: (url, newTab) => ipcRenderer.send('internal:open', url, { newTab: Boolean(newTab) }),
    addBookmark: (title, url) => ipcRenderer.invoke('internal:add-bookmark', title, url),
    removeBookmark: (id) => ipcRenderer.send('internal:remove-bookmark', id),
    removeHistory: (id) => ipcRenderer.send('internal:remove-history', id),
    clearHistory: () => ipcRenderer.send('internal:clear-history'),
    openDownloadFolder: (id) => ipcRenderer.send('internal:download-open-folder', id),
    openDownloadFile: (id) => ipcRenderer.send('internal:download-open-file', id),
    cancelDownload: (id) => ipcRenderer.send('internal:download-cancel', id),
    clearFinishedDownloads: () => ipcRenderer.send('internal:download-clear-finished'),
    pickExtension: () => ipcRenderer.invoke('internal:pick-extension'),
    setExtensionEnabled: (extPath, enabled) => ipcRenderer.send('internal:set-extension-enabled', extPath, Boolean(enabled)),
    removeExtension: (extPath) => ipcRenderer.send('internal:remove-extension', extPath),
    openExtensionPopup: (extPath) => ipcRenderer.send('internal:open-extension-popup', extPath),
    checkForUpdates: () => ipcRenderer.send('internal:check-update'),
    restartToUpdate: () => ipcRenderer.send('internal:restart-update'),
    saveTypingBest: (result) => ipcRenderer.send('internal:typing-best', result),
    onData: (callback) => ipcRenderer.on('internal:data', (_event, state) => callback(state)),
  });
}

// Ctrl+ホイール（トラックパッドのピンチも ctrlKey 付き wheel で来る）で
// ページを拡大縮小する。main側の before-input-event はキーボード専用で
// ホイールは届かないため、preloadで拾ってIPCで依頼する。
// APIは公開しないので、ページ側からは呼べない。Ctrlなしのホイールは
// 一切触らず、通常のスクロールを邪魔しない。内部ページでも効く。
window.addEventListener('wheel', (event) => {
  if (!event.ctrlKey && !event.metaKey) return;
  if (!event.deltaY) return;
  event.preventDefault();
  event.stopPropagation();
  // deltaMode: 0=ピクセル、1=行、2=ページ。ピクセル相当に揃える
  const scale = event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1;
  ipcRenderer.send('tab:wheel-zoom', event.deltaY * scale);
}, { capture: true, passive: false });

// Windows のパスキー橋渡し。https（または localhost）のトップフレーム
// でだけ、最小限の invoke を公開する。メインワールド側シムが取り込んで
// すぐ消す。origin の検証はメインプロセス側で送信元URLから行う。
if (process.platform === 'win32' && isTopFrame
  && (location.protocol === 'https:'
    || (location.protocol === 'http:'
      && (location.hostname === 'localhost' || location.hostname === '127.0.0.1')))) {
  contextBridge.exposeInMainWorld('__tamagoPasskeyBridge', {
    invoke: (payload) => ipcRenderer.invoke('passkey:invoke', payload),
  });
}

// 動画のあるページではトップバーにPiPボタンを出すため、動画の有無と
// PiP中かどうかをメインプロセスへ知らせる。APIは公開しない。
// SPA内遷移（YouTube等）でも追従するよう、DOM変化と定期確認の両方で見る。
if (location.protocol === 'http:' || location.protocol === 'https:'
  || location.protocol === 'file:') {
  let lastVideoState = '';
  const reportVideoState = () => {
    try {
      const hasVideo = [...document.querySelectorAll('video')].some((v) => {
        const rect = v.getBoundingClientRect();
        return v.readyState >= 1 && v.videoWidth > 0
          && rect.width >= 120 && rect.height >= 68;
      });
      const state = `${hasVideo ? 1 : 0}:${document.pictureInPictureElement ? 1 : 0}`;
      if (state !== lastVideoState) {
        lastVideoState = state;
        ipcRenderer.send('tab:video-state', {
          hasVideo,
          pipActive: Boolean(document.pictureInPictureElement),
        });
      }
    } catch { /* 遷移直後等は無視 */ }
  };
  const startVideoWatch = () => {
    reportVideoState();
    setInterval(reportVideoState, 1000);
    if (document.documentElement) {
      new MutationObserver(reportVideoState)
        .observe(document.documentElement, { childList: true, subtree: true });
    }
    for (const type of ['play', 'pause', 'enterpictureinpicture', 'leavepictureinpicture']) {
      document.addEventListener(type, reportVideoState, true);
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startVideoWatch, { once: true });
  } else {
    startVideoWatch();
  }
}

// Chromeウェブストアの拡張詳細ページに「tamago対応」判定バッジを
// 重ねて出す。メイン部分は押し込まない（position:fixedのオーバーレイ）。
// 判定はmain側でmanifestを取得して推定する。シークレット・設定オフ
// ではmain側が disabled を返し、バッジは出ない。
if (location.protocol === 'https:'
  && location.hostname === 'chromewebstore.google.com'
  && isTopFrame) {
  const EGG_SVG = '<svg width="18" height="22" viewBox="0 0 24 30" aria-hidden="true">'
    + '<path d="M12 1.5 C7 1.5 2.8 12 2.8 19 a9.2 9.2 0 0 0 18.4 0 C21.2 12 17 1.5 12 1.5 Z" fill="#fffdf4" stroke="#4a3f14" stroke-width="1.6"/>'
    + '<circle cx="12" cy="19" r="5" fill="#f6c453" stroke="#4a3f14" stroke-width="1.2"/></svg>';
  let badge = null;
  let currentId = '';

  const detailId = () => {
    const match = /^\/detail\/(?:[^/]+\/)?([a-p]{32})(?:[/?#]|$)/.exec(location.pathname);
    return match ? match[1] : '';
  };

  const removeBadge = () => {
    if (badge) badge.remove();
    badge = null;
    currentId = '';
  };

  const showBadge = async (id) => {
    removeBadge();
    currentId = id;
    const root = document.createElement('div');
    root.id = 'tamago-webstore-badge';
    root.style.cssText = [
      'position:fixed', 'right:16px', 'bottom:16px', 'z-index:2147483647',
      'background:#fffdf4', 'color:#4a3f14', 'border:1.5px solid #4a3f14',
      'border-radius:18px', 'padding:10px 14px', 'max-width:300px',
      'font:13px/1.5 sans-serif', 'box-shadow:0 4px 18px rgba(0,0,0,.25)',
    ].join(';');
    root.innerHTML = `<div style="display:flex;align-items:center;gap:8px">${EGG_SVG}`
      + '<span>tamago対応を判定中…</span></div>';
    document.documentElement.appendChild(root);
    badge = root;

    let result;
    try {
      result = await ipcRenderer.invoke('webstore:assess', id);
    } catch {
      result = { ok: false, reason: 'fetch-failed' };
    }
    if (badge !== root || currentId !== id) return; // 遷移済み
    if (!result || result.reason === 'disabled') {
      removeBadge();
      return;
    }
    const colors = { likely: '#3d7a2e', limited: '#b07d10', hard: '#b03a2e' };
    const label = result.ok ? result.label : '判定できません';
    const color = result.ok ? (colors[result.level] || '#4a3f14') : '#777';
    const reasons = result.ok && Array.isArray(result.reasons) ? result.reasons : [];
    root.replaceChildren();
    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;gap:8px;font-weight:700';
    head.innerHTML = EGG_SVG;
    const labelEl = document.createElement('span');
    labelEl.style.color = color;
    labelEl.textContent = label;
    const estimate = document.createElement('span');
    estimate.style.cssText = 'font-weight:400;font-size:11px;color:#8a7d4f';
    estimate.textContent = '（推定）';
    head.append(labelEl, estimate);
    root.appendChild(head);
    if (reasons.length > 0) {
      const list = document.createElement('ul');
      list.style.cssText = 'margin:6px 0 0;padding-left:18px;font-size:12px';
      for (const reason of reasons) {
        const item = document.createElement('li');
        item.textContent = reason;
        list.appendChild(item);
      }
      root.appendChild(list);
    }
    if (!result.ok) {
      const note = document.createElement('div');
      note.style.cssText = 'margin-top:6px;font-size:12px;color:#777';
      note.textContent = 'manifestを取得できませんでした。';
      root.appendChild(note);
      return;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.style.cssText = [
      'margin-top:10px', 'width:100%', 'padding:7px 14px', 'cursor:pointer',
      'background:#fbeec0', 'color:#4a3f14', 'border:1.5px solid #4a3f14',
      'border-radius:999px', 'font:13px sans-serif',
    ].join(';');
    if (result.alreadyAdded) {
      button.textContent = 'tamagoに追加済み';
      button.disabled = true;
      button.style.opacity = '0.6';
      button.style.cursor = 'default';
    } else {
      button.textContent = 'tamagoに追加';
      button.addEventListener('click', async () => {
        button.disabled = true;
        button.textContent = '追加中…';
        let added;
        try {
          added = await ipcRenderer.invoke('webstore:add', id);
        } catch {
          added = { ok: false };
        }
        if (badge !== root) return;
        button.textContent = added && added.ok ? 'tamagoに追加済み' : '追加できませんでした';
        button.style.opacity = '0.6';
        button.style.cursor = 'default';
      });
    }
    root.appendChild(button);
  };

  const check = () => {
    const id = detailId();
    if (!id) {
      if (badge) removeBadge();
      return;
    }
    if (id !== currentId && document.documentElement) showBadge(id);
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', check, { once: true });
  } else {
    check();
  }
  // SPA内遷移（詳細→詳細）にも追従する
  setInterval(check, 1000);
}
