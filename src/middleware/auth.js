import crypto from 'node:crypto';
import { CONFIG } from '../config/env.js';
import { db } from '../db/database.js';

const COOKIE_NAME = 'charola_sid';

const stmtIsRevoked = db.prepare('SELECT 1 FROM sesiones_revocadas WHERE jti = ?');
const stmtRevoke = db.prepare('INSERT OR IGNORE INTO sesiones_revocadas (jti, exp) VALUES (?, ?)');
const stmtPruneRevoked = db.prepare('DELETE FROM sesiones_revocadas WHERE exp < ?');

function sha256(str) {
  return crypto.createHash('sha256').update(String(str)).digest();
}

function uaHash(req) {
  const ua = req?.headers?.['user-agent'] || '';
  return crypto.createHash('sha256').update(ua).digest('hex').slice(0, 16);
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

export function createSessionToken(req, role = 'cajero') {
  const payload = {
    role,
    iat: Date.now(),
    exp: Date.now() + CONFIG.SESSION_TTL_MS,
    jti: crypto.randomBytes(12).toString('hex'),
    csrf: crypto.randomBytes(24).toString('hex'),
    ua: uaHash(req),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return { token: `${payloadB64}.${signPayload(payloadB64)}`, payload };
}

export function verifySessionToken(token, req) {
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
    if (data.jti && stmtIsRevoked.get(data.jti)) return null;
    if (req && data.ua && data.ua !== uaHash(req)) return null;
    return data;
  } catch {
    return null;
  }
}

export function revokeSession(session) {
  if (!session?.jti) return;
  try {
    stmtRevoke.run(session.jti, session.exp || Date.now() + CONFIG.SESSION_TTL_MS);
    stmtPruneRevoked.run(Date.now());
  } catch {
    // Ignora error de limpieza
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
  return verifySessionToken(cookies[COOKIE_NAME], req);
}

// Protección de rutas API + verificación de token CSRF en mutaciones.
export function requireAuth(req, res, next) {
  const session = getSession(req);
  if (!session) {
    return res.status(401).json({ error: 'Sesión requerida. Inicia sesión con tu PIN.' });
  }
  const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (isMutation && session.csrf) {
    const hdr = typeof req.headers['x-csrf-token'] === 'string' ? req.headers['x-csrf-token'] : '';
    const a = Buffer.from(hdr);
    const b = Buffer.from(session.csrf);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(403).json({ error: 'Token CSRF inválido. Recarga la página.' });
    }
  }
  req.session = session;
  next();
}

// Protección real de páginas HTML en servidor: sin cookie válida, jamás envía el HTML del POS.
export function requirePageAuth(req, res, next) {
  const session = getSession(req);
  if (!session) {
    return res.redirect(302, '/login');
  }
  req.session = session;
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  next();
}
