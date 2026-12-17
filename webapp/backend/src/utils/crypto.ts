import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function md5Hex(input: string | Buffer): string {
  return crypto.createHash('md5').update(input).digest('hex');
}

export function generateApiKey(): string {
  return `spm_${crypto.randomBytes(24).toString('base64url')}`;
}

export function generateCommandId(): string {
  return `cmd_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hexHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function constantTimeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export interface SessionTokenPayload {
  sub: string;
  username: string;
  role: string;
  sv?: number;
}

export async function signSessionJwt(
  payload: SessionTokenPayload,
  secret: string
): Promise<string> {
  const key = new TextEncoder().encode(secret);
  return new SignJWT({
    username: payload.username,
    role: payload.role,
    sv: payload.sv ?? 1,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(payload.sub)
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(key);
}

export async function verifySessionJwt(
  token: string,
  secret: string
): Promise<SessionTokenPayload | null> {
  try {
    const key = new TextEncoder().encode(secret);
    const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'] });
    if (!payload.sub || typeof payload.username !== 'string') return null;
    return {
      sub: payload.sub,
      username: payload.username,
      role: typeof payload.role === 'string' ? payload.role : 'admin',
      sv: typeof payload.sv === 'number' ? payload.sv : 1,
    };
  } catch {
    return null;
  }
}
