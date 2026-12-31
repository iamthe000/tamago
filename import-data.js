// import-data.js: ブックマークHTML／パスワードCSVの解析（純粋関数）。
// Chrome・Edge・Firefox等のエクスポート形式を想定する。依存なし。

function decodeEntities(text) {
  return String(text || '')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, n) => {
      const code = parseInt(n, 16);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/gi, '&');
}

// Netscape Bookmark File形式（Chrome/Firefoxのブックマークエクスポート）。
// <A HREF="..." ADD_DATE="...">タイトル</A> を拾う。フォルダ構造は保持しない。
function parseBookmarksHtml(html) {
  const text = String(html || '');
  const out = [];
  const re = /<a\s+[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = re.exec(text)) !== null) {
    const url = decodeEntities(match[1] || match[2] || match[3] || '').trim();
    if (!/^(https?|file):/i.test(url)) continue;
    const title = decodeEntities(match[4].replace(/<[^>]*>/g, ''))
      .replace(/\s+/g, ' ')
      .trim();
    out.push({ title: title || url, url });
    if (out.length >= 5000) break;
  }
  return out;
}

// CSVの1行を解析する（引用符・カンマ・改行入りフィールド対応の全体パーサ）
function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const src = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field); field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += ch;
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

// ChromeのパスワードエクスポートCSV: name,url,username,password,note
// Firefox形式（url,username,password,...）や見出しの大小文字の揺れにも寄せる。
function parsePasswordsCsv(text) {
  const rows = parseCsvRows(text);
  if (rows.length < 2) return [];
  const header = rows[0].map((h) => String(h).trim().toLowerCase());
  const col = (names) => {
    for (const name of names) {
      const index = header.indexOf(name);
      if (index >= 0) return index;
    }
    return -1;
  };
  const urlCol = col(['url', 'website', 'site', 'origin']);
  const userCol = col(['username', 'user name', 'user', 'login', 'email']);
  const passCol = col(['password', 'pass']);
  if (urlCol < 0 || passCol < 0) return [];
  const nameCol = col(['name', 'title']);
  const noteCol = col(['note', 'notes', 'comment']);
  const out = [];
  for (const row of rows.slice(1)) {
    const url = String(row[urlCol] || '').trim();
    const password = String(row[passCol] || '');
    if (!/^https?:/i.test(url) || password === '') continue;
    out.push({
      name: nameCol >= 0 ? String(row[nameCol] || '').trim() : '',
      url,
      username: userCol >= 0 ? String(row[userCol] || '').trim() : '',
      password,
      note: noteCol >= 0 ? String(row[noteCol] || '').trim() : '',
    });
    if (out.length >= 5000) break;
  }
  return out;
}

module.exports = { parseBookmarksHtml, parsePasswordsCsv, parseCsvRows, decodeEntities };
