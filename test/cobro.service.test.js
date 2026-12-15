import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';

const webhookKey = Buffer.from('local-test-webhook-secret').toString('base64');
process.env.DB_PATH = ':memory:';
process.env.PEY_API_KEY = 'test-api-key';
process.env.PEY_WEBHOOK_SECRET = `whsec_${webhookKey}`;

const {
  crearCobroCodi,
  firmaValida,
  obtenerEstadoCobro,
  procesarWebhookPey,
} = await import('../src/services/cobro.service.js');

function webhookHeaders(raw, id, timestamp = String(Math.floor(Date.now() / 1000))) {
  const signature = createHmac('sha256', Buffer.from(webhookKey, 'base64'))
    .update(`${id}.${timestamp}.${raw}`)
    .digest('base64');
  return {
    'webhook-id': id,
    'webhook-timestamp': timestamp,
    'webhook-signature': `v1,${signature}`,
  };
}

test('creates a CoDi QR using the documented payload types and accepts HTTP 200', async (t) => {
  const previousFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (_url, options) => {
    request = options;
    return new Response(JSON.stringify({ id: 'qr-test-123', qrString: 'test-qr-data' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  t.after(() => {
    globalThis.fetch = previousFetch;
  });

  const cobro = await crearCobroCodi({ concha: 1 });
  const payload = JSON.parse(request.body);

  assert.equal(payload.amount, 12);
  assert.equal(payload.concept, 'Pedido Charola');
  assert.equal(payload.expiration, 600);
  assert.equal(typeof payload.numRef, 'string');
  assert.equal(cobro.id, 'qr-test-123');
  assert.match(cobro.qr, /^data:image\/png;base64,/);
});

test('accepts a signed payment event only for its exact QR id', async () => {
  const mismatchedAmount = JSON.stringify({
    amount: 13,
    codiQrId: 'qr-test-123',
    type: 'codi.qr.payment_received',
  });
  assert.equal(
    procesarWebhookPey(mismatchedAmount, webhookHeaders(mismatchedAmount, 'webhook-wrong-amount')).status,
    400,
  );

  const raw = JSON.stringify({
    amount: 12,
    codiQrId: 'qr-test-123',
    type: 'codi.qr.payment_received',
  });
  const headers = webhookHeaders(raw, 'webhook-test-123');

  assert.equal(firmaValida(raw, headers), true);
  assert.deepEqual(procesarWebhookPey(raw, headers), {
    status: 200,
    pagadoQrId: 'qr-test-123',
  });
  assert.equal(obtenerEstadoCobro('qr-test-123'), 'pagado');
});

test('asks Pey to retry when a signed payment references an unknown QR', () => {
  const raw = JSON.stringify({
    amount: 12,
    codiQrId: 'qr-not-created-here',
    type: 'codi.qr.payment_received',
  });
  assert.equal(procesarWebhookPey(raw, webhookHeaders(raw, 'webhook-unknown-qr')).status, 503);
});

test('rejects malformed or stale webhook timestamps', () => {
  assert.equal(firmaValida('{}', webhookHeaders('{}', 'invalid-ts', 'not-a-timestamp')), false);
  assert.equal(firmaValida('{}', webhookHeaders('{}', 'stale-ts', '1')), false);
});
