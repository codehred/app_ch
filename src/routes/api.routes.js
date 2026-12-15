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
  revokeSession,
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
  obtenerCorteDelDia,
  exportarCorteCsv,
} from '../services/orden.service.js';
import { registrarAuditoria, listarAuditoria } from '../services/audit.service.js';
import {
  listarInventario,
  registrarMovimiento,
  actualizarStockMinimo,
} from '../services/inventario.service.js';
import { obtenerDashboard } from '../services/dashboard.service.js';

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
    if (result.status === 400) {
      registrarAuditoria('WEBHOOK_RECHAZADO', req, 'Firma o payload inválido');
    } else if (result.pagadoQrId) {
      marcarOrdenPagadaPorQr(result.pagadoQrId);
      registrarAuditoria('PAGO_CONFIRMADO', req, `QR ${result.pagadoQrId}`);
    }
    res.sendStatus(result.status);
  });

  // Parser JSON acotado para el resto de la API.
  router.use(express.json({ limit: '8mb' }));

  // Estado de sesión (solo expone csrfToken cuando la sesión es válida).
  router.get('/auth/status', (req, res) => {
    const session = getSession(req);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      autenticado: Boolean(session),
      csrfToken: session ? session.csrf : null,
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
      registrarAuditoria(locked ? 'BRUTE_FORCE_LOCK' : 'LOGIN_FAIL', req, `Restantes: ${remaining}`);
      const msg = locked
        ? 'Demasiados intentos fallidos. Acceso bloqueado por 15 minutos.'
        : `PIN incorrecto. Te quedan ${remaining} intento${remaining === 1 ? '' : 's'}.`;
      return res.status(401).json({ error: msg, remaining });
    }
    bruteForce.recordSuccess(req);
    const { token, payload } = createSessionToken(req, 'cajero');
    setSessionCookie(req, res, token);
    registrarAuditoria('LOGIN_OK', req, `Turno iniciado (${payload.jti.slice(0, 6)})`);
    res.json({ ok: true, csrfToken: payload.csrf });
  });

  router.post('/auth/logout', (req, res) => {
    const session = getSession(req);
    if (session) {
      revokeSession(session);
      registrarAuditoria('LOGOUT', req, `Sesión revocada (${session.jti.slice(0, 6)})`);
    }
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  // --- Rutas protegidas (requieren sesión firmada + CSRF en mutaciones) ---

  router.get('/catalogo', requireAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      precios: CATALOGO,
      productos: CATALOGO_META,
      siguienteFolio: `#${String(siguienteNumeroOrden()).padStart(3, '0')}`,
      ordenes: listarOrdenes(),
      corte: obtenerCorteDelDia(),
      inventario: listarInventario(),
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
      registrarAuditoria('COBRO_CREADO', req, `${orden.folio} · $${monto.toFixed(2)} · QR ${id}`);
      res.json({
        id,
        monto,
        qr,
        orden,
        corte: obtenerCorteDelDia(),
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
    res.json({ estado, corte: obtenerCorteDelDia() });
  });

  router.get('/ordenes', requireAuth, (_req, res) => {
    res.json({
      ordenes: listarOrdenes(),
      corte: obtenerCorteDelDia(),
      siguienteFolio: `#${String(siguienteNumeroOrden()).padStart(3, '0')}`,
    });
  });

  router.get('/corte', requireAuth, (_req, res) => {
    res.json(obtenerCorteDelDia());
  });

  router.get('/corte/csv', requireAuth, (req, res) => {
    const fecha = new Date().toISOString().slice(0, 10);
    registrarAuditoria('CORTE_EXPORTADO', req, `CSV ${fecha}`);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="charola-corte-${fecha}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send('\uFEFF' + exportarCorteCsv());
  });

  router.get('/auditoria', requireAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ eventos: listarAuditoria(30) });
  });

  router.get('/dashboard', requireAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(obtenerDashboard());
  });

  router.get('/inventario', requireAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(listarInventario());
  });

  router.post('/inventario/movimiento', requireAuth, (req, res) => {
    try {
      const mov = registrarMovimiento({
        productoId: req.body?.productoId,
        tipo: req.body?.tipo,
        cantidad: req.body?.cantidad,
        motivo: req.body?.motivo,
      });
      registrarAuditoria(
        'INVENTARIO_MOV',
        req,
        `${mov.tipo} ${mov.cantidad}x ${mov.productoId} (${mov.stockAnterior}→${mov.stockNuevo})`
      );
      res.json({ ok: true, movimiento: mov, inventario: listarInventario() });
    } catch (e) {
      res.status(e.status || 400).json({ error: e.message || 'No se pudo actualizar el inventario.' });
    }
  });

  router.patch('/inventario/:productoId/minimo', requireAuth, (req, res) => {
    try {
      const updated = actualizarStockMinimo(req.params.productoId, req.body?.stockMinimo);
      registrarAuditoria('INVENTARIO_MIN', req, `${updated.productoId} min=${updated.stockMinimo}`);
      res.json({ ok: true, updated, inventario: listarInventario() });
    } catch (e) {
      res.status(e.status || 400).json({ error: e.message || 'No se pudo actualizar el stock mínimo.' });
    }
  });

  // Solo para pruebas locales (DEMO=1). Protegido por sesión + CSRF.
  if (CONFIG.DEMO) {
    router.post('/simular/:id', requireAuth, (req, res) => {
      if (simularPagoDemo(req.params.id)) {
        marcarOrdenPagadaPorQr(req.params.id);
        registrarAuditoria('PAGO_DEMO', req, `QR ${req.params.id}`);
      }
      res.sendStatus(200);
    });
  }

  return router;
}
