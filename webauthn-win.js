'use strict';
// Windows の webauthn.dll を koffi（FFI）で呼ぶ橋渡し。
// Electron には Windows の WebAuthn delegate が無く、権限を許可しても
// Windows Hello の画面が出ないため、ここで直接 OS の API を呼ぶ。
// 構造体レイアウト・バージョン定数は Microsoft 公式ヘッダ
// （microsoft/webauthn の webauthn.h）と突き合わせた。
// Windows 以外では読み込まない（呼び出し側で platform を確認する）。

const {
  buildClientDataJSON, normalizeCreateOptions, normalizeGetOptions,
  bufferToB64, transportNames, hresultToDomName, structVersions, domError,
} = require('./webauthn-common');

let cached = null;

function loadKoffi() {
  if (cached) return cached;
  const koffi = require('koffi');
  const lib = koffi.load('webauthn.dll');

  const RP = koffi.struct('TAMAGO_WEBAUTHN_RP', {
    dwVersion: 'uint32_t', pwszId: 'str16', pwszName: 'str16', pwszIcon: 'str16',
  });
  const USER = koffi.struct('TAMAGO_WEBAUTHN_USER', {
    dwVersion: 'uint32_t', cbId: 'uint32_t', pbId: 'uint8_t *',
    pwszName: 'str16', pwszIcon: 'str16', pwszDisplayName: 'str16',
  });
  const CLIENT_DATA = koffi.struct('TAMAGO_WEBAUTHN_CLIENT_DATA', {
    dwVersion: 'uint32_t', cbClientDataJSON: 'uint32_t',
    pbClientDataJSON: 'uint8_t *', pwszHashAlgId: 'str16',
  });
  const COSE_PARAM = koffi.struct('TAMAGO_WEBAUTHN_COSE_PARAM', {
    dwVersion: 'uint32_t', pwszCredentialType: 'str16', lAlg: 'int32_t',
  });
  const COSE_PARAMS = koffi.struct('TAMAGO_WEBAUTHN_COSE_PARAMS', {
    cCredentialParameters: 'uint32_t',
    pCredentialParameters: koffi.pointer(COSE_PARAM),
  });
  const CREDENTIAL = koffi.struct('TAMAGO_WEBAUTHN_CREDENTIAL', {
    dwVersion: 'uint32_t', cbId: 'uint32_t', pbId: 'uint8_t *',
    pwszCredentialType: 'str16',
  });
  const CREDENTIALS = koffi.struct('TAMAGO_WEBAUTHN_CREDENTIALS', {
    cCredentials: 'uint32_t', pCredentials: koffi.pointer(CREDENTIAL),
  });
  const EXTENSION = koffi.struct('TAMAGO_WEBAUTHN_EXTENSION', {
    pwszExtensionIdentifier: 'str16', cbExtension: 'uint32_t', pvExtension: 'void *',
  });
  const EXTENSIONS = koffi.struct('TAMAGO_WEBAUTHN_EXTENSIONS', {
    cExtensions: 'uint32_t', pExtensions: koffi.pointer(EXTENSION),
  });
  const CREDENTIAL_EX = koffi.struct('TAMAGO_WEBAUTHN_CREDENTIAL_EX', {
    dwVersion: 'uint32_t', cbId: 'uint32_t', pbId: 'uint8_t *',
    pwszCredentialType: 'str16', dwTransports: 'uint32_t',
  });
  const CREDENTIAL_LIST = koffi.struct('TAMAGO_WEBAUTHN_CREDENTIAL_LIST', {
    cCredentials: 'uint32_t',
    ppCredentials: koffi.pointer(koffi.pointer(CREDENTIAL_EX)),
  });
  const HMAC_SALT = koffi.struct('TAMAGO_WEBAUTHN_HMAC_SALT', {
    cbFirst: 'uint32_t', pbFirst: 'uint8_t *',
    cbSecond: 'uint32_t', pbSecond: 'uint8_t *',
  });

  // 入力オプションは現行ヘッダの全フィールドを定義し、dwVersion は
  // 実行時 API バージョンに対応する値にする（DLL はその範囲までしか読まない）
  const MAKE_OPTIONS = koffi.struct('TAMAGO_WEBAUTHN_MAKE_OPTIONS', {
    dwVersion: 'uint32_t', dwTimeoutMilliseconds: 'uint32_t',
    CredentialList: CREDENTIALS, Extensions: EXTENSIONS,
    dwAuthenticatorAttachment: 'uint32_t', bRequireResidentKey: 'int32_t',
    dwUserVerificationRequirement: 'uint32_t',
    dwAttestationConveyancePreference: 'uint32_t', dwFlags: 'uint32_t',
    pCancellationId: 'void *',
    pExcludeCredentialList: koffi.pointer(CREDENTIAL_LIST),
    dwEnterpriseAttestation: 'uint32_t', dwLargeBlobSupport: 'uint32_t',
    bPreferResidentKey: 'int32_t',
    bBrowserInPrivateMode: 'int32_t',
    bEnablePrf: 'int32_t',
    pLinkedDevice: 'void *', cbJsonExt: 'uint32_t', pbJsonExt: 'uint8_t *',
    pPRFGlobalEval: koffi.pointer(HMAC_SALT),
    cCredentialHints: 'uint32_t', ppwszCredentialHints: 'void *',
    bThirdPartyPayment: 'int32_t',
    pwszRemoteWebOrigin: 'str16',
    cbPublicKeyCredentialCreationOptionsJSON: 'uint32_t',
    pbPublicKeyCredentialCreationOptionsJSON: 'uint8_t *',
    cbAuthenticatorId: 'uint32_t', pbAuthenticatorId: 'uint8_t *',
  });
  const GET_OPTIONS = koffi.struct('TAMAGO_WEBAUTHN_GET_OPTIONS', {
    dwVersion: 'uint32_t', dwTimeoutMilliseconds: 'uint32_t',
    CredentialList: CREDENTIALS, Extensions: EXTENSIONS,
    dwAuthenticatorAttachment: 'uint32_t',
    dwUserVerificationRequirement: 'uint32_t', dwFlags: 'uint32_t',
    pwszU2fAppId: 'str16', pbU2fAppId: 'void *',
    pCancellationId: 'void *',
    pAllowCredentialList: koffi.pointer(CREDENTIAL_LIST),
    dwCredLargeBlobOperation: 'uint32_t', cbCredLargeBlob: 'uint32_t',
    pbCredLargeBlob: 'uint8_t *',
    pHmacSecretSaltValues: 'void *', bBrowserInPrivateMode: 'int32_t',
    pLinkedDevice: 'void *', bAutoFill: 'int32_t',
    cbJsonExt: 'uint32_t', pbJsonExt: 'uint8_t *',
    cCredentialHints: 'uint32_t', ppwszCredentialHints: 'void *',
    pwszRemoteWebOrigin: 'str16',
    cbPublicKeyCredentialRequestOptionsJSON: 'uint32_t',
    pbPublicKeyCredentialRequestOptionsJSON: 'uint8_t *',
    cbAuthenticatorId: 'uint32_t', pbAuthenticatorId: 'uint8_t *',
  });

  // 出力は dwVersion に応じた切り詰め定義でデコードする
  // （古い Windows では確保される構造体が短いため）
  const ATTESTATION_V1 = koffi.struct('TAMAGO_WEBAUTHN_ATTESTATION_V1', {
    dwVersion: 'uint32_t', pwszFormatType: 'str16',
    cbAuthenticatorData: 'uint32_t', pbAuthenticatorData: 'void *',
    cbAttestation: 'uint32_t', pbAttestation: 'void *',
    dwAttestationDecodeType: 'uint32_t', pvAttestationDecode: 'void *',
    cbAttestationObject: 'uint32_t', pbAttestationObject: 'void *',
    cbCredentialId: 'uint32_t', pbCredentialId: 'void *',
  });
  const ATTESTATION_V3 = koffi.struct('TAMAGO_WEBAUTHN_ATTESTATION_V3', {
    dwVersion: 'uint32_t', pwszFormatType: 'str16',
    cbAuthenticatorData: 'uint32_t', pbAuthenticatorData: 'void *',
    cbAttestation: 'uint32_t', pbAttestation: 'void *',
    dwAttestationDecodeType: 'uint32_t', pvAttestationDecode: 'void *',
    cbAttestationObject: 'uint32_t', pbAttestationObject: 'void *',
    cbCredentialId: 'uint32_t', pbCredentialId: 'void *',
    Extensions: EXTENSIONS, dwUsedTransport: 'uint32_t',
  });
  const ASSERTION_V1 = koffi.struct('TAMAGO_WEBAUTHN_ASSERTION_V1', {
    dwVersion: 'uint32_t',
    cbAuthenticatorData: 'uint32_t', pbAuthenticatorData: 'void *',
    cbSignature: 'uint32_t', pbSignature: 'void *',
    Credential: CREDENTIAL,
    cbUserId: 'uint32_t', pbUserId: 'void *',
  });
  const ASSERTION_V4 = koffi.struct('TAMAGO_WEBAUTHN_ASSERTION_V4', {
    dwVersion: 'uint32_t',
    cbAuthenticatorData: 'uint32_t', pbAuthenticatorData: 'void *',
    cbSignature: 'uint32_t', pbSignature: 'void *',
    Credential: CREDENTIAL,
    cbUserId: 'uint32_t', pbUserId: 'void *',
    Extensions: EXTENSIONS,
    cbCredLargeBlob: 'uint32_t', pbCredLargeBlob: 'void *',
    dwCredLargeBlobStatus: 'uint32_t',
    pHmacSecret: 'void *', dwUsedTransport: 'uint32_t',
  });

  const api = {
    koffi,
    getApiVersion: lib.func('uint32_t __stdcall WebAuthNGetApiVersionNumber()'),
    isUVPAA: lib.func('int32_t __stdcall WebAuthNIsUserVerifyingPlatformAuthenticatorAvailable(_Out_ int32_t *pb)'),
    makeCredential: lib.func(
      'int32_t __stdcall WebAuthNAuthenticatorMakeCredential(void *hWnd,'
      + ' TAMAGO_WEBAUTHN_RP *pRp, TAMAGO_WEBAUTHN_USER *pUser,'
      + ' TAMAGO_WEBAUTHN_COSE_PARAMS *pParams, TAMAGO_WEBAUTHN_CLIENT_DATA *pClientData,'
      + ' TAMAGO_WEBAUTHN_MAKE_OPTIONS *pOptions, _Out_ void **ppAttestation)'),
    getAssertion: lib.func(
      'int32_t __stdcall WebAuthNAuthenticatorGetAssertion(void *hWnd, str16 pwszRpId,'
      + ' TAMAGO_WEBAUTHN_CLIENT_DATA *pClientData,'
      + ' TAMAGO_WEBAUTHN_GET_OPTIONS *pOptions, _Out_ void **ppAssertion)'),
    freeAttestation: lib.func('void __stdcall WebAuthNFreeCredentialAttestation(void *p)'),
    freeAssertion: lib.func('void __stdcall WebAuthNFreeAssertion(void *p)'),
    getErrorName: lib.func('str16 __stdcall WebAuthNGetErrorName(int32_t hr)'),
    structs: { ATTESTATION_V1, ATTESTATION_V3, ASSERTION_V1, ASSERTION_V4 },
  };
  api.apiVersion = api.getApiVersion();
  cached = api;
  return api;
}

