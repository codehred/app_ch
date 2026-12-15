// Cliente HTTP para Charola POS con manejo automático de token CSRF y redirección a /login.
let csrfToken = '';

export function setCsrfToken(token) {
  csrfToken = typeof token === 'string' ? token : '';
}

export async function apiRequest(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(method);

  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(isMutation && csrfToken ? { 'x-csrf-token': csrfToken } : {}),
      ...(options.headers || {}),
    },
    ...options,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Error ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export const api = {
  authStatus: () => apiRequest('/api/auth/status'),
  login: (pin) => apiRequest('/api/auth/login', { method: 'POST', body: JSON.stringify({ pin }) }),
  logout: () => apiRequest('/api/auth/logout', { method: 'POST' }),
  catalogo: () => apiRequest('/api/catalogo'),
  analizar: (imagen) => apiRequest('/api/analizar', { method: 'POST', body: JSON.stringify({ imagen }) }),
  cobro: (items) => apiRequest('/api/cobro', { method: 'POST', body: JSON.stringify({ items }) }),
  estado: (id) => apiRequest(`/api/estado/${encodeURIComponent(id)}`),
  ordenes: () => apiRequest('/api/ordenes'),
  corte: () => apiRequest('/api/corte'),
  auditoria: () => apiRequest('/api/auditoria'),
  dashboard: () => apiRequest('/api/dashboard'),
  inventario: () => apiRequest('/api/inventario'),
  moverInventario: (payload) =>
    apiRequest('/api/inventario/movimiento', { method: 'POST', body: JSON.stringify(payload) }),
  actualizarMinimo: (productoId, stockMinimo) =>
    apiRequest(`/api/inventario/${encodeURIComponent(productoId)}/minimo`, {
      method: 'PATCH',
      body: JSON.stringify({ stockMinimo }),
    }),
  simular: (id) => apiRequest(`/api/simular/${encodeURIComponent(id)}`, { method: 'POST' }),
};
