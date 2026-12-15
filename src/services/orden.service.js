import { db } from '../db/database.js';
import { descontarInventarioPorVenta } from './inventario.service.js';

const stmtMaxId = db.prepare('SELECT COALESCE(MAX(id), 0) AS maxId FROM ordenes');
const stmtInsert = db.prepare(`
  INSERT INTO ordenes (folio, items_json, piezas, total, qr_id, estado, hora, creado_en)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);
const stmtGetByQr = db.prepare('SELECT id, items_json, estado FROM ordenes WHERE qr_id = ?');
const stmtMarcarPagada = db.prepare(
  "UPDATE ordenes SET estado = 'pagado', pagado_en = ? WHERE qr_id = ? AND estado != 'pagado'"
);
const stmtListar = db.prepare(
  'SELECT id, folio, items_json, piezas, total, qr_id, estado, hora, creado_en, pagado_en FROM ordenes ORDER BY id DESC LIMIT ?'
);
const stmtCorte = db.prepare(`
  SELECT
    COUNT(*) AS totalOrdenes,
    SUM(CASE WHEN estado = 'pagado' THEN 1 ELSE 0 END) AS pagadas,
    SUM(CASE WHEN estado = 'pendiente' THEN 1 ELSE 0 END) AS pendientes,
    COALESCE(SUM(CASE WHEN estado = 'pagado' THEN total ELSE 0 END), 0) AS ingresoCobrado,
    COALESCE(SUM(CASE WHEN estado = 'pagado' THEN piezas ELSE 0 END), 0) AS piezasCobradas
  FROM ordenes
  WHERE creado_en >= ?
`);
const stmtHoy = db.prepare(
  'SELECT folio, hora, piezas, total, estado, items_json, qr_id FROM ordenes WHERE creado_en >= ? ORDER BY id DESC'
);

function inicioDelDiaMs() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function siguienteNumeroOrden() {
  return Number(stmtMaxId.get().maxId) + 1;
}

export function registrarOrden({ items, total, qrId = null, estado = 'pendiente' }) {
  const num = siguienteNumeroOrden();
  const folio = `#${String(num).padStart(3, '0')}`;
  const piezas = Object.values(items).reduce((s, n) => s + n, 0);
  const hora = new Date().toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
  const now = Date.now();

  stmtInsert.run(folio, JSON.stringify(items), piezas, total, qrId, estado, hora, now);

  return { numero: num, folio, items: { ...items }, piezas, total, qrId, estado, hora };
}

export function marcarOrdenPagadaPorQr(qrId) {
  if (!qrId) return;
  const key = String(qrId);
  const orden = stmtGetByQr.get(key);
  stmtMarcarPagada.run(Date.now(), key);
  if (orden?.items_json) {
    try {
      const items = JSON.parse(orden.items_json);
      descontarInventarioPorVenta(items, key);
    } catch {
      // Ignora JSON corrupto
    }
  }
}

export function listarOrdenes(limite = 20) {
  return stmtListar.all(limite).map((r) => ({
    numero: r.id,
    folio: r.folio,
    items: JSON.parse(r.items_json || '{}'),
    piezas: r.piezas,
    total: r.total,
    qrId: r.qr_id,
    estado: r.estado,
    hora: r.hora,
  }));
}

export function obtenerCorteDelDia() {
  const row = stmtCorte.get(inicioDelDiaMs());
  const pagadas = Number(row.pagadas) || 0;
  const ingreso = Math.round((Number(row.ingresoCobrado) || 0) * 100) / 100;
  return {
    totalOrdenes: Number(row.totalOrdenes) || 0,
    pagadas,
    pendientes: Number(row.pendientes) || 0,
    ingresoCobrado: ingreso,
    piezasCobradas: Number(row.piezasCobradas) || 0,
    ticketPromedio: pagadas > 0 ? Math.round((ingreso / pagadas) * 100) / 100 : 0,
  };
}

// Escapado seguro contra CSV Formula Injection (=, +, -, @, tab, CR).
function csvCell(val) {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function exportarCorteCsv() {
  const rows = stmtHoy.all(inicioDelDiaMs());
  const header = ['Folio', 'Hora', 'Estado', 'Piezas', 'Total MXN', 'Detalle', 'QR ID'].map(csvCell).join(',');
  const lines = rows.map((r) => {
    const items = JSON.parse(r.items_json || '{}');
    const detalle = Object.entries(items)
      .map(([k, q]) => `${q}x ${k}`)
      .join(' / ');
    return [r.folio, r.hora, r.estado, r.piezas, Number(r.total).toFixed(2), detalle, r.qr_id || '']
      .map(csvCell)
      .join(',');
  });
  return [header, ...lines].join('\r\n');
}
