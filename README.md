# Charola

**Punto de venta por visión artificial para panaderías mexicanas.**

Una panadería coloca la charola bajo una cámara (o sube una fotografía). Un modelo **YOLOv8s** propio —entrenado con imágenes reales de panadería y exportado a **ONNX** para correr nativamente dentro de Node.js— detecta y cuenta las piezas, acumula la orden en el ticket de caja, calcula el total con precios del servidor y genera al instante un QR de cobro digital (0% comisión vs ~3.5% de terminales bancarias). Al confirmarse el pago por webhook firmado, el ticket cambia a verde, actualiza el corte del día en SQLite, habilita el comprobante imprimible y confirma en voz alta (*"Pago recibido"*).

---

## Arquitectura

```mermaid
flowchart LR
  A["Cámara / Foto POS"] -->|POST /api/analizar| B["Express API (SSR + CSRF + Rate Limit)"]
  B --> C["YOLOv8s ONNX en Node (onnxruntime-node + sharp)"]
  B --> D["SQLite nativo (node:sqlite)"]
  B -->|POST /codi/qr| E["API de cobros digitales"]
  E -->|Webhook HMAC-SHA256| B
  D --> F["Corte del día · CSV · Auditoría"]
```

- **Todo en un solo servicio ligero:** `best.onnx` corre en CPU dentro del mismo proceso Node.js (~241 MB RAM, ~1.9 s por inferencia), eliminando costos de GPU y túneles externos en despliegues gratuitos (Render Free 512 MB).
- **Orden acumulativa:** cada escaneo suma piezas a la orden activa (`#001`) junto con un catálogo manual de 1 toque para panes fuera del set entrenado, controles `− / +`, cuenta regresiva de expiración de QR (10:00), comprobante imprimible (`Ticket`) y corte de caja descargable en CSV.

---

## Modelo de visión artificial

Entrenado en Google Colab (Tesla T4) con [ml/train.py](ml/train.py) agrupando 89 clases SKU del dataset en categorías de mostrador y exportado a [best.onnx](best.onnx):

| Clase activa en detector | Ejemplos en dataset | mAP50 (validación) | mAP50 (test) |
| --- | --- | --- | --- |
| `dona` | 1,254 | **98.3%** | **97.9%** |
| `concha` | 207 | **98.0%** | **76.6%** |

- Preprocesamiento letterbox 640×640 + reintento multi-escala automático para fotos de acercamiento.
- Dibuja cajas de detección normalizadas (`0..1`) con porcentaje de confianza directamente sobre el visor.

---

## Seguridad implementada (nivel caja bancaria)

| Vector de amenaza | Defensa |
| --- | --- |
| **Bypass de pantalla de bloqueo desde DevTools** | Protección de rutas en servidor (SSR): `/login` es la única página pública; `src/views/pos.html` y `src/views/pos.js` viven fuera de `public/` y solo se entregan tras validar la cookie firmada (`302 → /login` / `401`). |
| **Fuerza bruta y timing attacks al PIN** | Comparación en tiempo constante (`crypto.timingSafeEqual` sobre SHA-256) + bloqueo automático por IP tras **5 intentos fallidos durante 15 minutos** (`429`). |
| **Robo o reutilización de sesión tras logout** | Cookie `HttpOnly; SameSite=Strict; Secure`, vinculada a `User-Agent`, firmada con `HMAC-SHA256`, con **revocación inmediata en SQLite** (`sesiones_revocadas`). |
| **CSRF y manipulación de origen** | Verificación `Origin` + token **`X-CSRF-Token`** por sesión obligatorio en todas las mutaciones (`403` si falta). |
| **Webhooks falsificados o repetidos** | Firma Standard Webhooks (`HMAC-SHA256`), ventana máxima de 5 min, validación exacta de `codiQrId` + importe y tabla persistente `webhooks_procesados` en SQLite. |
| **DoS / payloads maliciosos** | Rate limiters deslizantes por ruta, validación de firma mágica JPEG (`FF D8 FF`), límite de 6 MB, `limitInputPixels` contra bombas de descompresión y CSV escapado contra *Formula Injection*. |
| **Trazabilidad** | Registro de auditoría en SQLite (`audit_logs`) consultable desde el botón **Auditoría** del POS. |

---

## Ejecución local

```bash
npm install
cp .env.example .env
# Configura PEY_API_KEY, PEY_WEBHOOK_SECRET y POS_PIN en .env
npm test
npm start
```

Abre `http://localhost:3000` (redirige a `/login`). Consulta [RENDER.md](RENDER.md) para despliegue en la nube.

### Variables de entorno principales
- `POS_PIN`: PIN numérico de 4 dígitos para abrir caja (default `1234`).
- `PEY_API_KEY` / `PEY_WEBHOOK_SECRET`: credenciales de cobro y verificación de webhook.
- `SESSION_SECRET`: secreto de firma de sesiones (>= 32 caracteres).
- `SHOW_TEST_ITEM`: `0` para ocultar el artículo de prueba de \$0.01 en producción.
- `DEMO`: `1` solo para pruebas locales sin banco real.

---

## Declaración de recursos de terceros

- **Dataset:** *Pruebas_Bakery_Vision* por Kiosco en Roboflow Universe — Licencia **CC BY 4.0**.
- **Arquitectura de detección:** Ultralytics YOLOv8 — Licencia **AGPL-3.0**.
- **Inferencia en producción:** ONNX Runtime (`onnxruntime-node`, MIT) y `sharp` (Apache-2.0).
