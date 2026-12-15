import { api } from './api.js';

const $ = (id) => document.getElementById(id);

const state = {
  autenticado: false,
  demo: false,
  precios: {},
  productos: [],
  ordenItems: {}, // Orden acumulativa activa: { nombre: cantidad }
  folio: '#001',
  ordenes: [],
  qrActivoId: null,
  pollTimer: null,
  streamActual: null,
  fotoSubidaB64: null,
  totalMostrado: 0,
  pinBuffer: '',
};

// --- Toasts interrumpibles (transiciones CSS) ---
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

// --- Animación suave de números (tabular-nums) ---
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

// --- Autenticación POS por PIN ---
function renderPinDots() {
  const dots = $('pin-dots').children;
  for (let i = 0; i < dots.length; i++) {
    dots[i].classList.toggle('filled', i < state.pinBuffer.length);
  }
}

function mostrarBloqueo(mensaje = '') {
  state.autenticado = false;
  state.pinBuffer = '';
  renderPinDots();
  $('pin-error').textContent = mensaje;
  $('pin-overlay').hidden = false;
}

async function intentarLogin() {
  const pin = state.pinBuffer;
  $('pin-error').textContent = '';
  try {
    await api.login(pin);
    $('pin-overlay').hidden = true;
    state.autenticado = true;
    await cargarDatosCaja();
    showToast('Caja desbloqueada', 'ok');
  } catch (e) {
    state.pinBuffer = '';
    renderPinDots();
    $('pin-error').textContent = e.message;
    const dots = $('pin-dots');
    dots.classList.remove('shake');
    void dots.offsetWidth;
    dots.classList.add('shake');
  }
}

function agregarDigitoPin(d) {
  if (state.pinBuffer.length >= 4) return;
  state.pinBuffer += d;
  renderPinDots();
  if (state.pinBuffer.length === 4) intentarLogin();
}

// --- Carga inicial del catálogo y órdenes ---
async function cargarDatosCaja() {
  const data = await api.catalogo();
  state.precios = data.precios || {};
  state.productos = data.productos || [];
  state.folio = data.siguienteFolio || '#001';
  state.ordenes = data.ordenes || [];
  $('orden-folio').textContent = state.folio;
  renderCatalogo();
  renderTicket();
  renderTicker();
}

function renderCatalogo() {
  const grid = $('catalogo-grid');
  grid.innerHTML = '';
  for (const p of state.productos) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cat-btn';
    btn.title = p.detectadoPorIA ? `${p.nombre} (también detectado por YOLO)` : p.nombre;
    btn.innerHTML = `
      <span class="cat-top">
        <span class="cat-name">${p.nombre}</span>
        ${p.detectadoPorIA ? '<span class="cat-ia-dot" title="Detectado por IA"></span>' : ''}
      </span>
      <span class="cat-price mono">${fmtPrecio(p.precio)}</span>
    `;
    btn.onclick = () => {
      sumarItems({ [p.id]: 1 }, 'manual');
    };
    grid.appendChild(btn);
  }
}

// --- Lógica de orden acumulativa ---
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

  // Si ya había un cobro QR abierto o pagado, al escanear algo nuevo se limpia el QR previo
  if (state.qrActivoId) {
    cancelarPolling();
    $('qr-box').hidden = true;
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
  if (siguiente <= 0) {
    delete state.ordenItems[nombre];
  } else {
    state.ordenItems[nombre] = Math.min(99, siguiente);
  }
  renderTicket(siguiente > 0 ? [nombre] : []);
}

