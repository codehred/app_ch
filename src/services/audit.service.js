import { db } from '../db/database.js';
import { getClientIp } from '../middleware/rateLimit.js';

const stmtInsert = db.prepare(
  'INSERT INTO audit_logs (evento, ip, detalle, creado_en) VALUES (?, ?, ?, ?)'
);
const stmtPrune = db.prepare(
  'DELETE FROM audit_logs WHERE id NOT IN (SELECT id FROM audit_logs ORDER BY id DESC LIMIT 1000)'
);
const stmtRecent = db.prepare(
  'SELECT id, evento, ip, detalle, creado_en FROM audit_logs ORDER BY id DESC LIMIT ?'
);

export function registrarAuditoria(evento, reqOrIp, detalle = '') {
  const ip = typeof reqOrIp === 'string' ? reqOrIp : getClientIp(reqOrIp);
  const texto = String(detalle || '').slice(0, 240);
  try {
    stmtInsert.run(evento, ip, texto, Date.now());
    if (Math.random() < 0.05) stmtPrune.run();
  } catch (e) {
    console.error('[AUDIT]', e.message);
  }
}

export function listarAuditoria(limite = 30) {
  const n = Math.max(1, Math.min(100, Number(limite) || 30));
  return stmtRecent.all(n).map((r) => ({
    id: r.id,
    evento: r.evento,
    ip: r.ip,
    detalle: r.detalle,
    hora: new Date(r.creado_en).toLocaleString('es-MX', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      day: '2-digit',
      month: '2-digit',
    }),
  }));
}
