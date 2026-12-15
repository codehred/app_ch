import { api, setCsrfToken } from '/js/api.js';

const $ = (id) => document.getElementById(id);

const state = {
  vista: 'pos',
  demo: false,
  precios: {},
  productos: [],
  filtroCat: 'Todos',
  busqueda: '',
  inventario: { items: [], resumen: { totalProductos: 0, totalUnidades: 0, stockBajo: 0 }, movimientos: [] },
  ordenItems: {},
  folio: '#001',
  ordenes: [],
  corte: null,
  qrActivoId: null,
  ultimaOrdenPagada: null,
  pollTimer: null,
  qrCountdownTimer: null,
  streamActual: null,
  fotoSubidaB64: null,
  totalMostrado: 0,
};

function irALogin() {
  window.location.replace('/login');
}

function showToast(texto, tipo = '') {
  const el = document.createElement('div');
  el.className = `toast ${tipo}`.trim();
  el.textContent = texto;
  $('toast-root').appendChild(el);
  requestAnimationFrame(() => el.classList.add('visible'));
  setTimeout(() => {
    el.classList.remove('visible');
    setTimeout(() => el.remove(), 240);
  }, 2600);
}

function fmtPrecio(n) {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  return Number.isInteger(v) ? `$${v}` : `$${v.toFixed(2)}`;
}

function animarTotal(objetivo) {
  const inicio = state.totalMostrado;
  state.totalMostrado = objetivo;
  const el = $('total');
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || inicio === objetivo) {
    el.textContent = fmtPrecio(objetivo);
    return;
  }
  const t0 = performance.now();
  const dur = 220;
  function step(now) {
    const p = Math.min(1, (now - t0) / dur);
    const eased = 1 - Math.pow(1 - p, 3);
    const cur = inicio + (objetivo - inicio) * eased;
    el.textContent = p < 1 ? fmtPrecio(Number.isInteger(objetivo) ? Math.round(cur) : cur) : fmtPrecio(objetivo);
    if (p < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

// --- Navegación entre vistas (POS / Dashboard / Inventario) ---
function cambiarVista(vista) {
  state.vista = vista;
  $('view-pos').hidden = vista !== 'pos';
  $('view-dashboard').hidden = vista !== 'dashboard';
  $('view-inventario').hidden = vista !== 'inventario';
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === vista);
  });
  if (vista === 'dashboard') cargarDashboard();
  if (vista === 'inventario') cargarInventario();
}

document.querySelectorAll('.nav-tab').forEach((btn) => {
  btn.onclick = () => cambiarVista(btn.dataset.view);
});

// --- Corte e inventario en POS ---
function renderCorte(corte) {
  if (!corte) return;
  state.corte = corte;
  $('corte-ingreso').textContent = fmtPrecio(corte.ingresoCobrado);
  $('corte-pagadas').textContent = String(corte.pagadas);
  $('corte-pendientes').textContent = String(corte.pendientes);
  $('corte-piezas').textContent = String(corte.piezasCobradas);
}

function actualizarBadgeStockBajo() {
  const bajo = state.inventario?.resumen?.stockBajo || 0;
  const badge = $('nav-low-badge');
  badge.textContent = String(bajo);
  badge.hidden = bajo === 0;
}

async function cargarDatosCaja() {
  const data = await api.catalogo();
  state.precios = data.precios || {};
  state.productos = data.productos || [];
  state.folio = data.siguienteFolio || '#001';
  state.ordenes = data.ordenes || [];
  if (data.inventario) state.inventario = data.inventario;
  $('orden-folio').textContent = state.folio;
  renderCorte(data.corte);
  actualizarBadgeStockBajo();
  renderCategorias();
  renderCatalogo();
  renderTicket();
  renderTicker();
}

function renderCategorias() {
  const wrap = $('catalogo-cats');
  const cats = ['Todos', 'IA', ...new Set(state.productos.map((p) => p.categoria))];
  wrap.innerHTML = '';
  for (const cat of cats) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `cat-pill ${state.filtroCat === cat ? 'active' : ''}`.trim();
    btn.textContent = cat;
    btn.onclick = () => {
      state.filtroCat = cat;
      renderCategorias();
      renderCatalogo();
    };
    wrap.appendChild(btn);
  }
}

