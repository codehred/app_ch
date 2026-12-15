import express from 'express';
import path from 'node:path';
import { securityHeaders, sameOriginGuard } from './middleware/security.js';
import { buildApiRouter } from './routes/api.routes.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Para leer la IP real detrás de ngrok

  app.use(securityHeaders);
  app.use(sameOriginGuard);

  app.use('/api', buildApiRouter());

  // Archivos estáticos del punto de venta (sin exponer archivos del servidor ni .env).
  const publicDir = path.resolve('public');
  app.use(express.static(publicDir, { dotfiles: 'ignore', index: 'index.html' }));

  app.get('/', (_, res) => res.sendFile(path.join(publicDir, 'index.html')));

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
