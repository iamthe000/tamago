'use strict';
// tamago:// の内部ページ。ホスト名でページを切り替える。
// データは preload-internal.js が公開する tamagoAPI 経由で、
// 設定パネルと同じストア（main.js側）を読み書きする。

const route = (location.hostname || '').toLowerCase();
const content = document.getElementById('content');
const titleEl = document.getElementById('page-title');

const TITLES = {
  settings: '設定',
  history: '履歴',
  bookmarks: 'ブックマーク',
  downloads: 'ダウンロード',
  about: 'tamagoについて',
  version: 'tamagoについて',
  error: 'ページを開けませんでした',
};

const INTERNAL_LINKS = [
  ['tamago://settings', '設定'],
  ['tamago://history', '履歴'],
  ['tamago://bookmarks', 'ブックマーク'],
  ['tamago://downloads', 'ダウンロード'],
  ['tamago://newtab', '新しいタブ'],
  ['tamago://typing', 'タイピングゲーム'],
  ['tamago://about', 'tamagoについて'],
];

let state = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function card() {
  const node = el('section', 'card');
  content.appendChild(node);
  return node;
}

function trashIcon() {
  const span = el('span');
  span.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">'
    + '<line x1="6" y1="6" x2="18" y2="18"></line><line x1="18" y1="6" x2="6" y2="18"></line></svg>';
  return span.firstChild;
}

