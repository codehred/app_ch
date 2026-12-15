# Detector de pan para Charola (servicio local en 127.0.0.1:8000).
# Devuelve conteo por categoría del catálogo y cajas normalizadas (0..1) para la interfaz.
#   Probar con una foto:  .\.venv\Scripts\python.exe detector.py foto.jpg
#   Servicio:             .\.venv\Scripts\python.exe -m uvicorn detector:app --host 127.0.0.1 --port 8000
import base64, hmac, io, os, re, sys, unicodedata
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel
from PIL import Image

# Defensa contra bombas de descompresión de imagen (DoS por RAM).
Image.MAX_IMAGE_PIXELS = 16_000_000
MAX_B64_CHARS = 8_500_000

if os.path.exists(".env"):
    for linea in open(".env", encoding="utf-8"):
        m = re.match(r"\s*([A-Za-z_]\w*)\s*=\s*(.*?)\s*$", linea)
        if m and not linea.lstrip().startswith("#"):
            os.environ.setdefault(m[1], m[2].strip("\"'"))

CONF = float(os.environ.get("DETECTOR_CONF", "0.25"))
DETECTOR_API_TOKEN = os.environ.get("DETECTOR_API_TOKEN", "")

CLAVES = [("concha", "concha"), ("cuern", "cuernito"), ("croissant", "cuernito"),
          ("bolillo", "bolillo"), ("telera", "bolillo"), ("oreja", "oreja"),
          ("empanada", "empanada"), ("dona", "dona"), ("donut", "dona"),
          ("elote", "pan de elote"), ("polvor", "polvorón")]

def categoria(nombre):
    n = unicodedata.normalize("NFD", str(nombre)).encode("ascii", "ignore").decode().lower()
    n = re.sub(r"^\d+[-_ ]*", "", n)
    return next((cat for clave, cat in CLAVES if clave in n), None)

from ultralytics import YOLO
modelo = YOLO("best.pt")
NOMBRES = list(modelo.names.values())
if not DETECTOR_API_TOKEN:
    print("[SEGURIDAD] DETECTOR_API_TOKEN no está configurado; no expongas el detector mediante un túnel público.", flush=True)
# Calienta el modelo al arrancar para que la primera foto responda rápido
modelo.predict(Image.new("RGB", (320, 320)), imgsz=640, verbose=False)

# Clases con alta precisión en test (dona mAP50 0.98, concha 0.77).
CONFIABLES = {c.strip() for c in os.environ.get("DETECTOR_CLASES", "concha,dona").split(",") if c.strip()}
CUBRE = sorted({c for c in map(categoria, NOMBRES) if c} & CONFIABLES)

def _clamp(v):
    return max(0.0, min(1.0, float(v)))

def _predecir(im, conf=CONF, map_box=None):
    w, h = im.size
    r = modelo.predict(im, conf=conf, verbose=False)[0]
    dets = []
    for c, s, xyxy in zip(r.boxes.cls.tolist(), r.boxes.conf.tolist(), r.boxes.xyxy.tolist()):
        clase = modelo.names[int(c)]
        if map_box:
            x1, y1, x2, y2 = map_box(xyxy)
        else:
            x1, y1, x2, y2 = xyxy[0] / w, xyxy[1] / h, xyxy[2] / w, xyxy[3] / h
        dets.append({
            "clase": clase,
            "conf": round(float(s), 3),
            "x1": round(_clamp(x1), 4),
            "y1": round(_clamp(y1), 4),
            "x2": round(_clamp(x2), 4),
            "y2": round(_clamp(y2), 4),
        })
    return dets

def detectar_piezas(img):
    dets = _predecir(img)
    if any(categoria(d["clase"]) in CONFIABLES for d in dets):
        return dets

    # Reintento multi-escala cuando la foto es un acercamiento de 1 pieza.
    # Limitamos el lienzo a 640px (el tamaño nativo de YOLOv8) para que sea rápido en CPU.
    w, h = img.size
    esquinas = [
        img.getpixel((0, 0)), img.getpixel((w - 1, 0)),
        img.getpixel((0, h - 1)), img.getpixel((w - 1, h - 1)),
    ]
    fondo = tuple(sum(p[i] for p in esquinas) // 4 for i in range(3))
    conf_zoom = min(CONF, 0.22)
    lado = 640
    esc_base = lado / max(w, h)

    for escala in (0.55, 0.35, 0.24):
        nw = max(1, int(w * esc_base * escala))
        nh = max(1, int(h * esc_base * escala))
        ox, oy = (lado - nw) // 2, (lado - nh) // 2
        lienzo = Image.new("RGB", (lado, lado), fondo)
        lienzo.paste(img.resize((nw, nh)), (ox, oy))
        map_box = lambda b, ox=ox, oy=oy, nw=nw, nh=nh: (
            (b[0] - ox) / nw, (b[1] - oy) / nh, (b[2] - ox) / nw, (b[3] - oy) / nh
        )
        dets2 = _predecir(lienzo, conf=conf_zoom, map_box=map_box)
        if any(categoria(d["clase"]) in CONFIABLES for d in dets2):
            return dets2
    return dets

def contar(img):
    items, otros, boxes = {}, 0, []
    for d in detectar_piezas(img):
        nombre = categoria(d["clase"])
        if nombre in CONFIABLES:
            items[nombre] = items.get(nombre, 0) + 1
            boxes.append({
                "label": nombre,
                "conf": d["conf"],
                "x1": d["x1"], "y1": d["y1"], "x2": d["x2"], "y2": d["y2"],
            })
        elif not nombre:
            otros += 1
    return {"items": items, "cubre": CUBRE, "otros": otros, "boxes": boxes}

app = FastAPI(docs_url=None, redoc_url=None)  # Sin docs públicos innecesarios

class Foto(BaseModel):
    imagen: str  # JPEG en base64

@app.get("/")
@app.get("/salud")
def salud():
    return {"ok": True, "servicio": "Charola YOLO", "cubre": CUBRE}

@app.post("/detectar")
def detectar(f: Foto, authorization: str | None = Header(default=None)):
    if DETECTOR_API_TOKEN and not hmac.compare_digest(
        authorization or "", f"Bearer {DETECTOR_API_TOKEN}"
    ):
        raise HTTPException(status_code=401, detail="No autorizado")
    if not f.imagen:
        return {"items": {}, "cubre": CUBRE, "otros": 0, "boxes": []}
    if len(f.imagen) > MAX_B64_CHARS:
        raise HTTPException(status_code=413, detail="Imagen demasiado grande")
    try:
        raw = base64.b64decode(f.imagen, validate=True)
        img = Image.open(io.BytesIO(raw)).convert("RGB")
    except Exception:
        raise HTTPException(status_code=400, detail="Imagen inválida")
    res = contar(img)
    print("Detectado:", res["items"], f"({len(res['boxes'])} cajas)", flush=True)
    return res

if __name__ == "__main__":
    print("Modo: best.pt | cubre:", CUBRE)
    img = Image.open(sys.argv[1]).convert("RGB")
    print(contar(img))
