import crypto from 'node:crypto';

const env = process.env;

export const CONFIG = Object.freeze({
  PORT: Number(env.PORT || 3000),
  NODE_ENV: env.NODE_ENV || 'development',
  DEMO: env.DEMO === '1' || env.DEMO === 'true',
  SHOW_TEST_ITEM: env.SHOW_TEST_ITEM !== '0' && env.SHOW_TEST_ITEM !== 'false',
  PEY_API_KEY: env.PEY_API_KEY || '',
  PEY_WEBHOOK_SECRET: env.PEY_WEBHOOK_SECRET || '',
  DETECTOR_API_TOKEN: env.DETECTOR_API_TOKEN || '',
  ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY || '',
  MODELO: env.MODELO || 'claude-sonnet-5-5',
  DETECTOR_URL: env.DETECTOR_URL || '',
  // PIN del operador del punto de venta (cámbialo en .env con POS_PIN=...)
  POS_PIN: (env.POS_PIN || '1234').trim(),
  // Secreto de firma para cookies de sesión (si no está en .env se genera uno efímero seguro)
  SESSION_SECRET: env.SESSION_SECRET && env.SESSION_SECRET.length >= 32
    ? env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex'),
  SESSION_TTL_MS: 8 * 60 * 60 * 1000, // 8 horas (un turno)
  MAX_IMAGE_B64_CHARS: 8_000_000, // ~6 MB en binario
});

export const TIENE_CLAUDE = Boolean(
  CONFIG.ANTHROPIC_API_KEY && !CONFIG.ANTHROPIC_API_KEY.startsWith('pega_aqui')
);
