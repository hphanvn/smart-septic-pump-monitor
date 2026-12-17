// 100% Web Standard Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID ES256)
// Zero Node.js built-ins — runs natively on Cloudflare Workers.

import { validatePushEndpointUrl, type CloudEnv } from './types.js';

export interface WebPushPayload {
  title: string;
  body: string;
  tag?: string;
  url?: string;
  deviceId?: string;
  type?: string;
  severity?: string;
  tsEpoch?: number;
}

export interface PushSubscriptionRow {
  id: string;
  owner_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface SendWebPushOptions {
  ttl?: number;
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
}

export interface SendWebPushResult {
  ok: boolean;
  status: number;
  gone?: boolean;
  error?: string;
}

export interface AccountPushSummary {
  total: number;
  sent: number;
  failed: number;
  pruned: number;
}

const encoder = new TextEncoder();
const FETCH_TIMEOUT_MS = 8000;
const RECORD_SIZE = 4096;

function toPlainUint8(src: ArrayBuffer | Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(src.byteLength));
  out.set(src instanceof Uint8Array ? src : new Uint8Array(src));
  return out;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  const clean = (input || '').trim();
  const padded =
    clean.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (clean.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

async function hkdfDeriveBits(
  ikmBytes: Uint8Array<ArrayBuffer>,
  saltBytes: Uint8Array<ArrayBuffer>,
  infoBytes: Uint8Array<ArrayBuffer>,
  lengthBits: number
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey('raw', ikmBytes, 'HKDF', false, ['deriveBits']);
  const derived = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: saltBytes, info: infoBytes },
    key,
    lengthBits
  );
  return toPlainUint8(derived);
}

export function isVapidConfigured(
  env: Pick<CloudEnv, 'VAPID_PUBLIC_KEY' | 'VAPID_PRIVATE_KEY'>
): boolean {
  return Boolean(env.VAPID_PUBLIC_KEY?.trim() && env.VAPID_PRIVATE_KEY?.trim());
}

export async function buildVapidAuthHeader(
  endpoint: string,
  vapidPublicKey: string,
  vapidPrivateKey: string,
  subject?: string
): Promise<string> {
  const pubBytes = base64UrlToBytes(vapidPublicKey);
  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) {
    throw new Error('VAPID_PUBLIC_KEY must be a 65-byte uncompressed P-256 point');
  }
  const privBytes = base64UrlToBytes(vapidPrivateKey);
  if (privBytes.length !== 32) {
    throw new Error('VAPID_PRIVATE_KEY must be a 32-byte raw P-256 scalar');
  }

  const x = bytesToBase64Url(pubBytes.subarray(1, 33));
  const y = bytesToBase64Url(pubBytes.subarray(33, 65));
  const d = bytesToBase64Url(privBytes);

  const signingKey = await crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x, y, d },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const aud = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const sub = subject?.trim() || 'mailto:alerts@smartpump.local';

  const headerB64 = bytesToBase64Url(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claimsB64 = bytesToBase64Url(encoder.encode(JSON.stringify({ aud, exp, sub })));
  const signingInput = `${headerB64}.${claimsB64}`;

  // Web Crypto ECDSA P-256 returns 64-byte IEEE P1363 (r || s), matching JWS ES256 directly.
  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    toPlainUint8(encoder.encode(signingInput))
  );
  const sigB64 = bytesToBase64Url(new Uint8Array(sigBuf));
  return `vapid t=${signingInput}.${sigB64}, k=${vapidPublicKey.trim()}`;
}

export async function encryptWebPushPayload(
  plaintext: string,
  uaPublicB64Url: string,
  authSecretB64Url: string
): Promise<Uint8Array<ArrayBuffer>> {
  const uaPublic = base64UrlToBytes(uaPublicB64Url);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error('Invalid subscriber p256dh public key');
  }
  const authSecret = base64UrlToBytes(authSecretB64Url);
  if (authSecret.length !== 16) {
    throw new Error('Invalid subscriber auth secret');
  }

  const ephemeral = (await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  )) as CryptoKeyPair;

  const asPublic = toPlainUint8(
    (await crypto.subtle.exportKey('raw', ephemeral.publicKey)) as ArrayBuffer
  );
  const uaPubKey = await crypto.subtle.importKey(
    'raw',
    uaPublic,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const ecdhSecret = toPlainUint8(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: uaPubKey } as unknown as Parameters<typeof crypto.subtle.deriveBits>[0],
      ephemeral.privateKey,
      256
    )
  );

  const salt = new Uint8Array(new ArrayBuffer(16));
  crypto.getRandomValues(salt);

  // RFC 8291 Section 3.3: key derivation
  const keyInfo = concatBytes(encoder.encode('WebPush: info\0'), uaPublic, asPublic);
  const ikm = await hkdfDeriveBits(ecdhSecret, authSecret, keyInfo, 256);

  const cekInfo = toPlainUint8(encoder.encode('Content-Encoding: aes128gcm\0'));
  const nonceInfo = toPlainUint8(encoder.encode('Content-Encoding: nonce\0'));

  const cekBytes = await hkdfDeriveBits(ikm, salt, cekInfo, 128);
  const nonceBytes = await hkdfDeriveBits(ikm, salt, nonceInfo, 96);

  const aesKey = await crypto.subtle.importKey('raw', cekBytes, 'AES-GCM', false, ['encrypt']);
  const paddedPlaintext = concatBytes(encoder.encode(plaintext), new Uint8Array([0x02]));

  const ciphertext = toPlainUint8(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonceBytes }, aesKey, paddedPlaintext)
  );

  // RFC 8188 header: salt(16) || rs(4 BE) || idlen(1) || keyid(65) || ciphertext
  const header = new Uint8Array(new ArrayBuffer(21));
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE, false);
  header[20] = asPublic.length;

  return concatBytes(header, asPublic, ciphertext);
}

