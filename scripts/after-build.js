'use strict';

// electron-builder の afterAllArtifactBuild フック。
// builder-debug.yml はビルド時のデバッグ情報で、Release 資産ではない。
// ワークフローが dist/* をそのまま添付するため、ここで消しておく。

const fs = require('fs');
const path = require('path');

module.exports = async function afterAllArtifactBuild(buildResult) {
  const outDir = buildResult && buildResult.outDir
    ? buildResult.outDir
    : path.join(__dirname, '..', 'dist');
  try {
    fs.unlinkSync(path.join(outDir, 'builder-debug.yml'));
  } catch {
    // 無ければそれでよい
  }
  return [];
};
