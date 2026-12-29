'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { suggest } = require('../renderer/address-suggest');

const NOW = Date.UTC(2026, 11, 29);
const history = [
  { title: 'GitHub', url: 'https://github.com/', visitedAt: NOW, visitCount: 30 },
  { title: 'GitHub Actions', url: 'https://github.com/features/actions', visitedAt: NOW - 86400000, visitCount: 2 },
  { title: 'Example', url: 'https://example.com/', visitedAt: NOW, visitCount: 1 },
];
const bookmarks = [
  { title: 'ギター教室', url: 'https://guitar.example.jp/', createdAt: NOW },
];

test('ホスト前方一致が上位に来て、無関係は出ない', () => {
  const out = suggest('git', { history, bookmarks, now: NOW });
  assert.equal(out[0].url, 'https://github.com/');
  assert.ok(!out.some((s) => s.url.includes('example.com')));
});

test('タイトルでも当たる', () => {
  const out = suggest('ギター', { history, bookmarks, now: NOW });
  assert.equal(out.length, 1);
  assert.equal(out[0].source, 'bookmark');
});

test('シークレットでは履歴を出さずブックマークだけ', () => {
  const out = suggest('git', { history, bookmarks, incognito: true, now: NOW });
  assert.ok(out.every((s) => s.source === 'bookmark'));
  assert.ok(!out.some((s) => s.url === 'https://github.com/'));
});

test('設定オフでは一切出さない', () => {
  assert.deepEqual(suggest('git', { history, bookmarks, enabled: false, now: NOW }), []);
});

test('空入力では出さない', () => {
  assert.deepEqual(suggest('  ', { history, bookmarks, now: NOW }), []);
});

test('同じURLは1件にまとまり、上限件数まで', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({
    title: `site ${i}`, url: `https://site${i}.example.com/`, visitedAt: NOW - i, visitCount: 1,
  }));
  const out = suggest('site', {
    history: [...many, many[0]],
    bookmarks: [many[0]],
    now: NOW,
  });
  assert.equal(out.length, 8);
  assert.equal(new Set(out.map((s) => s.url)).size, out.length);
});

test('faviconは保存値優先、なければ /favicon.ico', () => {
  const out = suggest('example', {
    history: [{ title: 'x', url: 'https://example.com/a', visitedAt: NOW, favicon: 'https://example.com/i.png' }],
    bookmarks: [],
    now: NOW,
  });
  assert.equal(out[0].favicon, 'https://example.com/i.png');
  const out2 = suggest('git', { history, bookmarks: [], now: NOW });
  assert.equal(out2[0].favicon, 'https://github.com/favicon.ico');
});
