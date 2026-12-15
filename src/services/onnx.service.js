import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const MODEL_PATH = path.resolve(process.env.ONNX_MODEL_PATH || 'best.onnx');
const INPUT_SIZE = 640;
const NAMES = ['bolillo', 'concha', 'cuernito', 'dona', 'empanada', 'oreja', 'polvorón', 'otro'];
const CONFIABLES = new Set(
  (process.env.DETECTOR_CLASES || 'concha,dona')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
);
const CONF_DEFAULT = Number(process.env.DETECTOR_CONF || '0.25');
const IOU_THRESHOLD = 0.45;

let sessionPromise = null;

export function tieneModeloOnnx() {
  return fs.existsSync(MODEL_PATH);
}

async function getSession() {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const ort = await import('onnxruntime-node');
      return ort.InferenceSession.create(MODEL_PATH, {
        executionProviders: ['cpu'],
        intraOpNumThreads: 2,
        interOpNumThreads: 1,
        graphOptimizationLevel: 'basic',
      });
    })();
  }
  return sessionPromise;
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function iou(a, b) {
  const x1 = Math.max(a.x1, b.x1);
  const y1 = Math.max(a.y1, b.y1);
  const x2 = Math.min(a.x2, b.x2);
  const y2 = Math.min(a.y2, b.y2);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  return inter / (areaA + areaB - inter + 1e-6);
}

function nms(boxes, iouThr = IOU_THRESHOLD) {
  boxes.sort((a, b) => b.conf - a.conf);
  const kept = [];
  for (const box of boxes) {
    if (!kept.some((k) => k.cls === box.cls && iou(k, box) > iouThr)) {
      kept.push(box);
    }
  }
  return kept;
}

function rgbToNchwFloat32(rgbBuf, width, height) {
  const area = width * height;
  const out = new Float32Array(3 * area);
  for (let i = 0, j = 0; i < area; i++, j += 3) {
    out[i] = rgbBuf[j] / 255;
    out[area + i] = rgbBuf[j + 1] / 255;
    out[2 * area + i] = rgbBuf[j + 2] / 255;
  }
  return out;
}

async function predecirLienzo(rgb640, conf, mapBox) {
  const ort = await import('onnxruntime-node');
  const session = await getSession();
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];

  const tensor = new ort.Tensor('float32', rgbToNchwFloat32(rgb640, INPUT_SIZE, INPUT_SIZE), [
    1,
    3,
    INPUT_SIZE,
    INPUT_SIZE,
  ]);
  const outputs = await session.run({ [inputName]: tensor });
  const data = outputs[outputName].data;
  const [, channels, numBoxes] = outputs[outputName].dims; // [1, 12, 8400]
  const numClasses = channels - 4;

  const raw = [];
  for (let i = 0; i < numBoxes; i++) {
    let bestCls = -1;
    let bestScore = conf;
    for (let c = 0; c < numClasses; c++) {
      const s = data[(4 + c) * numBoxes + i];
      if (s > bestScore) {
        bestScore = s;
        bestCls = c;
      }
    }
    if (bestCls === -1) continue;

    const cx = data[i];
    const cy = data[numBoxes + i];
    const bw = data[2 * numBoxes + i];
    const bh = data[3 * numBoxes + i];
    const [x1, y1, x2, y2] = mapBox(cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2);

    raw.push({
      cls: bestCls,
      clase: NAMES[bestCls] || 'otro',
      conf: Math.round(bestScore * 1000) / 1000,
      x1: Math.round(clamp01(x1) * 10000) / 10000,
      y1: Math.round(clamp01(y1) * 10000) / 10000,
      x2: Math.round(clamp01(x2) * 10000) / 10000,
      y2: Math.round(clamp01(y2) * 10000) / 10000,
    });
  }
  return nms(raw);
}

