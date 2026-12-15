import { db } from '../db/database.js';
import { CATALOGO_META } from '../config/catalogo.js';

const stmtSeed = db.prepare(
  'INSERT OR IGNORE INTO inventario (producto_id, stock, stock_minimo, actualizado_en) VALUES (?, ?, ?, ?)'
);
const stmtAll = db.prepare(
  'SELECT producto_id, stock, stock_minimo, actualizado_en FROM inventario'
);
const stmtGet = db.prepare(
  'SELECT producto_id, stock, stock_minimo, actualizado_en FROM inventario WHERE producto_id = ?'
);
const stmtUpdateStock = db.prepare(
  'UPDATE inventario SET stock = ?, actualizado_en = ? WHERE producto_id = ?'
);
const stmtUpdateMin = db.prepare(
  'UPDATE inventario SET stock_minimo = ?, actualizado_en = ? WHERE producto_id = ?'
);
const stmtInsertMov = db.prepare(`
  INSERT INTO movimientos_inventario
    (producto_id, tipo, cantidad, stock_anterior, stock_nuevo, motivo, referencia, creado_en)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);
const stmtHasSaleMov = db.prepare(
  "SELECT 1 FROM movimientos_inventario WHERE tipo = 'venta' AND producto_id = ? AND referencia = ?"
);
const stmtListMovs = db.prepare(`
  SELECT id, producto_id, tipo, cantidad, stock_anterior, stock_nuevo, motivo, referencia, creado_en
  FROM movimientos_inventario
  ORDER BY id DESC
  LIMIT ?
`);

const PRODUCTOS_INVENTARIABLES = CATALOGO_META.filter((p) => p.categoria !== 'Prueba');
const META_MAP = new Map(PRODUCTOS_INVENTARIABLES.map((p) => [p.id, p]));

// Inicializa existencias base solo si el producto aún no existe en la tabla.
function asegurarSemilla() {
  const now = Date.now();
  for (const p of PRODUCTOS_INVENTARIABLES) {
    stmtSeed.run(p.id, 20, 6, now);
  }
}
asegurarSemilla();

export function listarInventario() {
  asegurarSemilla();
  const rows = stmtAll.all();
  const byId = new Map(rows.map((r) => [r.producto_id, r]));

  const items = PRODUCTOS_INVENTARIABLES.map((p) => {
    const r = byId.get(p.id) || { stock: 0, stock_minimo: 6, actualizado_en: Date.now() };
    const stock = Number(r.stock) || 0;
    const stockMinimo = Number(r.stock_minimo) || 0;
    const estado = stock === 0 ? 'agotado' : stock <= stockMinimo ? 'bajo' : 'normal';
    return {
      id: p.id,
      nombre: p.nombre,
      categoria: p.categoria,
      precio: p.precio,
      detectadoPorIA: p.detectadoPorIA,
      stock,
      stockMinimo,
      estado,
    };
  });

  const stockBajo = items.filter((i) => i.estado !== 'normal').length;
  const totalUnidades = items.reduce((s, i) => s + i.stock, 0);

  return {
    items,
    resumen: {
      totalProductos: items.length,
      totalUnidades,
      stockBajo,
    },
    movimientos: listarMovimientos(25),
  };
}

export function listarMovimientos(limite = 25) {
  const n = Math.max(1, Math.min(100, Number(limite) || 25));
  return stmtListMovs.all(n).map((m) => ({
    id: m.id,
    productoId: m.producto_id,
    productoNombre: META_MAP.get(m.producto_id)?.nombre || m.producto_id,
    tipo: m.tipo,
    cantidad: m.cantidad,
    stockAnterior: m.stock_anterior,
    stockNuevo: m.stock_nuevo,
    motivo: m.motivo || '',
    referencia: m.referencia || '',
    hora: new Date(m.creado_en).toLocaleString('es-MX', {
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
    }),
  }));
}

export function registrarMovimiento({ productoId, tipo, cantidad, motivo = '' }) {
  if (!META_MAP.has(productoId)) {
    const err = new Error('Producto no válido para inventario.');
    err.status = 400;
    throw err;
  }
  if (!['entrada', 'salida'].includes(tipo)) {
    const err = new Error('Tipo de movimiento inválido (usa entrada o salida).');
    err.status = 400;
    throw err;
  }
  const qty = Number(cantidad);
  if (!Number.isInteger(qty) || qty <= 0 || qty > 1000) {
    const err = new Error('Cantidad inválida (entero entre 1 y 1000).');
    err.status = 400;
    throw err;
  }

  asegurarSemilla();
  const actual = stmtGet.get(productoId);
  const stockAnterior = Number(actual?.stock) || 0;
  const stockNuevo = tipo === 'entrada' ? stockAnterior + qty : Math.max(0, stockAnterior - qty);
  const now = Date.now();

  stmtUpdateStock.run(stockNuevo, now, productoId);
  stmtInsertMov.run(
    productoId,
    tipo,
    qty,
    stockAnterior,
    stockNuevo,
    String(motivo || (tipo === 'entrada' ? 'Reposición de mostrador' : 'Merma / ajuste')).slice(0, 140),
    null,
    now
  );

  return { productoId, tipo, cantidad: qty, stockAnterior, stockNuevo };
}

export function actualizarStockMinimo(productoId, stockMinimo) {
  if (!META_MAP.has(productoId)) {
    const err = new Error('Producto no válido para inventario.');
    err.status = 400;
    throw err;
  }
  const min = Number(stockMinimo);
  if (!Number.isInteger(min) || min < 0 || min > 500) {
    const err = new Error('Stock mínimo inválido (entero entre 0 y 500).');
    err.status = 400;
    throw err;
  }
  asegurarSemilla();
  stmtUpdateMin.run(min, Date.now(), productoId);
  return { productoId, stockMinimo: min };
}

// Descuenta inventario automáticamente cuando una orden se confirma como pagada (idempotente por qrId).
export function descontarInventarioPorVenta(items = {}, referencia = '') {
  if (!items || typeof items !== 'object' || !referencia) return [];
  asegurarSemilla();
  const cambios = [];
  const now = Date.now();

  for (const [productoId, qtyRaw] of Object.entries(items)) {
    if (!META_MAP.has(productoId)) continue;
    const qty = Number(qtyRaw);
    if (!Number.isInteger(qty) || qty <= 0) continue;
    if (stmtHasSaleMov.get(productoId, referencia)) continue;

    const actual = stmtGet.get(productoId);
    const stockAnterior = Number(actual?.stock) || 0;
    const stockNuevo = Math.max(0, stockAnterior - qty);

    stmtUpdateStock.run(stockNuevo, now, productoId);
    stmtInsertMov.run(
      productoId,
      'venta',
      qty,
      stockAnterior,
      stockNuevo,
      `Venta confirmada (${referencia.slice(0, 18)})`,
      referencia,
      now
    );
    cambios.push({ productoId, qty, stockAnterior, stockNuevo });
  }
  return cambios;
}
