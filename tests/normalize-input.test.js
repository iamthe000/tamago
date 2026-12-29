'use strict';
// main.js の normalizeInput（アドレスバー判定）だけを取り出して検証する。
// 実行: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const engines = source.slice(
  source.indexOf('const SEARCH_ENGINES'),
  source.indexOf('const DEFAULT_SETTINGS'),
);
const logic = source.slice(
  source.indexOf('// アドレスバー入力'),
  source.indexOf('function resolveInput'),
);
assert.ok(logic.includes('function normalizeInput'), 'normalizeInput が見つからない');

const context = { settings: { searchEngine: 'duckduckgo' }, pathToFileURL };
vm.createContext(context);
vm.runInContext(`${engines}\n${logic}\nthis.normalizeInput = normalizeInput;`, context);
const { normalizeInput } = context;
const search = (text) => `https://duckduckgo.com/?q=${encodeURIComponent(text)}`;

test('複数ラベルのドメインを開ける', () => {
  assert.equal(normalizeInput('www.example.com'), 'https://www.example.com');
  assert.equal(normalizeInput('example.co.jp'), 'https://example.co.jp');
  assert.equal(normalizeInput('www.example.com/path?q=1'), 'https://www.example.com/path?q=1');
  assert.equal(normalizeInput('example.com.'), 'https://example.com.');
  assert.equal(normalizeInput('日本語.jp'), 'https://日本語.jp');
  assert.equal(normalizeInput('例え.テスト'), 'https://例え.テスト');
});

test('ローカル系はhttpで開く', () => {
  assert.equal(normalizeInput('localhost:3000'), 'http://localhost:3000');
  assert.equal(normalizeInput('sub.localhost:3000'), 'http://sub.localhost:3000');
  assert.equal(normalizeInput('foo.local:8080'), 'http://foo.local:8080');
  assert.equal(normalizeInput('my_host:8080'), 'http://my_host:8080');
  assert.equal(normalizeInput('192.168.1.1:8080'), 'http://192.168.1.1:8080');
  assert.equal(normalizeInput('[::1]:8080'), 'http://[::1]:8080');
  assert.equal(normalizeInput('::1'), 'http://[::1]');
  assert.equal(normalizeInput('example.com:8080/path'), 'https://example.com:8080/path');
});

test('検索語・不正なものは検索へ', () => {
  assert.equal(normalizeInput('3.14'), search('3.14'));
  assert.equal(normalizeInput('999.999.999.999'), search('999.999.999.999'));
  assert.equal(normalizeInput('localhost:99999'), search('localhost:99999'));
  assert.equal(normalizeInput('example.com:abc'), search('example.com:abc'));
  assert.equal(normalizeInput('hello world'), search('hello world'));
  assert.equal(normalizeInput('たまご'), search('たまご'));
});

test('スキーム付きはそのまま', () => {
  assert.equal(normalizeInput('https://example.com/'), 'https://example.com/');
  assert.equal(normalizeInput('mailto:a@b.com'), 'mailto:a@b.com');
  assert.equal(normalizeInput('ftp://example.com'), 'ftp://example.com');
  assert.equal(normalizeInput('tamago:///settings'), 'tamago://settings');
  assert.equal(normalizeInput('tamago:settings'), 'tamago://settings');
  assert.equal(normalizeInput(''), null);
});
