const test = require('node:test');
const assert = require('node:assert/strict');
const {
  captureBaseName,
  screenshotFilename,
  pdfFilename,
  isPdfUrl,
} = require('../page-capture');

test('captureBaseName strips filename-unsafe characters', () => {
  assert.equal(captureBaseName('a/b:c*d?e', 'fallback'), 'a b c d e');
  assert.equal(captureBaseName('  ', 'fallback'), 'fallback');
  assert.equal(captureBaseName('', 'fallback'), 'fallback');
});

test('screenshotFilename includes a timestamp', () => {
  const date = new Date(2027, 0, 2, 3, 4, 5);
  assert.equal(
    screenshotFilename('論文タイトル', date),
    '論文タイトル 20270102-030405.png',
  );
  assert.equal(
    screenshotFilename('', date),
    'tamago-screenshot 20270102-030405.png',
  );
});

test('pdfFilename uses the page title', () => {
  assert.equal(pdfFilename('論文タイトル'), '論文タイトル.pdf');
  assert.equal(pdfFilename(''), 'tamago-page.pdf');
});

test('isPdfUrl detects PDF URLs including J-STAGE style', () => {
  assert.equal(isPdfUrl('https://example.com/paper.pdf'), true);
  assert.equal(isPdfUrl('https://example.com/paper.PDF?download=1'), true);
  assert.equal(
    isPdfUrl('https://www.jstage.jst.go.jp/article/example/1/1/1_1/_pdf/-char/ja'),
    true,
  );
  assert.equal(isPdfUrl('https://example.com/pdf/paper'), true);
  assert.equal(isPdfUrl('https://example.com/article'), false);
  assert.equal(isPdfUrl('https://example.com/search?q=paper.pdf'), false);
  assert.equal(isPdfUrl('tamago://newtab'), false);
  assert.equal(isPdfUrl(''), false);
});
