// updater.js: main.js から目的別に切り出したモジュール（挙動は従来通り）。
// main.js 側の状態・関数は deps（host）経由で受け取る。
const fs = require('fs');
const path = require('path');
const { installerSizeBytes, requiredStorage, evaluateStorage } = require('./update-guard');

function createUpdater(deps) {
  const { app, diag, getSettings, sendDataState, windows, flushHistory, writeSession } = deps;

  // 自動アップデートの状態。status:
  // 'idle' | 'checking' | 'latest' | 'downloading' | 'ready' | 'storage' | 'error' | 'unsupported'
  let updateState = { status: 'idle', version: '', percent: 0 };

  // ---------- 自動アップデート ----------
  // electron-updater + GitHub Releases。インストーラー版（パッケージ版）
  // でだけ動かす。npm版・開発実行では確認自体をしないので、
  // electron-updater の読み込みもパッケージ版のときだけにする。
  // 新版は自動でダウンロードし、トップバーの小さいピルと
  // tamago://about で知らせる。再起動はユーザーが押したときだけ。
  let autoUpdater = null;
  let updateCheckInFlight = false;
  let pendingUpdateInfo = null; // 直近に見つかった新版（サイズ判定・再判定用）

  function setUpdateState(patch) {
    updateState = { ...updateState, ...patch };
    sendDataState(true);
  }

  // 空き容量の確認先。キャッシュは electron-updater がインストーラーを
  // 置く場所（Windowsでは %LOCALAPPDATA%\tamago-updater）、インストール先は
  // 実行ファイルのあるフォルダ。存在しないパスは親を辿って測る。
  function updaterCacheDir() {
    if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
      return path.join(process.env.LOCALAPPDATA, 'tamago-updater');
    }
    return path.join(app.getPath('userData'), '..', 'tamago-updater');
  }

  async function freeBytesAt(target) {
    let dir = target;
    for (let i = 0; i < 12; i += 1) {
      try {
        const stat = await fs.promises.statfs(dir);
        const free = Number(stat.bavail) * Number(stat.bsize);
        return Number.isFinite(free) && free >= 0 ? free : null;
      } catch {
        const parent = path.dirname(dir);
        if (parent === dir) return null;
        dir = parent;
      }
    }
    return null;
  }

  // phase: 'download'（ダウンロード開始前）| 'install'（インストール直前）
  // 判定不能な場所はブロックしない（update-guard.js 参照）。
  async function checkUpdateStorage(phase, info) {
    const size = installerSizeBytes(info || pendingUpdateInfo);
    const required = requiredStorage(size, phase);
    const [cacheFree, installFree] = await Promise.all([
      freeBytesAt(updaterCacheDir()),
      freeBytesAt(path.dirname(app.getPath('exe'))),
    ]);
    const result = evaluateStorage([
      { label: 'cache', freeBytes: cacheFree, requiredBytes: required.cacheBytes },
      { label: 'install', freeBytes: installFree, requiredBytes: required.installBytes },
    ]);
    return { ...result, installerBytes: size };
  }

  function setStorageBlockedState(phase, version, check) {
    diag('updater-storage-blocked', {
      phase,
      label: check.label,
      freeBytes: check.freeBytes,
      requiredBytes: check.requiredBytes,
    });
    setUpdateState({
      status: 'storage',
      version: String(version || updateState.version || ''),
      percent: 0,
      storagePhase: phase,
      storageFreeBytes: check.freeBytes,
      storageRequiredBytes: check.requiredBytes,
      installerBytes: check.installerBytes,
    });
  }

  function getAutoUpdater() {
    if (autoUpdater) return autoUpdater;
    if (!app.isPackaged) return null;
    try {
      ({ autoUpdater } = require('electron-updater'));
    } catch (error) {
      diag('updater-load-failed', {
        error: String(error && error.message ? error.message : error).slice(0, 200),
      });
      return null;
    }
    // ダウンロード前に空き容量を確認するため、自動ダウンロードは切って
    // update-available で判定してから downloadUpdate() を呼ぶ。
    autoUpdater.autoDownload = false;
    // 終了時に勝手に当てない。「再起動して更新」を押したときだけ
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.on('checking-for-update', () => {
      if (updateState.status !== 'storage') setUpdateState({ status: 'checking' });
    });
    autoUpdater.on('update-available', async (info) => {
      pendingUpdateInfo = info;
      const version = String(info.version || '');
      const check = await checkUpdateStorage('download', info);
      if (!check.ok) {
        setStorageBlockedState('download', version, check);
        return;
      }
      setUpdateState({
        status: 'downloading', version, percent: 0,
        storagePhase: '', storageFreeBytes: null, storageRequiredBytes: null,
        installerBytes: check.installerBytes,
      });
      try {
        await autoUpdater.downloadUpdate();
      } catch (error) {
        diag('updater-download-failed', {
          error: String(error && error.message ? error.message : error).slice(0, 200),
        });
        if (updateState.status !== 'ready' && updateState.status !== 'storage') {
          setUpdateState({ status: 'error', percent: 0 });
        }
      }
    });
    autoUpdater.on('update-not-available', () => {
      pendingUpdateInfo = null;
      setUpdateState({
        status: 'latest', version: '', percent: 0,
        storagePhase: '', storageFreeBytes: null, storageRequiredBytes: null,
      });
    });
    autoUpdater.on('download-progress', (progress) => {
      setUpdateState({
        status: 'downloading',
        percent: Math.max(0, Math.min(100, Math.round(progress.percent || 0))),
      });
    });
    autoUpdater.on('update-downloaded', async (info) => {
      pendingUpdateInfo = info;
      const version = String(info.version || '');
      // ダウンロード完了後にもインストール分の空きを確認し、
      // 足りなければ再起動待ちにせず保留として知らせる。
      const check = await checkUpdateStorage('install', info);
      if (!check.ok) {
        setStorageBlockedState('install', version, check);
        return;
      }
      setUpdateState({
        status: 'ready', version, percent: 100,
        storagePhase: '', storageFreeBytes: null, storageRequiredBytes: null,
        installerBytes: check.installerBytes,
      });
    });
    autoUpdater.on('error', (error) => {
      // オフライン等で確認に失敗しても騒がしくしない。about表示とログだけ
      diag('updater-error', {
        error: String(error && error.message ? error.message : error).slice(0, 200),
      });
      if (updateState.status !== 'ready' && updateState.status !== 'storage') {
        setUpdateState({ status: 'error', percent: 0 });
      }
    });
    return autoUpdater;
  }

  async function checkForUpdates() {
    if (!app.isPackaged) {
      setUpdateState({ status: 'unsupported', version: '', percent: 0 });
      return;
    }
    if (updateCheckInFlight
      || updateState.status === 'downloading'
      || updateState.status === 'ready') return;
    // インストール段階で保留中なら、ダウンロード済みインストーラーは
    // そのままに空き容量だけ再判定する。回復していれば再起動待ちへ。
    if (updateState.status === 'storage' && updateState.storagePhase === 'install') {
      const check = await checkUpdateStorage('install', pendingUpdateInfo);
      if (!check.ok) {
        setStorageBlockedState('install', updateState.version, check);
        return;
      }
      setUpdateState({
        status: 'ready', percent: 100,
        storagePhase: '', storageFreeBytes: null, storageRequiredBytes: null,
        installerBytes: check.installerBytes,
      });
      return;
    }
    const updater = getAutoUpdater();
    if (!updater) {
      setUpdateState({ status: 'error', percent: 0 });
      return;
    }
    updateCheckInFlight = true;
    try {
      await updater.checkForUpdates();
    } catch (error) {
      diag('updater-check-failed', {
        error: String(error && error.message ? error.message : error).slice(0, 200),
      });
      if (updateState.status !== 'ready' && updateState.status !== 'storage') {
        setUpdateState({ status: 'error', percent: 0 });
      }
    } finally {
      updateCheckInFlight = false;
    }
  }

  let updateRestarting = false;

  async function restartToUpdate() {
    if (updateState.status !== 'ready' || updateRestarting) return;
    const updater = getAutoUpdater();
    if (!updater) return;
    // インストール直前にもう一度空き容量を確認する。ダウンロード後に
    // 空きが減っていたら、ウィンドウを閉じる前に保留へ戻す。
    const check = await checkUpdateStorage('install', pendingUpdateInfo);
    if (!check.ok) {
      setStorageBlockedState('install', updateState.version, check);
      return;
    }
    if (updateState.status !== 'ready' || updateRestarting) return;
    updateRestarting = true;
    // インストーラーが既存ファイルを書き換える前に、tamagoのプロセスを
    // 全部終わらせる。ウィンドウやタブの子プロセスが残っていると
    // 「ファイル作成エラー-Uninstall tamago.exe」で失敗することがある。
    // まず保存を済ませてから、全ウィンドウを破棄する。
    flushHistory();
    for (const ctx of [...windows]) {
      writeSession(ctx);
      if (ctx.sessionSaveTimer) {
        clearTimeout(ctx.sessionSaveTimer);
        ctx.sessionSaveTimer = null;
      }
      for (const tab of ctx.tabs.values()) {
        if (tab.view && !tab.view.webContents.isDestroyed()) {
          tab.view.webContents.close();
        }
      }
      if (ctx.win && !ctx.win.isDestroyed()) ctx.win.destroy();
    }
    // 子プロセスの終了を少し待ってからインストーラーを起動する。
    // サイレント実行＋更新後に自動で再起動する形にして、
    // インストーラー画面の操作待ちの間に競合しないようにする。
    setTimeout(() => {
      try {
        app.releaseSingleInstanceLock();
      } catch { /* 解放できなくても更新は続ける */ }
      updater.quitAndInstall(true, true);
    }, 500);
  }

  // 起動の少し後と、起動中は6時間ごとに確認する（設定でオフにできる）
  function scheduleUpdateChecks() {
    if (!app.isPackaged) {
      updateState = { status: 'unsupported', version: '', percent: 0 };
      return;
    }
    setTimeout(() => {
      if (getSettings().autoUpdateCheck) checkForUpdates();
    }, 10 * 1000);
    setInterval(() => {
      if (getSettings().autoUpdateCheck) checkForUpdates();
    }, 6 * 60 * 60 * 1000);
  }


  return {
    checkForUpdates, restartToUpdate, scheduleUpdateChecks,
    getUpdateState: () => updateState,
        isUpdateRestarting: () => updateRestarting,
  };
}

module.exports = { createUpdater };
