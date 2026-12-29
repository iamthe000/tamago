'use strict';
// Windows Hello パスキー橋渡しの純粋ロジック。
// ページ側シムが送ってきたシリアライズ済みオプションを検証し、
// webauthn.dll へ渡す形に整える。Electron / koffi には依存しない。

const MAX_BYTES = 1024 * 1024;

function b64ToBuffer(value, field) {
  if (typeof value !== 'string' || value.length > MAX_BYTES * 2) {
    throw domError('TypeError', `${field} が不正です`);
  }
  const buf = Buffer.from(value, 'base64');
  if (buf.length > MAX_BYTES) throw domError('TypeError', `${field} が大きすぎます`);
  return buf;
}
function bufferToB64(buf) {
  return Buffer.from(buf).toString('base64');
}
function bufferToB64Url(buf) {
  return Buffer.from(buf).toString('base64url');
}

function domError(name, message) {
  const e = new Error(message || name);
  e.name = name;
  e.isDomError = true;
  return e;
}

// origin が https（または localhost）で、RP ID がホスト自身か親ドメインか。
// 公開サフィックス（co.jp 等）そのものの RP ID は弾く簡易チェック付き。
function validateOriginAndRpId(origin, rpId) {
  let url;
  try { url = new URL(origin); } catch { throw domError('SecurityError', 'origin が不正です'); }
  const host = url.hostname.toLowerCase();
  const isLocal = host === 'localhost' || host.endsWith('.localhost')
    || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal)) {
    throw domError('SecurityError', 'パスキーは https のサイトでのみ使えます');
  }
  const rp = String(rpId || host).toLowerCase().replace(/\.$/, '');
  if (!rp || /[\s/:@]/.test(rp)) throw domError('SecurityError', 'RP ID が不正です');
  if (isLocal) {
    if (rp !== host && rp !== 'localhost') {
      throw domError('SecurityError', 'RP ID が origin と一致しません');
    }
    return { origin: url.origin, host, rpId: rp };
  }
  if (host !== rp && !host.endsWith('.' + rp)) {
    throw domError('SecurityError', 'RP ID が origin と一致しません');
  }
  // "co.jp" のような公開サフィックス単体を RP ID にさせない
  const labels = rp.split('.');
  if (labels.length < 2 || labels.some((l) => !l)) {
    throw domError('SecurityError', 'RP ID が不正です');
  }
  const twoLevel = ['co.jp', 'or.jp', 'ne.jp', 'ac.jp', 'go.jp', 'co.uk', 'org.uk',
    'com.au', 'com.br', 'com.cn', 'com.tw', 'co.kr', 'co.nz', 'co.in'];
  if (twoLevel.includes(rp)) throw domError('SecurityError', 'RP ID が不正です');
  return { origin: url.origin, host, rpId: rp };
}

function buildClientDataJSON(type, challengeB64, origin) {
  const challenge = b64ToBuffer(challengeB64, 'challenge');
  if (challenge.length === 0) throw domError('TypeError', 'challenge が空です');
  // WebAuthn 仕様の CollectedClientData。challenge は base64url。
  return Buffer.from(JSON.stringify({
    type,
    challenge: bufferToB64Url(challenge),
    origin,
    crossOrigin: false,
  }), 'utf8');
}

const ATTACHMENT = { platform: 1, 'cross-platform': 2 };
const UV = { required: 1, preferred: 2, discouraged: 3 };
const ATTESTATION = { none: 1, indirect: 2, direct: 3, enterprise: 3 };

function credentialList(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 64).map((c) => ({
    id: b64ToBuffer(c && c.id, 'credential id'),
    transports: Array.isArray(c && c.transports) ? c.transports.map(String) : [],
  })).filter((c) => c.id.length > 0);
}

const TRANSPORT_BITS = { usb: 1, nfc: 2, ble: 4, internal: 0x10, hybrid: 0x20, 'smart-card': 0x40 };
function transportBits(transports) {
  let bits = 0;
  for (const t of transports || []) bits |= TRANSPORT_BITS[t] || 0;
  return bits;
}
function transportNames(bits) {
  return Object.keys(TRANSPORT_BITS).filter((k) => (bits & TRANSPORT_BITS[k]) !== 0);
}

function timeoutMs(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 60000;
  return Math.min(Math.max(Math.round(n), 1000), 600000);
}

