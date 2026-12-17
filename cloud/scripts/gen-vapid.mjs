#!/usr/bin/env node
// Generates a P-256 VAPID keypair (RFC 8292) using Web Standard Crypto.

function b64UrlToBytes(input) {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const kp = await crypto.subtle.generateKey(
  { name: 'ECDSA', namedCurve: 'P-256' },
  true,
  ['sign', 'verify']
);

const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
const xBytes = b64UrlToBytes(jwk.x);
const yBytes = b64UrlToBytes(jwk.y);
const dBytes = b64UrlToBytes(jwk.d);

const uncompressedPub = new Uint8Array(65);
uncompressedPub[0] = 0x04;
uncompressedPub.set(xBytes, 1);
uncompressedPub.set(yBytes, 33);

const publicKey = bytesToB64Url(uncompressedPub);
const privateKey = bytesToB64Url(dBytes);

console.log('Generated VAPID P-256 Keypair (RFC 8292):\n');
console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey}\n`);
console.log('Run these commands in cloud/ to store them as Cloudflare Worker secrets:');
console.log(`  npx wrangler secret put VAPID_PUBLIC_KEY`);
console.log(`  npx wrangler secret put VAPID_PRIVATE_KEY`);
console.log(`  npx wrangler secret put VAPID_SUBJECT   # e.g. mailto:alerts@yourdomain.com`);
