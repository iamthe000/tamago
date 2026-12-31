'use strict';
// tamago://typing タイピングゲーム。
// お題は日本語（かな）表示、入力はローマ字。
// し=shi/si、ち=chi/ti、つ=tsu/tu、ふ=fu/hu、じ=ji/zi 等の
// よくある打ち方をどちらも正解にする。
// 「ん」は n 1回でも nn でも正解（語尾の扱いは classifyInput 参照）。

const WORDS = [
  'たまご', 'ぶらうざ', 'たぶ', 'きーぼーど', 'まうす', 'がめん',
  'でんしゃ', 'さくら', 'うみ', 'やま', 'かわ', 'そら', 'ほし', 'つき',
  'あさごはん', 'こーひー', 'おちゃ', 'ぱん', 'りんご', 'みかん',
  'としょかん', 'がっこう', 'せんせい', 'ともだち', 'かぞく',
  'でんき', 'てんき', 'あめ', 'ゆき', 'かぜ', 'はな', 'もり',
  'じてんしゃ', 'ひこうき', 'ふね', 'くるま', 'みち', 'はし',
  'おんがく', 'えいが', 'ほん', 'てがみ', 'しゃしん', 'でんわ',
  'しごと', 'べんきょう', 'しゅくだい', 'しけん', 'もんだい',
  'じかん', 'あした', 'きのう', 'きょう', 'よる', 'ひる',
  'たのしい', 'うれしい', 'おいしい', 'あたたかい', 'すずしい',
  'ちいさい', 'おおきい', 'はやい', 'つよい', 'あかるい',
  'にほんご', 'かんじ', 'ひらがな', 'かたかな', 'ことば',
  'せかい', 'ちきゅう', 'たいよう', 'うちゅう', 'ほしぞら',
  'ぷろぐらむ', 'こーど', 'でーた', 'ふぁいる', 'ねっと',
  'まっちゃ', 'さくらもち', 'たまごやき', 'めだまやき', 'おむらいす',
  'しんぶん', 'ざっし', 'にゅーす', 'てれび', 'らじお',
  'びょういん', 'くすり', 'けんこう', 'うんどう', 'さんぽ',
];

// かな1単位ごとのローマ字候補（先頭が表示用の標準形）
const KANA = {
  'あ': ['a'], 'い': ['i'], 'う': ['u'], 'え': ['e'], 'お': ['o'],
  'か': ['ka'], 'き': ['ki'], 'く': ['ku'], 'け': ['ke'], 'こ': ['ko'],
  'さ': ['sa'], 'し': ['shi', 'si'], 'す': ['su'], 'せ': ['se'], 'そ': ['so'],
  'た': ['ta'], 'ち': ['chi', 'ti'], 'つ': ['tsu', 'tu'], 'て': ['te'], 'と': ['to'],
  'な': ['na'], 'に': ['ni'], 'ぬ': ['nu'], 'ね': ['ne'], 'の': ['no'],
  'は': ['ha'], 'ひ': ['hi'], 'ふ': ['fu', 'hu'], 'へ': ['he'], 'ほ': ['ho'],
  'ま': ['ma'], 'み': ['mi'], 'む': ['mu'], 'め': ['me'], 'も': ['mo'],
  'や': ['ya'], 'ゆ': ['yu'], 'よ': ['yo'],
  'ら': ['ra'], 'り': ['ri'], 'る': ['ru'], 'れ': ['re'], 'ろ': ['ro'],
  'わ': ['wa'], 'を': ['wo'], 'ん': ['n', 'nn'],
  'が': ['ga'], 'ぎ': ['gi'], 'ぐ': ['gu'], 'げ': ['ge'], 'ご': ['go'],
  'ざ': ['za'], 'じ': ['ji', 'zi'], 'ず': ['zu'], 'ぜ': ['ze'], 'ぞ': ['zo'],
  'だ': ['da'], 'ぢ': ['ji', 'di'], 'づ': ['zu', 'du'], 'で': ['de'], 'ど': ['do'],
  'ば': ['ba'], 'び': ['bi'], 'ぶ': ['bu'], 'べ': ['be'], 'ぼ': ['bo'],
  'ぱ': ['pa'], 'ぴ': ['pi'], 'ぷ': ['pu'], 'ぺ': ['pe'], 'ぽ': ['po'],
  'ぁ': ['a'], 'ぃ': ['i'], 'ぅ': ['u'], 'ぇ': ['e'], 'ぉ': ['o'],
  'ゃ': ['ya'], 'ゅ': ['yu'], 'ょ': ['yo'],
  'きゃ': ['kya'], 'きゅ': ['kyu'], 'きょ': ['kyo'],
  'しゃ': ['sha', 'sya'], 'しゅ': ['shu', 'syu'], 'しょ': ['sho', 'syo'],
  'ちゃ': ['cha', 'tya'], 'ちゅ': ['chu', 'tyu'], 'ちょ': ['cho', 'tyo'],
  'にゃ': ['nya'], 'にゅ': ['nyu'], 'にょ': ['nyo'],
  'ひゃ': ['hya'], 'ひゅ': ['hyu'], 'ひょ': ['hyo'],
  'みゃ': ['mya'], 'みゅ': ['myu'], 'みょ': ['myo'],
  'りゃ': ['rya'], 'りゅ': ['ryu'], 'りょ': ['ryo'],
  'ぎゃ': ['gya'], 'ぎゅ': ['gyu'], 'ぎょ': ['gyo'],
  'じゃ': ['ja', 'jya', 'zya'], 'じゅ': ['ju', 'jyu', 'zyu'], 'じょ': ['jo', 'jyo', 'zyo'],
  'ぢゃ': ['ja', 'dya'], 'ぢゅ': ['ju', 'dyu'], 'ぢょ': ['jo', 'dyo'],
  'びゃ': ['bya'], 'びゅ': ['byu'], 'びょ': ['byo'],
  'ぴゃ': ['pya'], 'ぴゅ': ['pyu'], 'ぴょ': ['pyo'],
  'ふぁ': ['fa'], 'ふぃ': ['fi'], 'ふぇ': ['fe'], 'ふぉ': ['fo'],
  'うぃ': ['wi'], 'うぇ': ['we'], 'うぉ': ['wo'],
  'てぃ': ['ti'], 'でぃ': ['di'], 'とぅ': ['tu'], 'どぅ': ['du'],
  'ー': ['-'],
};

