// Registro de órdenes del turno para el ticker del mostrador (en memoria, acotado).
const MAX_ORDENES = 30;
let consecutivo = 1;
const ordenes = []; // más reciente primero

export function siguienteNumeroOrden() {
  return consecutivo;
}

export function registrarOrden({ items, total, qrId = null, estado = 'pendiente' }) {
  const num = consecutivo++;
  const piezas = Object.values(items).reduce((s, n) => s + n, 0);
  const orden = {
    numero: num,
    folio: `#${String(num).padStart(3, '0')}`,
    items: { ...items },
    piezas,
    total,
    qrId,
    estado,
    hora: new Date().toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' }),
  };
  ordenes.unshift(orden);
  if (ordenes.length > MAX_ORDENES) ordenes.pop();
  return orden;
}

export function marcarOrdenPagadaPorQr(qrId) {
  if (!qrId) return;
  const o = ordenes.find((x) => x.qrId === String(qrId));
  if (o) o.estado = 'pagado';
}

export function listarOrdenes() {
  return ordenes.slice(0, 15);
}
