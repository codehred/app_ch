// Cliente HTTP para la API de Charola con manejo centralizado de sesión y errores.
export async function apiRequest(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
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
  simular: (id) => fetch(`/api/simular/${encodeURIComponent(id)}`, { method: 'POST', credentials: 'same-origin' }),
};
