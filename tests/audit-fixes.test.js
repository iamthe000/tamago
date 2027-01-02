'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

test('アイコンは外部ツールなしで512x512 PNGを生成できる', () => {
  const { renderIconPng } = require('../scripts/make-icon');
  const png = renderIconPng();
  assert.deepStrictEqual(
    [...png.subarray(0, 8)],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  );
  assert.strictEqual(png.readUInt32BE(16), 512);
  assert.strictEqual(png.readUInt32BE(20), 512);
});

test('after-buildはbuilder-debug.ymlだけを消す', async () => {
  const afterBuild = require('../scripts/after-build');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tamago-after-build-'));
  fs.writeFileSync(path.join(dir, 'builder-debug.yml'), 'debug');
  fs.writeFileSync(path.join(dir, 'latest.yml'), 'keep');
  await afterBuild({ outDir: dir });
  assert.strictEqual(fs.existsSync(path.join(dir, 'builder-debug.yml')), false);
  assert.strictEqual(fs.existsSync(path.join(dir, 'latest.yml')), true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('全プラットフォームでアイコンが設定され、npm ciで生成される', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.strictEqual(pkg.build.win.icon, 'build/icon.png');
  assert.strictEqual(pkg.build.mac.icon, 'build/icon.png');
  assert.strictEqual(pkg.build.linux.icon, 'build/icon.png');
  assert.match(pkg.scripts.postinstall, /make-icon\.js/);
  assert.strictEqual(pkg.build.afterAllArtifactBuild, 'scripts/after-build.js');
  const gitignore = read('.gitignore');
  assert.match(gitignore, /^\.electron\/$/m);
  assert.match(gitignore, /^build\/icon\.png$/m);
});

test('死んだ設定・IPCが残っていない', () => {
  const main = read('main.js');
  assert.doesNotMatch(main, /crashReports/);
  assert.doesNotMatch(main, /tab:audio-muted/);
  assert.match(main, /!app\.isPackaged && process\.env\.TAMAGO_E2E/);
  const crashReporter = read('crash-reporter.js');
  assert.doesNotMatch(crashReporter, /setEnabled|getSettings/);
  assert.match(crashReporter, /uploadToServer: false/);
});

test('タブ操作は表示中タブ一覧を通る', () => {
  const main = read('main.js');
  assert.match(main, /function visibleTabs\(ctx\)/);
  assert.match(main, /const ids = visibleTabs\(ctx\)\.map/);
  assert.match(main, /for \(const other of visibleTabs\(ctx\)\)/);
  // 保存ダイアログの既定名では予約しない
  assert.doesNotMatch(main, /defaultPath: uniqueDownloadPath\(filename\)/);
  assert.match(main, /reserveChosenPath\(savePath\)/);
});