function renderCatalogo() {
  const grid = $('catalogo-grid');
  const q = state.busqueda.trim().toLowerCase();
  const invById = new Map((state.inventario?.items || []).map((i) => [i.id, i]));

  const visibles = state.productos.filter((p) => {
    const matchCat =
      state.filtroCat === 'Todos' ||
      (state.filtroCat === 'IA' && p.detectadoPorIA) ||
      p.categoria === state.filtroCat;
    const matchQ = !q || p.nombre.toLowerCase().includes(q) || p.categoria.toLowerCase().includes(q);
    return matchCat && matchQ;
  });

  grid.innerHTML = '';
  if (!visibles.length) {
    grid.innerHTML = '<p class="empty-state cat-empty">No hay piezas que coincidan con el filtro</p>';
    return;
  }

  for (const p of visibles) {
    const inv = invById.get(p.id);
    const stockTag = inv
      ? `<span class="cat-stock ${inv.estado}">${inv.estado === 'agotado' ? 'Sin stock' : `${inv.stock} disp.`}</span>`
      : '';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cat-btn';
    btn.title = p.detectadoPorIA ? `${p.nombre} (detectado por YOLO)` : p.nombre;
    btn.innerHTML = `
      <span class="cat-top">
        <span class="cat-name">${p.nombre}</span>
        ${p.detectadoPorIA ? '<span class="cat-ia-dot" title="Detectado por IA"></span>' : ''}
      </span>
      <span class="cat-bottom">
        <span class="cat-price mono">${fmtPrecio(p.precio)}</span>
        ${stockTag}
      </span>
    `;
    btn.onclick = () => sumarItems({ [p.id]: 1 }, 'manual');
    grid.appendChild(btn);
  }
}

// --- Orden acumulativa ---
function calcularTotalActual() {
  const sum = Object.entries(state.ordenItems).reduce(
    (s, [k, q]) => s + (state.precios[k] || 0) * q,
    0
  );
  return Math.round(sum * 100) / 100;
}

function sumarItems(nuevos, origen = 'ia') {
  const claves = Object.keys(nuevos).filter((k) => state.precios[k] && nuevos[k] > 0);
  if (!claves.length) return;

  if (state.qrActivoId) {
    cancelarPolling();
    $('qr-box').hidden = true;
    $('btn-imprimir-ultimo').hidden = true;
    document.body.classList.remove('pagado');
    $('ticket').classList.remove('pagado');
    $('orden-estado').textContent = 'En captura';
    $('orden-estado').classList.remove('pagado');
  }

  for (const k of claves) {
    state.ordenItems[k] = Math.min(99, (state.ordenItems[k] || 0) + nuevos[k]);
  }
  renderTicket(claves);

  const resumen = claves.map((k) => `+${nuevos[k]} ${k}`).join(', ');
  showToast(origen === 'ia' ? `Sumado por visión: ${resumen}` : `Agregado: ${resumen}`, 'ok');
}

function ajustarCantidad(nombre, delta) {
  const actual = state.ordenItems[nombre] || 0;
  const siguiente = actual + delta;
  if (siguiente <= 0) delete state.ordenItems[nombre];
  else state.ordenItems[nombre] = Math.min(99, siguiente);
  renderTicket(siguiente > 0 ? [nombre] : []);
}

function nuevaOrden() {
  cancelarPolling();
  state.ordenItems = {};
  state.qrActivoId = null;
  state.ultimaOrdenPagada = null;
  $('qr-box').hidden = true;
  $('btn-imprimir-ultimo').hidden = true;
  $('boxes-layer').innerHTML = '';
  $('msg').textContent = '';
  $('msg').className = 'ticket-msg';
  document.body.classList.remove('pagado');
  $('ticket').classList.remove('pagado');
  $('orden-estado').textContent = 'En captura';
  $('orden-estado').classList.remove('pagado');
  $('orden-folio').textContent = state.folio;
  renderTicket();
}

