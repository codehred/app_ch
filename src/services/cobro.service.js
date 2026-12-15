import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { CONFIG } from '../config/env.js';
import { limpiarItems, calcularTotal } from '../config/catalogo.js';
import { db } from '../db/database.js';

// Lógica de cobros pey/CoDi preservada + persistencia ACID en SQLite (anti-replay persistente).
const stmtInsertCobro = db.prepare(
  'INSERT OR REPLACE INTO cobros (qr_id, monto, estado, creado_en) VALUES (?, ?, ?, ?)'
);
const stmtGetCobro = db.prepare('SELECT qr_id, monto, estado FROM cobros WHERE qr_id = ?');
const stmtMarkCobroPagado = db.prepare(
  "UPDATE cobros SET estado = 'pagado', pagado_en = ? WHERE qr_id = ?"
);
const stmtHasWebhook = db.prepare('SELECT 1 FROM webhooks_procesados WHERE webhook_id = ?');
const stmtInsertWebhook = db.prepare(
  'INSERT OR IGNORE INTO webhooks_procesados (webhook_id, tipo, recibido_en) VALUES (?, ?, ?)'
);

// Firma Standard Webhooks: HMAC-SHA256 de "id.timestamp.cuerpo" con la clave whsec_ en base64.
export function firmaValida(raw, h) {
  const id = h['webhook-id'];
  const ts = h['webhook-timestamp'];
  if (
    !CONFIG.PEY_WEBHOOK_SECRET ||
    typeof id !== 'string' ||
    typeof ts !== 'string' ||
    !/^\d+$/.test(ts) ||
    !Number.isSafeInteger(Number(ts)) ||
    Math.abs(Date.now() / 1000 - Number(ts)) > 300
  ) {
    return false;
  }
  const claveBase64 = CONFIG.PEY_WEBHOOK_SECRET.replace(/^whsec_/, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(claveBase64)) return false;
  const clave = Buffer.from(claveBase64, 'base64');
  if (!clave.length) return false;
  const esperada = crypto.createHmac('sha256', clave).update(`${id}.${ts}.${raw}`).digest('base64');
  return (h['webhook-signature'] || '').trim().split(/\s+/).some((f) => {
    const [version, v] = f.split(',');
    if (version !== 'v1' || !v || !/^[A-Za-z0-9+/]+={0,2}$/.test(v)) return false;
    const actual = Buffer.from(v);
    const expected = Buffer.from(esperada);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  });
}

export function procesarWebhookPey(raw, headers) {
  if (!firmaValida(raw, headers)) return { status: 400 };
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return { status: 400 };
  }

  const id = headers['webhook-id'];
  if (stmtHasWebhook.get(id)) return { status: 200, repetido: true };
  if (event?.type !== 'codi.qr.payment_received') {
    stmtInsertWebhook.run(id, String(event?.type || ''), Date.now());
    return { status: 200 };
  }

  const qrId = typeof event.codiQrId === 'string' ? event.codiQrId : '';
  if (!qrId) return { status: 400 };

  const cobro = stmtGetCobro.get(qrId);
  if (!cobro) {
    console.error('[PEY] Aviso de pago para un QR que no existe en este proceso:', qrId);
    return { status: 503 };
  }
  if (cobro.estado !== 'pendiente') return { status: 200 };

  const montoPagado = Number(event.amount);
  if (!Number.isFinite(montoPagado) || Math.round(montoPagado * 100) !== Math.round(cobro.monto * 100)) {
    console.error('[PEY] El monto del webhook no coincide con el cobro:', qrId);
    return { status: 400 };
  }

  stmtInsertWebhook.run(id, event.type, Date.now());
  stmtMarkCobroPagado.run(Date.now(), qrId);
  return { status: 200, pagadoQrId: qrId };
}

export async function crearCobroCodi(rawItems) {
  if (!CONFIG.PEY_API_KEY || CONFIG.PEY_API_KEY.startsWith('pega_aqui')) {
    const err = new Error('Configura PEY_API_KEY en el servidor.');
    err.status = 503;
    throw err;
  }

  const items = limpiarItems(rawItems);
  const monto = calcularTotal(items);
  if (!monto) {
    const err = new Error('La charola está vacía.');
    err.status = 400;
    throw err;
  }

  const r = await fetch('https://api.pey.mx/codi/qr', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${CONFIG.PEY_API_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      amount: monto,
      concept: 'Pedido Charola',
      expiration: 600,
      numRef: String(Date.now()).slice(-7),
    }),
  });
  const responseText = await r.text();
  let j = {};
  if (responseText) {
    try {
      j = JSON.parse(responseText);
    } catch {
      j = { respuesta: responseText.slice(0, 500) };
    }
  }
  if (!r.ok) {
    console.error('[PEY] Error al crear QR:', r.status, j);
    const err = new Error(`Pey respondió con HTTP ${r.status} al crear el QR.`);
    err.status = 502;
    throw err;
  }
  const id = String(j.id ?? j.codiQrId ?? j.qrId ?? j.data?.id ?? '');
  const qrTxt = j.qrString ?? j.qrCode ?? j.data?.qrString;
  const qr = qrTxt ? await QRCode.toDataURL(qrTxt, { width: 360, margin: 1 }) : j.qr;
  if (!id || typeof qr !== 'string' || !qr) {
    console.error('[PEY] Respuesta sin identificador o QR:', r.status, j);
    const err = new Error('Pey respondió sin el identificador o el QR del cobro.');
    err.status = 502;
    throw err;
  }

  stmtInsertCobro.run(id, monto, 'pendiente', Date.now());
  return { id, monto, qr, items };
}

export function obtenerEstadoCobro(id) {
  return stmtGetCobro.get(String(id))?.estado || 'desconocido';
}

export function simularPagoDemo(id) {
  const c = stmtGetCobro.get(String(id));
  if (!c) return false;
  stmtMarkCobroPagado.run(Date.now(), String(id));
  return true;
}
