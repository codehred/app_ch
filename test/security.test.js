import assert from 'node:assert/strict';
import test from 'node:test';

process.env.NODE_ENV = 'test';
process.env.DB_PATH = ':memory:';
process.env.POS_PIN = '4321';

const { createApp } = await import('../src/app.js');

let server;
let base;

test.before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      base = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

test.after(() => {
  server?.close();
});

test('redirects unauthenticated GET / to /login and blocks /pos-assets/app.js', async () => {
  const res = await fetch(`${base}/`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/login');

  const js = await fetch(`${base}/pos-assets/app.js`);
  assert.equal(js.status, 401);

  const loginPage = await fetch(`${base}/login`);
  assert.equal(loginPage.status, 200);
  const html = await loginPage.text();
  assert.doesNotMatch(html, /Generar cobro CoDi/);
});

test('locks out IP after 5 failed PIN attempts (brute-force defense)', async () => {
  const statuses = [];
  for (let i = 0; i < 6; i++) {
    const r = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.77' },
      body: JSON.stringify({ pin: '0000' }),
    });
    statuses.push(r.status);
  }
  assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429]);
});

test('enforces CSRF on mutations and revokes session server-side on logout', async () => {
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'CharolaTest/1.0' },
    body: JSON.stringify({ pin: '4321' }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const { csrfToken } = await login.json();
  assert.ok(csrfToken && csrfToken.length >= 32);

  // Authenticated GET / serves POS HTML with no-store
  const pos = await fetch(`${base}/`, {
    headers: { cookie, 'user-agent': 'CharolaTest/1.0' },
  });
  assert.equal(pos.status, 200);
  assert.match(pos.headers.get('cache-control') || '', /no-store/);
  assert.match(await pos.text(), /Generar cobro CoDi/);

  // Mutation without CSRF header must be rejected with 403
  const noCsrf = await fetch(`${base}/api/analizar`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, 'user-agent': 'CharolaTest/1.0' },
    body: JSON.stringify({ imagen: 'bad' }),
  });
  assert.equal(noCsrf.status, 403);

  // Corte CSV works when authenticated
  const csv = await fetch(`${base}/api/corte/csv`, {
    headers: { cookie, 'user-agent': 'CharolaTest/1.0' },
  });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type') || '', /text\/csv/);

  // Logout revokes session in SQLite
  const out = await fetch(`${base}/api/auth/logout`, {
    method: 'POST',
    headers: { cookie, 'user-agent': 'CharolaTest/1.0' },
  });
  assert.equal(out.status, 200);

  // Reusing the exact same cookie after logout must return 401
  const reused = await fetch(`${base}/api/catalogo`, {
    headers: { cookie, 'user-agent': 'CharolaTest/1.0' },
  });
  assert.equal(reused.status, 401);
});