function isAvailable() {
  try {
    const api = loadKoffi();
    const out = [0];
    const hr = api.isUVPAA(out);
    return hr === 0 && out[0] !== 0;
  } catch {
    return false;
  }
}

function copyBytes(api, ptr, length) {
  if (!ptr || !length) return Buffer.alloc(0);
  return Buffer.from(api.koffi.decode(ptr, 'uint8_t', length));
}

function callAsync(fn, args) {
  return new Promise((resolve, reject) => {
    fn.async(...args, (err, res) => (err ? reject(err) : resolve(res)));
  });
}

function credentialListStruct(list) {
  return {
    cCredentials: list.length,
    pCredentials: list.map((c) => ({
      dwVersion: 1, cbId: c.id.length, pbId: c.id, pwszCredentialType: 'public-key',
    })),
  };
}
const NO_EXTENSIONS = { cExtensions: 0, pExtensions: null };

async function createCredential({ hwnd, origin, payload, incognito }) {
  const opts = normalizeCreateOptions(payload, origin);
  const api = loadKoffi();
  const versions = structVersions(api.apiVersion);
  const clientDataJSON = buildClientDataJSON('webauthn.create', opts.challenge, origin);
  const makeOptions = {
    dwVersion: versions.make,
    dwTimeoutMilliseconds: opts.timeout,
    CredentialList: credentialListStruct(opts.excludeCredentials),
    Extensions: NO_EXTENSIONS,
    dwAuthenticatorAttachment: opts.attachment,
    bRequireResidentKey: opts.residentKey === 'required' ? 1 : 0,
    dwUserVerificationRequirement: opts.userVerification,
    dwAttestationConveyancePreference: opts.attestation,
    dwFlags: 0,
    pCancellationId: null,
    pExcludeCredentialList: null,
    dwEnterpriseAttestation: 0, dwLargeBlobSupport: 0,
    bPreferResidentKey: opts.residentKey === 'preferred' ? 1 : 0,
    bBrowserInPrivateMode: incognito ? 1 : 0,
    bEnablePrf: 0,
    pLinkedDevice: null, cbJsonExt: 0, pbJsonExt: null,
    pPRFGlobalEval: null, cCredentialHints: 0, ppwszCredentialHints: null,
    bThirdPartyPayment: 0, pwszRemoteWebOrigin: null,
    cbPublicKeyCredentialCreationOptionsJSON: 0,
    pbPublicKeyCredentialCreationOptionsJSON: null,
    cbAuthenticatorId: 0, pbAuthenticatorId: null,
  };
  const out = [null];
  const hr = await callAsync(api.makeCredential, [
    hwnd,
    { dwVersion: 1, pwszId: opts.rpId, pwszName: opts.rpName, pwszIcon: null },
    {
      dwVersion: 1, cbId: opts.userId.length, pbId: opts.userId,
      pwszName: opts.userName, pwszIcon: null, pwszDisplayName: opts.userDisplayName,
    },
    {
      cCredentialParameters: opts.params.length,
      pCredentialParameters: opts.params.map((alg) => ({
        dwVersion: 1, pwszCredentialType: 'public-key', lAlg: alg,
      })),
    },
    {
      dwVersion: 1, cbClientDataJSON: clientDataJSON.length,
      pbClientDataJSON: clientDataJSON, pwszHashAlgId: 'SHA-256',
    },
    makeOptions,
    out,
  ]);
  if (hr !== 0) throw hresultError(api, hr);
  const ptr = out[0];
  try {
    const version = api.koffi.decode(ptr, 'uint32_t');
    const att = api.koffi.decode(ptr, version >= 3
      ? api.structs.ATTESTATION_V3 : api.structs.ATTESTATION_V1);
    const transports = version >= 3 && att.dwUsedTransport
      ? transportNames(att.dwUsedTransport) : ['internal'];
    return {
      credentialId: bufferToB64(copyBytes(api, att.pbCredentialId, att.cbCredentialId)),
      clientDataJSON: bufferToB64(clientDataJSON),
      attestationObject: bufferToB64(copyBytes(api, att.pbAttestationObject, att.cbAttestationObject)),
      authenticatorData: bufferToB64(copyBytes(api, att.pbAuthenticatorData, att.cbAuthenticatorData)),
      transports,
      authenticatorAttachment: transports.includes('internal') ? 'platform' : 'cross-platform',
      publicKeyAlgorithm: opts.params[0],
      extensionResults: opts.extensions.credProps
        ? { credProps: { rk: opts.residentKey !== 'discouraged' } } : {},
    };
  } finally {
    api.freeAttestation(ptr);
  }
}

