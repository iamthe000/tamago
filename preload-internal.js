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
