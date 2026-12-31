// reader.js: リーダーモードの本文抽出と配色（依存なし）。
// 抽出はページ内で実行するソース文字列として持ち、
// クローンを掃除（スクリプト・フォーム・イベント属性・危険URL除去）してから返す。

const READER_LIGHT = { bg: '#d4c8a9', fg: '#211f1b' };
const READER_DARK = { bg: '#211f1b', fg: '#d4c8a9' };

function readerColors(dark) {
  return dark ? { ...READER_DARK } : { ...READER_LIGHT };
}

// テーマ背景色の明るさでダーク判定（renderer/internal の判定と揃える）
function isDarkColor(hex) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!match) return false;
  const n = parseInt(match[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance < 0.45;
}

// 設定 readerTheme（auto/light/dark）とテーマ・シークレットから実効ダークを決める
function readerIsDark({ readerTheme, bgColor, incognito } = {}) {
  if (readerTheme === 'dark') return true;
  if (readerTheme === 'light') return false;
  if (incognito) return true;
  return isDarkColor(bgColor);
}

const READER_EXTRACT_SOURCE = `(() => {
  const REMOVE = 'script,style,noscript,iframe,object,embed,form,input,button,select,textarea,'
    + 'nav,header,footer,aside,svg,video,audio,canvas,'
    + '[role="navigation"],[role="banner"],[role="contentinfo"],[aria-hidden="true"]';
  const textLen = (node) => (node && node.innerText ? node.innerText.trim().length : 0);
  const candidates = [...document.querySelectorAll('article, main, [role="main"]')];
  let best = null;
  for (const candidate of candidates) {
    if (!best || textLen(candidate) > textLen(best)) best = candidate;
  }
  if (!best || textLen(best) < 200) {
    // article/main が無い・短い場合は、段落を多く含む要素を探す
    let bestScore = 0;
    for (const node of document.querySelectorAll('section, div')) {
      const paragraphs = node.querySelectorAll(':scope > p, :scope > div > p').length;
      const score = paragraphs * 100 + Math.min(textLen(node), 5000);
      if (paragraphs >= 3 && score > bestScore) { bestScore = score; best = node; }
    }
  }
  const source = best && textLen(best) >= 200 ? best : document.body;
  if (!source) return null;
  const clone = source.cloneNode(true);
  for (const node of clone.querySelectorAll(REMOVE)) node.remove();
  const KEEP_ATTRS = new Set(['href', 'src', 'alt', 'title']);
  for (const node of clone.querySelectorAll('*')) {
    for (const attr of [...node.attributes]) {
      if (!KEEP_ATTRS.has(attr.name.toLowerCase())) node.removeAttribute(attr.name);
    }
    if (node.tagName === 'A') {
      const href = node.getAttribute('href') || '';
      let absolute = '';
      try { absolute = new URL(href, location.href).href; } catch { absolute = ''; }
      if (/^(https?|mailto):/i.test(absolute)) node.setAttribute('href', absolute);
      else node.removeAttribute('href');
    }
    if (node.tagName === 'IMG') {
      const src = node.getAttribute('src') || '';
      let absolute = '';
      try { absolute = new URL(src, location.href).href; } catch { absolute = ''; }
      if (/^(https?|data:image\\/(png|jpe?g|gif|webp);)/i.test(absolute)) {
        node.setAttribute('src', absolute);
      } else node.remove();
    }
  }
  const text = (clone.textContent || '').trim();
  if (text.length < 200) return null;
  let html = clone.innerHTML;
  if (html.length > 2000000) html = html.slice(0, 2000000);
  return { title: document.title || '', html, url: location.href };
})()`;

module.exports = { readerColors, isDarkColor, readerIsDark, READER_EXTRACT_SOURCE, READER_LIGHT, READER_DARK };
