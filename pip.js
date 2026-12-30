'use strict';

// ピクチャーインピクチャー（PiP）のトグルをページ側で実行するソース。
// メインプロセスが executeJavaScript(code, true) でユーザー操作として
// 実行する（requestPictureInPicture はユーザー操作が要るため）。
// 戻り値: 'entered' | 'exited' | 'none' | 'error:<name>'
const PIP_TOGGLE_SOURCE = `(async () => {
  try {
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture();
      return 'exited';
    }
    if (!document.pictureInPictureEnabled) return 'error:disabled';
    const videos = [...document.querySelectorAll('video')].filter((v) => {
      const rect = v.getBoundingClientRect();
      return v.readyState >= 1 && v.videoWidth > 0
        && rect.width >= 120 && rect.height >= 68;
    });
    if (videos.length === 0) return 'none';
    // 再生中のものを優先し、同条件なら一番大きい動画
    videos.sort((a, b) => {
      const playing = (v) => (!v.paused && !v.ended ? 1 : 0);
      if (playing(b) !== playing(a)) return playing(b) - playing(a);
      const area = (v) => {
        const r = v.getBoundingClientRect();
        return r.width * r.height;
      };
      return area(b) - area(a);
    });
    const video = videos[0];
    // サイト側がPiPを無効化していても、ユーザーが明示的に押した場合は開く
    if (video.disablePictureInPicture) video.disablePictureInPicture = false;
    await video.requestPictureInPicture();
    return 'entered';
  } catch (err) {
    return 'error:' + ((err && err.name) || 'unknown');
  }
})()`;

module.exports = { PIP_TOGGLE_SOURCE };
