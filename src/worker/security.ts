import type { Credential, Env, UserRow } from './types';

const encoder = new TextEncoder();
const sessionLifetime = 7 * 86400;
const passwordIterations = 100000;

function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function decode(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}

async function aesKey(secret: string) {
  const bytes = decode(secret);
  if (bytes.length !== 32) throw new Error('加密密钥必须是 Base64 编码的 32 字节密钥');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptCredential(value: Credential, siteId: string, secret: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(siteId) },
    await aesKey(secret),
    encoder.encode(JSON.stringify(value)),
  );
  return `v1.${encode(iv)}.${encode(new Uint8Array(ciphertext))}`;
}

export async function decryptCredential(value: string, siteId: string, secret: string): Promise<Credential> {
  const [version, iv, ciphertext] = value.split('.');
  if (version !== 'v1' || !iv || !ciphertext) throw new Error('凭证格式无效');
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: decode(iv), additionalData: encoder.encode(siteId) },
    await aesKey(secret),
    decode(ciphertext),
  );
  return JSON.parse(new TextDecoder().decode(plaintext)) as Credential;
}

async function signingKey(secret: string) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function createSession(secret: string, now = Math.floor(Date.now() / 1000)): Promise<string> {
  const payload = `${now + sessionLifetime}.${crypto.randomUUID()}`;
  const signature = await crypto.subtle.sign('HMAC', await signingKey(secret), encoder.encode(payload));
  return `${payload}.${encode(new Uint8Array(signature))}`;
}

export async function verifySession(token: string | undefined, secret: string, now = Math.floor(Date.now() / 1000)): Promise<boolean> {
  if (!token || !secret) return false;
  const [expires, nonce, signature, extra] = token.split('.');
  if (extra || !signature || !nonce || !/^\d+$/.test(expires) || Number(expires) <= now) return false;
  try {
    return await crypto.subtle.verify('HMAC', await signingKey(secret), decode(signature), encoder.encode(`${expires}.${nonce}`));
  } catch {
    return false;
  }
}

export async function passwordMatches(input: string, expected: string): Promise<boolean> {
  const key = await signingKey(expected);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(expected));
  return crypto.subtle.verify('HMAC', key, signature, encoder.encode(input));
}

async function derivePassword(password: string, salt: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: passwordIterations, hash: 'SHA-256' }, key, 256);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivePassword(password, salt);
  return `pbkdf2-sha256$${passwordIterations}$${encode(salt)}$${encode(new Uint8Array(hash))}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algorithm, iterations, saltText, hashText, extra] = stored.split('$');
  if (algorithm !== 'pbkdf2-sha256' || iterations !== String(passwordIterations) || !saltText || !hashText || extra) return false;
  try {
    const salt = decode(saltText);
    const expected = decode(hashText);
    if (salt.length !== 16 || expected.length !== 32) return false;
    const actual = new Uint8Array(await derivePassword(password, salt));
    const key = await crypto.subtle.importKey('raw', expected, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    const signature = await crypto.subtle.sign('HMAC', key, expected);
    return crypto.subtle.verify('HMAC', key, signature, actual);
  } catch {
    return false;
  }
}

export async function accountPasswordMatches(user: UserRow, password: string, administratorPassword: string): Promise<boolean> {
  if (user.password_hash) return verifyPassword(password, user.password_hash);
  return user.id === 'owner' && user.role === 'admin' && passwordMatches(password, administratorPassword);
}

export async function createUserSession(secret: string, user: Pick<UserRow, 'id' | 'session_version'>, now = Math.floor(Date.now() / 1000)): Promise<string> {
  const payload = encode(encoder.encode(JSON.stringify({ userId: user.id, sessionVersion: user.session_version, expires: now + sessionLifetime, nonce: crypto.randomUUID() })));
  const signature = await crypto.subtle.sign('HMAC', await signingKey(secret), encoder.encode(`u1.${payload}`));
  return `u1.${payload}.${encode(new Uint8Array(signature))}`;
}

export async function verifyUserSession(token: string | undefined, secret: string, now = Math.floor(Date.now() / 1000)): Promise<{ userId: string; sessionVersion: number } | null> {
  if (!token || !secret) return null;
  const [version, payload, signature, extra] = token.split('.');
  if (version !== 'u1' || !payload || !signature || extra) return null;
  try {
    if (!await crypto.subtle.verify('HMAC', await signingKey(secret), decode(signature), encoder.encode(`u1.${payload}`))) return null;
    const claims = JSON.parse(new TextDecoder().decode(decode(payload)));
    if (typeof claims.userId !== 'string' || !claims.userId || claims.userId.length > 100
      || !Number.isSafeInteger(claims.sessionVersion) || claims.sessionVersion < 0
      || !Number.isSafeInteger(claims.expires) || claims.expires <= now
      || typeof claims.nonce !== 'string' || !claims.nonce) return null;
    return { userId: claims.userId, sessionVersion: claims.sessionVersion };
  } catch {
    return null;
  }
}

export async function getSessionUser(env: Env, request: Request): Promise<UserRow | null> {
  const session = await verifyUserSession(readSession(request), env.SESSION_SECRET);
  if (!session) return null;
  return env.DB.prepare('SELECT * FROM users WHERE id = ? AND session_version = ? AND disabled = 0')
    .bind(session.userId, session.sessionVersion).first<UserRow>();
}

export function isConfigured(env: Env): boolean {
  if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 12 || !env.SESSION_SECRET || env.SESSION_SECRET.length < 32) return false;
  try {
    return decode(env.ENCRYPTION_KEY).length === 32;
  } catch {
    return false;
  }
}

export function sessionCookie(request: Request, value: string, remove = false): string {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `checkin_session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${remove ? 0 : sessionLifetime}${secure}`;
}

export function readSession(request: Request): string | undefined {
  return request.headers.get('Cookie')?.split(';').map((part) => part.trim()).find((part) => part.startsWith('checkin_session='))?.slice(16);
}
