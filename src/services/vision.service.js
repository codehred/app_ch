import fs from 'node:fs';
import { CONFIG, TIENE_CLAUDE } from '../config/env.js';
import { CATALOGO, limpiarItems, calcularTotal } from '../config/catalogo.js';
import { tieneModeloOnnx, detectarConOnnx } from './onnx.service.js';

// Fotos de referencia opcionales para Claude (si algún día se activa ANTHROPIC_API_KEY).
const REFS = Object.keys(CATALOGO).flatMap((n) =>
  fs.existsSync(`refs/${n}.jpg`)
    ? [
        { type: 'text', text: `Referencia, así se ve una pieza de "${n}":` },
        {
          type: 'image',
          source: {
            type: 'base64',
            media_type: 'image/jpeg',
            data: fs.readFileSync(`refs/${n}.jpg`).toString('base64'),
          },
        },
      ]
    : []
);

export function validarImagenJpegBase64(b64) {
  if (typeof b64 !== 'string' || b64.length < 64) {
    return { ok: false, error: 'La imagen está vacía o incompleta.' };
  }
  if (b64.length > CONFIG.MAX_IMAGE_B64_CHARS) {
    return { ok: false, error: 'La imagen excede el tamaño máximo permitido (6 MB).' };
  }
  // Validación rápida de firma mágica JPEG (FF D8 FF) en los primeros bytes decodificados.
  try {
    const head = Buffer.from(b64.slice(0, 16), 'base64');
    if (head.length < 3 || head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) {
      return { ok: false, error: 'Formato inválido: solo se aceptan imágenes JPEG.' };
    }
  } catch {
    return { ok: false, error: 'Imagen base64 malformada.' };
  }
  return { ok: true };
}

export async function analizarCharola(imagenBase64) {
  let items = {};
  let sinIdentificar = 0;
  let boxes = [];
  let cubre = [];
  let fuente = '';

  if (TIENE_CLAUDE) {
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': CONFIG.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: CONFIG.MODELO,
          max_tokens: 400,
          messages: [
            {
              role: 'user',
              content: [
                ...REFS,
                { type: 'text', text: 'Ahora, la charola a analizar:' },
                { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: imagenBase64 } },
                {
                  type: 'text',
                  text: `Es una charola de panadería. Cuenta las piezas de pan visibles. Usa SOLO estos nombres: ${Object.keys(CATALOGO).join(', ')}. Responde únicamente JSON: {"items":{"nombre":cantidad},"sin_identificar":n}`,
                },
              ],
            },
          ],
        }),
      });
      const j = await r.json();
      if (!r.ok || !j.content?.[0]?.text) throw new Error(j.error?.message || `Anthropic ${r.status}`);
      const datos = JSON.parse(j.content[0].text.match(/\{[\s\S]*\}/)[0]);
      items = limpiarItems(datos.items);
      sinIdentificar = Number(datos.sin_identificar) || 0;
      fuente = 'claude';
    } catch (e) {
      if (!CONFIG.DETECTOR_URL && !tieneModeloOnnx()) throw e;
      console.error('[VISION] Claude no disponible, usando detector YOLO:', e.message);
    }
  }

  if (CONFIG.DETECTOR_URL) {
    try {
      const rd = await fetch(CONFIG.DETECTOR_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(CONFIG.DETECTOR_API_TOKEN
            ? { authorization: `Bearer ${CONFIG.DETECTOR_API_TOKEN}` }
            : {}),
        },
        body: JSON.stringify({ imagen: imagenBase64 }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!rd.ok) throw new Error(`Detector HTTP ${rd.status}`);
      const d = await rd.json();
      const detItems = limpiarItems(d.items);
      for (const n of Object.keys(detItems)) items[n] = detItems[n];
      if (!fuente) sinIdentificar = Number(d.otros) || 0;
      if (Array.isArray(d.boxes)) boxes = d.boxes;
      if (Array.isArray(d.cubre)) cubre = d.cubre;
      fuente = fuente ? 'detector+claude' : 'detector';
    } catch (e) {
      if (!fuente && !tieneModeloOnnx()) throw e;
      console.error('[VISION] Detector externo no disponible:', e.message);
    }
  }

  if (!fuente && tieneModeloOnnx()) {
    const d = await detectarConOnnx(imagenBase64);
    const detItems = limpiarItems(d.items);
    for (const n of Object.keys(detItems)) items[n] = detItems[n];
    sinIdentificar = Number(d.otros) || 0;
    if (Array.isArray(d.boxes)) boxes = d.boxes;
    if (Array.isArray(d.cubre)) cubre = d.cubre;
    fuente = 'onnx';
  }

  if (!fuente) {
    throw new Error('Configura DETECTOR_URL o ANTHROPIC_API_KEY en .env');
  }

  console.log('[VISION] Lectura:', fuente, items);
  return {
    items,
    precios: CATALOGO,
    sin_identificar: sinIdentificar,
    total: calcularTotal(items),
    boxes,
    cubre,
    fuente,
  };
}
