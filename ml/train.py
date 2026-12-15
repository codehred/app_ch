# Entrenamiento del detector de pan para Charola.
# Corre esto en Google Colab: Entorno de ejecución > Cambiar tipo de entorno > GPU (T4).
# Primero, en una celda aparte:   !pip install -q ultralytics roboflow
# Pon tu API key de Roboflow en Colab > Secretos (icono de llave) con el nombre ROBOFLOW_API_KEY,
# o pégala abajo. La consigues en https://app.roboflow.com/settings/api (cuenta gratis).
#
# Qué hace distinto al snippet de Roboflow:
#  1. Usa la última versión publicada del dataset (no hace falta adivinar el número).
#  2. Muestra cuántas etiquetas hay por clase.
#  3. Agrupa las clases del dataset (vienen con SKU, p. ej. "1032972-Dona México") en los
#     nombres de CATALOGO de server.js (concha, dona, ...). Con ~200 fotos, juntar variantes
#     da muchos más ejemplos por clase y el modelo sale bastante más preciso.
#     Lo que no encaja en CATALOGO queda como "otro" (el detector lo ignora).
import os, re, glob, shutil, unicodedata, collections, yaml
from roboflow import Roboflow
from ultralytics import YOLO

API_KEY = os.environ.get("ROBOFLOW_API_KEY", "")
try:
    from google.colab import userdata
    API_KEY = API_KEY or userdata.get("ROBOFLOW_API_KEY")
except Exception:
    pass
API_KEY = API_KEY or "TU_API_KEY_DE_ROBOFLOW"

# Palabra clave (sin acentos, minúsculas) -> nombre en CATALOGO. Mismo criterio que detector.py.
CLAVES = [("concha", "concha"), ("cuern", "cuernito"), ("croissant", "cuernito"),
          ("bolillo", "bolillo"), ("telera", "bolillo"), ("oreja", "oreja"),
          ("empanada", "empanada"), ("dona", "dona"), ("donut", "dona"),
          ("elote", "pan de elote"), ("polvor", "polvorón")]

def categoria(nombre):
    n = unicodedata.normalize("NFD", nombre).encode("ascii", "ignore").decode().lower()
    n = re.sub(r"^\d+[-_ ]*", "", n)  # quita el SKU del inicio
    return next((cat for clave, cat in CLAVES if clave in n), "otro")

# 1. Descargar el dataset (formato YOLOv8)
proyecto = Roboflow(api_key=API_KEY).workspace("kiosco").project("pruebas_bakery_vision")
ultima = max(int(v.version.split("/")[-1]) for v in proyecto.versions())
print("Usando versión", ultima)
ds = proyecto.version(ultima).download("yolov8", location="/content/bakery", overwrite=True)
raiz = ds.location
info = yaml.safe_load(open(f"{raiz}/data.yaml"))
originales = info["names"] if isinstance(info["names"], list) else [info["names"][i] for i in sorted(info["names"])]

# 2. Agrupar clases
nuevas = sorted({categoria(n) for n in originales} - {"otro"}) + ["otro"]
remap = {i: nuevas.index(categoria(n)) for i, n in enumerate(originales)}
conteo_orig, conteo_nuevo = collections.Counter(), collections.Counter()
for txt in glob.glob(f"{raiz}/*/labels/*.txt"):
    lineas = []
    for l in open(txt).read().splitlines():
        p = l.split()
        if not p:
            continue
        conteo_orig[originales[int(p[0])]] += 1
        p[0] = str(remap[int(p[0])])
        conteo_nuevo[nuevas[int(p[0])]] += 1
        lineas.append(" ".join(p))  # sirve igual para cajas o polígonos (segmentación)
    open(txt, "w").write("\n".join(lineas) + "\n")

print("\nClases originales -> categoría (etiquetas):")
for n in originales:
    print(f"  {n:45s} -> {categoria(n):12s} ({conteo_orig[n]})")
print("\nEtiquetas por categoría:", dict(conteo_nuevo))

# 3. data.yaml con rutas absolutas (las relativas de Roboflow suelen fallar en Colab)
val = "valid/images" if os.path.isdir(f"{raiz}/valid/images") else "train/images"
test = "test/images" if os.path.isdir(f"{raiz}/test/images") else val
yaml.safe_dump({"path": raiz, "train": "train/images", "val": val, "test": test,
                "names": dict(enumerate(nuevas))}, open(f"{raiz}/charola.yaml", "w"), allow_unicode=True)

# 4. Entrenar. yolov8s es más preciso que el nano y en una T4 tarda ~10-20 min con este dataset.
model = YOLO("yolov8s.pt")
model.train(data=f"{raiz}/charola.yaml", epochs=80, patience=20, imgsz=640, batch=16,
            project="/content/runs", name="charola", exist_ok=True,
            fliplr=0.5, flipud=0.5, degrees=15, mosaic=1.0)  # la charola se ve desde arriba: girar no cambia el pan

# 5. Evaluar y exportar
mejor = YOLO("/content/runs/charola/weights/best.pt")
m = mejor.val(data=f"{raiz}/charola.yaml", split="test")
print(f"\nmAP50 en test: {m.box.map50:.3f}   mAP50-95: {m.box.map:.3f}")
print("Clases del modelo:", mejor.names)
shutil.copy("/content/runs/charola/weights/best.pt", "/content/best.pt")
try:
    from google.colab import files
    files.download("/content/best.pt")  # guárdalo como best.pt junto a detector.py
except Exception:
    print("Descarga /content/best.pt y ponlo junto a detector.py")