// かな文字列を単位に分け、各単位のローマ字候補を返す。
// っ は次の子音を重ねる（っち は tchi / cchi 両対応）。
function kanaUnits(kana) {
  const units = [];
  let i = 0;
  while (i < kana.length) {
    const two = kana.slice(i, i + 2);
    if (KANA[two]) {
      units.push(KANA[two]);
      i += 2;
    } else if (kana[i] === 'っ') {
      const nextTwo = kana.slice(i + 1, i + 3);
      const nextOne = kana[i + 1];
      const nextOptions = KANA[nextTwo] || KANA[nextOne] || [''];
      const doubled = [];
      for (const option of nextOptions) {
        if (option && !'aiueo-'.includes(option[0])) doubled.push(option[0]);
      }
      if (nextOne === 'ち') doubled.push('t'); // matcha 式
      units.push([...new Set(doubled.length ? doubled : ['t'])]);
      i += 1;
    } else if (KANA[kana[i]]) {
      units.push(KANA[kana[i]]);
      i += 1;
    } else {
      i += 1; // 未対応の文字は飛ばす
    }
  }
  return units;
}

// 全ての打ち方の組み合わせ（上限付き）
function romajiVariants(kana) {
  let variants = [''];
  for (const options of kanaUnits(kana)) {
    const next = [];
    for (const prefix of variants) {
      for (const option of options) {
        next.push(prefix + option);
        if (next.length >= 128) break;
      }
      if (next.length >= 128) break;
    }
    variants = next;
  }
  return variants;
}

// 打った文字列の判定。
// 'miss'     : どの打ち方にも合わない
// 'progress' : 打ち方の途中
// 'complete' : 単語を打ち切った
// 'pending'  : 打ち切ったが、語尾の「ん」を nn と打つ余地が残っている。
//              n 1回で確定させると、nn と打つ人の2つ目の n が次単語への
//              ミスになってしまう。逆に nn を必須にすると n 1回の人が
//              次単語へ進めない。なので pending の間は次の1打を見て決める:
//              n なら「ん」の2打目として消費して確定、それ以外の文字なら
//              確定してからその文字を次単語の1打目として扱う。
function classifyInput(variants, candidate) {
  if (!variants.some((v) => v.startsWith(candidate))) return 'miss';
  if (!variants.includes(candidate)) return 'progress';
  if (variants.includes(candidate + 'n')) return 'pending';
  return 'complete';
}