function formatDate(ts) {
  const time = Number(ts);
  if (!Number.isFinite(time) || time <= 0) return '';
  const d = new Date(time);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatBytes(n) {
  const bytes = Number(n);
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

// 保存データの型が壊れていても描画で例外にならないよう文字列化する
function text(value) {
  return value === null || value === undefined ? '' : String(value);
}

function openUrl(url, event) {
  window.tamagoAPI.open(url, Boolean(event && (event.ctrlKey || event.metaKey)));
}

// ---------- 一覧ページ共通 ----------
// 履歴・ブックマーク・ダウンロードで共通の一覧描画。
// 検索欄には data-preserve を付け、再描画時に値とフォーカスを復元する
// （ダウンロード進捗等のデータ更新で入力が消えないように）。
function renderListInto(holder, options) {
  const searchRow = el('div', 'search-row');
  const search = el('input');
  search.type = 'search';
  search.placeholder = options.searchPlaceholder;
  search.autocomplete = 'off';
  search.dataset.preserve = 'list-search';
  searchRow.appendChild(search);
  holder.appendChild(searchRow);
  const list = el('ul', 'item-list');
  holder.appendChild(list);

  function draw() {
    const query = search.value.trim().toLowerCase();
    list.textContent = '';
    const shown = options.items.filter((item) => !query
      || text(item.title).toLowerCase().includes(query)
      || text(item.url || item.filename).toLowerCase().includes(query)
      || text(item.shortcut).toLowerCase().includes(query));
    if (shown.length === 0) {
      list.appendChild(el('li', 'empty', query ? '見つかりませんでした' : options.emptyText));
      return;
    }
    for (const item of shown) {
      const li = el('li');
      const main = el('div', 'item-main');
      main.append(
        el('div', 'item-title', text(item.title || item.filename || item.url)),
        el('div', 'item-url', text(item.url)),
      );
      if (options.itemMeta) {
        const meta = options.itemMeta(item);
        if (meta) main.appendChild(meta);
      }
      if (item.url) {
        main.style.cursor = 'pointer';
        main.title = 'クリックで開く（Ctrl+クリックで新しいタブ）';
        main.addEventListener('click', (event) => {
          // 中のボタン（ファイルを開く／キャンセル等）のクリックで
          // ダウンロード元URLへ遷移しないようにする
          if (event.target.closest('button')) return;
          openUrl(item.url, event);
        });
      }
      li.appendChild(main);
      if (options.itemActions) {
        const actions = options.itemActions(item);
        if (actions) li.appendChild(actions);
      }
      const dateText = formatDate(item.visitedAt || item.createdAt || item.startedAt);
      if (dateText) li.appendChild(el('span', 'item-meta', dateText));
      if (options.onRemove) {
        const button = el('button', 'icon-button');
        button.type = 'button';
        button.title = '削除';
        button.setAttribute('aria-label', '削除');
        button.appendChild(trashIcon());
        button.addEventListener('click', () => options.onRemove(item));
        li.appendChild(button);
      }
      list.appendChild(li);
    }
  }
  search.addEventListener('input', draw);
  draw();
}

function renderListPage(options) {
  content.textContent = '';
  const box = card();
  if (options.note) box.appendChild(el('p', 'note', options.note));
  if (options.actions) {
    const row = el('div', 'actions-row');
    for (const action of options.actions) row.appendChild(action);
    box.appendChild(row);
  }
  renderListInto(box, options);
}

// ---------- 設定 ----------
const THEME_PRESETS = [
  ['tamago', '#f6df9a', '#8a7d4f', '#fbeec0'],
  ['まっちゃ', '#d9ecd2', '#5f7d5a', '#e6f3df'],
  ['さくら', '#f7dbe4', '#9a6a7d', '#fbe9f0'],
  ['そら', '#d3e4f5', '#5a7191', '#e3eefb'],
  ['よる', '#3c3a4a', '#55506e', '#d8d2ec'],
];

let settingsTimer = null;
let pendingSettings = {};
function flushSettings() {
  if (settingsTimer) {
    clearTimeout(settingsTimer);
    settingsTimer = null;
  }
  if (Object.keys(pendingSettings).length === 0) return;
  const toSend = pendingSettings;
  pendingSettings = {};
  window.tamagoAPI.updateSettings(toSend);
}
function updateSettings(partial) {
  // スライダー等で連続送信にならないよう少し間引く（パネルと同じ考え方）。
  // 間引き中に別の項目が変わっても取りこぼさないよう溜めて送る。
  Object.assign(state.settings, partial);
  Object.assign(pendingSettings, partial);
  if (settingsTimer) clearTimeout(settingsTimer);
  settingsTimer = setTimeout(flushSettings, 120);
}
function updateSettingsNow(partial) {
  // 保留中の間引き分も一緒に送る。プリセット適用時に、保留していた
  // 旧色が後から届いて1色だけ上書きする競合を防ぐ（partial が勝つ）。
  Object.assign(state.settings, partial);
  Object.assign(pendingSettings, partial);
  flushSettings();
}
// 間引き中にタブを閉じる・遷移しても最後の変更を取りこぼさない
window.addEventListener('pagehide', flushSettings);

function choiceRow(name, options, current, onChange) {
  const row = el('div', 'choice-row');
  for (const [value, label] of options) {
    const wrap = el('label');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = name;
    radio.value = value;
    radio.checked = value === current;
    radio.addEventListener('change', () => onChange(value));
    wrap.append(radio, el('span', '', label));
    row.appendChild(wrap);
  }
  return row;
}

function rangeRow(label, value, min, max, step, format, onChange) {
  const row = el('div', 'setting-row');
  row.appendChild(el('label', '', label));
  const input = el('input');
  input.type = 'range';
  input.min = min;
  input.max = max;
  input.step = step;
  input.value = value;
  const valueEl = el('span', 'setting-value', format(value));
  input.addEventListener('input', () => {
    valueEl.textContent = format(Number(input.value));
    onChange(Number(input.value));
  });
  input.addEventListener('change', flushSettings);
  row.append(input, valueEl);
  return row;
}

function colorRow(label, value, onChange) {
  const row = el('div', 'setting-row');
  row.appendChild(el('label', '', label));
  const input = el('input');
  input.type = 'color';
  input.value = value;
  input.addEventListener('input', () => onChange(input.value));
  input.addEventListener('change', flushSettings);
  row.appendChild(input);
  return row;
}

function textInput(value, placeholder, onChange) {
  const input = el('input', 'setting-text');
  input.type = 'text';
  input.value = value || '';
  input.placeholder = placeholder;
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.addEventListener('change', () => {
    input.value = input.value.trim();
    onChange(input.value);
  });
  return input;
}

function renderSettings() {
  const s = state.settings;
  content.textContent = '';
  const box = card();

  box.appendChild(el('h2', '', 'テーマ'));
  const presets = el('div', 'choice-row');
  for (const [name, bg, topbar, active] of THEME_PRESETS) {
    const button = el('button', 'pill-button');
    button.type = 'button';
    const swatch = el('span', 'swatch');
    swatch.style.background = bg;
    button.append(swatch, el('span', '', name));
    button.addEventListener('click', () => {
      updateSettingsNow({ bgColor: bg, topbarColor: topbar, activeTabColor: active });
      renderSettings();
    });
    presets.appendChild(button);
  }
  box.appendChild(presets);
  box.appendChild(colorRow('背景色', s.bgColor, (v) => updateSettings({ bgColor: v })));
  box.appendChild(colorRow('上のバーの色', s.topbarColor, (v) => updateSettings({ topbarColor: v })));
  box.appendChild(colorRow('選択中タブの色', s.activeTabColor, (v) => updateSettings({ activeTabColor: v })));

  box.appendChild(el('h2', '', 'サイズ'));
  box.appendChild(rangeRow('サイドバーの幅', s.sidebarWidth, 160, 320, 4,
    (v) => `${v}px`, (v) => updateSettings({ sidebarWidth: v })));
  box.appendChild(rangeRow('タブの高さ', s.tabHeight, 28, 48, 1,
    (v) => `${v}px`, (v) => updateSettings({ tabHeight: v })));
  box.appendChild(rangeRow('タブの文字', s.tabFontSize, 11, 16, 1,
    (v) => `${v}px`, (v) => updateSettings({ tabFontSize: v })));

  box.appendChild(el('h2', '', '検索エンジン'));
  box.appendChild(choiceRow('search-engine',
    [['duckduckgo', 'DuckDuckGo'], ['google', 'Google'], ['bing', 'Bing']],
    s.searchEngine, (v) => updateSettingsNow({ searchEngine: v })));

  box.appendChild(el('h2', '', '起動時'));
  box.appendChild(choiceRow('startup-mode',
    [['restore', '前回のタブ'], ['start', 'スタートページ'], ['url', '指定ページ']],
    s.startupMode, (v) => { updateSettingsNow({ startupMode: v }); renderSettings(); }));
  const startupUrl = textInput(s.startupUrl, '起動時に開くURL',
    (v) => updateSettingsNow({ startupUrl: v }));
  startupUrl.disabled = s.startupMode !== 'url';
  box.appendChild(startupUrl);
  box.appendChild(textInput(s.homeUrl, 'ホームボタンで開くURL（空ならスタートページ）',
    (v) => updateSettingsNow({ homeUrl: v })));

  box.appendChild(el('h2', '', 'タブ休止'));
  box.appendChild(rangeRow('使っていないタブを休ませる', s.tabSleepMinutes, 0, 120, 5,
    (v) => (v === 0 ? '無効' : `${v}分`), (v) => updateSettings({ tabSleepMinutes: v })));
  box.appendChild(el('p', 'note',
    '休んだタブは中身を捨ててメモリを空け、開いたときに読み直します。0分で無効。音が鳴っているタブは休ませません。'));

  box.appendChild(el('h2', '', '最大化'));
  box.appendChild(rangeRow('最大化時の下の余白', s.maximizeBottomMargin, 0, 120, 2,
    (v) => `${v}px`, (v) => updateSettings({ maximizeBottomMargin: v })));
  box.appendChild(el('p', 'note',
    'タスクバーまで覆ってしまう環境（WSLgなど）でだけ効きます。'));

  box.appendChild(el('h2', '', 'ダウンロード'));
  box.appendChild(el('p', 'note', s.downloadDir
    ? `保存先: ${s.downloadDir}`
    : '保存先: ダウンロードフォルダ'));
  const pick = el('button', 'pill-button', 'フォルダを選ぶ');
  pick.type = 'button';
  pick.addEventListener('click', async () => {
    try {
      const dir = await window.tamagoAPI.pickDownloadDir();
      if (!dir) return; // キャンセル時は再描画しない
      state = await window.tamagoAPI.getState();
      renderSettings();
    } catch {
      // 失敗しても表示はそのまま
    }
  });
  box.appendChild(pick);
  const clearDir = el('button', 'pill-button', '既定に戻す');
  clearDir.type = 'button';
  clearDir.addEventListener('click', async () => {
    window.tamagoAPI.clearDownloadDir();
    state = await window.tamagoAPI.getState();
    renderSettings();
  });
  box.appendChild(clearDir);
  const askRow = el('label', 'check-row');
  const ask = el('input');
  ask.type = 'checkbox';
  ask.checked = Boolean(s.downloadAskFilename);
  ask.addEventListener('change', () => updateSettingsNow({ downloadAskFilename: ask.checked }));
  askRow.append(ask, el('span', '', 'ダウンロード時にファイル名を設定できるようにする'));
  box.appendChild(askRow);
  box.appendChild(el('p', 'note',
    'オンにすると、ダウンロード前にダイアログが出てファイル名を編集できます（保存先フォルダの変更も可）。オフなら確認なしで保存します。'));

  box.appendChild(el('h2', '', 'ページ'));
  box.appendChild(rangeRow('ズーム', Math.round(s.defaultZoom * 100), 50, 200, 10,
    (v) => `${v}%`, (v) => updateSettings({ defaultZoom: v / 100 })));
  box.appendChild(rangeRow('文字サイズ', s.fontSize, 12, 20, 1,
    (v) => `${v}px`, (v) => updateSettings({ fontSize: v })));
  box.appendChild(el('p', 'note',
    '文字サイズは新しく開くタブから効きます。設定はすぐに保存され、シークレットウィンドウと共通です（履歴は残りません）。'));

  box.appendChild(el('h2', '', '見た目'));
  const animRow = el('label', 'check-row');
  const anim = el('input');
  anim.type = 'checkbox';
  anim.checked = s.animations !== false;
  anim.addEventListener('change', () => updateSettingsNow({ animations: anim.checked }));
  animRow.append(anim, el('span', '', 'アニメーション'));
  box.appendChild(animRow);
  box.appendChild(el('p', 'note',
    'タブやメニュー、通知ピルが小さく弾む動きを付けます。オフにすると動きは一切出ません（OSの「視差効果を減らす」設定も尊重します）。'));
  const startCollapsedRow = el('label', 'check-row');
  const startCollapsed = el('input');
  startCollapsed.type = 'checkbox';
  startCollapsed.checked = Boolean(s.startSidebarCollapsed);
  startCollapsed.addEventListener('change', () => {
    updateSettingsNow({ startSidebarCollapsed: startCollapsed.checked });
  });
  startCollapsedRow.append(startCollapsed, el('span', '', '起動時にタブを折りたたむ'));
  box.appendChild(startCollapsedRow);
  box.appendChild(el('p', 'note',
    'オンにすると、新しいウィンドウを開いたときから縦タブがアイコン列に折りたたまれた状態で始まります。手動で開閉してもこの設定は変わりません。'));
  const audioIndicatorRow = el('label', 'check-row');
  const audioIndicator = el('input');
  audioIndicator.type = 'checkbox';
  audioIndicator.checked = Boolean(s.showTabAudioIndicator);
  audioIndicator.addEventListener('change', () => {
    updateSettingsNow({ showTabAudioIndicator: audioIndicator.checked });
  });
  audioIndicatorRow.append(audioIndicator,
    el('span', '', 'タブ右側にミュート／音声マークを表示'));
  box.appendChild(audioIndicatorRow);
  const pinIndicatorRow = el('label', 'check-row');
  const pinIndicator = el('input');
  pinIndicator.type = 'checkbox';
  pinIndicator.checked = Boolean(s.showTabPinIndicator);
  pinIndicator.addEventListener('change', () => {
    updateSettingsNow({ showTabPinIndicator: pinIndicator.checked });
  });
  pinIndicatorRow.append(pinIndicator,
    el('span', '', 'タブ右側にピン留めマークを表示'));
  box.appendChild(pinIndicatorRow);
  box.appendChild(el('p', 'note',
    'オフでも右クリックメニューからミュート・ピン留めを操作できます。'));

  box.appendChild(el('h2', '', 'アドレスバー'));
  const suggestRow = el('label', 'check-row');
  const suggest = el('input');
  suggest.type = 'checkbox';
  suggest.checked = s.addressSuggest !== false;
  suggest.addEventListener('change', () => updateSettingsNow({ addressSuggest: suggest.checked }));
  suggestRow.append(suggest, el('span', '', 'URL入力の補完候補を表示する'));
  box.appendChild(suggestRow);
  box.appendChild(el('p', 'note',
    '履歴とブックマークから候補を出します。シークレットウィンドウでは履歴候補は出しません。オフにすると候補は一切出ません。'));

  box.appendChild(el('h2', '', '拡張機能'));
  box.appendChild(el('p', 'note',
    'Chrome拡張は、展開済みフォルダ（manifest.jsonのあるフォルダ）を選んで読み込むか、'
    + 'Chromeウェブストアの詳細ページに出る判定バッジの「tamagoに追加」から追加できます'
    + '（ストアの通常のインストールボタンでは追加できません）。対応APIはElectron標準＋'
    + 'electron-chrome-extensionsによる補完（tabs、windows、contextMenus、action、cookies、notifications等。Manifest V3にも対応）ですが、'
    + 'Chrome完全互換ではなく、動かない拡張もあります。'
    + '一覧で「バーに固定」した拡張はトップバー右側にアイコンが出て、'
    + 'クリックでポップアップが小窓表示されます。未読数などのバッジ表示は未対応です。'));
  const pickExt = el('button', 'pill-button', 'フォルダを選んで追加');
  pickExt.type = 'button';
  pickExt.addEventListener('click', async () => {
    try {
      await window.tamagoAPI.pickExtension();
      state = await window.tamagoAPI.getState();
      renderSettings();
    } catch { /* 失敗時はトースト側で知らせる */ }
  });
  box.appendChild(pickExt);
  const extIncognitoRow = el('label', 'check-row');
  const extIncognito = el('input');
  extIncognito.type = 'checkbox';
  extIncognito.checked = Boolean(s.extensionsInIncognito);
  extIncognito.addEventListener('change', () => {
    updateSettingsNow({ extensionsInIncognito: extIncognito.checked });
  });
  extIncognitoRow.append(extIncognito, el('span', '', 'シークレットでも拡張を有効にする'));
  box.appendChild(extIncognitoRow);
  box.appendChild(el('p', 'note',
    '拡張は閲覧内容を見られるため、既定ではシークレットウィンドウでは無効です。'));
  const badgeRow = el('label', 'check-row');
  const badge = el('input');
  badge.type = 'checkbox';
  badge.checked = s.webstoreBadge !== false;
  badge.addEventListener('change', () => {
    updateSettingsNow({ webstoreBadge: badge.checked });
  });
  badgeRow.append(badge, el('span', '', 'Chromeウェブストアで対応判定バッジを表示する'));
  box.appendChild(badgeRow);
  box.appendChild(el('p', 'note',
    '拡張の詳細ページに「tamagoで動きそう／一部制限あり／難しそう」の推定バッジを'
    + '重ねて出し、そこから追加もできます。シークレットでは出しません。'));
  const extList = el('ul', 'item-list');
  const extEntries = Array.isArray(state.extensions) ? state.extensions : [];
  if (extEntries.length === 0) {
    extList.appendChild(el('li', 'empty', 'まだ何もありません'));
  }
  for (const ext of extEntries) {
    const li = el('li');
    const main = el('div', 'item-main');
    main.append(
      el('div', 'item-title', ext.version ? `${ext.name} ${ext.version}` : ext.name),
      el('div', 'item-url', ext.error ? `読み込みエラー: ${ext.error}` : ext.path),
    );
    if (ext.popup && ext.enabled) {
      const popupButton = el('button', 'pill-button', 'ポップアップを開く');
      popupButton.type = 'button';
      popupButton.addEventListener('click', () => {
        window.tamagoAPI.openExtensionPopup(ext.path);
      });
      main.appendChild(popupButton);
    }
    const pinRow = el('label', 'check-row');
    const pinToggle = el('input');
    pinToggle.type = 'checkbox';
    pinToggle.checked = Boolean(ext.pinned);
    pinToggle.setAttribute('aria-label', `${ext.name}をバーに固定する`);
    pinToggle.addEventListener('change', () => {
      window.tamagoAPI.setExtensionPinned(ext.path, pinToggle.checked);
    });
    pinRow.append(pinToggle, el('span', '', 'バーに固定'));
    main.appendChild(pinRow);
    const toggle = el('input');
    toggle.type = 'checkbox';
    toggle.checked = Boolean(ext.enabled);
    toggle.title = ext.enabled ? '無効にする' : '有効にする';
    toggle.setAttribute('aria-label', `${ext.name}を有効にする`);
    toggle.addEventListener('change', () => {
      window.tamagoAPI.setExtensionEnabled(ext.path, toggle.checked);
    });
    const remove = el('button', 'icon-button');
    remove.type = 'button';
    remove.title = '削除';
    remove.setAttribute('aria-label', '削除');
    remove.appendChild(trashIcon());
    remove.addEventListener('click', () => {
      window.tamagoAPI.removeExtension(ext.path);
    });
    li.append(main, toggle, remove);
    extList.appendChild(li);
  }
  box.appendChild(extList);

  box.appendChild(el('h2', '', '翻訳'));
  const langRow = el('div', 'row');
  langRow.appendChild(el('label', '', '翻訳先の言語'));
  const langSelect = el('select');
  const languages = [
    ['ja', '日本語'], ['en', '英語'], ['zh-CN', '中国語（簡体字）'],
    ['zh-TW', '中国語（繁体字）'], ['ko', '韓国語'], ['fr', 'フランス語'],
    ['de', 'ドイツ語'], ['es', 'スペイン語'], ['pt', 'ポルトガル語'],
    ['ru', 'ロシア語'], ['it', 'イタリア語'], ['id', 'インドネシア語'],
    ['vi', 'ベトナム語'], ['th', 'タイ語'], ['ar', 'アラビア語'],
    ['hi', 'ヒンディー語'],
  ];
  for (const [code, label] of languages) {
    const option = el('option', '', label);
    option.value = code;
    langSelect.appendChild(option);
  }
  langSelect.value = s.translateLang || 'ja';
  langSelect.addEventListener('change', () => {
    updateSettingsNow({ translateLang: langSelect.value });
  });
  langRow.appendChild(langSelect);
  box.appendChild(langRow);
  box.appendChild(el('p', 'note',
    'トップバーの翻訳ボタンでページ全体を、選択テキストの右クリックで'
    + '選択部分を翻訳できます。翻訳のために、ページや選択したテキストの'
    + '内容が外部（Google翻訳、失敗時はMyMemory）へ送られます。'
    + 'シークレットでも使えますが、内容が外部へ送られる点は同じです。'));

  box.appendChild(el('h2', '', 'インポート'));
  const importResult = el('p', 'note', '');
  importResult.hidden = true;
  const importBookmarksButton = el('button', 'pill-button', 'ブックマークHTMLを取り込む');
  importBookmarksButton.type = 'button';
  importBookmarksButton.addEventListener('click', async () => {
    const result = await window.tamagoAPI.importBookmarks().catch(() => null);
    state = await window.tamagoAPI.getState();
    renderSettings();
    // 再描画で結果表示が消えるため、描画後に同じ文言を出す
    const note = document.getElementById('import-result');
    if (note && result && !result.cancelled) {
      note.hidden = false;
      note.textContent = result.ok
        ? `ブックマークを${result.added}件追加しました（${result.skipped}件スキップ）`
        : 'ブックマークを取り込めませんでした';
    }
  });
  box.appendChild(importBookmarksButton);
  const importPasswordsButton = el('button', 'pill-button', 'パスワードCSVを取り込む');
  importPasswordsButton.type = 'button';
  importPasswordsButton.addEventListener('click', async () => {
    const result = await window.tamagoAPI.importPasswords().catch(() => null);
    state = await window.tamagoAPI.getState();
    renderSettings();
    const note = document.getElementById('import-result');
    if (note && result && !result.cancelled) {
      note.hidden = false;
      note.textContent = result.ok
        ? `パスワードを${result.added}件追加しました（${result.skipped}件スキップ）`
        : 'パスワードを取り込めませんでした';
    }
  });
  box.appendChild(importPasswordsButton);
  box.appendChild(el('p', 'note',
    'Chrome等のブックマークエクスポート（HTML）とパスワードエクスポート（CSV）を'
    + '取り込めます。重複はスキップします。パスワードはOSの暗号化で保存し、'
    + '平文では保存しません。ログイン画面では右クリックから入力できます'
    + '（シークレットでは出しません）。'));
  importResult.id = 'import-result';
  box.appendChild(importResult);
  const passwordList = el('ul', 'item-list');
  const passwordEntries = Array.isArray(state.passwords) ? state.passwords : [];
  if (passwordEntries.length === 0) {
    passwordList.appendChild(el('li', 'empty', '保存したパスワードはありません'));
  }
  for (const entry of passwordEntries) {
    const li = el('li');
    const main = el('div', 'item-main');
    main.append(
      el('div', 'item-title', entry.name || entry.url),
      el('div', 'item-url', entry.username ? `${entry.username} / ${entry.url}` : entry.url),
    );
    const remove = el('button', 'icon-button');
    remove.type = 'button';
    remove.title = '削除';
    remove.setAttribute('aria-label', '削除');
    remove.appendChild(trashIcon());
    remove.addEventListener('click', () => {
      window.tamagoAPI.removePassword(entry.id);
    });
    li.append(main, remove);
    passwordList.appendChild(li);
  }
  box.appendChild(passwordList);

  box.appendChild(el('h2', '', 'リーダーモード'));
  const readerVerticalRow = el('label', 'check-row');
  const readerVertical = el('input');
  readerVertical.type = 'checkbox';
  readerVertical.checked = Boolean(s.readerVertical);
  readerVertical.addEventListener('change', () => {
    updateSettingsNow({ readerVertical: readerVertical.checked });
  });
  readerVerticalRow.append(readerVertical, el('span', '', '縦書きで表示する'));
  box.appendChild(readerVerticalRow);
  const readerThemeRow = el('div', 'row');
  readerThemeRow.appendChild(el('label', '', '明暗'));
  const readerThemeSelect = el('select');
  for (const [value, label] of [['auto', 'テーマに合わせる'], ['light', '明るい'], ['dark', '暗い']]) {
    const option = el('option', '', label);
    option.value = value;
    readerThemeSelect.appendChild(option);
  }
  readerThemeSelect.value = s.readerTheme || 'auto';
  readerThemeSelect.addEventListener('change', () => {
    updateSettingsNow({ readerTheme: readerThemeSelect.value });
  });
  readerThemeRow.appendChild(readerThemeSelect);
  box.appendChild(readerThemeRow);
  box.appendChild(el('p', 'note',
    'トップバーの本のボタンか右クリックから、本文だけを読みやすく表示します。'
    + 'リーダー画面でも縦書きと明暗を切り替えられます。'));

  box.appendChild(el('h2', '', 'アプリ（PWA）'));
  box.appendChild(el('p', 'note',
    'アプリとして追加できるサイトでは、トップバーに「＋」のボタンが出ます。'
    + '追加するとデスクトップ／スタートメニューにショートカットを作り、'
    + 'タブバーの無い専用ウィンドウで開きます。削除するとショートカットも消えます。'
    + 'シークレットウィンドウでは追加できません。'));
  const pwaList = el('ul', 'item-list');
  const pwaEntries = Array.isArray(state.pwaApps) ? state.pwaApps : [];
  if (pwaEntries.length === 0) {
    pwaList.appendChild(el('li', 'empty', '追加したアプリはありません'));
  }
  for (const entry of pwaEntries) {
    const li = el('li');
    const main = el('div', 'item-main');
    main.append(
      el('div', 'item-title', entry.name),
      el('div', 'item-url', entry.startUrl),
    );
    const openButton = el('button', 'pill-button', '開く');
    openButton.type = 'button';
    openButton.addEventListener('click', () => {
      window.tamagoAPI.openPwaApp(entry.id);
    });
    main.appendChild(openButton);
    const remove = el('button', 'icon-button');
    remove.type = 'button';
    remove.title = '削除';
    remove.setAttribute('aria-label', '削除');
    remove.appendChild(trashIcon());
    remove.addEventListener('click', () => {
      window.tamagoAPI.removePwaApp(entry.id);
    });
    li.append(main, remove);
    pwaList.appendChild(li);
  }
  box.appendChild(pwaList);

  box.appendChild(el('h2', '', 'アップデート'));
  const autoRow = el('label', 'check-row');
  const auto = el('input');
  auto.type = 'checkbox';
  auto.checked = s.autoUpdateCheck !== false;
  auto.addEventListener('change', () => updateSettingsNow({ autoUpdateCheck: auto.checked }));
  autoRow.append(auto, el('span', '', '自動でアップデートを確認する'));
  box.appendChild(autoRow);
  box.appendChild(el('p', 'note',
    'インストーラー版だけの機能です。新版は自動でダウンロードし、再起動はボタンを押したときだけ行います。状態の確認と手動チェックは tamago://about から。'));

  box.appendChild(el('h2', '', 'クラッシュ報告'));
  const crashIssue = el('button', 'pill-button', 'GitHub Issueを作成する');
  crashIssue.type = 'button';
  crashIssue.addEventListener('click', () => {
    window.tamagoAPI.openCrashIssue();
  });
  box.appendChild(crashIssue);
  box.appendChild(el('p', 'note',
    '匿名情報だけを入力済みのGitHub Issue画面へ引き継ぎます。閲覧URLやクラッシュダンプは自動送信せず、投稿前に内容を編集できます。'));

  box.appendChild(el('h2', '', '初期化'));
  const reset = el('button', 'pill-button', '設定を初期化する');
  reset.type = 'button';
  reset.addEventListener('click', async () => {
    if (settingsTimer) {
      clearTimeout(settingsTimer);
      settingsTimer = null;
      pendingSettings = {};
    }
    try {
      const done = await window.tamagoAPI.resetSettings();
      if (!done) return; // キャンセル時は再描画しない
      state = await window.tamagoAPI.getState();
      renderSettings();
    } catch {
      // 失敗しても表示はそのまま
    }
  });
  box.appendChild(reset);
  box.appendChild(el('p', 'note',
    'テーマ・サイズ・検索エンジン・タブ休止・余白・ダウンロード先・ズームなどをすべて既定値に戻します。ブックマーク・履歴・ダウンロード記録・開いているタブは消えません。'));
}

// ---------- 各ページ ----------
function renderHistory() {
  if (state.incognito) {
    content.textContent = '';
    const box = card();
    box.appendChild(el('p', 'note', 'シークレットモードでは履歴を記録しません。'));
    return;
  }
  const clear = el('button', 'pill-button', '履歴をすべて消す');
  clear.type = 'button';
  clear.addEventListener('click', () => {
    if (window.confirm('履歴をすべて消しますか？')) window.tamagoAPI.clearHistory();
  });
  renderListPage({
    items: state.history,
    searchPlaceholder: '履歴を検索',
    emptyText: '履歴はまだありません',
    actions: [clear],
    onRemove: (item) => window.tamagoAPI.removeHistory(item.id),
  });
}

// ---------- ブックマークのショートカット割り当て ----------
// 「キーを設定」を押してから押したキーをキャプチャする。検証（重複・
// 既存キーとの衝突・修飾キー必須）は main 側が正で、ここは入力を渡して
// 理由を表示するだけ。キャプチャ中は main 側のショートカット発火を止める
// （割り当て済みキーや Ctrl+T を押した瞬間に遷移しないように）。
let capturingBookmarkId = null;
let shortcutMessageEl = null;

function setShortcutMessage(message) {
  if (!shortcutMessageEl) return;
  shortcutMessageEl.textContent = message || '';
  shortcutMessageEl.hidden = !message;
}

function refreshCaptureButtons() {
  for (const button of content.querySelectorAll('[data-shortcut-for]')) {
    const capturing = Number(button.dataset.shortcutFor) === capturingBookmarkId;
    button.classList.toggle('capturing', capturing);
    if (capturing) button.textContent = 'キーを押してください…';
    else button.textContent = button.dataset.shortcutLabel || 'キーを設定';
  }
}

function startShortcutCapture(id) {
  capturingBookmarkId = id;
  window.tamagoAPI.setBookmarkShortcutCapture(true);
  setShortcutMessage('Ctrl / Alt / Meta のいずれかを含むキーを押してください。Escでキャンセルします。');
  refreshCaptureButtons();
}

function stopShortcutCapture() {
  if (capturingBookmarkId === null) return;
  capturingBookmarkId = null;
  window.tamagoAPI.setBookmarkShortcutCapture(false);
  refreshCaptureButtons();
}

const SHORTCUT_ERROR_MESSAGES = {
  'modifier-required': 'Ctrl / Alt / Meta のいずれかを含むキーを押してください（Shiftだけ・単独キーは設定できません）。',
  'invalid-key': 'そのキーは設定できません。英字・数字・F1〜F12・記号キーで試してください。',
  reserved: 'そのキーは既存のショートカットや編集操作と衝突するため設定できません。',
  duplicate: 'そのキーは別のブックマークに割り当て済みです。',
  'not-found': 'ブックマークが見つかりませんでした。',
  invalid: '設定できませんでした。',
};

document.addEventListener('keydown', async (event) => {
  if (capturingBookmarkId === null || route !== 'bookmarks') return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === 'Escape') {
    stopShortcutCapture();
    setShortcutMessage('');
    return;
  }
  // 修飾キー単独は組み合わせの途中なので待つ
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return;
  if (event.repeat) return;
  const id = capturingBookmarkId;
  let result = null;
  try {
    result = await window.tamagoAPI.setBookmarkShortcut(id, {
      control: event.ctrlKey,
      meta: event.metaKey,
      alt: event.altKey,
      shift: event.shiftKey,
      key: event.key,
      code: event.code,
    });
  } catch {
    result = null;
  }
  if (result && result.ok) {
    stopShortcutCapture();
    setShortcutMessage('');
    // 一覧は data 更新で再描画され、新しいキーが表示される
  } else {
    // 失敗したらキャプチャを続けて、別のキーをそのまま試せるようにする
    const reason = result && result.reason;
    let message = SHORTCUT_ERROR_MESSAGES[reason] || '設定できませんでした。';
    if (reason === 'duplicate' && result.conflictTitle) {
      message = `そのキーは「${result.conflictTitle}」に割り当て済みです。`;
    }
    setShortcutMessage(`${message}別のキーを押すか、Escでキャンセルしてください。`);
  }
}, true);

// キャプチャ中に別の場所をクリックしたらやめる（入力欄へ打てなくならないように）
document.addEventListener('pointerdown', (event) => {
  if (capturingBookmarkId === null) return;
  if (event.target.closest && event.target.closest('.shortcut-controls')) return;
  stopShortcutCapture();
  setShortcutMessage('');
});

// フォーカスを失ったらキャプチャをやめる（抑制が残らないように）
window.addEventListener('blur', () => {
  stopShortcutCapture();
});
window.addEventListener('pagehide', () => {
  stopShortcutCapture();
});

function bookmarkShortcutControls(item) {
  const holder = el('span', 'shortcut-controls');
  const label = item.shortcut || 'キーを設定';
  const button = el('button', 'pill-button shortcut-button', label);
  button.type = 'button';
  button.dataset.shortcutFor = String(item.id);
  button.dataset.shortcutLabel = label;
  button.title = item.shortcut
    ? '押して別のキーに変更'
    : '押してから、割り当てたいキーを押す';
  button.setAttribute('aria-label', item.shortcut
    ? `ショートカット ${item.shortcut} を変更`
    : 'ショートカットを設定');
  if (capturingBookmarkId === item.id) {
    button.classList.add('capturing');
    button.textContent = 'キーを押してください…';
  }
  button.addEventListener('click', () => {
    if (capturingBookmarkId === item.id) {
      stopShortcutCapture();
      setShortcutMessage('');
    } else {
      startShortcutCapture(item.id);
    }
  });
  holder.appendChild(button);
  if (item.shortcut) {
    const clear = el('button', 'pill-button shortcut-clear', '解除');
    clear.type = 'button';
    clear.title = 'ショートカットを解除';
    clear.setAttribute('aria-label', 'ショートカットを解除');
    clear.addEventListener('click', async () => {
      if (capturingBookmarkId === item.id) stopShortcutCapture();
      await window.tamagoAPI.setBookmarkShortcut(item.id, null).catch(() => null);
    });
    holder.appendChild(clear);
  }
  return holder;
}

function renderBookmarks() {
  content.textContent = '';
  const box = card();
  if (state.incognito) {
    box.appendChild(el('p', 'note',
      'ブックマークは通常ウィンドウと共通で、追加・削除はそのまま保存されます。'));
  }
  const form = el('form', 'add-form');
  const titleInput = el('input');
  titleInput.type = 'text';
  titleInput.placeholder = '名前（空ならURL）';
  titleInput.autocomplete = 'off';
  titleInput.dataset.preserve = 'bookmark-title';
  const urlInput = el('input');
  urlInput.type = 'text';
  urlInput.placeholder = 'URL（https://…、tamago://…、単語なら検索）';
  urlInput.autocomplete = 'off';
  urlInput.spellcheck = false;
  urlInput.dataset.preserve = 'bookmark-url';
  const add = el('button', 'pill-button primary', '追加');
  add.type = 'submit';
  form.append(titleInput, urlInput, add);
  const message = el('p', 'note');
  message.hidden = true;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const url = urlInput.value.trim();
    if (!url) return;
    let result = null;
    try {
      result = await window.tamagoAPI.addBookmark(titleInput.value.trim(), url);
    } catch {
      result = null;
    }
    if (result && result.ok) {
      titleInput.value = '';
      urlInput.value = '';
      message.hidden = true;
    } else {
      // 失敗したら入力は残して理由を出す（無言で消えないように）
      message.textContent = result && result.reason === 'duplicate'
        ? 'そのURLはすでにブックマークされています。'
        : 'そのURLは追加できませんでした。';
      message.hidden = false;
    }
  });
  box.append(form, message);
  box.appendChild(el('p', 'note',
    '各ブックマークの「キーを設定」からショートカットを割り当てられます'
    + '（Ctrl / Alt / Meta のいずれか必須、既存ショートカットとは重複不可）。'
    + '通常ウィンドウで押すと今のタブで開きます。シークレットモードでは発火しません。'));
  shortcutMessageEl = el('p', 'note shortcut-message');
  shortcutMessageEl.hidden = true;
  box.appendChild(shortcutMessageEl);
  if (capturingBookmarkId !== null) {
    setShortcutMessage('Ctrl / Alt / Meta のいずれかを含むキーを押してください。Escでキャンセルします。');
  }
  renderListInto(box, {
    items: state.bookmarks,
    searchPlaceholder: 'ブックマークを検索',
    emptyText: 'ブックマークはまだありません',
    itemActions: bookmarkShortcutControls,
    onRemove: (item) => window.tamagoAPI.removeBookmark(item.id),
  });
}

