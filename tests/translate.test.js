'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  sanitizeTranslateLang,
  chunkTexts,
  joinBatch,
  splitBatch,
  parseGtxResponse,
  parseMyMemoryResponse,
  guessSourceLang,
  COLLECT_TEXT_SOURCE,
  applyTranslationsSource,
  RESTORE_TEXT_SOURCE,
} = require('../translate');

test('翻訳先言語は一覧にあるものだけ許可し、既定は日本語', () => {
  assert.equal(sanitizeTranslateLang('en'), 'en');
  assert.equal(sanitizeTranslateLang('zh-CN'), 'zh-CN');
  assert.equal(sanitizeTranslateLang('xx'), 'ja');
  assert.equal(sanitizeTranslateLang(''), 'ja');
  assert.equal(sanitizeTranslateLang(null), 'ja');
});

test('chunkTexts は上限で束ね、元の位置へ戻せる', () => {
  const batches = chunkTexts(['a'.repeat(1000), 'b'.repeat(1000), 'c'], 1800);
  assert.equal(batches.length, 2);
  assert.deepEqual(batches[0].indices, [0]);
  assert.deepEqual(batches[1].indices, [1, 2]);
  assert.deepEqual(chunkTexts([], 1800), []);
});

test('束ねた翻訳結果は区切りで割り戻せる', () => {
  const joined = joinBatch(['Hello', 'World']);
  assert.ok(joined.includes('TAMAGO-SEP'));
  assert.deepEqual(
    splitBatch('こんにちは\n[[TAMAGO-SEP]]\n世界', 2),
    ['こんにちは', '世界'],
  );
  assert.deepEqual(splitBatch('単独', 1), ['単独']);
  assert.equal(splitBatch('区切りが消えた', 2), null);
});

test('gtx応答を解釈できる', () => {
  const parsed = parseGtxResponse([
    [['こんにちは', 'Hello', null, null, 1], ['世界', 'world', null, null, 1]],
    null,
    'en',
  ]);
  assert.deepEqual(parsed, { text: 'こんにちは世界', detected: 'en' });
  assert.equal(parseGtxResponse(null), null);
  assert.equal(parseGtxResponse([[]]), null);
});

test('MyMemoryの警告応答は失敗として扱う', () => {
  assert.deepEqual(
    parseMyMemoryResponse({ responseData: { translatedText: 'こんにちは' }, responseStatus: 200 }),
    { text: 'こんにちは' },
  );
  assert.equal(parseMyMemoryResponse({
    responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS' },
    responseStatus: 429,
  }), null);
});

test('ページ言語の当たり付け', () => {
  assert.equal(guessSourceLang('en-US', ''), 'en');
  assert.equal(guessSourceLang('zh-Hant', ''), 'zh-TW');
  assert.equal(guessSourceLang('', 'これは日本語です'), 'ja');
  assert.equal(guessSourceLang('', '한국어 텍스트'), 'ko');
  assert.equal(guessSourceLang('', 'Hello world'), 'en');
});

test('ページ側スクリプトは構文として正しい', () => {
  // eslint-disable-next-line no-new-func
  new Function(COLLECT_TEXT_SOURCE);
  // eslint-disable-next-line no-new-func
  new Function(applyTranslationsSource(['訳文', null]));
  // eslint-disable-next-line no-new-func
  new Function(RESTORE_TEXT_SOURCE);
});
