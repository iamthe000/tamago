'use strict';

// 内蔵翻訳の純粋ロジックと、ページ側で実行するスクリプト。
// 翻訳そのものは main.js が外部エンドポイント（Google翻訳の
// 無料エンドポイント、失敗時はMyMemory）へ送って行う。
// APIキーは使わない。ページ内容が外部へ送られる旨は設定画面に明記する。

const TRANSLATE_LANGUAGES = [
  { code: 'ja', label: '日本語' },
  { code: 'en', label: '英語' },
  { code: 'zh-CN', label: '中国語（簡体字）' },
  { code: 'zh-TW', label: '中国語（繁体字）' },
  { code: 'ko', label: '韓国語' },
  { code: 'fr', label: 'フランス語' },
  { code: 'de', label: 'ドイツ語' },
  { code: 'es', label: 'スペイン語' },
  { code: 'pt', label: 'ポルトガル語' },
  { code: 'ru', label: 'ロシア語' },
  { code: 'it', label: 'イタリア語' },
  { code: 'id', label: 'インドネシア語' },
  { code: 'vi', label: 'ベトナム語' },
  { code: 'th', label: 'タイ語' },
  { code: 'ar', label: 'アラビア語' },
  { code: 'hi', label: 'ヒンディー語' },
];

function sanitizeTranslateLang(value) {
  const code = typeof value === 'string' ? value.trim() : '';
  return TRANSLATE_LANGUAGES.some((lang) => lang.code === code) ? code : 'ja';
}

function translateLangLabel(code) {
  const found = TRANSLATE_LANGUAGES.find((lang) => lang.code === code);
  return found ? found.label : code;
}

// テキスト一覧を、1リクエストあたりの文字数上限で束ねる。
// 戻り値は { indices, texts } の配列（元の並びへ戻せるように）。
function chunkTexts(texts, maxChars = 1800) {
  const batches = [];
  let current = { indices: [], texts: [], chars: 0 };
  texts.forEach((text, index) => {
    const value = String(text || '');
    if (current.texts.length > 0 && current.chars + value.length > maxChars) {
      batches.push(current);
      current = { indices: [], texts: [], chars: 0 };
    }
    current.indices.push(index);
    current.texts.push(value);
    current.chars += value.length;
  });
  if (current.texts.length > 0) batches.push(current);
  return batches.map(({ indices, texts: batchTexts }) => ({ indices, texts: batchTexts }));
}

// 束ねたテキストを1リクエストで送るための区切り。
// 翻訳結果にそのまま残りやすい、目立つマーカーにする。
const BATCH_SEPARATOR = '\n[[TAMAGO-SEP]]\n';

function joinBatch(texts) {
  return texts.join(BATCH_SEPARATOR);
}

// 翻訳結果を区切りで割り戻す。数が合わなければ null（個別送信へ落とす）。
function splitBatch(translated, count) {
  if (typeof translated !== 'string' || count <= 0) return null;
  if (count === 1) return [translated];
  const parts = translated.split(/\s*\[\[\s*TAMAGO-SEP\s*\]\]\s*/);
  return parts.length === count ? parts : null;
}

// Google翻訳の無料エンドポイント（client=gtx）の応答を解釈する。
// 形: [[["訳文","原文",...],...], null, "検出言語", ...]
function parseGtxResponse(json) {
  if (!Array.isArray(json) || !Array.isArray(json[0])) return null;
  let text = '';
  for (const segment of json[0]) {
    if (Array.isArray(segment) && typeof segment[0] === 'string') text += segment[0];
  }
  if (!text) return null;
  return { text, detected: typeof json[2] === 'string' ? json[2] : '' };
}

function gtxUrl(text, targetLang) {
  const params = new URLSearchParams({
    client: 'gtx',
    sl: 'auto',
    tl: targetLang,
    dt: 't',
    q: text,
  });
  return `https://translate.googleapis.com/translate_a/single?${params}`;
}

// MyMemory（フォールバック）の応答。警告文が返ったら失敗として扱う。
function parseMyMemoryResponse(json) {
  const data = json && typeof json === 'object' ? json.responseData : null;
  const text = data && typeof data.translatedText === 'string' ? data.translatedText : '';
  if (!text || /MYMEMORY WARNING|INVALID|QUERY LENGTH LIMIT/i.test(text)) return null;
  if (Number(json.responseStatus) >= 400) return null;
  return { text };
}

function myMemoryUrl(text, sourceLang, targetLang) {
  const params = new URLSearchParams({
    q: text.slice(0, 450),
    langpair: `${sourceLang || 'en'}|${targetLang}`,
  });
  return `https://api.mymemory.translated.net/get?${params}`;
}

