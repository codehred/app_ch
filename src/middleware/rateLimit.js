// Limitador de tasa en ventana deslizante y defensa contra fuerza bruta con bloqueo por IP.
const MAX_TRACKED_IPS = 5000;

export function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function pruneMap(map, isExpired) {
  if (map.size < MAX_TRACKED_IPS) return;
  for (const [k, v] of map) {
    if (isExpired(v)) map.delete(k);
  }
  if (map.size >= MAX_TRACKED_IPS) {
    const firstKey = map.keys().next().value;
    if (firstKey !== undefined) map.delete(firstKey);
  }
}

export function createRateLimiter({ windowMs, max, message = 'Demasiadas solicitudes. Intenta en un momento.' }) {
  const hits = new Map(); // ip -> number[] (timestamps)

  return function rateLimiter(req, res, next) {
    const ip = getClientIp(req);
    const now = Date.now();
    const cutoff = now - windowMs;

    pruneMap(hits, (arr) => !arr.length || arr[arr.length - 1] < cutoff);

    const recent = (hits.get(ip) || []).filter((ts) => ts > cutoff);
    if (recent.length >= max) {
      const retryAfterSec = Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({ error: message, retryAfter: retryAfterSec });
    }

    recent.push(now);
    hits.set(ip, recent);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - recent.length)));
    next();
  };
}

// Bloqueo progresivo contra fuerza bruta en autenticación (PIN del POS).
export function createBruteForceGuard({ maxAttempts = 5, lockMs = 15 * 60 * 1000 } = {}) {
  const state = new Map(); // ip -> { fails, lockedUntil }

  return {
    check(req, res, next) {
      const ip = getClientIp(req);
      const entry = state.get(ip);
      const now = Date.now();
      if (entry && entry.lockedUntil > now) {
        const secs = Math.ceil((entry.lockedUntil - now) / 1000);
        res.setHeader('Retry-After', String(secs));
        return res.status(429).json({
          error: `Acceso bloqueado temporalmente por intentos fallidos. Reintenta en ${Math.ceil(secs / 60)} min.`,
          lockedSeconds: secs,
        });
      }
      next();
    },

    recordFailure(req) {
      const ip = getClientIp(req);
      const now = Date.now();
      pruneMap(state, (v) => v.lockedUntil < now && v.fails === 0);
      const entry = state.get(ip) || { fails: 0, lockedUntil: 0 };
      entry.fails += 1;
      const remaining = Math.max(0, maxAttempts - entry.fails);
      if (entry.fails >= maxAttempts) {
        entry.lockedUntil = now + lockMs;
        console.warn(`[SEGURIDAD] IP bloqueada ${Math.round(lockMs / 60000)}m por fuerza bruta en PIN: ${ip}`);
      }
      state.set(ip, entry);
      return { locked: entry.lockedUntil > now, remaining };
    },

    recordSuccess(req) {
      state.delete(getClientIp(req));
    },
  };
}
