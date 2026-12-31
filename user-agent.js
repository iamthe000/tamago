'use strict';

// User-Agentからバージョン番号を落として安定させる。
// 既定UAには tamago/0.2.32 や Electron/45.8.3 のように更新のたびに
// 変わる番号が入るため、UAでセッションを束縛するサイト（Discord等）では
// アップデートのたびに再ログインさせられる。tamago表記は残し、
// Chromeはメジャーバージョンだけ残す（機能判定を壊さないため）。
function stableUserAgent(ua) {
  if (typeof ua !== 'string' || !ua) return ua;
  return ua
    .replace(/\btamago\/[^\s]+/g, 'tamago')
    .replace(/\sElectron\/[^\s]+/g, '')
    .replace(/\bChrome\/(\d+)(?:\.\d+){1,3}/g, 'Chrome/$1.0.0.0')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

module.exports = { stableUserAgent };
