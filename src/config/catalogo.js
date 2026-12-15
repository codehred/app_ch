import { CONFIG } from './env.js';

// Catálogo oficial de precios (única fuente de verdad en el servidor).
// El cliente nunca puede definir ni alterar precios.
const BASE_PRODUCTOS = [
  { id: 'concha', nombre: 'Concha', precio: 12, categoria: 'Dulce', detectadoPorIA: true },
  { id: 'dona', nombre: 'Dona', precio: 16, categoria: 'Dulce', detectadoPorIA: true },
  { id: 'cuernito', nombre: 'Cuernito', precio: 15, categoria: 'Hoja', detectadoPorIA: false },
  { id: 'bolillo', nombre: 'Bolillo', precio: 5, categoria: 'Salado', detectadoPorIA: false },
  { id: 'oreja', nombre: 'Oreja', precio: 18, categoria: 'Hoja', detectadoPorIA: false },
  { id: 'empanada', nombre: 'Empanada', precio: 22, categoria: 'Relleno', detectadoPorIA: false },
  { id: 'pan de elote', nombre: 'Pan de elote', precio: 25, categoria: 'Horno', detectadoPorIA: false },
  { id: 'polvorón', nombre: 'Polvorón', precio: 8, categoria: 'Dulce', detectadoPorIA: false },
  ...(CONFIG.SHOW_TEST_ITEM
    ? [{ id: 'prueba codi', nombre: 'Prueba CoDi', precio: 0.01, categoria: 'Prueba', detectadoPorIA: false }]
    : []),
];

export const CATALOGO_META = Object.freeze(BASE_PRODUCTOS);
export const CATALOGO = Object.freeze(
  Object.fromEntries(BASE_PRODUCTOS.map((p) => [p.id, p.precio]))
);

export const MAX_CANTIDAD_POR_PIEZA = 99;

export function limpiarItems(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (
      Object.prototype.hasOwnProperty.call(CATALOGO, k) &&
      Number.isInteger(v) &&
      v > 0 &&
      v <= MAX_CANTIDAD_POR_PIEZA
    ) {
      out[k] = v;
    }
  }
  return out;
}

export function calcularTotal(items = {}) {
  const total = Object.entries(items).reduce(
    (sum, [k, qty]) => sum + (CATALOGO[k] ? CATALOGO[k] * qty : 0),
    0
  );
  return Math.round(total * 100) / 100;
}
