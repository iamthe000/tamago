'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  validateOriginAndRpId, buildClientDataJSON, normalizeCreateOptions,
  normalizeGetOptions, hresultToDomName, isCancelHresult, structVersions,
  transportBits, transportNames,
} = require('../webauthn-common');
const { shimSource } = require('../webauthn-shim');

const b64 = (s) => Buffer.from(s).toString('base64');

test('RP ID はホスト自身と親ドメインを許可する', () => {
  assert.equal(validateOriginAndRpId('https://accounts.google.com', 'google.com').rpId, 'google.com');
  assert.equal(validateOriginAndRpId('https://example.com', 'example.com').rpId, 'example.com');
  assert.equal(validateOriginAndRpId('https://example.com', undefined).rpId, 'example.com');
});

test('RP ID のなりすましと http を弾く', () => {
  assert.throws(() => validateOriginAndRpId('https://evil.example', 'google.com'), /一致しません/);
  assert.throws(() => validateOriginAndRpId('https://google.com.evil.example', 'google.com'), /一致しません/);
  assert.throws(() => validateOriginAndRpId('http://example.com', 'example.com'), /https/);
  assert.throws(() => validateOriginAndRpId('https://foo.co.jp', 'co.jp'), /不正/);
  assert.equal(validateOriginAndRpId('http://localhost:3000', 'localhost').rpId, 'localhost');
});

test('clientDataJSON の形', () => {
  const json = JSON.parse(buildClientDataJSON('webauthn.get', b64('abc?'), 'https://example.com').toString());
  assert.deepEqual(json, {
    type: 'webauthn.get',
    challenge: Buffer.from('abc?').toString('base64url'),
    origin: 'https://example.com',
    crossOrigin: false,
  });
});

test('create オプションの正規化', () => {
  const opts = normalizeCreateOptions({
    publicKey: {
      rp: { id: 'google.com', name: 'Google' },
      user: { id: b64('user1'), name: 'a@example.com', displayName: 'A' },
      challenge: b64('challenge'),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      excludeCredentials: [{ id: b64('cred1'), transports: ['internal'] }],
      authenticatorSelection: {
        authenticatorAttachment: 'platform', residentKey: 'preferred',
        userVerification: 'required',
      },
      attestation: 'none', timeout: 30000,
    },
  }, 'https://accounts.google.com');
  assert.equal(opts.rpId, 'google.com');
  assert.deepEqual(opts.params, [-7, -257]);
  assert.equal(opts.attachment, 1);
  assert.equal(opts.residentKey, 'preferred');
  assert.equal(opts.userVerification, 1);
  assert.equal(opts.attestation, 1);
  assert.equal(opts.excludeCredentials[0].id.toString(), 'cred1');
});

test('get オプションの正規化と appid 検証', () => {
  const opts = normalizeGetOptions({
    publicKey: {
      rpId: 'example.com', challenge: b64('c'),
      allowCredentials: [{ id: b64('cred'), transports: ['usb'] }],
      userVerification: 'preferred',
      extensions: { appid: 'https://login.example.com/appid.json' },
    },
  }, 'https://example.com');
  assert.equal(opts.appId, 'https://login.example.com/appid.json');
  const bad = normalizeGetOptions({
    publicKey: {
      challenge: b64('c'),
      extensions: { appid: 'https://evil.example/appid.json' },
    },
  }, 'https://example.com');
  assert.equal(bad.appId, '');
});

test('HRESULT の対応付け', () => {
  assert.equal(hresultToDomName(0x80090036 | 0), 'NotAllowedError');
  assert.equal(hresultToDomName(0x8009000f | 0), 'InvalidStateError');
  assert.equal(isCancelHresult(0x800704c7 | 0), true);
  assert.equal(isCancelHresult(0), false);
});

test('構造体バージョン対応', () => {
  assert.deepEqual(structVersions(1), { make: 3, get: 4 });
  assert.deepEqual(structVersions(4), { make: 5, get: 6 });
  assert.deepEqual(structVersions(9), { make: 9, get: 9 });
  assert.deepEqual(structVersions(99), { make: 9, get: 9 });
});

test('transports のビット変換', () => {
  assert.equal(transportBits(['usb', 'internal']), 0x11);
  assert.deepEqual(transportNames(0x11), ['usb', 'internal']);
});

test('シムのソースが構文的に正しい', () => {
  assert.doesNotThrow(() => new Function(shimSource));
  assert.match(shimSource, /isUserVerifyingPlatformAuthenticatorAvailable/);
  assert.match(shimSource, /conditional/);
});
