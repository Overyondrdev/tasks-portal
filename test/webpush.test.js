// Web Push encryption (src/webpush.js) against RFC 8291 Appendix A, the published test vector: the same keys, auth
// secret and salt must give the RFC's intermediate values (PRK_key, IKM, PRK, CEK, NONCE are checked here with an
// independent HMAC-SHA-256 implementation from node:crypto), and our WebCrypto output must be exactly that record:
// header | AES-128-GCM(CEK, NONCE, plaintext || 0x02). Then a VAPID token checks out with the public key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, createHmac, createVerify } from 'node:crypto';
import { b64u, encrypt, endpointOk, vapidAuth } from '../src/webpush.js';

const V = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  shared: 'kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  prkKey: 'Snr3JMxaHVDXHWJn5wdC52WjpCtd2EIEGBykDcZW32k',
  keyInfo: 'V2ViUHVzaDogaW5mbwAEJXGyvs3942BVGq8e0PTNNmwRzr5VX4m8t7GGpTM5FzFo7OLr4BhZe9MEebhuPI-OztV3ylkYfpJGmQ22ggCLDgT-M_SrDepxkU21WCP3O1SUj0EwbZIHMtu5pZpTKGSCIA5Zent7wmC6HCJ5mFgJkuk5cwAvMBKiiujwa7t45ewP',
  ikm: 'S4lYMb_L0FxCeq0WhDx813KgSYqU26kOyzWUdsXYyrg',
  prk: '09_eUZGrsvxChDCGRCdkLiDXrReGOEVeSCdCcPBSJSc',
  cek: 'oIhVW04MRdy2XN9CiKLxTg',
  nonce: '4h_95klXJ5E_qnoN',
};
const B = (s) => Buffer.from(s, 'base64url');
const hmac = (k, m) => createHmac('sha256', k).update(m).digest();

test('RFC 8291 Appendix A: the key schedule gives the published values', () => {
  const prkKey = hmac(B(V.auth), B(V.shared));
  assert.equal(prkKey.toString('base64url'), V.prkKey);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), B(V.uaPublic), B(V.asPublic)]);
  assert.equal(info.toString('base64url'), V.keyInfo);
  const ikm = hmac(prkKey, Buffer.concat([info, Buffer.from([1])]));
  assert.equal(ikm.toString('base64url'), V.ikm);
  const prk = hmac(B(V.salt), ikm);
  assert.equal(prk.toString('base64url'), V.prk);
  assert.equal(hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16).toString('base64url'), V.cek);
  assert.equal(hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12).toString('base64url'), V.nonce);
});

test('RFC 8291 Appendix A: encrypt() makes exactly the record for the published keys, salt, CEK and nonce', async () => {
  const pub = b64u.dec(V.asPublic);
  const out = Buffer.from(await encrypt({
    p256dh: V.uaPublic, auth: V.auth, payload: V.plaintext, salt: b64u.dec(V.salt),
    keys: { publicRaw: pub, privateJwk: { kty: 'EC', crv: 'P-256', x: b64u.enc(pub.slice(1, 33)), y: b64u.enc(pub.slice(33)), d: V.asPrivate } },
  }));
  // Header: salt | rs = 4096 | idlen = 65 | the application server's public key.
  assert.equal(out.subarray(0, 16).toString('base64url'), V.salt);
  assert.equal(out.readUInt32BE(16), 4096);
  assert.equal(out[20], 65);
  assert.equal(out.subarray(21, 86).toString('base64url'), V.asPublic);
  // The record is AES-128-GCM under the RFC's CEK and NONCE, of the plaintext and the 0x02 last-record delimiter.
  const c = createCipheriv('aes-128-gcm', B(V.cek), B(V.nonce));
  const expected = Buffer.concat([c.update(Buffer.concat([Buffer.from(V.plaintext), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  assert.equal(out.subarray(86).toString('base64url'), expected.toString('base64url'));
  assert.equal(out.length, 86 + V.plaintext.length + 1 + 16);
  const d = createDecipheriv('aes-128-gcm', B(V.cek), B(V.nonce));
  d.setAuthTag(out.subarray(out.length - 16));
  assert.equal(Buffer.concat([d.update(out.subarray(86, out.length - 16)), d.final()]).toString(), `${V.plaintext}\x02`);
});

test('a fresh message decrypts for the browser (new salt and sender key each time)', async () => {
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaPub = new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const msg = JSON.stringify({ title: 'Approve the banner', url: '/t/abc' });
  const a = await encrypt({ p256dh: b64u.enc(uaPub), auth: b64u.enc(auth), payload: msg });
  const b = await encrypt({ p256dh: b64u.enc(uaPub), auth: b64u.enc(auth), payload: msg });
  assert.notEqual(b64u.enc(a), b64u.enc(b));
  // Decrypt as the browser would (RFC 8291 §3.4, the receiver's side).
  const salt = a.slice(0, 16);
  const asPub = a.slice(21, 86);
  const asKey = await crypto.subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = Buffer.from(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, ua.privateKey, 256));
  const ikm = hmac(hmac(Buffer.from(auth), shared), Buffer.concat([Buffer.from('WebPush: info\0'), Buffer.from(uaPub), Buffer.from(asPub), Buffer.from([1])]));
  const prk = hmac(Buffer.from(salt), ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(Buffer.from(a.slice(a.length - 16)));
  assert.equal(Buffer.concat([d.update(Buffer.from(a.slice(86, a.length - 16))), d.final()]).toString(), `${msg}\x02`);
});

test('VAPID (RFC 8292): an ES256 JWT for the push service origin, verifiable with the public key', async () => {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const env = { VAPID_PUBLIC_KEY: b64u.enc(raw), VAPID_PRIVATE_KEY: (await crypto.subtle.exportKey('jwk', kp.privateKey)).d };
  const h = await vapidAuth(env, 'https://fcm.googleapis.com/fcm/send/xyz', { now: Date.UTC(2026, 11, 10) });
  const [, jwt, k] = h.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, env.VAPID_PUBLIC_KEY);
  const [head, body, sig] = jwt.split('.');
  assert.deepEqual(JSON.parse(B(head)), { typ: 'JWT', alg: 'ES256' });
  const claims = JSON.parse(B(body));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.exp, Date.UTC(2026, 11, 10) / 1000 + 12 * 3600);
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, kp.publicKey, B(sig), new TextEncoder().encode(`${head}.${body}`));
  assert.ok(ok);
  void createVerify;
  assert.ok(endpointOk('https://fcm.googleapis.com/fcm/send/x'));
  assert.ok(endpointOk('https://updates.push.services.mozilla.com/wpush/v2/x'));
  assert.ok(endpointOk('https://web.push.apple.com/x'));
  assert.ok(!endpointOk('https://fcm.googleapis.com.evil.example/x'));
  assert.ok(!endpointOk('http://fcm.googleapis.com/x'));
});
