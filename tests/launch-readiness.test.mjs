import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { createApp } from '../lib/app.mjs';

function req(port, path, { method = 'GET', body = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const r = httpRequest({
      hostname: '127.0.0.1',
      port,
      path,
      method,
      headers: {
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

test('Launch readiness: legal pages, SEO assets, 404, cache headers, and cookieless metrics', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-launch-'));
  const app = createApp({
    dbPath: join(dir, 'campaign.sqlite'),
    adminUser: 'admin',
    adminPassword: 'AdminPassword123!',
    quiet: true,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();

  try {
    const expected200 = [
      ['/', /text\/html/],
      ['/acceso', /text\/html/],
      ['/privacidad.html', /text\/html/],
      ['/terminos.html', /text\/html/],
      ['/403.html', /text\/html/],
      ['/favicon.svg', /image\/svg\+xml/],
      ['/og-image.jpg', /image\/jpeg/],
      ['/sitemap.xml', /application\/xml/],
      ['/robots.txt', /text\/plain/],
    ];

    for (const [path, ct] of expected200) {
      const res = await req(port, path);
      assert.equal(res.status, 200, `Expected 200 for ${path}`);
      assert.match(String(res.headers['content-type']), ct, `Unexpected content-type for ${path}`);
      if (path === '/favicon.svg' || path === '/og-image.jpg') {
        assert.match(String(res.headers['cache-control']), /max-age=/, `Expected cache header for ${path}`);
      }
    }

    // Legal & SEO tags present
    const home = await req(port, '/');
    assert.match(home.body, /<title>.*GOVENTIA.*<\/title>/);
    assert.match(home.body, /name="description"/);
    assert.match(home.body, /property="og:image"/);
    assert.match(home.body, /property="og:image:alt"/);
    assert.match(home.body, /href="\.\/favicon\.svg(?:\?v=\d+)?"/);

    // Deny-by-default: unauthenticated unknown paths redirect to login
    for (const missing of ['/ruta-inexistente', '/carpeta/no-existe']) {
      const res = await req(port, missing);
      assert.equal(res.status, 302, `Expected 302 redirect to login for unauthenticated ${missing}`);
      assert.equal(res.headers.location, '/?acceso=1');
    }

    // Cookieless aggregate metrics endpoint
    const anonSummary = await req(port, '/api/metrics/summary');
    assert.equal(anonSummary.status, 401);

    const ev1 = await req(port, '/api/metrics/event', { method: 'POST', body: { event: 'pageview', path: '/' } });
    assert.equal(ev1.status, 202);
    const ev2 = await req(port, '/api/metrics/event', { method: 'POST', body: { event: 'pageview', path: '/privacidad.html' } });
    assert.equal(ev2.status, 202);
    // Disallowed path is ignored without error
    const ev3 = await req(port, '/api/metrics/event', { method: 'POST', body: { event: 'pageview', path: '/secret-probe' } });
    assert.equal(ev3.status, 202);

    const login = await req(port, '/api/login', {
      method: 'POST',
      body: { username: 'admin', password: 'AdminPassword123!' },
    });
    assert.equal(login.status, 200);
    const cookie = String(login.headers['set-cookie'] || '').split(';')[0];

    // Authenticated unknown paths return real 404 HTML
    for (const missing of ['/ruta-inexistente', '/carpeta/no-existe']) {
      const res = await req(port, missing, { headers: { Cookie: cookie } });
      assert.equal(res.status, 404, `Expected 404 for authenticated ${missing}`);
      assert.match(res.body, /Página no encontrada/);
      assert.match(res.body, /href="\/styles\.css"/);
    }
    const summary = await req(port, '/api/metrics/summary', { headers: { Cookie: cookie } });
    assert.equal(summary.status, 200);
    const data = JSON.parse(summary.body);
    assert.equal(data.total, 2);
    assert.equal(data.byPath['/'], 1);
    assert.equal(data.byPath['/privacidad.html'], 1);
    assert.equal(data.byPath['/secret-probe'], undefined);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
