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

// Prime Video（Amazon）は対応ブラウザ一覧に無いUAだと、Widevineの
// ライセンス取得（GetWidevineLicense）を403で弾くことがある。
// tamago表記は通常維持し、Amazon系ドメインでだけ外して
// Chrome互換のUAとして見せる。Chromeのバージョンは実エンジン由来の
// メジャー番号のまま（実態と食い違うUAはDRM判定で不利になるため）。
const AMAZON_HOST = /(^|\.)amazon\.(com|co\.jp|co\.uk|de|fr|it|es|ca|com\.au|in|com\.br|com\.mx|nl|se|pl|sg|ae|sa|eg|com\.tr)$|(^|\.)primevideo\.com$/i;

function userAgentForUrl(ua, url) {
  const stable = stableUserAgent(ua);
  if (typeof stable !== 'string' || !stable) return stable;
  let host = '';
  try { host = new URL(url).hostname; } catch { return stable; }
  if (!AMAZON_HOST.test(host)) return stable;
  return stable.replace(/\s*tamago\b/g, '').replace(/\s{2,}/g, ' ').trim();
}

module.exports = { stableUserAgent, userAgentForUrl };
