import crypto from 'node:crypto';
import { CONFIG } from '../config/env.js';

const COOKIE_NAME = 'charola_sid';

function sha256(str) {
  return crypto.createHash('sha256').update(String(str)).digest();
}

export function verifyPinConstantTime(inputPin) {
  if (typeof inputPin !== 'string' || !inputPin.trim()) return false;
  return crypto.timingSafeEqual(sha256(inputPin.trim()), sha256(CONFIG.POS_PIN));
}

function signPayload(payloadB64) {
  return crypto
    .createHmac('sha256', CONFIG.SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');
}

export function createSessionToken(role = 'cajero') {
  const payload = {
    role,
    iat: Date.now(),
    exp: Date.now() + CONFIG.SESSION_TTL_MS,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${payloadB64}.${signPayload(payloadB64)}`;
}

export function verifySessionToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [payloadB64, sig] = token.split('.');
  if (!payloadB64 || !sig) return null;

  const expected = signPayload(payloadB64);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const data = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!data.exp || Date.now() > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

export function setSessionCookie(req, res, token) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const attrs = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.floor(CONFIG.SESSION_TTL_MS / 1000)}`,
  ];
  if (isHttps) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
}

export function getSession(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  return verifySessionToken(cookies[COOKIE_NAME]);
}

export function requireAuth(req, res, next) {
  const session = getSession(req);
  if (!session) {
    return res.status(401).json({ error: 'Sesión requerida. Desbloquea la caja con tu PIN.' });
  }
  req.session = session;
  next();
}
