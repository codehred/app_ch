# Charola

**Punto de venta por visión artificial para panaderías mexicanas con cobro digital CoDi.**

## Problema y solución

En las panaderías tradicionales de México el cobro en mostrador es lento y propenso a errores: el cajero cuenta cada pieza a ojo, teclea precios manualmente y pierde tiempo dando cambio, o paga comisiones cercanas al 3.5% en terminales bancarias tradicionales.

**Charola** es una aplicación web de punto de venta asistida por visión artificial que agiliza el mostrador de principio a fin. El cajero coloca la charola frente a una cámara (o sube una fotografía); nuestro modelo **YOLOv8s** propio —entrenado con imágenes reales de panadería y exportado a **ONNX** para ejecutarse nativamente dentro de Node.js— detecta las piezas, dibuja sus cajas de confianza y las acumula automáticamente en la orden activa junto con un catálogo manual de 1 toque, corte de caja en SQLite, exportación a CSV y comprobante imprimible.

---

## Cómo utiliza el API de pey

1. **Generación del Mensaje de Cobro (`POST https://api.pey.mx/codi/qr`):** al confirmar la orden, el servidor calcula el total exclusivamente con el catálogo oficial del backend (nunca confía en montos del navegador) y llama al API de pey autenticado con `Authorization: Bearer <PEY_API_KEY>`, enviando `amount` (numérico en MXN), `concept`, `expiration` (600 s) y `numRef`.
2. **Despliegue del QR y vigencia:** con el `qrString` devuelto por pey, Charola genera el código QR en pantalla acompañado de una cuenta regresiva de 10 minutos que invalida la vista al expirar.
3. **Confirmación por webhook firmado (`POST /api/webhook/pey`):** al completarse el pago desde una app bancaria con CoDi, el servidor recibe el evento `codi.qr.payment_received`, verifica la firma criptográfica Standard Webhooks (`HMAC-SHA256` con `PEY_WEBHOOK_SECRET`), bloquea repeticiones por `webhook-id` en SQLite y valida la coincidencia exacta de `codiQrId` e importe.
4. **Reacción en tiempo real:** el ticket pasa a estado **Pagado** (pantalla verde), actualiza el corte de caja del día, habilita el comprobante imprimible (`Ticket`) y confirma en voz alta (*"Pago recibido"*).

---

## Arquitectura

```mermaid
flowchart LR
  A["Cámara / Foto POS"] -->|POST /api/analizar| B["Express API (SSR + CSRF + Rate Limit)"]
  B --> C["YOLOv8s ONNX en Node (onnxruntime-node + sharp)"]
  B --> D["SQLite nativo (node:sqlite)"]
  B -->|POST /codi/qr| E["API de pey (CoDi)"]
  E -->|Webhook HMAC-SHA256| B
  D --> F["Corte del día · CSV · Auditoría"]
```

- **Servicio todo-en-uno ligero:** `best.onnx` corre en CPU dentro del mismo proceso Node.js (~241 MB RAM, ~1.9 s por inferencia), funcionando sin costo de GPU ni túneles externos dentro de Render Free (512 MB RAM).

---

## Modelo de visión artificial

Entrenado en Google Colab (Tesla T4) con [ml/train.py](ml/train.py) agrupando 89 clases SKU del dataset en categorías de mostrador y exportado a [best.onnx](best.onnx):

| Clase activa | Ejemplos en dataset | mAP50 (validación) | mAP50 (test) |
| --- | --- | --- | --- |
| `dona` | 1,254 | **98.3%** | **97.9%** |
| `concha` | 207 | **98.0%** | **76.6%** |

- Preprocesamiento letterbox 640×640 + reintento multi-escala automático para fotos de acercamiento.
- Cajas de detección normalizadas (`0..1`) dibujadas en vivo sobre el visor con porcentaje de confianza.

---

## Seguridad implementada

