// page-capture.js: スクリーンショット／PDF保存のファイル名とPDF判定。
// 保存先の決定や実際の書き込みは main.js 側（ダウンロード設定に従う）。

function captureBaseName(title, fallback) {
  const cleaned = String(title || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  const base = cleaned || fallback;
  // 長いタイトルでもファイル名として扱いやすい長さに収める
  return Array.from(base).slice(0, 80).join('').trim() || fallback;
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

// スクリーンショットは同じページを何度も撮ることがあるため日時を付ける
function screenshotFilename(title, date = new Date()) {
  const stamp = `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}`
    + `-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
  return `${captureBaseName(title, 'tamago-screenshot')} ${stamp}.png`;
}

function pdfFilename(title) {
  return `${captureBaseName(title, 'tamago-page')}.pdf`;
}

// PDFビューアで開いているページかどうか。拡張子が無いPDF配信
// （J-STAGE の .../_pdf/-char/ja 等）も拾う。検索・ズームの
// ショートカットをビューア側に譲る判定に使う。
function isPdfUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  let pathname = url;
  try {
    pathname = new URL(url).pathname;
  } catch {
    pathname = url.split(/[?#]/)[0];
  }
  return /\.pdf$/i.test(pathname)
    || /\/_pdf(\/|$)/i.test(pathname)
    || /\/pdf\//i.test(pathname);
}

module.exports = { captureBaseName, screenshotFilename, pdfFilename, isPdfUrl };
