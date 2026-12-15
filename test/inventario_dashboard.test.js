import assert from 'node:assert/strict';
import test from 'node:test';

process.env.NODE_ENV = 'test';
process.env.DB_PATH = ':memory:';

const {
  listarInventario,
  registrarMovimiento,
  actualizarStockMinimo,
} = await import('../src/services/inventario.service.js');
const { registrarOrden, marcarOrdenPagadaPorQr } = await import('../src/services/orden.service.js');
const { obtenerDashboard } = await import('../src/services/dashboard.service.js');

test('dashboard starts empty with zero invented sales', () => {
  const dash = obtenerDashboard();
  assert.equal(dash.kpis.ventasHoy, 0);
  assert.equal(dash.kpis.pagadasHoy, 0);
  assert.equal(dash.productosMasVendidos.length, 0);
  assert.equal(dash.ventasPorHora.length, 0);
  assert.equal(dash.metodosPago.length, 0);
});

test('inventory tracks entries, exits, low stock alerts and deducts idempotently on paid sales', () => {
  const before = listarInventario().items.find((i) => i.id === 'concha');
  assert.ok(before && before.stock === 20);

  // Entrada +5 -> 25
  registrarMovimiento({ productoId: 'concha', tipo: 'entrada', cantidad: 5, motivo: 'Horneado' });
  assert.equal(listarInventario().items.find((i) => i.id === 'concha').stock, 25);

  // Salida -20 -> 5 (<= stock mínimo 6 => bajo)
  registrarMovimiento({ productoId: 'concha', tipo: 'salida', cantidad: 20, motivo: 'Merma' });
  const low = listarInventario().items.find((i) => i.id === 'concha');
  assert.equal(low.stock, 5);
  assert.equal(low.estado, 'bajo');

  // Actualizar mínimo a 2 -> normal
  actualizarStockMinimo('concha', 2);
  assert.equal(listarInventario().items.find((i) => i.id === 'concha').estado, 'normal');

  // Venta confirmada descuenta exactamente 2 conchas y es idempotente
  registrarOrden({ items: { concha: 2, dona: 1 }, total: 40, qrId: 'qr-inv-001', estado: 'pendiente' });
  marcarOrdenPagadaPorQr('qr-inv-001');
  marcarOrdenPagadaPorQr('qr-inv-001'); // llamada duplicada no debe descontar dos veces

  assert.equal(listarInventario().items.find((i) => i.id === 'concha').stock, 3);
  assert.equal(listarInventario().items.find((i) => i.id === 'dona').stock, 19);

  // Dashboard ahora refleja exactamente esa venta real
  const dash = obtenerDashboard();
  assert.equal(dash.kpis.ventasHoy, 40);
  assert.equal(dash.kpis.pagadasHoy, 1);
  assert.equal(dash.kpis.ticketPromedio, 40);
  assert.equal(dash.productosMasVendidos[0].id, 'concha');
  assert.equal(dash.productosMasVendidos[0].unidades, 2);
  assert.equal(dash.metodosPago[0].metodo, 'CoDi (Pey)');
  assert.equal(dash.ventasPorHora.length, 1);
});