export async function sendWebPush(
  env: Pick<CloudEnv, 'VAPID_PUBLIC_KEY' | 'VAPID_PRIVATE_KEY' | 'VAPID_SUBJECT'>,
  sub: Pick<PushSubscriptionRow, 'endpoint' | 'p256dh' | 'auth'>,
  payload: WebPushPayload,
  opts: SendWebPushOptions = {},
  fetchImpl: typeof fetch = fetch
): Promise<SendWebPushResult> {
  if (!isVapidConfigured(env)) {
    return { ok: false, status: 0, error: 'VAPID keys not configured' };
  }
  const urlCheck = validatePushEndpointUrl(sub.endpoint);
  if (!urlCheck.ok || !urlCheck.normalized) {
    return { ok: false, status: 0, error: urlCheck.error || 'Invalid push endpoint' };
  }

  try {
    const authHeader = await buildVapidAuthHeader(
      urlCheck.normalized,
      env.VAPID_PUBLIC_KEY!,
      env.VAPID_PRIVATE_KEY!,
      env.VAPID_SUBJECT
    );
    const body = await encryptWebPushPayload(JSON.stringify(payload), sub.p256dh, sub.auth);

    const res = await fetchImpl(urlCheck.normalized, {
      method: 'POST',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/octet-stream',
        'Content-Encoding': 'aes128gcm',
        TTL: String(opts.ttl ?? 86400),
        Urgency: opts.urgency ?? 'normal',
      },
      body,
    });

    if (res.ok) {
      return { ok: true, status: res.status };
    }
    if (res.status === 404 || res.status === 410) {
      return { ok: false, status: res.status, gone: true, error: `Subscription expired (${res.status})` };
    }
    const errTxt = await res.text().catch(() => '');
    return { ok: false, status: res.status, error: `HTTP ${res.status} ${errTxt.slice(0, 80)}`.trim() };
  } catch (err) {
    return { ok: false, status: 0, error: String(err) };
  }
}

export async function sendPushToAccount(
  env: Pick<CloudEnv, 'DB' | 'VAPID_PUBLIC_KEY' | 'VAPID_PRIVATE_KEY' | 'VAPID_SUBJECT'>,
  ownerId: string,
  payload: WebPushPayload,
  opts: SendWebPushOptions = {},
  fetchImpl: typeof fetch = fetch
): Promise<AccountPushSummary> {
  if (!isVapidConfigured(env) || !ownerId) {
    return { total: 0, sent: 0, failed: 0, pruned: 0 };
  }

  const { results: subs } = await env.DB.prepare(
    `SELECT id, owner_id, endpoint, p256dh, auth
     FROM push_subscriptions
     WHERE owner_id = ?
     ORDER BY updated_at DESC
     LIMIT 25`
  )
    .bind(ownerId)
    .all<PushSubscriptionRow>();

  if (subs.length === 0) {
    return { total: 0, sent: 0, failed: 0, pruned: 0 };
  }

  const outcomes = await Promise.allSettled(
    subs.map(async (sub) => ({
      id: sub.id,
      res: await sendWebPush(env, sub, payload, opts, fetchImpl),
    }))
  );

  let sent = 0;
  let failed = 0;
  const goneIds: string[] = [];

  for (const outcome of outcomes) {
    if (outcome.status !== 'fulfilled') {
      failed++;
      continue;
    }
    if (outcome.value.res.ok) {
      sent++;
    } else {
      failed++;
      if (outcome.value.res.gone) {
        goneIds.push(outcome.value.id);
      }
    }
  }

  if (goneIds.length > 0) {
    try {
      await env.DB.batch(
        goneIds.map((id) =>
          env.DB.prepare(`DELETE FROM push_subscriptions WHERE id = ? AND owner_id = ?`).bind(
            id,
            ownerId
          )
        )
      );
    } catch (err) {
      console.warn('[webpush] failed to prune expired subscriptions:', err);
    }
  }

  return { total: subs.length, sent, failed, pruned: goneIds.length };
}