function renderTicket(resaltar = []) {
  const lista = $('lista');
  const entradas = Object.entries(state.ordenItems);
  const totalPiezas = entradas.reduce((s, [, q]) => s + q, 0);
  const total = calcularTotalActual();

  $('piezas-count').textContent = String(totalPiezas);
  animarTotal(total);
  $('cobrar').disabled = total <= 0;

  if (!entradas.length) {
    lista.innerHTML = '<li class="ticket-empty">Escanea una charola o elige una pieza del catálogo</li>';
    return;
  }

  lista.innerHTML = '';
  for (const [nombre, qty] of entradas) {
    const unit = state.precios[nombre] || 0;
    const li = document.createElement('li');
    li.className = 'ticket-row';
    if (resaltar.includes(nombre)) {
      li.classList.add('flash');
      setTimeout(() => li.classList.remove('flash'), 420);
    }
    li.innerHTML = `
      <div class="row-info">
        <span class="row-name">${nombre}</span>
        <span class="row-unit mono">${fmtPrecio(unit)} c/u</span>
      </div>
      <div class="stepper">
        <button type="button" class="step-btn" data-act="dec" aria-label="Quitar uno">−</button>
        <span class="step-qty mono">${qty}</span>
        <button type="button" class="step-btn" data-act="inc" aria-label="Agregar uno">+</button>
      </div>
      <span class="row-sub mono">${fmtPrecio(unit * qty)}</span>
    `;
    li.querySelector('[data-act="dec"]').onclick = () => ajustarCantidad(nombre, -1);
    li.querySelector('[data-act="inc"]').onclick = () => ajustarCantidad(nombre, 1);
    lista.appendChild(li);
  }
}

function renderTicker() {
  const list = $('ticker-list');
  if (!state.ordenes.length) {
    list.innerHTML = '<li class="ticker-empty">Sin cobros registrados en este turno</li>';
    return;
  }

  list.innerHTML = '';
  for (const o of state.ordenes) {
    const li = document.createElement('li');
    li.className = 'ticker-row';
    const pagado = o.estado === 'pagado';
    li.innerHTML = `
      <span class="ticker-folio mono">${o.folio}</span>
      <span class="ticker-meta">${o.piezas} pzas · ${o.hora}</span>
      <span class="mono">${fmtPrecio(o.total)}</span>
      <span class="ticker-status ${pagado ? 'pagado' : ''}">${pagado ? 'Pagado' : 'Pendiente'}</span>
      ${pagado ? '<button type="button" class="btn-mini">Ticket</button>' : '<span></span>'}
    `;
    const btnT = li.querySelector('.btn-mini');
    if (btnT) btnT.onclick = () => abrirComprobante(o);
    list.appendChild(li);
  }
}

function abrirComprobante(orden) {
  if (!orden) return;
  $('receipt-folio').textContent = `Orden ${orden.folio} · ${orden.hora} · Pagado`;
  const ul = $('receipt-items');
  ul.innerHTML = '';
  for (const [nombre, qty] of Object.entries(orden.items || {})) {
    const unit = state.precios[nombre] || 0;
    const li = document.createElement('li');
    li.innerHTML = `<span>${qty} × ${nombre}</span><span class="mono">${fmtPrecio(unit * qty)}</span>`;
    ul.appendChild(li);
  }
  $('receipt-total').textContent = fmtPrecio(orden.total);
  $('receipt-ref').textContent = orden.qrId ? `Ref CoDi: ${orden.qrId}` : 'Pago confirmado vía CoDi';
  $('receipt-overlay').hidden = false;
}

// --- Dashboard administrativo (100% datos reales SQLite) ---
async function cargarDashboard() {
  try {
    const d = await api.dashboard();
    $('dash-ventas').textContent = fmtPrecio(d.kpis.ventasHoy);
    $('dash-tx').textContent = String(d.kpis.pagadasHoy);
    $('dash-pend').textContent = `${d.kpis.pendientesHoy} pendiente${d.kpis.pendientesHoy === 1 ? '' : 's'}`;
    $('dash-avg').textContent = fmtPrecio(d.kpis.ticketPromedio);
    $('dash-low').textContent = String(d.kpis.stockBajo);

    renderGraficaVentas(d.ventasPorHora || []);
    renderTopProductos(d.productosMasVendidos || []);
    renderMetodosPago(d.metodosPago || []);
    renderActividadReciente(d.actividadReciente || []);
  } catch (e) {
    if (e.status === 401) return irALogin();
    showToast(e.message, 'error');
  }
}

