import assert from 'node:assert/strict';
import test from 'node:test';

process.env.DETECTOR_URL = 'https://detector-test.example/detectar';
process.env.DETECTOR_API_TOKEN = 'test-detector-token';
process.env.ANTHROPIC_API_KEY = '';

const { analizarCharola } = await import('../src/services/vision.service.js');

test('sends the detector token to the configured YOLO service', async (t) => {
  const previousFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return new Response(JSON.stringify({
      items: { concha: 1 },
      otros: 0,
      boxes: [],
      cubre: ['concha'],
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  t.after(() => {
    globalThis.fetch = previousFetch;
  });

  const result = await analizarCharola('test-image');

  assert.equal(request.url, 'https://detector-test.example/detectar');
  assert.equal(request.options.headers.authorization, 'Bearer test-detector-token');
  assert.equal(result.fuente, 'detector');
  assert.deepEqual(result.items, { concha: 1 });
});
