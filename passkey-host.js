// passkey-host.js: main.js から目的別に切り出したモジュール（挙動は従来通り）。
// main.js 側の状態・関数は deps（host）経由で受け取る。
const fs = require('fs');
const { shimSource: passkeyShimSource } = require('./webauthn-shim');

function createPasskeyHost(deps) {
  const { app } = deps;

  // ---------- パスキー（WebAuthn） ----------
  // ElectronにはWindowsのWebAuthn delegateが無く、権限を許可しても
  // Windows Helloの画面は出ない。そのためWindowsではページ側シム
  // （webauthn-shim.js）で navigator.credentials を横取りし、
  // webauthn.dll を直接呼ぶ（webauthn-win.js）。
  // macOSは app.configureWebAuthn があれば呼ぶ。
  // Linux/WSL2にはネイティブ経路が無いので、そこでは利用できない。
  let winPasskey = null;
  function loadWinPasskey() {
    if (process.platform !== 'win32') return null;
    if (!winPasskey) {
      try { winPasskey = require('./webauthn-win'); } catch { winPasskey = false; }
    }
    return winPasskey || null;
  }
  function winPasskeyAvailable() {
    const mod = loadWinPasskey();
    try { return Boolean(mod && mod.isAvailable()); } catch { return false; }
  }
  function injectPasskeyShim(wc) {
    if (process.platform !== 'win32' || !wc || wc.isDestroyed()) return;
    if (!/^https:/i.test(wc.getURL()) && !/^http:\/\/(localhost|127\.0\.0\.1)([:/]|$)/i.test(wc.getURL())) return;
    wc.executeJavaScript(passkeyShimSource, true).catch(() => { /* 遷移直後等は無視 */ });
  }
  let webAuthnConfigured = false;
  let webAuthnConfigureError = '';

  function electronMajorVersion() {
    const major = parseInt(String(process.versions.electron || '').split('.')[0], 10);
    return Number.isFinite(major) ? major : 0;
  }

  function isWsl() {
    if (process.platform !== 'linux') return false;
    if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return true;
    try {
      return /microsoft/i.test(fs.readFileSync('/proc/version', 'utf8'));
    } catch {
      return false;
    }
  }

  // macOSのTouch ID / プラットフォームパスキー有効化。
  // Electron 42以降に app.configureWebAuthn がある（platformPasskeysは
  // さらに新しい版）。Touch IDにはコード署名のentitlementと一致する
  // keychainAccessGroup が必要なため、環境変数で渡されたときだけ使う。
  // 無い場合は platformPasskeys だけ試す（こちらも署名・Associated Domains
  // 等の条件が揃わないと実際には使えない）。失敗しても起動は止めない。
  function configureWebAuthnIfAvailable() {
    if (process.platform !== 'darwin') return;
    if (typeof app.configureWebAuthn !== 'function') return;
    const group = process.env.TAMAGO_WEBAUTHN_KEYCHAIN_ACCESS_GROUP || '';
    try {
      if (group) {
        app.configureWebAuthn({
          touchID: { keychainAccessGroup: group, promptReason: 'sign in to $1' },
        });
        webAuthnConfigured = true;
      } else if (electronMajorVersion() >= 45) {
        app.configureWebAuthn({ platformPasskeys: true });
        webAuthnConfigured = true;
      }
    } catch (error) {
      webAuthnConfigureError = String(error && error.message ? error.message : error);
    }
  }

  function passkeyStatus() {
    const testUrl = 'https://webauthn.io/';
    if (process.platform === 'win32') {
      return {
        platform: 'Windows',
        status: winPasskeyAvailable() ? '利用できます' : '利用できません',
        detail: 'httpsのサイトで、Windows Helloによるパスキーの作成・サインインが使えます'
          + '（webauthn.dll を直接呼ぶ橋渡しを内蔵）。'
          + 'サイト側がパスキーに対応していることと、Windows Helloの設定が必要です。'
          + 'autofill（conditional mediation）には対応していません。',
        testUrl,
      };
    }
    if (process.platform === 'darwin') {
      if (webAuthnConfigured) {
        return {
          platform: 'macOS',
          status: '設定済みです（条件付き）',
          detail: 'app.configureWebAuthn を呼びました。実際に使えるかは、コード署名と'
            + 'entitlement（keychain-access-groups / Associated Domains）が揃っているかによります。',
          testUrl,
        };
      }
      return {
        platform: 'macOS',
        status: 'このビルドでは未設定です',
        detail: 'macOSのTouch IDパスキーにはElectron 42以降と app.configureWebAuthn、'
          + 'さらにコード署名のentitlementが必要です。'
          + (webAuthnConfigureError ? `設定時にエラーになりました: ${webAuthnConfigureError}` : ''),
        testUrl,
      };
    }
    if (process.platform === 'linux') {
      return {
        platform: isWsl() ? 'Linux（WSL2）' : 'Linux',
        status: 'この環境では利用できません',
        detail: 'Linux/WSL2にはパスキーのネイティブ経路がありません。'
          + 'Windows側でtamagoを実行すると、Windows Helloでパスキーが使えます。',
        testUrl,
      };
    }
    return {
      platform: process.platform,
      status: '対応状況は不明です',
      detail: 'このプラットフォームでのパスキー対応は確認できていません。',
      testUrl,
    };
  }


  return { loadWinPasskey, injectPasskeyShim, configureWebAuthnIfAvailable, passkeyStatus };
}

module.exports = { createPasskeyHost };
