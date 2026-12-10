// Web Push with WebCrypto only (no dependencies): message encryption (RFC 8291, "aes128gcm" content coding of
// RFC 8188) and VAPID (RFC 8292). test/webpush.test.js checks encrypt() against the RFC 8291 test vector.
//
// Keys: VAPID_PUBLIC_KEY (base64url, the 65-byte uncompressed P-256 point) and VAPID_PRIVATE_KEY (base64url, the
// 32-byte private scalar) are Worker secrets. Without both, desktop notifications are simply off (pushReady()).
const te = new TextEncoder();

export const b64u = {
  enc(bytes) {
    let s = '';
    for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  dec(str) {
    const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(s + '==='.slice((s.length + 3) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  },
};

const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};

async function hkdf(salt, ikm, info, bytes) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

/** An application-server ECDH key pair (a new one per message unless given, as tests do). */
async function asKeys(given) {
  if (given) {
    const priv = await crypto.subtle.importKey('jwk', { ...given.privateJwk, key_ops: ['deriveBits'], ext: true }, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    return { privateKey: priv, publicRaw: given.publicRaw };
  }
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  return { privateKey: kp.privateKey, publicRaw: new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey)) };
}

/**
 * Encrypt a push message for one subscription (RFC 8291). p256dh and auth come from the browser's subscription
 * (base64url). Returns the request body: salt (16) | record size (4) | key id length (1) | sender public key (65) |
 * ciphertext. One record; the plaintext ends with the 0x02 delimiter and no padding.
 * Test hooks: `salt` (16 bytes) and `keys` ({ privateJwk, publicRaw }) make the output deterministic.
 */
export async function encrypt({ p256dh, auth, payload, salt = crypto.getRandomValues(new Uint8Array(16)), keys = null, recordSize = 4096 }) {
  const uaPublic = b64u.dec(p256dh);
  const authSecret = b64u.dec(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('bad p256dh key');
  if (authSecret.length !== 16) throw new Error('bad auth secret');
  const as = await asKeys(keys);
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  // IKM = HKDF(auth secret, ECDH secret, "WebPush: info" 0x00 | ua public | as public)
  const ikm = await hkdf(authSecret, shared, concat(te.encode('WebPush: info\0'), uaPublic, as.publicRaw), 32);
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
  const plain = concat(typeof payload === 'string' ? te.encode(payload) : new Uint8Array(payload), new Uint8Array([2]));
  if (plain.length + 16 > recordSize) throw new Error('push message too long');
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, key, plain));
  const header = new Uint8Array(21);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, recordSize);
  header[20] = as.publicRaw.length;
  return concat(header, as.publicRaw, cipher);
}

/** The VAPID private key as a signing key, from the two secrets. */
async function vapidKey(env) {
  const pub = b64u.dec(env.VAPID_PUBLIC_KEY);
  const jwk = { kty: 'EC', crv: 'P-256', x: b64u.enc(pub.slice(1, 33)), y: b64u.enc(pub.slice(33, 65)), d: env.VAPID_PRIVATE_KEY, ext: true };
  return crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}

/** The Authorization header for a push service (RFC 8292): vapid t=<ES256 JWT>, k=<public key>. */
export async function vapidAuth(env, endpoint, { subject = 'mailto:tasks@overyondrdev.com', now = Date.now() } = {}) {
  const aud = new URL(endpoint).origin;
  const head = b64u.enc(te.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u.enc(te.encode(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, await vapidKey(env), te.encode(`${head}.${body}`));
  return `vapid t=${head}.${body}.${b64u.enc(sig)}, k=${env.VAPID_PUBLIC_KEY}`;
}

export const pushReady = (env) => !!(env && env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);

/** Push services browsers use. Anything else is refused (no requests to arbitrary hosts). */
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;
export function endpointOk(endpoint) {
  try {
    const u = new URL(String(endpoint));
    return u.protocol === 'https:' && PUSH_HOSTS.test(u.hostname) && !u.username && !u.password && String(endpoint).length <= 1000;
  } catch { return false; }
}

/**
 * Send one message. Returns { ok, gone } (gone: the subscription no longer exists; stop using it).
 * `fetcher` is for tests.
 */
export async function sendPush(env, sub, message, { fetcher = fetch, ttl = 24 * 3600 } = {}) {
  if (!pushReady(env) || !endpointOk(sub.endpoint)) return { ok: false, gone: false };
  const body = await encrypt({ p256dh: sub.p256dh, auth: sub.auth, payload: JSON.stringify(message) });
  const res = await fetcher(sub.endpoint, {
    method: 'POST',
    headers: {
      authorization: await vapidAuth(env, sub.endpoint, { subject: env.VAPID_SUBJECT || undefined }),
      'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: String(ttl), urgency: 'normal',
      ...(message.tag ? { topic: String(message.tag).replace(/[^\w-]/g, '').slice(0, 32) } : {}),
    },
    body,
  });
  if (res.status === 404 || res.status === 410) return { ok: false, gone: true };
  if (!res.ok) console.error('push failed', res.status, (await res.text().catch(() => '')).slice(0, 200));
  return { ok: res.ok, gone: false };
}
