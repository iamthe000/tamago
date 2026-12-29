'use strict';
// ページのメインワールドへ注入するシムのソース。
// Electron には Windows の WebAuthn delegate が無いため、
// navigator.credentials.create/get（publicKey）を横取りして
// preload の橋（__tamagoPasskeyBridge）経由でメインプロセスへ渡し、
// webauthn.dll（Windows Hello）の結果を PublicKeyCredential 互換で返す。

function installTamagoPasskeyShim() {
  if (window.__tamagoPasskeyShimInstalled) return;
  const bridge = window.__tamagoPasskeyBridge;
  if (!bridge || typeof bridge.invoke !== 'function') return;
  window.__tamagoPasskeyShimInstalled = true;
  try { delete window.__tamagoPasskeyBridge; } catch (e) { /* 消せなくてもよい */ }

  const creds = navigator.credentials;
  if (!creds) return;
  const origCreate = creds.create.bind(creds);
  const origGet = creds.get.bind(creds);

  function toB64(buf) {
    const bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf)
      : ArrayBuffer.isView(buf) ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
        : null;
    if (!bytes) return null;
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }
  function fromB64(b64) {
    if (!b64) return null;
    const s = atob(b64);
    const bytes = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
    return bytes.buffer;
  }
  function b64url(buf) {
    return toB64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function domError(name, message) {
    try { return new DOMException(message || name, name); }
    catch (e) { const err = new Error(message || name); err.name = name; return err; }
  }
  function credList(list) {
    return (list || []).map((c) => ({
      id: toB64(c && c.id),
      type: c && c.type,
      transports: (c && c.transports) || [],
    }));
  }
  function serializeCreate(pk) {
    return {
      rp: pk.rp && { id: pk.rp.id, name: pk.rp.name },
      user: pk.user && {
        id: toB64(pk.user.id), name: pk.user.name, displayName: pk.user.displayName,
      },
      challenge: toB64(pk.challenge),
      pubKeyCredParams: pk.pubKeyCredParams,
      timeout: pk.timeout,
      excludeCredentials: credList(pk.excludeCredentials),
      authenticatorSelection: pk.authenticatorSelection,
      attestation: pk.attestation,
      extensions: pk.extensions || {},
    };
  }
  function serializeGet(pk) {
    return {
      rpId: pk.rpId,
      challenge: toB64(pk.challenge),
      timeout: pk.timeout,
      allowCredentials: credList(pk.allowCredentials),
      userVerification: pk.userVerification,
      extensions: pk.extensions || {},
    };
  }
  function makeCredential(result, kind) {
    const rawId = fromB64(result.credentialId);
    const response = kind === 'create'
      ? {
        clientDataJSON: fromB64(result.clientDataJSON),
        attestationObject: fromB64(result.attestationObject),
        getTransports() { return result.transports || []; },
        getAuthenticatorData() { return fromB64(result.authenticatorData); },
        getPublicKey() { return null; },
        getPublicKeyAlgorithm() { return result.publicKeyAlgorithm || -7; },
      }
      : {
        clientDataJSON: fromB64(result.clientDataJSON),
        authenticatorData: fromB64(result.authenticatorData),
        signature: fromB64(result.signature),
        userHandle: result.userHandle ? fromB64(result.userHandle) : null,
      };
    const cred = {
      id: b64url(rawId),
      rawId,
      type: 'public-key',
      authenticatorAttachment: result.authenticatorAttachment || 'platform',
      response,
      getClientExtensionResults() { return result.extensionResults || {}; },
      toJSON() {
        const r = { clientDataJSON: b64url(response.clientDataJSON) };
        if (kind === 'create') {
          r.attestationObject = b64url(response.attestationObject);
          r.transports = result.transports || [];
        } else {
          r.authenticatorData = b64url(response.authenticatorData);
          r.signature = b64url(response.signature);
          r.userHandle = response.userHandle ? b64url(response.userHandle) : null;
        }
        return {
          id: cred.id, rawId: cred.id, type: 'public-key',
          authenticatorAttachment: cred.authenticatorAttachment,
          response: r, clientExtensionResults: cred.getClientExtensionResults(),
        };
      },
    };
    return cred;
  }
  function withAbort(promise, signal) {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(domError('AbortError', '中止されました'));
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(domError('AbortError', '中止されました'));
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
        (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
      );
    });
  }
  async function invoke(kind, publicKey) {
    const res = await bridge.invoke({
      kind,
      publicKey: kind === 'create' ? serializeCreate(publicKey) : serializeGet(publicKey),
    });
    if (!res || !res.ok) {
      throw domError((res && res.errorName) || 'NotAllowedError',
        (res && res.message) || 'パスキーの操作に失敗しました');
    }
    return makeCredential(res.result, kind);
  }

  creds.create = function (options) {
    if (!options || !options.publicKey) return origCreate(options);
    return withAbort(invoke('create', options.publicKey), options.signal);
  };
  creds.get = function (options) {
    if (!options || !options.publicKey) return origGet(options);
    if (options.mediation === 'conditional') {
      // autofill（conditional mediation）は未対応。サイトが
      // フォールバックできるよう、abort されるまで保留にする。
      return withAbort(new Promise(() => {}), options.signal);
    }
    return withAbort(invoke('get', options.publicKey), options.signal);
  };

  if (window.PublicKeyCredential) {
    window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable =
      function () { return Promise.resolve(true); };
    if (window.PublicKeyCredential.isConditionalMediationAvailable) {
      window.PublicKeyCredential.isConditionalMediationAvailable =
        function () { return Promise.resolve(false); };
    }
  }
}

module.exports = { shimSource: `(${installTamagoPasskeyShim.toString()})();` };
