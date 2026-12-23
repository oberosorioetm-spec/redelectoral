import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { createApp } from '../lib/app.mjs';

function rawReq(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, method, path, headers }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function startSecuredApp(extraOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-edge-'));
  const dbPath = join(dir, 'campaign.sqlite');
  const app = createApp({
    dbPath,
    adminUser: 'admin',
    adminPassword: extraOptions.adminPassword || "Admin'Pass--=123!;Complex",
    quiet: true,
    ...extraOptions,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  return {
    port,
    cleanup: async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('Mandatory HTTPS redirects GET/HEAD, blocks mutating HTTP, exempts /api/health, and sends HSTS + Secure cookie', async () => {
  const env = await startSecuredApp({ enforceHttps: true, trustProxy: '1' });
  try {
    const redirectRes = await rawReq(env.port, {
      method: 'GET',
      path: '/?acceso=1',
      headers: { Host: 'redelectoral.example.com' },
    });
    assert.equal(redirectRes.status, 308);
    assert.equal(redirectRes.headers.location, 'https://redelectoral.example.com/?acceso=1');

    const postHttpRes = await rawReq(env.port, {
      method: 'POST',
      path: '/api/login',
      headers: { Host: 'redelectoral.example.com', 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'wrong' }),
    });
    assert.equal(postHttpRes.status, 426);

    const healthRes = await rawReq(env.port, {
      method: 'GET',
      path: '/api/health',
      headers: { Host: 'redelectoral.example.com' },
    });
    assert.equal(healthRes.status, 200);

    const localRes = await rawReq(env.port, {
      method: 'GET',
      path: '/',
      headers: { Host: `127.0.0.1:${env.port}` },
    });
    assert.equal(localRes.status, 200);

    const httpsRes = await rawReq(env.port, {
      method: 'GET',
      path: '/',
      headers: { Host: 'redelectoral.example.com', 'X-Forwarded-Proto': 'https' },
    });
    assert.equal(httpsRes.status, 200);
    assert.match(String(httpsRes.headers['strict-transport-security']), /max-age=31536000/);
    assert.match(String(httpsRes.headers['content-security-policy']), /default-src 'self'/);
    assert.match(String(httpsRes.headers['content-security-policy']), /upgrade-insecure-requests/);
    assert.equal(httpsRes.headers['x-frame-options'], 'DENY');
    assert.equal(httpsRes.headers['x-content-type-options'], 'nosniff');
    assert.ok(httpsRes.headers['permissions-policy']);

    // Complex password with SQL-like characters must succeed without WAF false positive.
    const loginRes = await rawReq(env.port, {
      method: 'POST',
      path: '/api/login',
      headers: {
        Host: 'redelectoral.example.com',
        'X-Forwarded-Proto': 'https',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ username: 'admin', password: "Admin'Pass--=123!;Complex" }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie = String(loginRes.headers['set-cookie'] || '');
    assert.match(setCookie, /;\s*HttpOnly/i);
    assert.match(setCookie, /;\s*SameSite=Strict/i);
    assert.match(setCookie, /;\s*Secure/i);
  } finally {
    await env.cleanup();
  }
});

test('Application WAF blocks scanner paths, traversal, SQLi, XSS, and unsupported HTTP methods', async () => {
  const env = await startSecuredApp({ enforceHttps: false });
  try {
    for (const path of ['/wp-login.php', '/phpmyadmin', '/.env', '/.git/config', '/xmlrpc.php']) {
      const res = await rawReq(env.port, { path });
      assert.equal(res.status, 403, `Expected WAF 403 for ${path}`);
    }

    for (const path of ["/?q=%27%20OR%20%271%27=%271", '/?x=%3Cscript%3Ealert(1)%3C/script%3E', '/?u=1%20UNION%20SELECT%20*']) {
      const res = await rawReq(env.port, { path });
      assert.equal(res.status, 403, `Expected WAF 403 for query ${path}`);
    }

    const traceRes = await rawReq(env.port, { method: 'TRACE', path: '/' });
    assert.equal(traceRes.status, 405);

    const payloadXss = await rawReq(env.port, {
      method: 'POST',
      path: '/api/login',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: '<script>alert(1)</script>', password: 'Password123!' }),
    });
    assert.equal(payloadXss.status, 403);

    const payloadSqli = await rawReq(env.port, {
      method: 'POST',
      path: '/api/login',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin UNION SELECT password FROM users', password: 'Password123!' }),
    });
    assert.equal(payloadSqli.status, 403);
  } finally {
    await env.cleanup();
  }
});

test('Bot protection blocks scanner UAs, honeypot, brute-force logins, API floods, and validates optional Turnstile', async () => {
  const env = await startSecuredApp({
    enforceHttps: false,
    trustProxy: '1',
    rateLimits: { apiMax: 6, apiWindowMs: 60_000, loginFailMax: 3, loginFailWindowMs: 60_000 },
  });
  try {
    const robots = await rawReq(env.port, { path: '/robots.txt' });
    assert.equal(robots.status, 200);
    assert.match(String(robots.headers['content-type']), /text\/plain/);
    assert.match(robots.body, /Disallow:\s*\/api\//);

    for (const ua of ['sqlmap/1.7', 'Nikto/2.1.6', 'Nuclei - Open-source project']) {
      const res = await rawReq(env.port, { path: '/', headers: { 'User-Agent': ua } });
      assert.equal(res.status, 403, `Expected bot 403 for UA ${ua}`);
    }

    const hpRes = await rawReq(env.port, {
      method: 'POST',
      path: '/api/login',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'wrong', website: 'https://spam.example' }),
    });
    assert.equal(hpRes.status, 403);

    // 2 more failed logins hit loginFailMax = 3 on the next attempt.
    await rawReq(env.port, {
      method: 'POST',
      path: '/api/login',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'wrong' }),
    });
    await rawReq(env.port, {
      method: 'POST',
      path: '/api/login',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'wrong' }),
    });
    const blockedLogin = await rawReq(env.port, {
      method: 'POST',
      path: '/api/login',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'wrong' }),
    });
    assert.equal(blockedLogin.status, 429);
    assert.ok(Number(blockedLogin.headers['retry-after']) >= 1);

    // Flood API endpoint from a separate IP to verify general API rate limit.
    let got429 = false;
    for (let i = 0; i < 8; i++) {
      const res = await rawReq(env.port, {
        path: '/api/state',
        headers: { 'X-Forwarded-For': '203.0.113.50' },
      });
      if (res.status === 429) {
        got429 = true;
        assert.ok(Number(res.headers['retry-after']) >= 1);
        break;
      }
    }
    assert.equal(got429, true, 'Expected API rate limiter to return 429');
  } finally {
    await env.cleanup();
  }

  // Optional Turnstile verification test with mocked fetchImpl.
  const turnstileEnv = await startSecuredApp({
    enforceHttps: false,
    adminPassword: 'AdminPassword123!',
    turnstileSecretKey: 'test-turnstile-secret',
    fetchImpl: async (_url, init) => {
      const params = new URLSearchParams(String(init?.body || ''));
      const ok = params.get('response') === 'valid-token';
      return new Response(JSON.stringify({ success: ok }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });
  try {
    const missing = await rawReq(turnstileEnv.port, {
      method: 'POST',
      path: '/api/login',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'AdminPassword123!' }),
    });
    assert.equal(missing.status, 403);

    const valid = await rawReq(turnstileEnv.port, {
      method: 'POST',
      path: '/api/login',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'AdminPassword123!', turnstileToken: 'valid-token' }),
    });
    assert.equal(valid.status, 200);
  } finally {
    await turnstileEnv.cleanup();
  }
});