const DOWNLOAD_STATES = {
  progressing: 'ダウンロード中',
  completed: '完了',
  cancelled: 'キャンセル',
  interrupted: '中断',
};

function renderDownloads() {
  const clear = el('button', 'pill-button', '完了したものを消す');
  clear.type = 'button';
  clear.addEventListener('click', () => window.tamagoAPI.clearFinishedDownloads());
  renderListPage({
    items: state.downloads.map((d) => ({ ...d, title: d.filename })),
    searchPlaceholder: 'ダウンロードを検索',
    emptyText: 'ダウンロードはまだありません',
    note: state.incognito ? 'シークレットモードではダウンロード記録は残りません（ファイル自体は保存されます）。' : '',
    actions: [clear],
    itemMeta: (item) => {
      const holder = el('div');
      const label = item.state === 'interrupted' && !item.finished
        ? '中断中'
        : (Object.hasOwn(DOWNLOAD_STATES, item.state)
          ? DOWNLOAD_STATES[item.state]
          : text(item.state));
      const size = item.total
        ? `${formatBytes(item.received)} / ${formatBytes(item.total)}`
        : formatBytes(item.received);
      holder.appendChild(el('div', 'item-url', `${label}　${size}`));
      if (!item.finished && item.total) {
        const bar = el('div', 'progress');
        const fill = el('div');
        fill.style.width = `${Math.min(100, Math.round((item.received / item.total) * 100))}%`;
        bar.appendChild(fill);
        holder.appendChild(bar);
      }
      const buttons = el('div');
      buttons.style.marginTop = '6px';
      buttons.style.display = 'flex';
      buttons.style.gap = '8px';
      if (item.state === 'completed') {
        const openFile = el('button', 'pill-button', 'ファイルを開く');
        openFile.type = 'button';
        openFile.addEventListener('click', () => window.tamagoAPI.openDownloadFile(item.id));
        const openFolder = el('button', 'pill-button', 'フォルダを開く');
        openFolder.type = 'button';
        openFolder.addEventListener('click', () => window.tamagoAPI.openDownloadFolder(item.id));
        buttons.append(openFile, openFolder);
      }
      if (!item.finished) {
        const cancel = el('button', 'pill-button', 'キャンセル');
        cancel.type = 'button';
        cancel.addEventListener('click', () => window.tamagoAPI.cancelDownload(item.id));
        buttons.appendChild(cancel);
      }
      if (buttons.childNodes.length > 0) holder.appendChild(buttons);
      return holder;
    },
  });
}

