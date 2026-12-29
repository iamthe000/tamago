'use strict';
// アドレスバー補完の候補選び（純粋ロジック）。
// renderer からは window.TamagoAddressSuggest、テストからは require で使う。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TamagoAddressSuggest = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const DAY_MS = 24 * 60 * 60 * 1000;

  function hostOf(url) {
    try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
  }

  function faviconOf(entry) {
    if (entry.favicon && /^(https?:|data:|tamago:)/i.test(entry.favicon)) return entry.favicon;
    try {
      const u = new URL(entry.url);
      if (u.protocol === 'http:' || u.protocol === 'https:') return `${u.origin}/favicon.ico`;
    } catch { /* 壊れたURLはアイコンなし */ }
    return '';
  }

  // 入力への当たり具合。0なら候補にしない。
  function matchScore(query, title, url) {
    const host = hostOf(url);
    const bareHost = host.replace(/^www\./, '');
    const lowerUrl = url.toLowerCase();
    const lowerTitle = (title || '').toLowerCase();
    if (bareHost.startsWith(query) || host.startsWith(query)) return 100;
    if (lowerUrl.includes(query)) return 60;
    if (lowerTitle.includes(query)) return 40;
    // 空白区切りの語が全部どこかに当たれば候補にする
    const tokens = query.split(/\s+/).filter(Boolean);
    if (tokens.length > 1
      && tokens.every((t) => lowerUrl.includes(t) || lowerTitle.includes(t))) return 30;
    return 0;
  }

  function suggest(rawQuery, options) {
    const opts = options || {};
    if (opts.enabled === false) return [];
    const query = String(rawQuery || '').trim().toLowerCase();
    if (!query) return [];
    const limit = Math.max(1, Math.min(20, Number(opts.limit) || 8));
    const now = Number(opts.now) || Date.now();
    const byUrl = new Map();

    const add = (entry, source) => {
      if (!entry || typeof entry.url !== 'string' || !entry.url) return;
      const score = matchScore(query, entry.title, entry.url);
      if (!score) return;
      const existing = byUrl.get(entry.url);
      const visitCount = Math.max(1, Number(entry.visitCount) || 1);
      const visitedAt = Number(entry.visitedAt) || 0;
      // よく訪れる＋新しいほど上。ブックマークは少し優遇する。
      const ageDays = Math.max(0, (now - visitedAt) / DAY_MS);
      const recency = visitedAt ? 20 / (1 + ageDays) : 0;
      const total = score + Math.min(40, visitCount * 4) + recency
        + (source === 'bookmark' ? 15 : 0);
      if (!existing || total > existing.score) {
        byUrl.set(entry.url, {
          url: entry.url,
          title: entry.title || entry.url,
          favicon: faviconOf(entry),
          source: existing && existing.source === 'bookmark' ? 'bookmark' : source,
          score: total,
          visitedAt: Math.max(visitedAt, existing ? existing.visitedAt : 0),
        });
      } else if (source === 'bookmark') {
        existing.source = 'bookmark';
      }
    };

    // シークレットでは履歴候補を出さない（ブックマークは出してよい）
    if (!opts.incognito) {
      for (const entry of Array.isArray(opts.history) ? opts.history : []) add(entry, 'history');
    }
    for (const entry of Array.isArray(opts.bookmarks) ? opts.bookmarks : []) add(entry, 'bookmark');

    return [...byUrl.values()]
      .sort((a, b) => (b.score - a.score) || (b.visitedAt - a.visitedAt))
      .slice(0, limit)
      .map(({ url, title, favicon, source }) => ({ url, title, favicon, source }));
  }

  return { suggest };
});
