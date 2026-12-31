'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  sidebarOverlayEligible,
  sidebarLayoutWidth,
  sidebarOverlayBounds,
} = require('../sidebar-overlay');

test('オーバーレイは起動時折りたたみオン＋折りたたみ中の一時展開だけ', () => {
  assert.equal(sidebarOverlayEligible({
    startSidebarCollapsed: true, sidebarCollapsed: true, sidebarHover: true,
  }), true);
  // 設定オフ時は従来通り
  assert.equal(sidebarOverlayEligible({
    startSidebarCollapsed: false, sidebarCollapsed: true, sidebarHover: true,
  }), false);
  // 明示的に展開済み（折りたたみでない）ならオーバーレイにしない
  assert.equal(sidebarOverlayEligible({
    startSidebarCollapsed: true, sidebarCollapsed: false, sidebarHover: true,
  }), false);
  // ホバーしていない格納状態では出さない
  assert.equal(sidebarOverlayEligible({
    startSidebarCollapsed: true, sidebarCollapsed: true, sidebarHover: false,
  }), false);
});

test('オーバーレイ展開中はコンテンツを押し込まない', () => {
  const base = { collapsedWidth: 64, sidebarWidth: 212 };
  // 起動時折りたたみオン＋ホバー: 格納幅のまま（オーバーレイ）
  assert.equal(sidebarLayoutWidth({
    ...base, sidebarCollapsed: true, sidebarHover: true, startSidebarCollapsed: true,
  }), 64);
  // 設定オフ＋ホバー: 従来通り展開幅で押し込む
  assert.equal(sidebarLayoutWidth({
    ...base, sidebarCollapsed: true, sidebarHover: true, startSidebarCollapsed: false,
  }), 212);
  // 明示展開: 展開幅
  assert.equal(sidebarLayoutWidth({
    ...base, sidebarCollapsed: false, sidebarHover: false, startSidebarCollapsed: true,
  }), 212);
  // 格納中: 格納幅
  assert.equal(sidebarLayoutWidth({
    ...base, sidebarCollapsed: true, sidebarHover: false, startSidebarCollapsed: true,
  }), 64);
});

test('オーバーレイ矩形はサイドバー位置＋影の分だけ広い', () => {
  assert.deepEqual(sidebarOverlayBounds({
    windowWidth: 1280, windowHeight: 840, sidebarWidth: 212,
    outerMargin: 14, titlebarHeight: 40,
  }), { x: 14, y: 40, width: 240, height: 786 });
  // 狭いウィンドウでもはみ出さない
  const narrow = sidebarOverlayBounds({
    windowWidth: 200, windowHeight: 300, sidebarWidth: 320,
    outerMargin: 14, titlebarHeight: 40,
  });
  assert.equal(narrow.width, 186);
  assert.equal(narrow.height, 246);
});
