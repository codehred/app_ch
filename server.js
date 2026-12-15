import { CONFIG } from './src/config/env.js';
import { createApp } from './src/app.js';

const app = createApp();

const server = app.listen(CONFIG.PORT, () => {
  console.log(`Charola POS en http://localhost:${CONFIG.PORT}`);
  if (CONFIG.POS_PIN === '1234') {
    console.log('[SEGURIDAD] Usando PIN por defecto (1234). Define POS_PIN en .env para producción.');
  }
  if (!CONFIG.PEY_WEBHOOK_SECRET) {
    console.warn('[CONFIG] Falta PEY_WEBHOOK_SECRET; los webhooks de pago no se podrán validar.');
  }
  if (!CONFIG.DETECTOR_API_TOKEN) {
    console.warn('[CONFIG] DETECTOR_API_TOKEN no está configurado; no expongas el detector mediante un túnel público.');
  }
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
  });
}
