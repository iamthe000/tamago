'use strict';

// Electron Crashpad の初期化と、GitHub Issues用の匿名化された報告情報。
// GitHubにはPATやminidumpを送らず、ユーザーが内容を確認して投稿する。
const { crashReporter } = require('electron');
const os = require('os');

const ISSUE_URL = 'https://github.com/iamthe000/tamago/issues/new';

function createCrashReporter({ app, getSettings, diag }) {
  let started = false;

  function start() {
    if (started) return;
    started = true;
    try {
      crashReporter.start({
        productName: 'tamago',
        companyName: 'tamago contributors',
        submitURL: 'http://127.0.0.1/',
        uploadToServer: false,
        compress: true,
        extra: {
          appVersion: app.getVersion(),
          platform: process.platform,
          arch: process.arch,
        },
      });
      diag('crash-reporter-started', {
        configured: true,
        enabled: false,
      });
    } catch (error) {
      diag('crash-reporter-start-failed', {
        error: String(error && error.message ? error.message : error).slice(0, 200),
      });
    }
  }

  function setEnabled(enabled) {
    if (!started) start();
    try {
      // GitHub Issues is a user-confirmed handoff, never a background upload.
      crashReporter.setUploadToServer(false);
      return Boolean(enabled);
    } catch (error) {
      diag('crash-reporter-toggle-failed', {
        error: String(error && error.message ? error.message : error).slice(0, 200),
      });
      return false;
    }
  }

  function issueUrl() {
    const last = typeof crashReporter.getLastCrashReport === 'function'
      ? crashReporter.getLastCrashReport()
      : null;
    const reportId = last && last.id ? String(last.id).slice(0, 80) : 'unknown';
    const date = last && last.date ? String(last.date) : new Date().toISOString();
    const title = `[Crash] tamago ${app.getVersion()} (${process.platform})`;
    const body = [
      '## Crash report',
      '',
      '以下の内容を確認してから送信してください。個人情報や閲覧URLは含めないでください。',
      '',
      `- tamago: ${app.getVersion()}`,
      `- Electron: ${process.versions.electron || 'unknown'}`,
      `- OS: ${process.platform} ${os.release()}`,
      `- Architecture: ${process.arch}`,
      `- Report ID: ${reportId}`,
      `- Report date: ${date}`,
      '',
      '### What happened?',
      '<!-- 何をしていたときに起きたかを書いてください -->',
      '',
      '### Additional information',
      '<!-- 再現手順や、必要なら画面に表示されたエラーを書いてください -->',
    ].join('\n');
    return `${ISSUE_URL}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
  }

  return { start, setEnabled, issueUrl, configured: () => true };
}

module.exports = { createCrashReporter };
