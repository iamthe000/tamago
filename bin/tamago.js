#!/usr/bin/env node
// tamago コマンド。Electron 本体を起動してアプリを開く。
// 引数にURLを渡すと、そのページをタブで開く（複数可）。
//   tamago
//   tamago https://example.com
//
// Electron のバイナリが無い場合は、起動前にその場で修復する。
// （新しい Node では Electron の postinstall が展開途中に無言で
//   終了し、バイナリが無いままインストール成功扱いになることがある）
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const appPath = path.join(__dirname, '..');

function platformPath() {
  switch (process.platform) {
    case 'darwin':
      return 'Electron.app/Contents/MacOS/Electron';
    case 'win32':
      return 'electron.exe';
    default:
      return 'electron';
  }
}

function electronDir() {
  return path.dirname(require.resolve('electron/package.json', { paths: [appPath] }));
}

// バイナリが揃っていればそのパス、無ければ null。
// require('electron') はバイナリが無いと例外を投げるので使わない。
function findElectronBinary(dir) {
  if (process.env.ELECTRON_OVERRIDE_DIST_PATH) {
    const override = path.join(process.env.ELECTRON_OVERRIDE_DIST_PATH, platformPath());
    return fs.existsSync(override) ? override : null;
  }
  try {
    const recorded = fs.readFileSync(path.join(dir, 'path.txt'), 'utf8').trim();
    if (!recorded) return null;
    const binary = path.join(dir, 'dist', recorded);
    return fs.existsSync(binary) ? binary : null;
  } catch {
    return null;
  }
}

function run(command, args, stdio = 'inherit') {
  const result = spawnSync(command, args, { stdio, windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} が終了コード ${result.status} で失敗しました`);
  }
}

// OS 標準の展開手段で zip を dist へ展開する。
function extractZip(zipPath, distDir) {
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });
  if (process.platform === 'win32') {
    const quote = (s) => `'${s.replace(/'/g, "''")}'`;
    run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Expand-Archive -LiteralPath ${quote(zipPath)} -DestinationPath ${quote(distDir)} -Force`,
    ]);
  } else if (process.platform === 'darwin') {
    run('ditto', ['-x', '-k', zipPath, distDir]);
  } else {
    try {
      run('unzip', ['-o', '-q', zipPath, '-d', distDir]);
    } catch (err) {
      if (err.code === 'ENOENT') {
        throw new Error('unzip コマンドが見つかりません。unzip をインストールしてから、もう一度 tamago を実行してください');
      }
      throw err;
    }
  }
}

async function downloadAndExtract(dir) {
  const { version } = require(path.join(dir, 'package.json'));
  let checksums;
  try {
    checksums = require(path.join(dir, 'checksums.json'));
  } catch {
    checksums = undefined;
  }
  const getPath = require.resolve('@electron/get', { paths: [dir, appPath] });
  const { downloadArtifact } = require(getPath);
  const zipPath = await downloadArtifact({
    version,
    artifactName: 'electron',
    platform: process.env.npm_config_platform || process.platform,
    arch: process.env.npm_config_arch || process.arch,
    checksums,
  });

  const distDir = path.join(dir, 'dist');
  extractZip(zipPath, distDir);

  // electron の install.js と同じ後始末
  const dtsInDist = path.join(distDir, 'electron.d.ts');
  if (fs.existsSync(dtsInDist)) {
    fs.renameSync(dtsInDist, path.join(dir, 'electron.d.ts'));
  }
  fs.writeFileSync(path.join(dir, 'path.txt'), platformPath());
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(path.join(distDir, platformPath()), 0o755);
    } catch {
      // 展開時に実行権限が付いていれば問題ない
    }
  }
}

// バイナリが無ければ修復して、そのパスを返す。
async function ensureElectronBinary() {
  const dir = electronDir();
  const existing = findElectronBinary(dir);
  if (existing) return existing;

  console.error('tamago: Electron 本体が見つからないので、ダウンロードしています…');

  // まず通常の install.js を試す（中途半端な dist があると
  // 「インストール済み」と誤判定することがあるので、先に消しておく）
  try {
    fs.rmSync(path.join(dir, 'dist'), { recursive: true, force: true });
    fs.rmSync(path.join(dir, 'path.txt'), { force: true });
    run(process.execPath, [path.join(dir, 'install.js')], 'ignore');
  } catch {
    // 次の手段へ
  }
  const afterInstall = findElectronBinary(dir);
  if (afterInstall) return afterInstall;

  // install.js で直らなければ、zip を直接取得して OS 標準の手段で展開する
  await downloadAndExtract(dir);
  const repaired = findElectronBinary(dir);
  if (!repaired) {
    throw new Error('Electron 本体を展開しましたが、バイナリが見つかりませんでした');
  }
  return repaired;
}

async function main() {
  let electronPath;
  try {
    electronPath = await ensureElectronBinary();
  } catch (err) {
    console.error(`tamago: Electron 本体のダウンロードに失敗しました: ${err.message}`);
    console.error('対処の例:');
    console.error('  - ネットワークに接続できる状態で、もう一度 tamago を実行する');
    console.error('  - Node.js を LTS 版（22 系など）に下げる');
    console.error('  - tamago を入れ直す: npm uninstall -g tamago のあと、もう一度インストールする');
    process.exit(1);
  }

  const child = spawn(electronPath, [appPath, ...process.argv.slice(2)], {
    stdio: 'inherit',
    windowsHide: false,
  });

  child.on('error', (err) => {
    console.error(`tamago: Electron を起動できませんでした: ${err.message}`);
    process.exit(1);
  });

  child.on('close', (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code === null ? 0 : code);
  });
}

if (require.main === module) {
  main();
}

module.exports = { ensureElectronBinary, findElectronBinary, platformPath };
