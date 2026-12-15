import { db } from '../db/database.js';
import { CATALOGO, CATALOGO_META } from '../config/catalogo.js';
import { obtenerCorteDelDia } from './orden.service.js';
import { listarInventario } from './inventario.service.js';
import { listarAuditoria } from './audit.service.js';

const stmtOrdenesPagadasHoy = db.prepare(`
  SELECT folio, items_json, piezas, total, qr_id, hora, creado_en, pagado_en
  FROM ordenes
  WHERE estado = 'pagado' AND creado_en >= ?
  ORDER BY id DESC
`);

const stmtOrdenesRecientes = db.prepare(`
  SELECT folio, piezas, total, estado, hora
  FROM ordenes
  ORDER BY id DESC
  LIMIT 8
`);

const META_MAP = new Map(CATALOGO_META.map((p) => [p.id, p]));

function inicioDelDiaMs() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function obtenerDashboard() {
  const corte = obtenerCorteDelDia();
  const pagadasHoy = stmtOrdenesPagadasHoy.all(inicioDelDiaMs());

  // 1. Productos más vendidos (datos reales de órdenes pagadas hoy)
  const conteoProductos = new Map();
  const ventasPorHoraMap = new Map();

  for (const o of pagadasHoy) {
    const items = JSON.parse(o.items_json || '{}');
    for (const [id, qty] of Object.entries(items)) {
      const prev = conteoProductos.get(id) || { id, nombre: META_MAP.get(id)?.nombre || id, unidades: 0, ingresos: 0 };
      prev.unidades += Number(qty) || 0;
      prev.ingresos = Math.round((prev.ingresos + (CATALOGO[id] || 0) * (Number(qty) || 0)) * 100) / 100;
      conteoProductos.set(id, prev);
    }

    const ts = o.pagado_en || o.creado_en;
    const h = new Date(ts).getHours();
    const prevH = ventasPorHoraMap.get(h) || { hora: h, etiqueta: `${String(h).padStart(2, '0')}:00`, total: 0, ordenes: 0 };
    prevH.total = Math.round((prevH.total + Number(o.total || 0)) * 100) / 100;
    prevH.ordenes += 1;
    ventasPorHoraMap.set(h, prevH);
  }

  const productosMasVendidos = [...conteoProductos.values()]
    .sort((a, b) => b.unidades - a.unidades || b.ingresos - a.ingresos)
    .slice(0, 6);

  const ventasPorHora = [...ventasPorHoraMap.values()].sort((a, b) => a.hora - b.hora);

  // 2. Métodos de pago reales (todas las ventas confirmadas se procesan vía CoDi / pey)
  const metodosPago = corte.pagadas > 0
    ? [
        {
          metodo: 'CoDi (Pey)',
          transacciones: corte.pagadas,
          monto: corte.ingresoCobrado,
          porcentaje: 100,
        },
      ]
    : [];

  // 3. Inventario en alerta
  const inv = listarInventario();

  // 4. Actividad reciente real (órdenes + eventos de auditoría)
  const actividadOrdenes = stmtOrdenesRecientes.all().map((o) => ({
    tipo: o.estado === 'pagado' ? 'pago' : 'orden',
    titulo: `Orden ${o.folio} (${o.piezas} pzas)`,
    detalle: o.estado === 'pagado' ? 'Pagado vía CoDi' : 'Pendiente de pago',
    monto: o.total,
    hora: o.hora,
  }));

  const eventosSeguridad = listarAuditoria(6);

  return {
    kpis: {
      ventasHoy: corte.ingresoCobrado,
      transaccionesHoy: corte.totalOrdenes,
      pagadasHoy: corte.pagadas,
      pendientesHoy: corte.pendientes,
      ticketPromedio: corte.ticketPromedio,
      piezasVendidasHoy: corte.piezasCobradas,
      stockBajo: inv.resumen.stockBajo,
    },
    productosMasVendidos,
    ventasPorHora,
    metodosPago,
    actividadReciente: actividadOrdenes,
    eventosSeguridad,
  };
}