// ページ言語の当たり付け（フォールバック送信元と、翻訳不要判定用）。
// html lang があればそれ、無ければ文字種から推測する。
function guessSourceLang(pageLang, sampleText) {
  const lang = typeof pageLang === 'string' ? pageLang.trim().toLowerCase() : '';
  if (lang) {
    if (lang.startsWith('zh-tw') || lang.startsWith('zh-hk') || lang.startsWith('zh-hant')) return 'zh-TW';
    if (lang.startsWith('zh')) return 'zh-CN';
    const base = lang.split('-')[0];
    if (/^[a-z]{2,3}$/.test(base)) return base;
  }
  const sample = String(sampleText || '').slice(0, 2000);
  if (/[\u3040-\u30ff]/.test(sample)) return 'ja';
  if (/[\uac00-\ud7a3]/.test(sample)) return 'ko';
  if (/[\u4e00-\u9fff]/.test(sample)) return 'zh-CN';
  if (/[\u0400-\u04ff]/.test(sample)) return 'ru';
  if (/[\u0600-\u06ff]/.test(sample)) return 'ar';
  if (/[\u0e00-\u0e7f]/.test(sample)) return 'th';
  if (/[\u0900-\u097f]/.test(sample)) return 'hi';
  return 'en';
}

// ---------- ページ側スクリプト ----------
// executeJavaScript で実行する。CSPの影響を受けない（メインプロセス実行）。

// 表示中のテキストノードを集め、原文を保持して返す。
// コード・入力欄・notranslate 等は触らない。
const COLLECT_TEXT_SOURCE = `(() => {
  const state = window.__tamagoTranslate;
  if (state && state.translated) return { already: true, texts: [], lang: '' };
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT',
    'SELECT', 'OPTION', 'CODE', 'PRE', 'SVG', 'MATH', 'IFRAME', 'CANVAS']);
  const nodes = [];
  const texts = [];
  let totalChars = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (SKIP.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
      if (parent.closest('[translate="no"], .notranslate, [contenteditable="true"]')) {
        return NodeFilter.FILTER_REJECT;
      }
      const text = node.nodeValue || '';
      const trimmed = text.trim();
      if (trimmed.length < 2) return NodeFilter.FILTER_REJECT;
      if (!/\\p{L}/u.test(trimmed)) return NodeFilter.FILTER_REJECT;
      if (!parent.getClientRects().length) return NodeFilter.FILTER_REJECT;
      const style = getComputedStyle(parent);
      if (style.display === 'none' || style.visibility === 'hidden') {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let node;
  while ((node = walker.nextNode())) {
    const trimmed = node.nodeValue.trim();
    if (nodes.length >= 1000 || totalChars + trimmed.length > 80000) break;
    nodes.push({ node, original: node.nodeValue });
    texts.push(trimmed);
    totalChars += trimmed.length;
  }
  window.__tamagoTranslate = { nodes, translated: false };
  return {
    already: false,
    texts,
    lang: document.documentElement.lang || '',
    truncated: Boolean(node),
  };
})()`;

// 集めたノードへ訳文を当てる。前後の空白は原文のものを残す。
function applyTranslationsSource(translations) {
  return `(() => {
    const state = window.__tamagoTranslate;
    if (!state || !Array.isArray(state.nodes)) return 0;
    const translations = ${JSON.stringify(translations)};
    let applied = 0;
    state.nodes.forEach((entry, index) => {
      const translated = translations[index];
      if (typeof translated !== 'string' || !translated) return;
      if (!entry.node.isConnected) return;
      const lead = /^\\s*/.exec(entry.original)[0];
      const trail = /\\s*$/.exec(entry.original)[0];
      entry.node.nodeValue = lead + translated.trim() + trail;
      applied += 1;
    });
    state.translated = applied > 0;
    return applied;
  })()`;
}

// 原文に戻す。
const RESTORE_TEXT_SOURCE = `(() => {
  const state = window.__tamagoTranslate;
  if (!state || !Array.isArray(state.nodes)) return 0;
  let restored = 0;
  for (const entry of state.nodes) {
    if (entry.node.isConnected) {
      entry.node.nodeValue = entry.original;
      restored += 1;
    }
  }
  state.translated = false;
  return restored;
})()`;

module.exports = {
  TRANSLATE_LANGUAGES,
  sanitizeTranslateLang,
  translateLangLabel,
  chunkTexts,
  BATCH_SEPARATOR,
  joinBatch,
  splitBatch,
  parseGtxResponse,
  gtxUrl,
  parseMyMemoryResponse,
  myMemoryUrl,
  guessSourceLang,
  COLLECT_TEXT_SOURCE,
  applyTranslationsSource,
  RESTORE_TEXT_SOURCE,
};
