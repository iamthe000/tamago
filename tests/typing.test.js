'use strict';
// pages/typing.js のローマ字判定だけを取り出して検証する。
// 実行: npm test（node --test tests/）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'pages', 'typing.js'), 'utf8');
const logic = source.slice(0, source.indexOf('// ---------- ゲーム ----------'));
assert.ok(logic.includes('function classifyInput'), 'typing.js の判定ロジックが見つからない');

const context = {};
vm.createContext(context);
vm.runInContext(
  `${logic}\nthis.romajiVariants = romajiVariants; this.classifyInput = classifyInput;`,
  context,
);
const { romajiVariants, classifyInput } = context;

// 単語を1文字ずつ打ったときの判定の並びを返す
function typeWord(kana, input) {
  const variants = romajiVariants(kana);
  const results = [];
  let typed = '';
  for (const key of input) {
    const candidate = typed + key;
    const result = classifyInput(variants, candidate);
    results.push(result);
    if (result !== 'miss') typed = candidate;
  }
  return results;
}

function lastResult(kana, input) {
  const results = typeWord(kana, input);
  return results[results.length - 1];
}

test('ん単体は n でも nn でも正解', () => {
  assert.equal(lastResult('ん', 'n'), 'pending'); // n 1回で確定待ち（次打鍵で確定）
  assert.equal(lastResult('ん', 'nn'), 'complete');
});

test('語尾のんは n 1回でも nn でも打ち切れる', () => {
  assert.equal(lastResult('ぱん', 'pan'), 'pending');
  assert.equal(lastResult('ぱん', 'pann'), 'complete');
  assert.equal(lastResult('ほん', 'hon'), 'pending');
  assert.equal(lastResult('ほん', 'honn'), 'complete');
  assert.equal(lastResult('しんぶん', 'shinbun'), 'pending');
  assert.equal(lastResult('しんぶん', 'shinbunn'), 'complete');
  assert.equal(lastResult('しんぶん', 'sinbun'), 'pending');
  assert.equal(lastResult('しんぶん', 'sinnbunn'), 'complete');
});

test('んの後に子音が続く場合は n でも nn でも進める', () => {
  assert.equal(lastResult('かんじ', 'kanji'), 'complete');
  assert.equal(lastResult('かんじ', 'kannji'), 'complete');
  assert.equal(lastResult('でんしゃ', 'densha'), 'complete');
  assert.equal(lastResult('でんしゃ', 'dennsya'), 'complete');
  assert.equal(lastResult('しんぶん', 'shinbu'), 'progress');
  assert.equal(lastResult('しんぶん', 'shinnbu'), 'progress');
});

test('んの後に母音が続く場合も n / nn 両対応', () => {
  assert.equal(lastResult('かんい', 'kani'), 'complete');
  assert.equal(lastResult('かんい', 'kanni'), 'complete');
  assert.equal(lastResult('かんあ', 'kana'), 'complete');
  assert.equal(lastResult('かんあ', 'kanna'), 'complete');
  assert.equal(lastResult('かんい', 'kan'), 'progress'); // まだ確定しない
  assert.equal(lastResult('かんい', 'kann'), 'progress');
});

test('んの後にな行が続く場合も破綻しない', () => {
  assert.equal(lastResult('こんにちは', 'konnichiha'), 'complete');
  assert.equal(lastResult('こんにちは', 'konnnichiha'), 'complete');
  assert.equal(lastResult('こんにちは', 'konnitiha'), 'complete');
  // こにちは（んを落とした打ち方）は認めない
  assert.equal(lastResult('こんにちは', 'koni'), 'miss');
  assert.equal(lastResult('んな', 'nna'), 'complete');
  assert.equal(lastResult('んな', 'nnna'), 'complete');
  assert.equal(lastResult('んな', 'na'), 'miss');
});

test('んの後にや行・わ行が続く場合も n / nn 両対応', () => {
  assert.equal(lastResult('ほんや', 'honya'), 'complete');
  assert.equal(lastResult('ほんや', 'honnya'), 'complete');
  assert.equal(lastResult('しんよう', 'shinyou'), 'complete');
  assert.equal(lastResult('しんよう', 'shinnyou'), 'complete');
});

test('促音との組み合わせ', () => {
  assert.equal(lastResult('がっこう', 'gakkou'), 'complete');
  assert.equal(lastResult('まっちゃ', 'matcha'), 'complete');
  assert.equal(lastResult('まっちゃ', 'maccha'), 'complete');
  assert.equal(lastResult('かんたん', 'kantan'), 'pending');
  assert.equal(lastResult('かんたん', 'kantann'), 'complete');
  assert.equal(lastResult('かんたん', 'kanntan'), 'pending');
});

test('既存のローマ字許容を壊していない', () => {
  assert.equal(lastResult('し', 'shi'), 'complete');
  assert.equal(lastResult('し', 'si'), 'complete');
  assert.equal(lastResult('ち', 'chi'), 'complete');
  assert.equal(lastResult('ち', 'ti'), 'complete');
  assert.equal(lastResult('つ', 'tsu'), 'complete');
  assert.equal(lastResult('つ', 'tu'), 'complete');
  assert.equal(lastResult('ふ', 'fu'), 'complete');
  assert.equal(lastResult('ふ', 'hu'), 'complete');
  assert.equal(lastResult('じ', 'ji'), 'complete');
  assert.equal(lastResult('じ', 'zi'), 'complete');
  assert.equal(lastResult('しゃしん', 'shashin'), 'pending');
  assert.equal(lastResult('しゃしん', 'syasinn'), 'complete');
  assert.equal(lastResult('じてんしゃ', 'jitensha'), 'complete');
  assert.equal(lastResult('じてんしゃ', 'zitennsya'), 'complete');
});

test('途中・ミスの判定', () => {
  assert.equal(lastResult('たまご', 'ta'), 'progress');
  assert.equal(lastResult('たまご', 'tax'), 'miss');
  assert.equal(lastResult('ぱん', 'pax'), 'miss');
  assert.equal(lastResult('ぱん', 'pannn'), 'miss'); // nn より多くは打てない
});