function promedioEsquinas(rgb, w, h) {
  const pts = [0, (w - 1) * 3, (h - 1) * w * 3, (h * w - 1) * 3];
  let r = 0, g = 0, b = 0;
  for (const idx of pts) {
    r += rgb[idx] || 0;
    g += rgb[idx + 1] || 0;
    b += rgb[idx + 2] || 0;
  }
  return { r: Math.round(r / 4), g: Math.round(g / 4), b: Math.round(b / 4), alpha: 1 };
}

export async function detectarConOnnx(imagenBase64) {
  const buf = Buffer.from(imagenBase64, 'base64');
  const base = sharp(buf, { limitInputPixels: 16_000_000 }).rotate().removeAlpha();
  const meta = await base.metadata();
  const origW = meta.width || 640;
  const origH = meta.height || 640;

  // 1. Pasada normal con letterbox estándar de YOLOv8 (114, 114, 114)
  const scale = Math.min(INPUT_SIZE / origW, INPUT_SIZE / origH);
  const nw = Math.max(1, Math.round(origW * scale));
  const nh = Math.max(1, Math.round(origH * scale));
  const ox = Math.floor((INPUT_SIZE - nw) / 2);
  const oy = Math.floor((INPUT_SIZE - nh) / 2);

  const mainRgb = await base
    .clone()
    .resize(nw, nh, { fit: 'fill' })
    .extend({
      top: oy,
      bottom: INPUT_SIZE - nh - oy,
      left: ox,
      right: INPUT_SIZE - nw - ox,
      background: { r: 114, g: 114, b: 114, alpha: 1 },
    })
    .raw()
    .toBuffer();

  let dets = await predecirLienzo(mainRgb, CONF_DEFAULT, (x1, y1, x2, y2) => [
    (x1 - ox) / nw,
    (y1 - oy) / nh,
    (x2 - ox) / nw,
    (y2 - oy) / nh,
  ]);

  // 2. Reintento multi-escala cuando la foto es un acercamiento de 1 pieza
  if (!dets.some((d) => CONFIABLES.has(d.clase))) {
    const thumbRgb = await base.clone().resize(nw, nh, { fit: 'fill' }).raw().toBuffer();
    const bg = promedioEsquinas(thumbRgb, nw, nh);
    const confZoom = Math.min(CONF_DEFAULT, 0.22);

    for (const esc of [0.55, 0.35, 0.24]) {
      const zw = Math.max(1, Math.round(nw * esc));
      const zh = Math.max(1, Math.round(nh * esc));
      const zox = Math.floor((INPUT_SIZE - zw) / 2);
      const zoy = Math.floor((INPUT_SIZE - zh) / 2);
      const zoomRgb = await base
        .clone()
        .resize(zw, zh, { fit: 'fill' })
        .extend({
          top: zoy,
          bottom: INPUT_SIZE - zh - zoy,
          left: zox,
          right: INPUT_SIZE - zw - zox,
          background: bg,
        })
        .raw()
        .toBuffer();

      const dets2 = await predecirLienzo(zoomRgb, confZoom, (x1, y1, x2, y2) => [
        (x1 - zox) / zw,
        (y1 - zoy) / zh,
        (x2 - zox) / zw,
        (y2 - zoy) / zh,
      ]);
      if (dets2.some((d) => CONFIABLES.has(d.clase))) {
        dets = dets2;
        break;
      }
    }
  }

  const items = {};
  const boxes = [];
  let otros = 0;
  for (const d of dets) {
    if (CONFIABLES.has(d.clase)) {
      items[d.clase] = (items[d.clase] || 0) + 1;
      boxes.push({
        label: d.clase,
        conf: d.conf,
        x1: d.x1,
        y1: d.y1,
        x2: d.x2,
        y2: d.y2,
      });
    } else if (d.clase === 'otro') {
      otros += 1;
    }
  }

  return {
    items,
    cubre: [...CONFIABLES].sort(),
    otros,
    boxes,
  };
}
