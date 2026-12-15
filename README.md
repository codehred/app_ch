# Charola

**Punto de venta inteligente con visión artificial, inventario conectado y cobro digital CoDi para panaderías mexicanas.**

---

## El problema

En la mayoría de las panaderías de barrio en México, el cobro en mostrador sigue siendo lento y manual: el cajero identifica y cuenta cada pieza a ojo, teclea precios uno por uno y pierde tiempo dando cambio en efectivo —o paga comisiones cercanas al **3.5%** en terminales bancarias tradicionales—, además de no contar con control de existencias ni cortes automáticos.

## Propuesta de valor

**Charola** combina reconocimiento de pan por visión artificial (**YOLOv8s** exportado a **ONNX** corriendo directamente en Node.js), cobros digitales con **0% de comisión** mediante **CoDi (API de pey)**, inventario conectado a ventas en **SQLite** y seguridad de nivel caja bancaria, todo en una sola aplicación web ligera capaz de operar incluso en infraestructura gratuita sin GPU.

---

## Características implementadas y probadas

### 1. Punto de venta (POS)
- **Reconocimiento por cámara o foto (`YOLOv8s → ONNX`):** detecta `concha` y `dona` con cajas de confianza dibujadas en vivo sobre el visor y reintento multi-escala para fotos de acercamiento.
- **Orden acumulativa:** cada escaneo suma piezas al ticket activo (`#001`) en lugar de sobrescribirlo, con controles `− / +` y conteo en tiempo real.
- **Catálogo visual con búsqueda y categorías:** filtro por texto y por categoría (`Todos`, `IA`, `Dulce`, `Hoja`, `Salado`, `Relleno`, `Horno`) con indicador de stock disponible por pieza.
- **Cobro digital CoDi vía API de pey:** genera QR con vigencia de 10 minutos (cuenta regresiva en vivo), escucha confirmación por webhook firmado, cambia el ticket a verde, confirma por voz (*"Pago recibido"*) y genera **comprobante imprimible (`Ticket`)**.
- **Diseño táctil y responsive:** adaptado a escritorio y móvil (`100dvh`, `safe-area-inset`, `pointer: coarse`, `prefers-reduced-motion`).

### 2. Dashboard administrativo (datos reales de SQLite)
- Ventas del día (MXN), transacciones pagadas/pendientes, ticket promedio y alertas de stock bajo.
- Gráfica SVG de ventas por hora del día (con estados vacíos cuando no hay ventas; nunca inventa cifras).
- Ranking de productos más vendidos, desglose de métodos de pago (`CoDi (Pey)`) y actividad reciente.

### 3. Inventario conectado a ventas
- Existencias y stock mínimo editable por producto, con indicadores visuales (`Óptimo`, `Stock bajo`, `Agotado`) y badge de alerta en la navegación.
- **Descuento automático e idempotente:** al confirmarse un pago CoDi, descuenta las piezas vendidas y registra el movimiento `venta` en SQLite.
- Registro manual de **Entradas** y **Salidas / merma** + historial de movimientos.

### 4. Seguridad bancaria y trazabilidad
- **Protección real de rutas en servidor (SSR):** `/login` es la única página pública; `src/views/pos.html` y `src/views/pos.js` viven fuera de `public/` y solo se entregan tras validar sesión firmada (`302 → /login` / `401`).
- **Sesiones firmadas y revocables:** cookies `HttpOnly; SameSite=Strict; Secure`, vinculadas a `User-Agent`, firmadas con `HMAC-SHA256` y revocadas en SQLite al cerrar turno (`sesiones_revocadas`).
- **Defensa contra fuerza bruta y CSRF:** comparación en tiempo constante (`timingSafeEqual` sobre SHA-256), bloqueo de IP por 15 min tras 5 intentos fallidos (`429`), verificación de `Origin` y token `X-CSRF-Token` obligatorio en mutaciones.
- **Integridad de webhooks pey:** firma Standard Webhooks (`HMAC-SHA256`), ventana máxima de 5 min, validación exacta de `codiQrId` + importe y tabla persistente `webhooks_procesados`.
- **Auditoría y corte CSV:** registro de eventos de seguridad en SQLite (`audit_logs`) y exportación diaria a CSV con protección contra *Formula Injection*.

