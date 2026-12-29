const { contextBridge, ipcRenderer } = require('electron');

// UI側に渡すのはこの最小限のAPIだけ
contextBridge.exposeInMainWorld('browserAPI', {
  ready: () => ipcRenderer.send('ui:ready'),
  setPanelOpen: (open) => ipcRenderer.send('ui:panel', open),
  setSidebarCollapsed: (collapsed) => ipcRenderer.send('ui:sidebar-collapsed', collapsed),

  // ウィンドウ操作（自前タイトルバー）
  minimizeWindow: () => ipcRenderer.send('window:minimize'),
  toggleMaximizeWindow: () => ipcRenderer.send('window:toggle-maximize'),
  closeWindow: () => ipcRenderer.send('window:close'),
  onMaximized: (callback) => ipcRenderer.on('window:maximized', (_event, value) => callback(value)),
  newIncognitoWindow: () => ipcRenderer.send('window:new-incognito'),
  onMode: (callback) => ipcRenderer.on('window:mode', (_event, mode) => callback(mode)),

  // タブ・ナビゲーション
  createTab: () => ipcRenderer.send('tab:create'),
  createTabWith: (input) => ipcRenderer.send('tab:create', input),
  closeTab: (id) => ipcRenderer.send('tab:close', id),
  activateTab: (id) => ipcRenderer.send('tab:activate', id),
  reorderTab: (id, toIndex) => ipcRenderer.send('tab:reorder', id, toIndex),
  tabContextAction: (id, action) => ipcRenderer.send('tab:context-action', id, action),
  openTabMenu: (tabId, x, y) => ipcRenderer.send('ui:tab-menu-open', tabId, x, y),
  closeTabMenu: () => ipcRenderer.send('ui:tab-menu-close'),
  onTabMenuClosed: (callback) => ipcRenderer.on('tab-menu:closed', () => callback()),
  // タブメニューのオーバーレイ側で使う
  onTabMenuInit: (callback) => ipcRenderer.on('tab-menu:init', (_event, init) => callback(init)),
  tabMenuAction: (action) => ipcRenderer.send('ui:tab-menu-action', action),
  resetZoom: () => ipcRenderer.send('nav:zoom-reset'),
  setAddressSuggestReserve: (bottomEdge) => ipcRenderer.send('ui:address-suggest', bottomEdge),
  go: (input) => ipcRenderer.send('nav:go', input),
  home: () => ipcRenderer.send('nav:home'),
  back: () => ipcRenderer.send('nav:back'),
  forward: () => ipcRenderer.send('nav:forward'),
  reload: () => ipcRenderer.send('nav:reload'),
  stop: () => ipcRenderer.send('nav:stop'),
  find: (text, options) => ipcRenderer.send('find:query', text, options || {}),
  findStop: () => ipcRenderer.send('find:stop'),

  // ブックマーク・履歴・ダウンロード・設定
  toggleCurrentBookmark: () => ipcRenderer.send('bookmark:toggle-current'),
  removeBookmark: (id) => ipcRenderer.send('bookmark:remove', id),
  openBookmark: (id, newTab) => ipcRenderer.send('bookmark:open', id, { newTab: Boolean(newTab) }),
  openHistory: (id, newTab) => ipcRenderer.send('history:open', id, { newTab: Boolean(newTab) }),
  removeHistory: (id) => ipcRenderer.send('history:remove', id),
  clearHistory: () => ipcRenderer.send('history:clear'),
  openDownloadFolder: (id) => ipcRenderer.send('download:open-folder', id),
  openDownloadFile: (id) => ipcRenderer.send('download:open-file', id),
  cancelDownload: (id) => ipcRenderer.send('download:cancel', id),
  clearFinishedDownloads: () => ipcRenderer.send('download:clear-finished'),
  updateSettings: (partial) => ipcRenderer.send('settings:update', partial),
  resetSettings: () => ipcRenderer.invoke('settings:reset'),
  pickDownloadDir: () => ipcRenderer.invoke('settings:pick-download-dir'),
  clearDownloadDir: () => ipcRenderer.send('settings:clear-download-dir'),
  checkForUpdates: () => ipcRenderer.send('update:check'),
  restartToUpdate: () => ipcRenderer.send('update:restart'),

  onState: (callback) => ipcRenderer.on('tabs:state', (_event, state) => callback(state)),
  onDataState: (callback) => ipcRenderer.on('data:state', (_event, state) => callback(state)),
  onFocusAddress: (callback) => ipcRenderer.on('ui:focus-address', () => callback()),
  onFocusFind: (callback) => ipcRenderer.on('ui:focus-find', () => callback()),
  onFindResult: (callback) => ipcRenderer.on('find:result', (_event, result) => callback(result)),
  onToast: (callback) => ipcRenderer.on('ui:toast', (_event, text) => callback(text)),
  onZoom: (callback) => ipcRenderer.on('ui:zoom', (_event, zoom) => callback(zoom)),
  onOpenPanel: (callback) => ipcRenderer.on('ui:open-panel', (_event, name) => callback(name)),
  onTogglePanel: (callback) => ipcRenderer.on('ui:toggle-panel', (_event, name) => callback(name)),
});