function renderAbout() {
  content.textContent = '';
  const box = card();
  const versions = state.versions || {};
  const table = el('table', 'versions');
  const rows = [
    ['tamago', versions.tamago || ''],
    ['Electron', versions.electron || ''],
    ['Chromium', versions.chrome || ''],
    ['Node.js', versions.node || ''],
  ];
  for (const [name, value] of rows) {
    const tr = el('tr');
    tr.append(el('td', '', name), el('td', '', value));
    table.appendChild(tr);
  }
  box.appendChild(table);
  box.appendChild(el('p', 'note', '縦タブのシンプルなブラウザ。卵色の背景に、白い角丸パネルとピル型の縦タブ。'));

  box.appendChild(el('h2', '', 'アップデート'));
  const update = state.update || {};
  const updateText = {
    idle: 'まだ確認していません。',
    checking: '更新を確認しています…',
    latest: '最新版です。',
    downloading: `新しいバージョン ${update.version || ''} をダウンロード中… ${update.percent || 0}%`,
    ready: `新しいバージョン ${update.version || ''} の準備ができました。再起動すると更新されます。`,
    storage: `空き容量不足のため、新しいバージョン ${update.version || ''} への更新を保留しています。`
      + `必要 ${formatBytes(update.storageRequiredBytes)} / 空き ${formatBytes(update.storageFreeBytes)}。`
      + '空き容量を確保して「更新を確認」を押すと再開します。',
    error: '更新の確認に失敗しました。ネットワークを確認して、もう一度試してください。',
    unsupported: 'この実行形式（npm版・開発実行）では自動アップデートは使えません。インストーラー版で使えます。',
  }[update.status] || 'まだ確認していません。';
  box.appendChild(el('p', 'note', updateText));
  const updateRow = el('div');
  updateRow.style.display = 'flex';
  updateRow.style.gap = '8px';
  updateRow.style.flexWrap = 'wrap';
  if (update.status === 'ready') {
    const restart = el('button', 'pill-button primary', '再起動して更新');
    restart.type = 'button';
    restart.addEventListener('click', () => window.tamagoAPI.restartToUpdate());
    updateRow.appendChild(restart);
  }
  const check = el('button', 'pill-button', '更新を確認');
  check.type = 'button';
  check.disabled = update.status === 'checking' || update.status === 'downloading';
  check.addEventListener('click', () => window.tamagoAPI.checkForUpdates());
  updateRow.appendChild(check);
  box.appendChild(updateRow);
  const passkey = state.passkey || {};
  box.appendChild(el('h2', '', 'パスキー（WebAuthn）'));
  const passkeyTable = el('table', 'versions');
  for (const [name, value] of [
    ['プラットフォーム', passkey.platform || ''],
    ['対応状況', passkey.status || ''],
  ]) {
    const tr = el('tr');
    tr.append(el('td', '', name), el('td', '', value));
    passkeyTable.appendChild(tr);
  }
  box.appendChild(passkeyTable);
  if (passkey.detail) box.appendChild(el('p', 'note', passkey.detail));
  if (passkey.testUrl) {
    const row = el('div');
    const testButton = el('button', 'pill-button', 'パスキーのテストページを開く');
    testButton.type = 'button';
    testButton.addEventListener('click', (event) => openUrl(passkey.testUrl, event));
    row.appendChild(testButton);
    box.appendChild(row);
    box.appendChild(el('p', 'note', '外部のテストページ（webauthn.io）です。クリックしたときだけ開きます。'));
  }
  box.appendChild(el('h2', '', '内部ページ'));
  box.appendChild(internalLinkList());
}