function renderGraficaVentas(serie) {
  const wrap = $('dash-chart');
  if (!serie.length) {
    wrap.innerHTML = '<p class="empty-state">Aún no hay ventas confirmadas hoy. Los datos aparecerán al completarse el primer cobro CoDi.</p>';
    return;
  }
  const maxVal = Math.max(...serie.map((x) => x.total), 1);
  const w = 520;
  const h = 190;
  const padL = 42;
  const padB = 28;
  const padT = 16;
  const plotW = w - padL - 12;
  const plotH = h - padT - padB;
  const barW = Math.min(44, Math.max(18, Math.floor(plotW / Math.max(serie.length, 4)) - 10));
  const stepX = plotW / serie.length;

  const bars = serie
    .map((pt, i) => {
      const bh = Math.max(4, Math.round((pt.total / maxVal) * plotH));
      const x = Math.round(padL + i * stepX + (stepX - barW) / 2);
      const y = padT + plotH - bh;
      return `
        <g>
          <rect x="${x}" y="${y}" width="${barW}" height="${bh}" rx="4" fill="#b85a14"></rect>
          <text x="${x + barW / 2}" y="${y - 5}" text-anchor="middle" font-size="10" fill="#5d564e" font-family="JetBrains Mono, monospace">${fmtPrecio(pt.total)}</text>
          <text x="${x + barW / 2}" y="${h - 8}" text-anchor="middle" font-size="10" fill="#8a8177" font-family="JetBrains Mono, monospace">${pt.etiqueta}</text>
        </g>
      `;
    })
    .join('');

  wrap.innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" class="sales-svg" role="img" aria-label="Gráfica de ventas por hora">
      <line x1="${padL}" y1="${padT}" x2="${w - 12}" y2="${padT}" stroke="rgba(25,23,20,0.08)" stroke-dasharray="3 3"/>
      <line x1="${padL}" y1="${padT + plotH / 2}" x2="${w - 12}" y2="${padT + plotH / 2}" stroke="rgba(25,23,20,0.08)" stroke-dasharray="3 3"/>
      <line x1="${padL}" y1="${padT + plotH}" x2="${w - 12}" y2="${padT + plotH}" stroke="rgba(25,23,20,0.16)"/>
      <text x="${padL - 6}" y="${padT + 4}" text-anchor="end" font-size="10" fill="#8a8177" font-family="JetBrains Mono, monospace">${fmtPrecio(maxVal)}</text>
      <text x="${padL - 6}" y="${padT + plotH}" text-anchor="end" font-size="10" fill="#8a8177" font-family="JetBrains Mono, monospace">$0</text>
      ${bars}
    </svg>
  `;
}

function renderTopProductos(lista) {
  const ul = $('dash-top-products');
  if (!lista.length) {
    ul.innerHTML = '<li class="empty-state">Sin piezas cobradas hoy</li>';
    return;
  }
  const maxU = Math.max(...lista.map((x) => x.unidades), 1);
  ul.innerHTML = '';
  for (const item of lista) {
    const pct = Math.round((item.unidades / maxU) * 100);
    const li = document.createElement('li');
    li.className = 'rank-row';
    li.innerHTML = `
      <div class="rank-top">
        <span class="rank-name">${item.nombre}</span>
        <span class="rank-meta mono">${item.unidades} u. · ${fmtPrecio(item.ingresos)}</span>
      </div>
      <div class="rank-track"><div class="rank-fill" style="width:${pct}%"></div></div>
    `;
    ul.appendChild(li);
  }
}

function renderMetodosPago(metodos) {
  const wrap = $('dash-methods');
  if (!metodos.length) {
    wrap.innerHTML = '<p class="empty-state">Sin pagos confirmados hoy</p>';
    return;
  }
  wrap.innerHTML = metodos
    .map(
      (m) => `
      <div class="method-row">
        <div>
          <strong>${m.metodo}</strong>
          <span class="panel-hint">${m.transacciones} ${m.transacciones === 1 ? 'cobro' : 'cobros'}</span>
        </div>
        <div class="method-right mono">
          <span>${fmtPrecio(m.monto)}</span>
          <span class="method-pct">${m.porcentaje}%</span>
        </div>
      </div>
    `
    )
    .join('');
}

function renderActividadReciente(lista) {
  const ul = $('dash-activity');
  if (!lista.length) {
    ul.innerHTML = '<li class="empty-state">Sin actividad reciente</li>';
    return;
  }
  ul.innerHTML = '';
  for (const a of lista) {
    const li = document.createElement('li');
    li.className = 'activity-row';
    li.innerHTML = `
      <span class="act-dot ${a.tipo === 'pago' ? 'ok' : ''}"></span>
      <div class="act-main">
        <span class="act-title">${a.titulo}</span>
        <span class="act-sub">${a.detalle}</span>
      </div>
      <span class="mono">${fmtPrecio(a.monto)}</span>
      <span class="act-time mono">${a.hora}</span>
    `;
    ul.appendChild(li);
  }
}

// --- Inventario conectado a ventas ---
async function cargarInventario() {
  try {
    state.inventario = await api.inventario();
    actualizarBadgeStockBajo();
    renderInventarioTabla();
    renderCatalogo();
  } catch (e) {
    if (e.status === 401) return irALogin();
    showToast(e.message, 'error');
  }
}

function renderInventarioTabla() {
  const { items = [], resumen = {}, movimientos = [] } = state.inventario;
  $('inv-summary').textContent = `${resumen.totalUnidades || 0} unidades · ${resumen.stockBajo || 0} en alerta`;

  // Llenar selector de producto si está vacío
  const sel = $('inv-prod');
  if (!sel.options.length && items.length) {
    sel.innerHTML = items.map((i) => `<option value="${i.id}">${i.nombre}</option>`).join('');
  }

  const tbody = $('inv-tbody');
  tbody.innerHTML = '';
  for (const item of items) {
    const tr = document.createElement('tr');
    const etiquetaEstado =
      item.estado === 'agotado' ? 'Agotado' : item.estado === 'bajo' ? 'Stock bajo' : 'Óptimo';
    tr.innerHTML = `
      <td><strong>${item.nombre}</strong></td>
      <td>${item.categoria}</td>
      <td class="num mono">${item.stock}</td>
      <td class="num">
        <input type="number" class="min-input mono" value="${item.stockMinimo}" min="0" max="500" aria-label="Stock mínimo de ${item.nombre}">
      </td>
      <td><span class="stock-pill ${item.estado}">${etiquetaEstado}</span></td>
      <td class="num">
        <div class="inv-quick">
          <button type="button" class="btn-mini" data-q="entrada">+5</button>
          <button type="button" class="btn-mini" data-q="salida">−1</button>
        </div>
      </td>
    `;
    tr.querySelector('.min-input').onchange = async (e) => {
      try {
        const res = await api.actualizarMinimo(item.id, Number(e.target.value));
        state.inventario = res.inventario;
        actualizarBadgeStockBajo();
        renderInventarioTabla();
        renderCatalogo();
        showToast(`Mínimo de ${item.nombre} actualizado`, 'ok');
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
    tr.querySelector('[data-q="entrada"]').onclick = () =>
      ejecutarMovimientoRapido(item.id, 'entrada', 5, 'Reposición rápida');
    tr.querySelector('[data-q="salida"]').onclick = () =>
      ejecutarMovimientoRapido(item.id, 'salida', 1, 'Ajuste rápido');
    tbody.appendChild(tr);
  }

  const movList = $('inv-movs');
  if (!movimientos.length) {
    movList.innerHTML = '<li class="empty-state">Sin movimientos registrados aún</li>';
    return;
  }
  movList.innerHTML = '';
  for (const m of movimientos) {
    const li = document.createElement('li');
    li.className = 'mov-row';
    const signo = m.tipo === 'entrada' ? '+' : '−';
    li.innerHTML = `
      <span class="mov-badge ${m.tipo}">${m.tipo}</span>
      <div class="mov-main">
        <strong>${m.productoNombre} (${signo}${m.cantidad})</strong>
        <span>${m.motivo || 'Movimiento'} · ${m.stockAnterior}→${m.stockNuevo}</span>
      </div>
      <span class="mov-time mono">${m.hora}</span>
    `;
    movList.appendChild(li);
  }
}

async function ejecutarMovimientoRapido(productoId, tipo, cantidad, motivo) {
  try {
    const res = await api.moverInventario({ productoId, tipo, cantidad, motivo });
    state.inventario = res.inventario;
    actualizarBadgeStockBajo();
    renderInventarioTabla();
    renderCatalogo();
    showToast(`Inventario actualizado (${tipo} ${cantidad})`, 'ok');
  } catch (e) {
    if (e.status === 401 || e.status === 403) return irALogin();
    showToast(e.message, 'error');
  }
}

// --- Cajas YOLO ---
function dibujarCajas(boxes = []) {
  const layer = $('boxes-layer');
  layer.innerHTML = '';
  if (!boxes.length) return;

  const visor = $('visor');
  const media = $('preview').hidden ? $('v') : $('preview');
  const natW = media.videoWidth || media.naturalWidth;
  const natH = media.videoHeight || media.naturalHeight;
  if (!natW || !natH) return;

  const vw = visor.clientWidth;
  const vh = visor.clientHeight;
  const scale = Math.min(vw / natW, vh / natH);
  const drawW = natW * scale;
  const drawH = natH * scale;
  const offX = (vw - drawW) / 2;
  const offY = (vh - drawH) / 2;

  const delays = [0, 45, 80, 110];
  boxes.forEach((b, i) => {
    const el = document.createElement('div');
    el.className = 'det-box';
    el.style.left = `${offX + b.x1 * drawW}px`;
    el.style.top = `${offY + b.y1 * drawH}px`;
    el.style.width = `${Math.max(12, (b.x2 - b.x1) * drawW)}px`;
    el.style.height = `${Math.max(12, (b.y2 - b.y1) * drawH)}px`;
    el.style.setProperty('--delay', `${delays[Math.min(i, delays.length - 1)]}ms`);

    const tag = document.createElement('span');
    tag.className = 'det-tag';
    tag.textContent = `${b.label} ${Math.round((b.conf || 0) * 100)}%`;
    el.appendChild(tag);
    layer.appendChild(el);
  });
}

// --- Cámara y captura (con prioridad a DroidCam) ---
async function iniciarCamara(deviceId) {
  $('cam-estado').textContent = 'Activando cámara…';
  if (state.streamActual) state.streamActual.getTracks().forEach((t) => t.stop());

  if (!navigator.mediaDevices?.getUserMedia) {
    $('cam-estado').textContent = 'El navegador requiere http://localhost:3000 o HTTPS para la cámara. Puedes usar "Subir foto".';
    return;
  }

  const opciones = [];
  if (deviceId) {
    opciones.push({ video: { deviceId: { exact: deviceId } }, audio: false });
  } else {
    try {
      const prev = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      const dc = prev.find((c) => /droidcam/i.test(c.label));
      if (dc?.deviceId) opciones.push({ video: { deviceId: { exact: dc.deviceId } }, audio: false });
    } catch {}
    opciones.push(
      { video: { facingMode: { ideal: 'environment' } }, audio: false },
      { video: true, audio: false }
    );
  }

  let ultimoError = null;
  for (const opt of opciones) {
    try {
      const s = await navigator.mediaDevices.getUserMedia(opt);
      state.streamActual = s;
      const v = $('v');
      v.srcObject = s;
      v.hidden = false;
      $('preview').hidden = true;
      $('volver-cam').hidden = true;
      $('boxes-layer').innerHTML = '';
      state.fotoSubidaB64 = null;
      await v.play().catch(() => {});
      $('cam-estado').textContent = '';
      await listarCamaras(s.getVideoTracks()[0]?.getSettings?.().deviceId, !deviceId);
      return;
    } catch (e) {
      ultimoError = e;
    }
  }

  const razones = {
    NotAllowedError: 'Permiso de cámara denegado. Actívalo en el icono de cámara de la barra del navegador.',
    NotFoundError: 'No se encontró ninguna cámara conectada.',
    NotReadableError: 'La cámara está ocupada por otra app (Zoom, OBS o Cámara de Windows).',
  };
  $('cam-estado').textContent = (razones[ultimoError?.name] || 'No se pudo abrir la cámara.') + ' Puedes elegir otra arriba o usar "Subir foto".';
  await listarCamaras(null, false);
}

async function listarCamaras(activaId, preferirMejor) {
  try {
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    const sel = $('camaras');
    if (!cams.length) { sel.hidden = true; return; }
    sel.innerHTML = cams.map((c, i) => `<option value="${c.deviceId}">${c.label || `Cámara ${i + 1}`}</option>`).join('');
    const activa = cams.find((c) => c.deviceId === activaId);
    const droidcam = cams.find((c) => /droidcam/i.test(c.label));
    const esVirtualNoDeseada = (c) => /virtual|obs|snap/i.test(c.label) && !/droidcam/i.test(c.label);

    if (preferirMejor) {
      if (droidcam && droidcam.deviceId !== activaId) return iniciarCamara(droidcam.deviceId);
      const real = cams.find((c) => !esVirtualNoDeseada(c));
      if (activa && esVirtualNoDeseada(activa) && real) return iniciarCamara(real.deviceId);
    }
    if (activaId) sel.value = activaId;
    sel.hidden = false;
  } catch {}
}

if (navigator.mediaDevices?.addEventListener) {
  navigator.mediaDevices.addEventListener('devicechange', async () => {
    const activaId = state.streamActual?.getVideoTracks?.()[0]?.getSettings?.().deviceId;
    await listarCamaras(activaId, true);
  });
}

async function analizarBase64(b64) {
  $('leer').disabled = true;
  $('leer-label').textContent = 'Analizando…';
  $('visor').classList.add('scanning');
  $('boxes-layer').innerHTML = '';
  $('msg').textContent = '';
  $('msg').className = 'ticket-msg';

  try {
    const r = await api.analizar(b64);
    dibujarCajas(r.boxes || []);
    const encontrados = Object.keys(r.items || {}).length;
    if (encontrados > 0) {
      sumarItems(r.items, 'ia');
    } else {
      $('msg').textContent = r.sin_identificar
        ? `${r.sin_identificar} pieza(s) fuera del catálogo IA. Agrégalas abajo con un toque.`
        : 'No se detectaron piezas de concha o dona. Prueba desde arriba o agrégalas manualmente.';
    }
  } catch (e) {
    if (e.status === 401 || e.status === 403) return irALogin();
    $('msg').textContent = e.message;
    $('msg').className = 'ticket-msg error';
    showToast(e.message, 'error');
  } finally {
    $('leer').disabled = false;
    $('leer-label').textContent = 'Leer y sumar a la orden';
    $('visor').classList.remove('scanning');
  }
}

function cancelarPolling() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
  if (state.qrCountdownTimer) {
    clearInterval(state.qrCountdownTimer);
    state.qrCountdownTimer = null;
  }
}

function iniciarCuentaRegresivaQr(segundos = 600) {
  let restante = segundos;
  const el = $('qr-timer');
  const pintar = () => {
    const m = String(Math.floor(restante / 60)).padStart(2, '0');
    const s = String(restante % 60).padStart(2, '0');
    el.textContent = `Expira en ${m}:${s}`;
    el.classList.toggle('urgente', restante <= 60);
  };
  pintar();
  state.qrCountdownTimer = setInterval(() => {
    restante -= 1;
    if (restante <= 0) {
      cancelarPolling();
      state.qrActivoId = null;
      $('qr-box').hidden = true;
      $('orden-estado').textContent = 'Expirado';
      $('msg').textContent = 'El código QR expiró. Genera uno nuevo para cobrar.';
      $('msg').className = 'ticket-msg error';
      $('cobrar').disabled = calcularTotalActual() <= 0;
      return;
    }
    pintar();
  }, 1000);
}

async function iniciarCobro() {
  $('cobrar').disabled = true;
  $('msg').textContent = 'Generando QR CoDi…';
  $('msg').className = 'ticket-msg';
  try {
    const r = await api.cobro(state.ordenItems);
    state.qrActivoId = r.id;
    state.folio = r.siguienteFolio || state.folio;
    if (r.orden) {
      state.ordenes.unshift(r.orden);
      renderTicker();
    }
    renderCorte(r.corte);
    $('qr').src = r.qr;
    $('qr-box').hidden = false;
    $('btn-imprimir-ultimo').hidden = true;
    $('btn-simular').hidden = !state.demo;
    $('msg').textContent = 'Esperando confirmación de pago…';

    cancelarPolling();
    iniciarCuentaRegresivaQr(600);
    state.pollTimer = setInterval(async () => {
      try {
        const res = await api.estado(r.id);
        if (res.estado !== 'pagado') return;
        cancelarPolling();
        document.body.classList.add('pagado');
        $('ticket').classList.add('pagado');
        $('orden-estado').textContent = 'Pagado';
        $('orden-estado').classList.add('pagado');
        $('qr-box').hidden = true;
        $('msg').textContent = `Pago recibido por ${fmtPrecio(r.monto)}`;
        $('msg').className = 'ticket-msg ok';
        showToast(`Pago recibido: ${fmtPrecio(r.monto)}`, 'ok');

        const ord = state.ordenes.find((x) => x.qrId === r.id);
        if (ord) {
          ord.estado = 'pagado';
          state.ultimaOrdenPagada = ord;
          $('btn-imprimir-ultimo').hidden = false;
        }
        renderTicker();
        renderCorte(res.corte);
        // Actualiza inventario tras el descuento automático de la venta
        api.inventario().then((inv) => {
          state.inventario = inv;
          actualizarBadgeStockBajo();
          renderCatalogo();
        }).catch(() => {});

        if ('speechSynthesis' in window) {
          const u = new SpeechSynthesisUtterance(`Pago recibido. ${r.monto} pesos. Gracias.`);
          u.lang = 'es-MX';
          speechSynthesis.speak(u);
        }
      } catch (e) {
        if (e.status === 401) irALogin();
      }
    }, 1500);
  } catch (e) {
    if (e.status === 401 || e.status === 403) return irALogin();
    $('msg').textContent = e.message;
    $('msg').className = 'ticket-msg error';
    $('cobrar').disabled = false;
  }
}

async function abrirAuditoria() {
  $('audit-overlay').hidden = false;
  $('audit-list').innerHTML = '<li class="ticker-empty">Cargando eventos…</li>';
  try {
    const { eventos } = await api.auditoria();
    if (!eventos?.length) {
      $('audit-list').innerHTML = '<li class="ticker-empty">Sin eventos registrados</li>';
      return;
    }
    $('audit-list').innerHTML = '';
    for (const ev of eventos) {
      const li = document.createElement('li');
      li.className = 'audit-row';
      li.innerHTML = `
        <span class="audit-ev mono">${ev.evento}</span>
        <span class="audit-det">${ev.detalle || '—'}</span>
        <span class="audit-meta mono">${ev.hora}</span>
      `;
      $('audit-list').appendChild(li);
    }
  } catch (e) {
    if (e.status === 401) return irALogin();
    $('audit-list').innerHTML = `<li class="ticker-empty">${e.message}</li>`;
  }
}

// --- Eventos ---
$('catalogo-buscar').oninput = (e) => {
  state.busqueda = e.target.value;
  renderCatalogo();
};

$('inv-form').onsubmit = async (e) => {
  e.preventDefault();
  await ejecutarMovimientoRapido(
    $('inv-prod').value,
    $('inv-tipo').value,
    Number($('inv-qty').value),
    $('inv-motivo').value.trim()
  );
  $('inv-motivo').value = '';
};

$('btn-refresh-dash').onclick = cargarDashboard;
$('btn-refresh-inv').onclick = cargarInventario;

$('btn-lock').onclick = async () => {
  await api.logout().catch(() => {});
  irALogin();
};
$('btn-audit').onclick = abrirAuditoria;
$('btn-close-audit').onclick = () => { $('audit-overlay').hidden = true; };
$('audit-overlay').onclick = (e) => { if (e.target === $('audit-overlay')) $('audit-overlay').hidden = true; };
$('btn-imprimir-ultimo').onclick = () => abrirComprobante(state.ultimaOrdenPagada);
$('btn-do-print').onclick = () => window.print();
$('btn-close-receipt').onclick = () => { $('receipt-overlay').hidden = true; };
$('receipt-overlay').onclick = (e) => { if (e.target === $('receipt-overlay')) $('receipt-overlay').hidden = true; };

$('camaras').onchange = (e) => iniciarCamara(e.target.value);
$('volver-cam').onclick = () => {
  $('preview').hidden = true;
  $('v').hidden = false;
  $('volver-cam').hidden = true;
  $('boxes-layer').innerHTML = '';
  state.fotoSubidaB64 = null;
};

$('archivo').onchange = (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  const img = new Image();
  img.onload = () => {
    const max = 1280;
    const esc = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * esc);
    c.height = Math.round(img.height * esc);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const dataUrl = c.toDataURL('image/jpeg', 0.85);
    state.fotoSubidaB64 = dataUrl.split(',')[1];
    $('preview').src = dataUrl;
    $('preview').hidden = false;
    $('v').hidden = true;
    $('volver-cam').hidden = false;
    analizarBase64(state.fotoSubidaB64);
  };
  img.src = URL.createObjectURL(f);
  e.target.value = '';
};

$('leer').onclick = async () => {
  if (state.fotoSubidaB64 && !$('preview').hidden) return analizarBase64(state.fotoSubidaB64);
  const v = $('v');
  if (!v.videoWidth || !v.videoHeight) {
    $('msg').textContent = 'La cámara aún no da imagen. Permite el acceso o usa "Subir foto".';
    return;
  }
  const c = document.createElement('canvas');
  c.width = v.videoWidth;
  c.height = v.videoHeight;
  c.getContext('2d').drawImage(v, 0, 0);
  await analizarBase64(c.toDataURL('image/jpeg', 0.85).split(',')[1]);
};

$('btn-nueva-orden').onclick = nuevaOrden;
$('cobrar').onclick = iniciarCobro;
$('btn-simular').onclick = () => { if (state.qrActivoId) api.simular(state.qrActivoId); };

// --- Arranque ---
async function init() {
  try {
    const st = await api.authStatus();
    if (!st.autenticado) return irALogin();
    setCsrfToken(st.csrfToken);
    state.demo = Boolean(st.demo);
    const badge = st.vision?.yolo && st.vision?.claude
      ? 'YOLO + Claude'
      : st.vision?.yolo
        ? 'YOLOv8 integrado'
        : 'Modo manual';
    $('vision-badge').textContent = badge;
    $('status-dot').classList.toggle('offline', !st.vision?.yolo && !st.vision?.claude);
    await cargarDatosCaja();
  } catch {
    return irALogin();
  }
  iniciarCamara();
}

init();
