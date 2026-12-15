// Cabeceras de seguridad HTTP (defensa contra XSS, clickjacking, MIME sniffing y CSRF).
export function securityHeaders(req, res, next) {
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: blob:",
      "connect-src 'self'",
      "media-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; ')
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}

// Verifica que peticiones mutadoras del navegador provengan del mismo origen (defensa CSRF).
export function sameOriginGuard(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  // Los webhooks externos de pey se autentican por firma HMAC, no por Origin.
  if (req.path === '/api/webhook/pey') return next();

  const origin = req.headers.origin;
  if (!origin) return next(); // Clientes no-navegador o mismo origen sin cabecera

  const host = req.headers['x-forwarded-host'] || req.headers.host;
  try {
    const parsed = new URL(origin);
    if (host && parsed.host === host) return next();
  } catch {
    // Origin malformado
  }
  return res.status(403).json({ error: 'Origen no permitido.' });
}
