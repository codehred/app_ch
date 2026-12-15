import express from 'express';
import { CONFIG, TIENE_CLAUDE } from '../config/env.js';
import { CATALOGO, CATALOGO_META } from '../config/catalogo.js';
import { createRateLimiter, createBruteForceGuard } from '../middleware/rateLimit.js';
import {
  verifyPinConstantTime,
  createSessionToken,
  setSessionCookie,
  clearSessionCookie,
  getSession,
  requireAuth,
} from '../middleware/auth.js';
import { validarImagenJpegBase64, analizarCharola } from '../services/vision.service.js';
import { tieneModeloOnnx } from '../services/onnx.service.js';
import {
  procesarWebhookPey,
  crearCobroCodi,
  obtenerEstadoCobro,
  simularPagoDemo,
} from '../services/cobro.service.js';
import {
  siguienteNumeroOrden,
  registrarOrden,
  marcarOrdenPagadaPorQr,
  listarOrdenes,
} from '../services/orden.service.js';

export function buildApiRouter() {
  const router = express.Router();

  const bruteForce = createBruteForceGuard({ maxAttempts: 5, lockMs: 15 * 60 * 1000 });
  const limitLogin = createRateLimiter({ windowMs: 60_000, max: 12 });
  const limitAnalizar = createRateLimiter({ windowMs: 60_000, max: 30, message: 'Límite de lecturas por minuto alcanzado.' });
  const limitCobro = createRateLimiter({ windowMs: 60_000, max: 20, message: 'Demasiados cobros en un minuto.' });
  const limitEstado = createRateLimiter({ windowMs: 60_000, max: 120 });
  const limitWebhook = createRateLimiter({ windowMs: 60_000, max: 60 });

  router.get('/webhook/pey', (_req, res) => {
    res.json({ ok: true, method: 'POST' });
  });

  // Webhook de pey: requiere cuerpo crudo para firma HMAC-SHA256 (sin sesión de cajero).
  router.post('/webhook/pey', limitWebhook, express.raw({ type: '*/*', limit: '256kb' }), (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    const result = procesarWebhookPey(raw, req.headers);
    if (result.pagadoQrId) marcarOrdenPagadaPorQr(result.pagadoQrId);
    res.sendStatus(result.status);
  });

  // Parser JSON acotado para el resto de la API.
  router.use(express.json({ limit: '8mb' }));

  // Estado de sesión (público, no expone datos sensibles).
  router.get('/auth/status', (req, res) => {
    const session = getSession(req);
    res.json({
      autenticado: Boolean(session),
      demo: CONFIG.DEMO,
      vision: {
        yolo: Boolean(CONFIG.DETECTOR_URL) || tieneModeloOnnx(),
        claude: TIENE_CLAUDE,
      },
    });
  });

  // Inicio de sesión de caja con PIN + defensa contra fuerza bruta.
  router.post('/auth/login', limitLogin, bruteForce.check, (req, res) => {
    const pin = typeof req.body?.pin === 'string' ? req.body.pin : '';
    if (!verifyPinConstantTime(pin)) {
      const { locked, remaining } = bruteForce.recordFailure(req);
      const msg = locked
        ? 'Demasiados intentos fallidos. Acceso bloqueado por 15 minutos.'
        : `PIN incorrecto. Te quedan ${remaining} intento${remaining === 1 ? '' : 's'}.`;
      return res.status(401).json({ error: msg, remaining });
    }
    bruteForce.recordSuccess(req);
    const token = createSessionToken('cajero');
    setSessionCookie(req, res, token);
    res.json({ ok: true });
  });

  router.post('/auth/logout', (req, res) => {
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  // --- Rutas protegidas (requieren sesión de operador verificada) ---

  router.get('/catalogo', requireAuth, (req, res) => {
    res.json({
      precios: CATALOGO,
      productos: CATALOGO_META,
      siguienteFolio: `#${String(siguienteNumeroOrden()).padStart(3, '0')}`,
      ordenes: listarOrdenes(),
    });
  });

  router.post('/analizar', requireAuth, limitAnalizar, async (req, res) => {
    const check = validarImagenJpegBase64(req.body?.imagen);
    if (!check.ok) return res.status(400).json({ error: check.error });

    try {
      const resultado = await analizarCharola(req.body.imagen);
      res.json(resultado);
    } catch (e) {
      console.error('[API/ANALIZAR]', e.message);
      res.status(502).json({
        error: 'No pude leer la charola. Verifica que el detector YOLO esté activo y prueba con más luz.',
      });
    }
  });

  router.post('/cobro', requireAuth, limitCobro, async (req, res) => {
    try {
      const { id, monto, qr, items } = await crearCobroCodi(req.body?.items);
      const orden = registrarOrden({ items, total: monto, qrId: id, estado: 'pendiente' });
      res.json({
        id,
        monto,
        qr,
        orden,
        siguienteFolio: `#${String(siguienteNumeroOrden()).padStart(3, '0')}`,
      });
    } catch (e) {
      const status = e.status || 502;
      if (status >= 500) console.error('[API/COBRO]', e.message);
      res.status(status).json({ error: e.message || 'No pude conectar con pey.' });
    }
  });

  router.get('/estado/:id', requireAuth, limitEstado, (req, res) => {
    const estado = obtenerEstadoCobro(req.params.id);
    if (estado === 'pagado') marcarOrdenPagadaPorQr(req.params.id);
    res.json({ estado });
  });

  router.get('/ordenes', requireAuth, (req, res) => {
    res.json({
      ordenes: listarOrdenes(),
      siguienteFolio: `#${String(siguienteNumeroOrden()).padStart(3, '0')}`,
    });
  });

  // Solo para pruebas locales (DEMO=1). Protegido por sesión.
  if (CONFIG.DEMO) {
    router.post('/simular/:id', requireAuth, (req, res) => {
      if (simularPagoDemo(req.params.id)) marcarOrdenPagadaPorQr(req.params.id);
      res.sendStatus(200);
    });
  }

  return router;
}
