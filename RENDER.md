# Prueba de Charola en Render

Esta configuración despliega la aplicación Node y su endpoint de webhook. Es solo para pruebas: los cobros y órdenes viven en memoria y el servicio gratuito puede dormir o reiniciarse. No proceses pagos reales con este despliegue.

## 1. Publica el proyecto en GitHub

Render despliega desde un repositorio Git; esta carpeta todavía no tiene uno. Usa GitHub Desktop para crear un repositorio local en esta carpeta y publícalo como **privado**. Confirma que `.env` esté ignorado por `.gitignore` y no lo subas. Incluye `render.yaml`, `package-lock.json` y el resto del código.

## 2. Crea el servicio en Render

1. En Render, elige **New + → Blueprint** y conecta el repositorio privado.
2. Render detectará `render.yaml` y propondrá el servicio `charola-pos`.
3. En los valores solicitados, configura `POS_PIN`, `PEY_API_KEY` y `PEY_WEBHOOK_SECRET` con los valores de prueba de Pey. No uses la API key en el navegador.
4. Acepta el Blueprint y espera a que el despliegue quede **Live**.
5. Abre `https://<nombre-del-servicio>.onrender.com/api/webhook/pey`. Debe responder `{"ok":true,"method":"POST"}`.

`SESSION_SECRET` lo genera Render. Para que Render use el YOLO de tu PC, configura un túnel HTTPS temporal:

1. Instala `cloudflared` en Windows y añade un token aleatorio a tu `.env` local. Puedes generar uno con:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

   Guarda el resultado como `DETECTOR_API_TOKEN=...` en `.env`. No publiques ni compartas ese valor.
2. Ejecuta `iniciar.bat` y deja abiertas las ventanas del detector y del servidor.
3. En otra ventana de PowerShell ejecuta:

   ```powershell
   & "C:\Program Files (x86)\cloudflared\cloudflared.exe" tunnel --url http://127.0.0.1:8000
   ```

   Copia el dominio `https://....trycloudflare.com` que muestre.
4. En Render → servicio `charola-pos` → **Environment**, configura:
   - `DETECTOR_URL` = `https://....trycloudflare.com/detectar`
   - `DETECTOR_API_TOKEN` = el mismo token aleatorio guardado en tu `.env` local
5. Guarda los cambios y espera a que Render termine el redeploy. Comprueba el análisis desde la aplicación.

El detector exige el token cuando está configurado. No expongas el túnel si falta el token: el endpoint de YOLO podría quedar abierto. Mantén tu PC, el detector y la ventana de `cloudflared` encendidos. El Quick Tunnel genera otro dominio al reiniciarse; si cambia, actualiza `DETECTOR_URL` en Render y vuelve a desplegar.

## 3. Registra el webhook en Pey

Cuando Render muestre el dominio público del servicio, registra esta URL en la configuración del webhook de Pey:

```text
https://<nombre-del-servicio>.onrender.com/api/webhook/pey
```

Configura el secreto de firma que entrega Pey como `PEY_WEBHOOK_SECRET` en Render. Es distinto de `PEY_API_KEY`. Si cambias una variable en Render, vuelve a desplegar el servicio.
