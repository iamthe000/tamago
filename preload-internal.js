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
    setBookmarkShortcut: (id, combo) => ipcRenderer.invoke('internal:set-bookmark-shortcut', id, combo),
    setBookmarkShortcutCapture: (active) => ipcRenderer.send('internal:bookmark-shortcut-capture', Boolean(active)),
    removeHistory: (id) => ipcRenderer.send('internal:remove-history', id),
    clearHistory: () => ipcRenderer.send('internal:clear-history'),
    openDownloadFolder: (id) => ipcRenderer.send('internal:download-open-folder', id),
    openDownloadFile: (id) => ipcRenderer.send('internal:download-open-file', id),
    cancelDownload: (id) => ipcRenderer.send('internal:download-cancel', id),
    clearFinishedDownloads: () => ipcRenderer.send('internal:download-clear-finished'),
    pickExtension: () => ipcRenderer.invoke('internal:pick-extension'),
    importBookmarks: () => ipcRenderer.invoke('internal:import-bookmarks'),
    importPasswords: () => ipcRenderer.invoke('internal:import-passwords'),
    removePassword: (id) => ipcRenderer.send('internal:remove-password', id),
    openPwaApp: (id) => ipcRenderer.send('internal:open-pwa-app', id),
    openCrashIssue: () => ipcRenderer.send('internal:open-crash-issue'),
    removePwaApp: (id) => ipcRenderer.send('internal:remove-pwa-app', id),
    setExtensionEnabled: (extPath, enabled) => ipcRenderer.send('internal:set-extension-enabled', extPath, Boolean(enabled)),
    removeExtension: (extPath) => ipcRenderer.send('internal:remove-extension', extPath),
    openExtensionPopup: (extPath) => ipcRenderer.send('internal:open-extension-popup', extPath),
    setExtensionPinned: (extPath, pinned) => ipcRenderer.send('internal:set-extension-pinned', extPath, Boolean(pinned)),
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
  // タブ音量。既定（1）のときは監視も上書きもしない。サイト側で
  // ユーザーが変えた音量を潰さないため、適用は「tamago側で音量を
  // 設定した直後」と「新しく追加されたメディア」だけに限る。
  let audioVolume = 1;
  let audioObserver = null;
  let audioThrottle = null;
  const pendingMedia = new Set();
  const normalizeVolume = (value) => {
    if (value === undefined || value === null || value === '') return 1;
    const num = Number(value);
    return Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : 1;
  };
  const applyToMedia = (media) => {
    try { media.volume = audioVolume; } catch { /* ページ破棄中 */ }
  };
  const flushPendingMedia = () => {
    audioThrottle = null;
    for (const media of pendingMedia) applyToMedia(media);
    pendingMedia.clear();
  };
  const queueMedia = (node) => {
    if (!node || node.nodeType !== 1) return;
    if (node.tagName === 'AUDIO' || node.tagName === 'VIDEO') pendingMedia.add(node);
    if (node.querySelectorAll) {
      for (const media of node.querySelectorAll('audio,video')) pendingMedia.add(media);
    }
    if (pendingMedia.size && !audioThrottle) {
      audioThrottle = setTimeout(flushPendingMedia, 250);
    }
  };
  const stopAudioWatch = () => {
    if (audioObserver) { audioObserver.disconnect(); audioObserver = null; }
    if (audioThrottle) { clearTimeout(audioThrottle); audioThrottle = null; }
    pendingMedia.clear();
  };
  const startAudioWatch = () => {
    if (audioObserver || !document.documentElement) return;
    audioObserver = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) queueMedia(node);
      }
    });
    audioObserver.observe(document.documentElement, { childList: true, subtree: true });
  };
  ipcRenderer.on('tab:audio-settings', (_event, state) => {
    const wasCustom = audioVolume !== 1;
    audioVolume = normalizeVolume(state && state.volume);
    if (audioVolume === 1) {
      // tamago側で下げていた分だけ戻して、以後はサイト側に任せる
      if (wasCustom) {
        try {
          for (const media of document.querySelectorAll('audio,video')) applyToMedia(media);
        } catch { /* ページ破棄中 */ }
      }
      stopAudioWatch();
      return;
    }
    try {
      for (const media of document.querySelectorAll('audio,video')) applyToMedia(media);
    } catch { /* ページ破棄中 */ }
    startAudioWatch();
  });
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