---

## Arquitectura

```mermaid
flowchart LR
  A["Navegador / Móvil (/login -> POS)"] -->|Cookies HttpOnly + X-CSRF-Token| B["Express API (src/app.js)"]
  B --> C["YOLOv8s ONNX en Node (onnxruntime-node + sharp)"]
  B --> D["SQLite nativo (node:sqlite)"]
  B -->|POST /codi/qr| E["API de pey (CoDi)"]
  E -->|POST /api/webhook/pey (HMAC-SHA256)| B
  D --> F["Dashboard · Inventario · Corte CSV · Auditoría"]
```

### Modelo de visión artificial
Entrenado en Google Colab (Tesla T4) con [ml/train.py](ml/train.py) y exportado a [best.onnx](best.onnx) (42.7 MB, ~274 MB RSS en Node):

| Clase activa | Ejemplos en dataset | mAP50 (validación) | mAP50 (test) |
| --- | --- | --- | --- |
| `dona` | 1,254 | **98.3%** | **97.9%** |
| `concha` | 207 | **98.0%** | **76.6%** |

---

## Tecnologías

- **Backend:** Node.js (`>=22.9`), Express 4, SQLite nativo (`node:sqlite`), `crypto` estándar.
- **Visión artificial:** Ultralytics YOLOv8s (entrenamiento), ONNX Runtime (`onnxruntime-node`), `sharp`.
- **Pagos:** API CoDi de pey (`POST /codi/qr`) + Standard Webhooks (`HMAC-SHA256`), `qrcode`.
- **Frontend:** HTML5 semántico, CSS3 con tokens de diseño cálido y ES Modules nativos (sin overhead de frameworks pesados para mantener el consumo por debajo de 512 MB RAM).

---

## Instalación y ejecución local

```bash
git clone https://github.com/codehred/app_ch.git
cd app_ch
npm install
cp .env.example .env
# Configura PEY_API_KEY, PEY_WEBHOOK_SECRET y POS_PIN en .env
npm test
npm start
```

Abre `http://localhost:3000` (redirige a `/login`).

### Variables de entorno
- `POS_PIN`: PIN numérico de 4 dígitos para abrir caja (default `1234`).
- `PEY_API_KEY` / `PEY_WEBHOOK_SECRET`: credenciales del API y firma de webhooks de pey.
- `SESSION_SECRET`: secreto de firma de sesiones (>= 32 caracteres).
- `SHOW_TEST_ITEM`: `0` para ocultar el artículo de prueba de \$0.01 en producción.
- `DEMO`: `1` solo para pruebas locales sin transferencia real.

Consulta [RENDER.md](RENDER.md) para el despliegue en Render con `render.yaml`.

---

## Declaración de componentes de terceros

- **Dataset:** *Pruebas_Bakery_Vision* (autor: Kiosco, Roboflow Universe) — Licencia **CC BY 4.0**.
- **Arquitectura de detección:** **Ultralytics YOLOv8** — Licencia **AGPL-3.0**.
- **Librerías OSS:** `onnxruntime-node` (MIT), `sharp` (Apache-2.0), `express` (MIT), `qrcode` (MIT), `node:sqlite`.
- **Tipografías:** *Plus Jakarta Sans* y *JetBrains Mono* (SIL OFL 1.1).

---

## Roadmap

- Confirmación activa de estado contra `GET /transaction/{id}` de pey como segunda capa sobre el webhook.
- Ampliar dataset propio con más ejemplos de `cuernito`, `bolillo`, `oreja`, `empanada` y `polvorón` para cubrir todo el catálogo por visión.
- Soporte multi-sucursal y persistencia en PostgreSQL / Render Persistent Disk para operación comercial continua.
- Gestión de usuarios con roles diferenciados (cajero vs administrador).
