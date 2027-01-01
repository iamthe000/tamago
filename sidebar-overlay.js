'use strict';

// サイドバーの一時展開をオーバーレイにする条件と寸法。
// 「起動時にタブを折りたたむ」がオンで、折りたたみ状態のまま
// ホバー等で一時的に展開する分だけオーバーレイ表示にする。
// 展開ボタンで明示的に展開した場合は通常のレイアウト組み込み表示。
function sidebarOverlayEligible({ startSidebarCollapsed, sidebarCollapsed, sidebarHover }) {
  return Boolean(startSidebarCollapsed && sidebarCollapsed && sidebarHover);
}

// コンテンツ領域の計算で使うサイドバー幅。
// オーバーレイ展開中はメインコンテンツを押し込まないよう格納幅のまま。
// 設定オフ時のホバー展開は従来通り展開幅で押し込む。
function sidebarLayoutWidth({
  sidebarCollapsed,
  sidebarHover,
  startSidebarCollapsed,
  collapsedWidth,
  sidebarWidth,
}) {
  if (!sidebarCollapsed) return sidebarWidth;
  if (sidebarHover && !startSidebarCollapsed) return sidebarWidth;
  return collapsedWidth;
}

// オーバーレイViewの矩形。サイドバー本体の右に影の分だけ広げる。
function sidebarOverlayBounds({
  windowWidth,
  windowHeight,
  sidebarWidth,
  outerMargin,
  titlebarHeight,
  shadowWidth = 28,
}) {
  return {
    x: outerMargin,
    y: titlebarHeight,
    width: Math.max(0, Math.min(sidebarWidth + shadowWidth, windowWidth - outerMargin)),
    height: Math.max(0, windowHeight - titlebarHeight - outerMargin),
  };
}

// オーバーレイ側で「検索入力中なので閉じない」状態かを調べる式。
// 編集可能な要素にフォーカスがあるときだけ保持する。展開ボタン等の
// ボタンに残ったフォーカスまで保持扱いにすると、明示展開→格納の後に
// ボタンのフォーカスが残り続け、自動で折りたたまれなくなる。
const SIDEBAR_OVERLAY_HOLDING_SCRIPT = '(() => {'
  + ' const el = document.activeElement;'
  + " return Boolean(el && document.getElementById('sidebar')?.contains(el)"
  + " && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable));"
  + ' })()';

module.exports = {
  sidebarOverlayEligible,
  sidebarLayoutWidth,
  sidebarOverlayBounds,
  SIDEBAR_OVERLAY_HOLDING_SCRIPT,
};