// ---------- ゲーム ----------
const GAME_SECONDS = 60;
const els = {
  time: document.getElementById('stat-time'),
  score: document.getElementById('stat-score'),
  accuracy: document.getElementById('stat-accuracy'),
  wpm: document.getElementById('stat-wpm'),
  best: document.getElementById('stat-best'),
  egg: document.getElementById('egg'),
  wordBox: document.getElementById('word-box'),
  wordJp: document.getElementById('word-jp'),
  wordRomaji: document.getElementById('word-romaji'),
  start: document.getElementById('start-button'),
  note: document.getElementById('game-note'),
  result: document.getElementById('game-result'),
};

let playing = false;
let timerId = null;
let endsAt = 0;
let correctChars = 0;
let missChars = 0;
let completedWords = 0;
let currentWord = '';
let variants = [];
let typed = '';
let pendingComplete = false; // 語尾「ん」の n/nn 判定待ち（classifyInput 参照）
let pendingTimerId = null;
let lastWord = '';
let best = null;
let incognito = false;

function pickWord() {
  let word = WORDS[Math.floor(Math.random() * WORDS.length)];
  if (word === lastWord) word = WORDS[(WORDS.indexOf(word) + 1) % WORDS.length];
  lastWord = word;
  return word;
}

function nextWord() {
  currentWord = pickWord();
  variants = romajiVariants(currentWord);
  typed = '';
  pendingComplete = false;
  renderWord(false);
}

function clearPendingTimer() {
  if (pendingTimerId) clearTimeout(pendingTimerId);
  pendingTimerId = null;
}

function completeWord() {
  clearPendingTimer();
  pendingComplete = false;
  completedWords += 1;
  moveEgg();
  nextWord();
}

function renderWord(missed) {
  els.wordJp.textContent = currentWord;
  // 打った分に一番合う候補を基準に、残りを表示する
  const match = variants.find((v) => v.startsWith(typed)) || variants[0] || '';
  els.wordRomaji.textContent = '';
  const done = document.createElement('span');
  done.className = 'done';
  done.textContent = typed;
  const rest = document.createElement('span');
  if (missed) rest.className = 'miss';
  else if (typed.length < match.length) rest.className = 'current';
  rest.textContent = match.slice(typed.length, typed.length + 1);
  const tail = document.createElement('span');
  tail.textContent = match.slice(typed.length + 1);
  els.wordRomaji.append(done, rest, tail);
}

function renderStats() {
  const total = correctChars + missChars;
  els.score.textContent = String(correctChars);
  els.accuracy.textContent = total ? `${Math.round((correctChars / total) * 100)}%` : '-';
  const elapsed = playing ? Math.max(1, GAME_SECONDS - Math.max(0, (endsAt - Date.now()) / 1000)) : GAME_SECONDS;
  els.wpm.textContent = String(Math.round((correctChars / 5) / (elapsed / 60)));
}

function moveEgg() {
  // 単語を打つたびに少しずつゴールへ。20単語で端まで届く目安
  const ratio = Math.min(1, completedWords / 20);
  els.egg.style.left = `calc(${ratio * 100}% - ${ratio * 52}px)`;
  els.egg.classList.remove('hop');
  void els.egg.getBoundingClientRect(); // アニメーション再始動
  els.egg.classList.add('hop');
}

function startGame() {
  playing = true;
  correctChars = 0;
  missChars = 0;
  completedWords = 0;
  clearPendingTimer();
  pendingComplete = false;
  endsAt = Date.now() + GAME_SECONDS * 1000;
  els.result.hidden = true;
  els.note.hidden = true;
  els.start.textContent = 'やり直す';
  els.egg.style.left = '0';
  nextWord();
  renderStats();
  els.time.textContent = String(GAME_SECONDS);
  if (timerId) clearInterval(timerId);
  timerId = setInterval(() => {
    const remain = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    els.time.textContent = String(remain);
    renderStats();
    if (remain <= 0) finishGame();
  }, 200);
}