function internalLinkList() {
  const list = el('ul', 'link-list');
  for (const [url, label] of INTERNAL_LINKS) {
    const li = el('li');
    const link = el('a');
    link.href = url;
    const code = el('code', '', url);
    link.appendChild(code);
    li.append(link, el('span', '', label));
    list.appendChild(li);
  }
  return list;
}

function renderError() {
  content.textContent = '';
  const params = new URLSearchParams(location.search);
  const failedUrl = params.get('url') || '';
  const code = params.get('code') || '';
  const box = card();
  box.appendChild(el('p', 'note',
    'ネットワークに繋がっていないか、アドレスが違うかもしれません。'
    + (/^-?\d+$/.test(code) ? `（エラーコード: ${code}）` : '')));
  if (failedUrl) {
    const urlLine = el('p');
    urlLine.appendChild(el('code', '', failedUrl));
    box.appendChild(urlLine);
  }
  const row = el('div');
  row.style.display = 'flex';
  row.style.gap = '10px';
  row.style.flexWrap = 'wrap';
  if (failedUrl) {
    const retry = el('button', 'pill-button primary', 'もう一度読み込む');
    retry.type = 'button';
    retry.addEventListener('click', () => openUrl(failedUrl, null));
    row.appendChild(retry);
  }
  const game = el('button', 'pill-button', 'タイピングゲームで遊ぶ');
  game.type = 'button';
  game.addEventListener('click', () => openUrl('tamago://typing', null));
  row.appendChild(game);
  box.appendChild(row);
  box.appendChild(el('p', 'note', '待っている間に、卵とタイピングの練習でもどうぞ。'));
}

