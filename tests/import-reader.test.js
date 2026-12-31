const test = require('node:test');
const assert = require('node:assert/strict');
const { parseBookmarksHtml, parsePasswordsCsv } = require('../import-data');
const { readerColors, readerIsDark, isDarkColor, READER_EXTRACT_SOURCE } = require('../reader');

test('ブックマークHTMLを解析し、危険なスキームを除く', () => {
  const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
    <DL><p>
    <DT><H3>ブックマーク バー</H3>
    <DL><p>
    <DT><A HREF="https://example.com/" ADD_DATE="1700000000">Example &amp; Co</A>
    <DT><A HREF='https://example.jp/path?q=1'>日本語タイトル</A>
    <DT><A HREF="javascript:alert(1)">悪いやつ</A>
    <DT><A HREF="place:folder=1">Firefox内部</A>
    </DL><p></DL>`;
  assert.deepEqual(parseBookmarksHtml(html), [
    { title: 'Example & Co', url: 'https://example.com/' },
    { title: '日本語タイトル', url: 'https://example.jp/path?q=1' },
  ]);
  assert.deepEqual(parseBookmarksHtml(''), []);
  assert.deepEqual(parseBookmarksHtml(null), []);
});

test('Chrome形式のパスワードCSVを解析する', () => {
  const csv = 'name,url,username,password,note\n'
    + 'Example,https://example.com/login,user@example.com,"p@ss,word","メモ ""引用"""\n'
    + 'NoPass,https://example.jp/,someone,,\n'
    + 'Bad,ftp://example.net/,x,secret,\n';
  assert.deepEqual(parsePasswordsCsv(csv), [
    {
      name: 'Example',
      url: 'https://example.com/login',
      username: 'user@example.com',
      password: 'p@ss,word',
      note: 'メモ "引用"',
    },
  ]);
});

test('Firefox形式・BOM付きCSVも解析する', () => {
  const csv = '\uFEFFurl,username,password,httpRealm,formActionOrigin,guid\n'
    + 'https://example.com/,alice,secret,,https://example.com,{abc}\n';
  const rows = parsePasswordsCsv(csv);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].username, 'alice');
  assert.equal(rows[0].password, 'secret');
  assert.deepEqual(parsePasswordsCsv('a,b,c\n1,2,3'), []);
});

test('リーダーの配色は指定値で文字が逆配色', () => {
  assert.deepEqual(readerColors(false), { bg: '#d4c8a9', fg: '#211f1b' });
  assert.deepEqual(readerColors(true), { bg: '#211f1b', fg: '#d4c8a9' });
});

test('リーダーの明暗は設定優先、autoはテーマとシークレットに追従', () => {
  assert.equal(readerIsDark({ readerTheme: 'dark', bgColor: '#f6df9a' }), true);
  assert.equal(readerIsDark({ readerTheme: 'light', bgColor: '#3c3a4a', incognito: true }), false);
  assert.equal(readerIsDark({ readerTheme: 'auto', bgColor: '#3c3a4a' }), true);
  assert.equal(readerIsDark({ readerTheme: 'auto', bgColor: '#f6df9a' }), false);
  assert.equal(readerIsDark({ readerTheme: 'auto', bgColor: '#f6df9a', incognito: true }), true);
  assert.equal(isDarkColor('#3c3a4a'), true);
  assert.equal(isDarkColor('invalid'), false);
});

test('抽出ソースはスクリプト等を除去する形になっている', () => {
  assert.match(READER_EXTRACT_SOURCE, /script,style,noscript,iframe/);
  assert.match(READER_EXTRACT_SOURCE, /KEEP_ATTRS/);
});