function finishGame() {
  playing = false;
  if (timerId) clearInterval(timerId);
  timerId = null;
  clearPendingTimer();
  if (pendingComplete) {
    // 語尾「ん」を n 1回で打ち切った状態で時間切れ。単語は完了扱い
    pendingComplete = false;
    completedWords += 1;
  }
  els.time.textContent = '0';
  renderStats();
  const total = correctChars + missChars;
  const accuracy = total ? Math.round((correctChars / total) * 100) : 0;
  const wpm = Math.round((correctChars / 5) / (GAME_SECONDS / 60));
  els.wordJp.textContent = 'おしまい';
  els.wordRomaji.textContent = '';
  els.start.textContent = 'もう一度';
  els.result.hidden = false;
  els.result.textContent = '';
  const line = document.createElement('div');
  line.textContent = `スコア ${correctChars} 文字 ／ ${completedWords} 単語 ／ 正打率 ${accuracy}% ／ WPM ${wpm}`;
  els.result.appendChild(line);
  if (!incognito && window.tamagoAPI) {
    if (!best || correctChars > best.score) {
      best = { score: correctChars, accuracy, wpm };
      els.best.textContent = String(best.score);
      const bestLine = document.createElement('div');
      bestLine.textContent = 'ベストスコア更新';
      els.result.appendChild(bestLine);
      window.tamagoAPI.saveTypingBest({ score: correctChars, accuracy, wpm });
    }
  }
}

document.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return; // ブラウザのショートカット優先
  if (!playing) {
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      startGame();
    }
    return;
  }
  if (pendingComplete && event.key === 'Enter') {
    event.preventDefault();
    completeWord();
    renderStats();
    return;
  }
  if (event.key.length !== 1) return;
  event.preventDefault();
  const key = event.key.toLowerCase();
  if (pendingComplete) {
    if (key === 'n') {
      // 語尾「ん」の2打目。nn として消費して確定する
      correctChars += 1;
      completeWord();
      renderStats();
      return;
    }
    if (key === ' ') {
      completeWord();
      renderStats();
      return;
    }
    // n 1回で確定し、この文字は次単語の1打目として下で処理する
    completeWord();
  }
  const candidate = typed + key;
  const result = classifyInput(variants, candidate);
  if (result === 'miss') {
    missChars += 1;
    renderWord(true);
    els.wordBox.classList.remove('shake');
    void els.wordBox.getBoundingClientRect();
    els.wordBox.classList.add('shake');
  } else {
    typed = candidate;
    correctChars += 1;
    if (result === 'complete') {
      completeWord();
    } else {
      pendingComplete = result === 'pending';
      renderWord(false);
      if (pendingComplete) {
        // 次の打鍵が無ければ少し待って n 1回で確定する
        clearPendingTimer();
        pendingTimerId = setTimeout(() => {
          pendingTimerId = null;
          if (playing && pendingComplete) {
            completeWord();
            renderStats();
          }
        }, 400);
      }
    }
  }
  renderStats();
});

els.start.addEventListener('click', () => {
  startGame();
  els.start.blur(); // スペースキーでボタンが再押下されないように
});

// シェルのテーマ色を背景に反映する。シークレットは暗い色調を優先。
function applyTheme(state) {
  if (!state) return;
  const bg = state.incognito
    ? '#4a4230'
    : (/^#[0-9a-f]{6}$/i.test((state.settings || {}).bgColor || '')
      ? state.settings.bgColor
      : '#fffdf4');
  const r = parseInt(bg.slice(1, 3), 16);
  const g = parseInt(bg.slice(3, 5), 16);
  const b = parseInt(bg.slice(5, 7), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  document.documentElement.style.setProperty('--tamago-bg', bg);
  document.documentElement.style.setProperty('--tamago-text', luminance < 0.5 ? '#f5f0dd' : '#333');
  document.body.classList.toggle('dark-theme', luminance < 0.45);
}

async function init() {
  if (!window.tamagoAPI) return;
  window.tamagoAPI.onData(applyTheme);
  try {
    const state = await window.tamagoAPI.getState();
    applyTheme(state);
    document.body.classList.toggle(
      'animations', !state.settings || state.settings.animations !== false,
    );
    incognito = Boolean(state.incognito);
    if (incognito) {
      // SVGの<g>では hidden プロパティが属性に反映されないため、属性を直接外す
      document.getElementById('head-sunglasses').removeAttribute('hidden');
      document.getElementById('egg-sunglasses').removeAttribute('hidden');
      document.getElementById('stat-best-wrap').hidden = true;
      els.note.textContent = 'シークレットモードです。ベストスコアは保存されません。60秒で何文字打てるかな。';
    } else if (state.typingBest) {
      best = state.typingBest;
      els.best.textContent = String(best.score);
    }
  } catch {
    // 状態が取れなくてもゲーム自体は遊べる
  }
}

init();