// ページから来た create オプションを検証して dll 用に整える
function normalizeCreateOptions(payload, origin) {
  const pk = (payload && payload.publicKey) || {};
  const rp = pk.rp || {};
  const { rpId } = validateOriginAndRpId(origin, rp.id);
  const user = pk.user || {};
  const userId = b64ToBuffer(user.id, 'user.id');
  if (userId.length === 0 || userId.length > 64) {
    throw domError('TypeError', 'user.id の長さが不正です');
  }
  const params = (Array.isArray(pk.pubKeyCredParams) ? pk.pubKeyCredParams : [])
    .filter((p) => p && p.type === 'public-key' && Number.isInteger(p.alg))
    .slice(0, 32)
    .map((p) => p.alg);
  if (params.length === 0) throw domError('NotSupportedError', '対応する公開鍵アルゴリズムがありません');
  const sel = pk.authenticatorSelection || {};
  const resident = sel.residentKey
    || (sel.requireResidentKey ? 'required' : 'discouraged');
  return {
    rpId,
    rpName: String(rp.name || rpId).slice(0, 256),
    userId,
    userName: String(user.name || '').slice(0, 256),
    userDisplayName: String(user.displayName || user.name || '').slice(0, 256),
    challenge: pk.challenge,
    params,
    excludeCredentials: credentialList(pk.excludeCredentials),
    attachment: ATTACHMENT[sel.authenticatorAttachment] || 0,
    residentKey: ['required', 'preferred', 'discouraged'].includes(resident) ? resident : 'discouraged',
    userVerification: UV[sel.userVerification] || 0,
    attestation: ATTESTATION[pk.attestation] || 1,
    timeout: timeoutMs(pk.timeout),
    extensions: (pk.extensions && typeof pk.extensions === 'object') ? pk.extensions : {},
  };
}

function normalizeGetOptions(payload, origin) {
  const pk = (payload && payload.publicKey) || {};
  const { rpId } = validateOriginAndRpId(origin, pk.rpId);
  const extensions = (pk.extensions && typeof pk.extensions === 'object') ? pk.extensions : {};
  let appId = '';
  if (typeof extensions.appid === 'string' && extensions.appid) {
    // appid は https URL で、RP ID と同じく origin の親ドメイン配下のみ許可
    try {
      const appUrl = new URL(extensions.appid);
      const appHost = appUrl.hostname.toLowerCase();
      if (appUrl.protocol === 'https:'
        && (appHost === rpId || appHost.endsWith('.' + rpId))) {
        appId = extensions.appid;
      }
    } catch { appId = ''; }
  }
  return {
    rpId,
    challenge: pk.challenge,
    allowCredentials: credentialList(pk.allowCredentials),
    userVerification: UV[pk.userVerification] || 0,
    timeout: timeoutMs(pk.timeout),
    appId,
    extensions,
  };
}

// HRESULT → DOMException 名。WebAuthNGetErrorName の対応表に合わせる。
function hresultToDomName(hr) {
  const u = hr >>> 0;
  const table = {
    0x8009000f: 'InvalidStateError', // NTE_EXISTS
    0x80070032: 'ConstraintError', // ERROR_NOT_SUPPORTED
    0x80090029: 'ConstraintError', // NTE_NOT_SUPPORTED
    0x80090023: 'ConstraintError', // NTE_TOKEN_KEYSET_STORAGE_FULL
    0x80090027: 'NotSupportedError', // NTE_INVALID_PARAMETER
    0x80090035: 'NotAllowedError', // NTE_DEVICE_NOT_FOUND
    0x80090011: 'NotAllowedError', // NTE_NOT_FOUND
    0x800704c7: 'NotAllowedError', // ERROR_CANCELLED
    0x80090036: 'NotAllowedError', // NTE_USER_CANCELLED
    0x800705b4: 'NotAllowedError', // ERROR_TIMEOUT
  };
  return table[u] || 'NotAllowedError';
}
function isCancelHresult(hr) {
  const u = hr >>> 0;
  return u === 0x80090036 || u === 0x800704c7;
}

// API バージョン → 構造体バージョン（microsoft/webauthn の表）
function structVersions(apiVersion) {
  const table = {
    1: { make: 3, get: 4 }, 2: { make: 3, get: 4 }, 3: { make: 4, get: 5 },
    4: { make: 5, get: 6 }, 5: { make: 5, get: 6 }, 6: { make: 6, get: 6 },
    7: { make: 7, get: 7 }, 8: { make: 8, get: 8 }, 9: { make: 9, get: 9 },
  };
  return table[apiVersion] || (apiVersion > 9 ? { make: 9, get: 9 } : { make: 3, get: 4 });
}

module.exports = {
  b64ToBuffer, bufferToB64, bufferToB64Url, domError,
  validateOriginAndRpId, buildClientDataJSON,
  normalizeCreateOptions, normalizeGetOptions,
  transportBits, transportNames, hresultToDomName, isCancelHresult,
  structVersions,
};
