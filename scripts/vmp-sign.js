'use strict';
// electron-builder の afterPack フック。
// Prime Video等のDRM動画は、Widevine CDMに加えて本番用VMP署名が無いと
// ライセンスが交付されず再生できない。署名はcastLabs EVS（無料）で行う。
//
// 署名するには環境変数 EVS_ACCOUNT_NAME / EVS_PASSWD が必要
// （CIではGitHub Secretsから渡す。RELEASE.md参照）。
// 未設定の場合は開発用署名のまま素通りする（DRM動画は再生できない）。
// LinuxにはVMPが無いため対象外。
const { spawnSync } = require('child_process');
const fs = require('fs');

function pythonCommand() {
  for (const cmd of ['python3', 'python']) {
    const result = spawnSync(cmd, ['--version'], { stdio: 'ignore', windowsHide: true });
    if (!result.error && result.status === 0) return cmd;
  }
  return null;
}

module.exports = async function vmpSign(context) {
  const platform = context.electronPlatformName;
  if (platform !== 'win32' && platform !== 'darwin') return;

  if (!process.env.EVS_ACCOUNT_NAME || !process.env.EVS_PASSWD) {
    console.warn(
      '[tamago] EVS_ACCOUNT_NAME / EVS_PASSWD が未設定のためVMP署名をスキップします'
      + '（Prime Video等のDRM動画は再生できません。RELEASE.md参照）',
    );
    return;
  }

  const python = pythonCommand();
  if (!python) {
    throw new Error('VMP署名にはPython 3が必要です（castlabs-evs）');
  }

  const runEvs = (args) => spawnSync(
    python,
    ['-m', 'castlabs_evs.vmp', '--no-ask', ...args, context.appOutDir],
    {
      stdio: 'inherit',
      windowsHide: true,
      env: { ...process.env, EVS_NO_ASK: '1' },
    },
  );
  // sign-pkg の既定は streaming 署名。明示しておく
  // （persistent はオフライン再生用で、現行CDMでは非対応）。
  const result = runEvs(['sign-pkg', '--streaming']);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `VMP署名に失敗しました（終了コード ${result.status}）。`
      + 'castlabs-evs がインストールされているか（pip install castlabs-evs）、'
      + 'EVSアカウントの認証が切れていないか確認してください',
    );
  }
  // 署名が本当に効いているか検証し、.sig サイドカーが
  // パッケージ内に残っていることも確認する（無いとCDMが
  // PLATFORM_UNVERIFIED になり、ライセンスが403で弾かれる）。
  const verify = runEvs(['verify-pkg', '--streaming']);
  if (verify.error) throw verify.error;
  if (verify.status !== 0) {
    throw new Error(`VMP署名の検証に失敗しました（終了コード ${verify.status}）`);
  }
  const sigFiles = fs.readdirSync(context.appOutDir)
    .filter((name) => name.endsWith('.sig'));
  if (platform === 'win32' && sigFiles.length === 0) {
    throw new Error('VMP署名ファイル（.sig）がパッケージ内にありません');
  }
  console.log(`[tamago] VMP署名が完了しました（署名ファイル: ${sigFiles.join(', ') || 'なし'}）`);
};