function renderUnknown() {
  content.textContent = '';
  const box = card();
  box.appendChild(el('p', 'note',
    `tamago://${route} というページはありません。使える内部ページはこちらです。`));
  box.appendChild(internalLinkList());
}

// シェルのテーマ色を内部ページの背景にも反映する。
// シークレットではテーマより暗い色調を優先する。
function applyTheme() {
  const bg = state.incognito
    ? '#4a4230'
    : (/^#[0-9a-f]{6}$/i.test(state.settings.bgColor || '') ? state.settings.bgColor : '#fffdf4');
  const r = parseInt(bg.slice(1, 3), 16);
  const g = parseInt(bg.slice(3, 5), 16);
  const b = parseInt(bg.slice(5, 7), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  document.documentElement.style.setProperty('--tamago-bg', bg);
  document.documentElement.style.setProperty('--tamago-text', luminance < 0.5 ? '#f5f0dd' : '#333');
  document.body.classList.toggle('dark-theme', luminance < 0.45);
}

function render() {
  if (!state) {
    renderInitError();
    return;
  }
  applyTheme();
  document.body.classList.toggle(
    'animations', !state.settings || state.settings.animations !== false,
  );
  // SVGの<g>では hidden プロパティが属性に反映されないため、属性を直接切り替える
  document.getElementById('head-sunglasses').toggleAttribute('hidden', !state.incognito);
  const title = Object.hasOwn(TITLES, route) ? TITLES[route] : 'tamago';
  titleEl.textContent = title;
  document.title = title;
  if (route === 'settings') renderSettings();
  else if (route === 'history') renderHistory();
  else if (route === 'bookmarks') renderBookmarks();
  else if (route === 'downloads') renderDownloads();
  else if (route === 'about' || route === 'version') renderAbout();
  else if (route === 'error') renderError();
  else renderUnknown();
}

function renderInitError() {
  content.textContent = '';
  const box = card();
  box.appendChild(el('p', 'note', 'ページの読み込みに失敗しました。再読み込みしてみてください。'));
  const button = el('button', 'pill-button primary', '再読み込み');
  button.type = 'button';
  button.addEventListener('click', () => location.reload());
  box.appendChild(button);
}

// 再描画で検索語・フォーム入力・フォーカス・スクロールが消えないよう保持する
function captureInputs() {
  const saved = new Map();
  for (const input of content.querySelectorAll('[data-preserve]')) {
    saved.set(input.dataset.preserve, {
      value: input.value,
      focused: document.activeElement === input,
      selectionStart: input.selectionStart,
      selectionEnd: input.selectionEnd,
    });
  }
  return { saved, scrollY: window.scrollY };
}

function restoreInputs(captured) {
  for (const input of content.querySelectorAll('[data-preserve]')) {
    const entry = captured.saved.get(input.dataset.preserve);
    if (!entry) continue;
    if (input.value !== entry.value) {
      input.value = entry.value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (entry.focused) {
      input.focus();
      try {
        input.setSelectionRange(entry.selectionStart, entry.selectionEnd);
      } catch {
        // search入力等で選択範囲を戻せなくてもよい
      }
    }
  }
  window.scrollTo(0, captured.scrollY);
}

// このページの表示に関係するデータだけを取り出す。
// ダウンロード進捗のような無関係な更新で一覧を作り直さないため。
function relevantSlice(s) {
  if (!s) return '';
  const slice = { incognito: s.incognito };
  if (route === 'settings') {
    slice.settings = s.settings;
    slice.extensions = s.extensions;
    slice.passwords = s.passwords;
    slice.pwaApps = s.pwaApps;
  }
  else if (route === 'history') slice.history = s.history;
  else if (route === 'bookmarks') slice.bookmarks = s.bookmarks;
  else if (route === 'downloads') slice.downloads = s.downloads;
  else if (route === 'about' || route === 'version') {
    slice.versions = s.versions;
    slice.passkey = s.passkey;
    slice.update = s.update;
  }
  return JSON.stringify(slice);
}

let lastSlice = null;
function handleData(next) {
  if (!next) return;
  const slice = relevantSlice(next);
  const changed = slice !== lastSlice;
  state = next;
  if (!changed) {
    applyTheme();
    return;
  }
  // 設定ページで入力中（スライダー操作中含む）は再描画で上書きしない。
  // フォーカスが外れた後の更新で表示が追いつく。
  const active = document.activeElement;
  if (route === 'settings' && active && content.contains(active)
    && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)) {
    applyTheme();
    return;
  }
  lastSlice = slice;
  const captured = captureInputs();
  try {
    render();
  } catch {
    renderInitError();
    return;
  }
  restoreInputs(captured);
}

async function init() {
  if (!window.tamagoAPI) {
    content.textContent = '';
    card().appendChild(el('p', 'note', 'このページは tamago の中でのみ開けます。'));
    return;
  }
  // 設定ページで入力中に見送った再描画を、フォーカスが外れたら追いつかせる
  content.addEventListener('focusout', () => {
    setTimeout(() => {
      if (state && relevantSlice(state) !== lastSlice) handleData(state);
    }, 0);
  });
  // 取得と購読の間に更新を取りこぼさないよう、先に購読する
  let received = false;
  window.tamagoAPI.onData((next) => {
    received = true;
    handleData(next);
  });
  let initial = null;
  try {
    initial = await window.tamagoAPI.getState();
  } catch {
    if (!received) renderInitError();
    return;
  }
  if (!initial) {
    if (!received) renderInitError();
    return;
  }
  if (!received) handleData(initial);
}

init();