async function getAssertion({ hwnd, origin, payload, incognito }) {
  const opts = normalizeGetOptions(payload, origin);
  const api = loadKoffi();
  const versions = structVersions(api.apiVersion);
  const clientDataJSON = buildClientDataJSON('webauthn.get', opts.challenge, origin);
  const getOptions = {
    dwVersion: versions.get,
    dwTimeoutMilliseconds: opts.timeout,
    CredentialList: credentialListStruct(opts.allowCredentials),
    Extensions: NO_EXTENSIONS,
    dwAuthenticatorAttachment: 0,
    dwUserVerificationRequirement: opts.userVerification,
    dwFlags: 0,
    pwszU2fAppId: opts.appId || null, pbU2fAppId: null,
    pCancellationId: null, pAllowCredentialList: null,
    dwCredLargeBlobOperation: 0, cbCredLargeBlob: 0, pbCredLargeBlob: null,
    pHmacSecretSaltValues: null, bBrowserInPrivateMode: incognito ? 1 : 0,
    pLinkedDevice: null, bAutoFill: 0, cbJsonExt: 0, pbJsonExt: null,
    cCredentialHints: 0, ppwszCredentialHints: null,
    pwszRemoteWebOrigin: null,
    cbPublicKeyCredentialRequestOptionsJSON: 0,
    pbPublicKeyCredentialRequestOptionsJSON: null,
    cbAuthenticatorId: 0, pbAuthenticatorId: null,
  };
  const out = [null];
  const hr = await callAsync(api.getAssertion, [
    hwnd, opts.rpId,
    {
      dwVersion: 1, cbClientDataJSON: clientDataJSON.length,
      pbClientDataJSON: clientDataJSON, pwszHashAlgId: 'SHA-256',
    },
    getOptions,
    out,
  ]);
  if (hr !== 0) throw hresultError(api, hr);
  const ptr = out[0];
  try {
    const version = api.koffi.decode(ptr, 'uint32_t');
    const asr = api.koffi.decode(ptr, version >= 4
      ? api.structs.ASSERTION_V4 : api.structs.ASSERTION_V1);
    const credId = copyBytes(api, asr.Credential.pbId, asr.Credential.cbId);
    const transports = version >= 4 && asr.dwUsedTransport
      ? transportNames(asr.dwUsedTransport) : ['internal'];
    return {
      credentialId: bufferToB64(credId),
      clientDataJSON: bufferToB64(clientDataJSON),
      authenticatorData: bufferToB64(copyBytes(api, asr.pbAuthenticatorData, asr.cbAuthenticatorData)),
      signature: bufferToB64(copyBytes(api, asr.pbSignature, asr.cbSignature)),
      userHandle: asr.cbUserId
        ? bufferToB64(copyBytes(api, asr.pbUserId, asr.cbUserId)) : null,
      transports,
      authenticatorAttachment: transports.includes('internal') ? 'platform' : 'cross-platform',
      extensionResults: opts.appId ? { appid: true } : {},
    };
  } finally {
    api.freeAssertion(ptr);
  }
}

function hresultError(api, hr) {
  let name = '';
  try { name = api.getErrorName(hr) || ''; } catch { /* 名前が取れなくてもよい */ }
  const domName = ['InvalidStateError', 'ConstraintError', 'NotSupportedError', 'NotAllowedError']
    .includes(name) ? name : hresultToDomName(hr);
  const e = domError(domName, `パスキーの操作に失敗しました (${name || 'HRESULT 0x' + (hr >>> 0).toString(16)})`);
  e.hresult = hr;
  return e;
}

module.exports = { isAvailable, createCredential, getAssertion };
