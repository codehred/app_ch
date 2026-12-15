import express from 'express';
import path from 'node:path';
import { securityHeaders, sameOriginGuard } from './middleware/security.js';
import { getSession, requireAuth, requirePageAuth } from './middleware/auth.js';
import { buildApiRouter } from './routes/api.routes.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Para leer la IP real detrás de Render/proxies

  app.use(securityHeaders);
  app.use(sameOriginGuard);

  app.use('/api', buildApiRouter());

  const publicDir = path.resolve('public');
  const viewsDir = path.resolve('src', 'views');

  // Página de login pública (NO contiene código ni HTML del POS).
  app.get('/login', (req, res) => {
    if (getSession(req)) return res.redirect(302, '/');
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(publicDir, 'login.html'));
  });

  // Rutas del POS protegidas en servidor: sin sesión válida redirige a /login (302).
  app.get(['/', '/pos'], requirePageAuth, (_req, res) => {
    res.sendFile(path.join(viewsDir, 'pos.html'));
  });

  // Script del POS también protegido detrás de sesión válida.
  app.get('/pos-assets/app.js', requireAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.type('application/javascript; charset=utf-8');
    res.sendFile(path.join(viewsDir, 'pos.js'));
  });

  // Solo recursos públicos (CSS, login.js, api.js). Sin index automático.
  app.use(express.static(publicDir, { dotfiles: 'ignore', index: false }));

  // Manejador de errores sin filtrar trazas internas al cliente.
  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'La imagen es demasiado grande.' });
    }
    if (err instanceof SyntaxError && 'body' in err) {
      return res.status(400).json({ error: 'Solicitud JSON inválida.' });
    }
    console.error('[APP]', err?.message || err);
    res.status(500).json({ error: 'Error interno del servidor.' });
  });

  return app;
}
