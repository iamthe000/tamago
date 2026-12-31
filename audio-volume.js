// タブ音量の正規化。未指定・不正値は既定の1、明示的な0は0のまま。
// 旧バージョンの session.json には volume が無く、undefined が来る。
// それを0にすると復元した全タブが無音になるため、ここで吸収する。
function normalizeVolume(value) {
  if (value === undefined || value === null || value === '') return 1;
  const num = Number(value);
  if (!Number.isFinite(num)) return 1;
  return Math.max(0, Math.min(1, num));
}

module.exports = { normalizeVolume };