| Amenaza | Defensa |
| --- | --- |
| **Bypass del bloqueo borrando nodos en DevTools** | Protección de rutas en servidor (SSR): `/login` es la única página pública; `src/views/pos.html` y `src/views/pos.js` viven fuera de `public/` y solo se entregan tras validar la cookie firmada (`302 → /login` / `401`). |
| **Fuerza bruta y timing attacks al PIN** | Comparación en tiempo constante (`crypto.timingSafeEqual` sobre SHA-256) + bloqueo automático por IP tras **5 intentos fallidos durante 15 minutos** (`429`). |
| **Robo o reutilización de sesión tras logout** | Cookie `HttpOnly; SameSite=Strict; Secure`, vinculada a `User-Agent`, firmada con `HMAC-SHA256`, con **revocación inmediata en SQLite** (`sesiones_revocadas`). |
| **CSRF y manipulación de origen** | Verificación `Origin` + token **`X-CSRF-Token`** por sesión obligatorio en todas las mutaciones (`403` si falta). |
| **Webhooks falsificados o repetidos** | Firma Standard Webhooks (`HMAC-SHA256`), ventana máxima de 5 min, validación exacta de `codiQrId` + importe y tabla persistente `webhooks_procesados` en SQLite. |
| **DoS y payloads maliciosos** | Rate limiters deslizantes por ruta, validación de firma mágica JPEG (`FF D8 FF`), límite de 6 MB, `limitInputPixels` contra bombas de descompresión y CSV escapado contra *Formula Injection*. |
| **Trazabilidad** | Registro de auditoría en SQLite (`audit_logs`) consultable desde el botón **Auditoría** del POS. |

---

## Instrucciones para probar el proyecto

### Desde la Demo Pública (Render)
1. **Iniciar sesión:** abre el enlace de la Demo Pública. El servidor redirige automáticamente a `/login`. Ingresa el PIN numérico de prueba de 4 dígitos proporcionado en la entrega. *(Si el servicio gratuito estaba en reposo, la primera carga puede tardar ~30 s).*
2. **Probar visión artificial (YOLOv8 ONNX):** otorga acceso a la cámara o usa **"Subir foto"** con una imagen de dona o concha, y presiona **"Leer y sumar a la orden"**. Las piezas detectadas se marcan con cajas en el visor y se suman automáticamente al ticket.
3. **Ajustar o agregar piezas manuales:** toca cualquier producto en **"Agregar pieza manual"** o ajusta cantidades con `− / +`.
4. **Generar y pagar un cobro CoDi (\$0.01):** toca **"Prueba CoDi (\$0.01)"** (o usa las piezas escaneadas) y presiona **"Generar cobro CoDi"**. Escanea el QR desde una app bancaria en México (p. ej. **BBVA → CoDi → Pagar → Escanear código QR**).
5. **Confirmar reacción y controles de caja:** al aprobarse el pago, el webhook firmado de pey marca el ticket en verde, actualiza la barra de **Corte del día**, anuncia *"Pago recibido"* por voz y habilita **"Imprimir comprobante"**. También puedes descargar **"Corte CSV"**, consultar **"Auditoría"** y cerrar sesión con **"Bloquear"**.

### Ejecución local

```bash
npm install
cp .env.example .env
# Configura PEY_API_KEY, PEY_WEBHOOK_SECRET y POS_PIN en .env
npm test
npm start
```

Abre `http://localhost:3000`. Consulta [RENDER.md](RENDER.md) para instrucciones de despliegue en la nube.

### Variables de entorno
- `POS_PIN`: PIN numérico de 4 dígitos para abrir caja (default `1234`).
- `PEY_API_KEY` / `PEY_WEBHOOK_SECRET`: credenciales del API y firma de webhooks de pey.
- `SESSION_SECRET`: secreto de firma de sesiones (>= 32 caracteres).
- `SHOW_TEST_ITEM`: `0` para ocultar el artículo de prueba de \$0.01 en producción.
- `DEMO`: `1` solo para pruebas locales sin transferencia real.

---

## Declaración de componentes previos y de terceros

- **Dataset de entrenamiento:** *Pruebas_Bakery_Vision* (autor: Kiosco, Roboflow Universe) — Licencia **CC BY 4.0**.
- **Arquitectura de visión artificial:** **Ultralytics YOLOv8** — Licencia **AGPL-3.0**.
- **Librerías de código abierto:** `onnxruntime-node` (MIT), `sharp` (Apache-2.0), `express` (MIT), `qrcode` (MIT) y el módulo nativo `node:sqlite` de Node.js.
- **Tipografías:** *Plus Jakarta Sans* y *JetBrains Mono* (SIL Open Font License 1.1).

Todo el código de la aplicación web, arquitectura backend, seguridad (SSR, sesiones firmadas, CSRF, defensa anti fuerza bruta, auditoría), persistencia SQLite e integración con el API y webhooks de pey fue desarrollado por el equipo para este proyecto.
