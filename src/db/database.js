import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const defaultPath = process.env.NODE_ENV === 'test' ? ':memory:' : path.resolve('data', 'charola.db');
const dbPath = process.env.DB_PATH || defaultPath;

if (dbPath !== ':memory:') {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
}

export const db = new DatabaseSync(dbPath);

// WAL y claves foráneas para integridad y rendimiento transaccional.
if (dbPath !== ':memory:') {
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
}

db.exec(`
  CREATE TABLE IF NOT EXISTS cobros (
    qr_id TEXT PRIMARY KEY,
    monto REAL NOT NULL,
    estado TEXT NOT NULL DEFAULT 'pendiente',
    creado_en INTEGER NOT NULL,
    pagado_en INTEGER
  );

  CREATE TABLE IF NOT EXISTS ordenes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    folio TEXT NOT NULL,
    items_json TEXT NOT NULL,
    piezas INTEGER NOT NULL,
    total REAL NOT NULL,
    qr_id TEXT,
    estado TEXT NOT NULL DEFAULT 'pendiente',
    hora TEXT NOT NULL,
    creado_en INTEGER NOT NULL,
    pagado_en INTEGER
  );

  CREATE TABLE IF NOT EXISTS webhooks_procesados (
    webhook_id TEXT PRIMARY KEY,
    tipo TEXT,
    recibido_en INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sesiones_revocadas (
    jti TEXT PRIMARY KEY,
    exp INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    evento TEXT NOT NULL,
    ip TEXT NOT NULL,
    detalle TEXT,
    creado_en INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS inventario (
    producto_id TEXT PRIMARY KEY,
    stock INTEGER NOT NULL DEFAULT 0,
    stock_minimo INTEGER NOT NULL DEFAULT 5,
    actualizado_en INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS movimientos_inventario (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    producto_id TEXT NOT NULL,
    tipo TEXT NOT NULL,
    cantidad INTEGER NOT NULL,
    stock_anterior INTEGER NOT NULL,
    stock_nuevo INTEGER NOT NULL,
    motivo TEXT,
    referencia TEXT,
    creado_en INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_ordenes_qr ON ordenes(qr_id);
  CREATE INDEX IF NOT EXISTS idx_ordenes_creado ON ordenes(creado_en DESC);
  CREATE INDEX IF NOT EXISTS idx_audit_creado ON audit_logs(creado_en DESC);
  CREATE INDEX IF NOT EXISTS idx_mov_inv_creado ON movimientos_inventario(creado_en DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_mov_inv_venta_ref ON movimientos_inventario(producto_id, referencia) WHERE tipo = 'venta' AND referencia IS NOT NULL;
`);