function nuevaOrden() {
  cancelarPolling();
  state.ordenItems = {};
  state.qrActivoId = null;
  $('qr-box').hidden = true;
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
  $('shift-count').textContent = `${state.ordenes.length} ${state.ordenes.length === 1 ? 'orden' : 'órdenes'} en turno`;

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
    `;
    list.appendChild(li);
  }
}

// --- Dibujo de cajas de detección YOLO sobre el visor ---
function dibujarCajas(boxes = []) {
  const layer = $('boxes-layer');
  layer.innerHTML = '';
  if (!boxes.length) return;

  const visor = $('visor');
  const media = $('preview').hidden ? $('v') : $('preview');
  const natW = media.videoWidth || media.naturalWidth;
  const natH = media.videoHeight || media.naturalHeight;
  if (!natW || !natH) return;

  // Calcula el rectángulo real del contenido dentro de object-fit: contain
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

// --- Cámara y captura ---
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
      // Si DroidCam está disponible y no es la activa, cambia automáticamente a DroidCam.
      if (droidcam && droidcam.deviceId !== activaId) {
        return iniciarCamara(droidcam.deviceId);
      }
      const real = cams.find((c) => !esVirtualNoDeseada(c));
      if (activa && esVirtualNoDeseada(activa) && real) {
        return iniciarCamara(real.deviceId);
      }
    }
    if (activaId) sel.value = activaId;
    sel.hidden = false;
  } catch {
    // Sin permisos para enumerar
  }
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
    if (e.status === 401) {
      mostrarBloqueo('Tu sesión expiró. Ingresa tu PIN.');
    } else {
      $('msg').textContent = e.message;
      $('msg').className = 'ticket-msg error';
      showToast(e.message, 'error');
    }
  } finally {
    $('leer').disabled = false;
    $('leer-label').textContent = 'Leer y sumar a la orden';
    $('visor').classList.remove('scanning');
  }
}

// --- Cobro CoDi (misma lógica de endpoints que el servidor original) ---
function cancelarPolling() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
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
    $('qr').src = r.qr;
    $('qr-box').hidden = false;
    $('btn-simular').hidden = !state.demo;
    $('msg').textContent = 'Esperando confirmación de pago…';

    cancelarPolling();
    state.pollTimer = setInterval(async () => {
      try {
        const { estado } = await api.estado(r.id);
        if (estado !== 'pagado') return;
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
        if (ord) ord.estado = 'pagado';
        renderTicker();

        if ('speechSynthesis' in window) {
          const u = new SpeechSynthesisUtterance(`Pago recibido. ${r.monto} pesos. Gracias.`);
          u.lang = 'es-MX';
          speechSynthesis.speak(u);
        }
      } catch {
        // Reintenta en el siguiente ciclo
      }
    }, 1500);
  } catch (e) {
    if (e.status === 401) {
      mostrarBloqueo('Tu sesión expiró. Ingresa tu PIN.');
    } else {
      $('msg').textContent = e.message;
      $('msg').className = 'ticket-msg error';
      $('cobrar').disabled = false;
    }
  }
}

// --- Eventos ---
document.querySelectorAll('[data-digit]').forEach((btn) => {
  btn.onclick = () => agregarDigitoPin(btn.dataset.digit);
});
$('pin-clear').onclick = () => { state.pinBuffer = ''; renderPinDots(); $('pin-error').textContent = ''; };
$('pin-back').onclick = () => { state.pinBuffer = state.pinBuffer.slice(0, -1); renderPinDots(); };

window.addEventListener('keydown', (e) => {
  if ($('pin-overlay').hidden) return;
  if (/^\d$/.test(e.key)) agregarDigitoPin(e.key);
  else if (e.key === 'Backspace') { state.pinBuffer = state.pinBuffer.slice(0, -1); renderPinDots(); }
});

$('btn-lock').onclick = async () => {
  await api.logout().catch(() => {});
  mostrarBloqueo();
};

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
  if (state.fotoSubidaB64 && !$('preview').hidden) {
    return analizarBase64(state.fotoSubidaB64);
  }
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
    state.demo = Boolean(st.demo);
    const badge = st.vision?.yolo && st.vision?.claude
      ? 'YOLO + Claude'
      : st.vision?.yolo
        ? 'YOLOv8 local'
        : 'Modo manual';
    $('vision-badge').textContent = badge;
    $('status-dot').classList.toggle('offline', !st.vision?.yolo && !st.vision?.claude);

    if (st.autenticado) {
      state.autenticado = true;
      await cargarDatosCaja();
    } else {
      mostrarBloqueo();
    }
  } catch {
    $('status-dot').classList.add('offline');
    $('vision-badge').textContent = 'Sin conexión';
  }
  iniciarCamara();
}

init();
