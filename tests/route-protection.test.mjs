import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { createApp } from '../lib/app.mjs';

function req(port, path, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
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

async function loginAndSetPassword(port, username, tempPassword, newPassword = null) {
  const loginRes = await req(port, '/api/login', {
    method: 'POST',
    body: { username, password: tempPassword },
  });
  assert.equal(loginRes.status, 200, `Login failed for ${username}: ${loginRes.body}`);
  let cookie = String(loginRes.headers['set-cookie']?.[0] || '').split(';')[0];
  let { user, csrf } = JSON.parse(loginRes.body);
  if (newPassword && user.mustChangePassword) {
    const changeRes = await req(port, '/api/change-password', {
      method: 'POST',
      headers: { Cookie: cookie, 'X-CSRF-Token': csrf },
      body: { csrf, password: newPassword, confirmPassword: newPassword },
    });
    assert.equal(changeRes.status, 200, `Password change failed for ${username}: ${changeRes.body}`);
    cookie = String(changeRes.headers['set-cookie']?.[0] || '').split(';')[0];
    csrf = JSON.parse(changeRes.body).csrf;
  }
  return { user, csrf, cookie };
}

test('Global route protection: deny-by-default pages/APIs, role checks, URL tampering, and expired/closed sessions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-routes-'));
  const app = createApp({
    dbPath: join(dir, 'campaign.sqlite'),
    adminUser: 'admin',
    adminPassword: 'AdminPassword123!',
    enforceHttps: false,
    quiet: true,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();

  try {
    // 1. Public routes stay accessible without authentication (with and without .html for legal pages)
    for (const pub of ['/', '/acceso', '/privacidad', '/privacidad.html', '/terminos', '/terminos.html', '/styles.css', '/app.js', '/favicon.svg', '/robots.txt', '/sitemap.xml']) {
      const res = await req(port, pub);
      assert.equal(res.status, 200, `Expected public route ${pub} to return 200`);
      if (pub.startsWith('/terminos')) assert.match(res.body, /Términos y condiciones/);
      if (pub.startsWith('/privacidad')) assert.match(res.body, /Política de privacidad/);
    }

    // 2. Unauthenticated access to private & future routes redirects 302 -> /?acceso=1 with no-store
    const privatePages = [
      '/dashboard',
      '/admin',
      '/admin/usuarios',
      '/usuarios',
      '/configuracion',
      '/reportes',
      '/estadisticas',
      '/perfil',
      '/nueva-ruta-futura-xyz',
    ];
    for (const p of privatePages) {
      const res = await req(port, p);
      assert.equal(res.status, 302, `Expected unauthenticated ${p} to redirect 302`);
      assert.equal(res.headers.location, '/?acceso=1');
      assert.match(String(res.headers['cache-control']), /no-store/i);
    }

    // 3. Unauthenticated private & future APIs return 401 by default
    for (const apiPath of ['/api/audit', '/api/reports/export', '/api/admin/security-events', '/api/nuevo-modulo-futuro']) {
      const res = await req(port, apiPath);
      assert.equal(res.status, 401, `Expected unauthenticated ${apiPath} to return 401`);
    }

    // 4. Seed two campaigns with candidate A, leader A, and candidate B
    const admin = await loginAndSetPassword(port, 'admin', 'AdminPassword123!');

    const campARes = await req(port, '/api/admin/campaigns', {
      method: 'POST',
      headers: { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf },
      body: {
        name: 'Campaña A',
        candidateName: 'Ana Alpha',
        candidateDocument: '1001001001',
        candidatePhone: '3001111111',
        department: 'Córdoba',
        municipality: 'Montería',
      },
    });
    assert.equal(campARes.status, 201);
    const campA = JSON.parse(campARes.body);
    const candA = await loginAndSetPassword(port, campA.candidateAccount.username, campA.candidateAccount.temporaryPassword, 'CandAPassword123!');

    const leaderARes = await req(port, '/api/team', {
      method: 'POST',
      headers: { Cookie: candA.cookie, 'X-CSRF-Token': candA.csrf },
      body: {
        displayName: 'Líder Uno',
        role: 'leader',
        documentNumber: '2002002002',
        phone: '3002222222',
        goalTarget: 20,
      },
    });
    assert.equal(leaderARes.status, 201);
    const leaderAData = JSON.parse(leaderARes.body);
    const leaderA = await loginAndSetPassword(port, leaderAData.member.username, leaderAData.temporaryPassword, 'LeaderAPassword123!');

    const campBRes = await req(port, '/api/admin/campaigns', {
      method: 'POST',
      headers: { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf },
      body: {
        name: 'Campaña B',
        candidateName: 'Beto Beta',
        candidateDocument: '3003003003',
        candidatePhone: '3003333333',
        department: 'Antioquia',
        municipality: 'Medellín',
      },
    });
    assert.equal(campBRes.status, 201);
    const campB = JSON.parse(campBRes.body);
    const candBId = campB.candidateAccount.id;
    const campBId = campB.campaign.id;

    // 5. Role-based access on direct URLs
    for (const p of ['/admin', '/configuracion', '/dashboard', '/usuarios', '/reportes', '/estadisticas', '/perfil']) {
      const res = await req(port, p, { headers: { Cookie: admin.cookie } });
      assert.equal(res.status, 200, `Expected global_admin 200 on ${p}`);
      assert.match(String(res.headers['cache-control']), /no-store/i);
    }

    for (const forbiddenForLeader of ['/admin', '/configuracion', '/usuarios', '/reportes', '/estadisticas', '/auditoria']) {
      const res = await req(port, forbiddenForLeader, { headers: { Cookie: leaderA.cookie } });
      assert.equal(res.status, 403, `Expected leader 403 on ${forbiddenForLeader}`);
      assert.match(res.body, /Acceso denegado/);
    }

    for (const forbiddenForCand of ['/admin', '/configuracion']) {
      const res = await req(port, forbiddenForCand, { headers: { Cookie: candA.cookie } });
      assert.equal(res.status, 403, `Expected candidate 403 on ${forbiddenForCand}`);
      assert.match(res.body, /Acceso denegado/);
    }

    for (const allowedForCand of ['/dashboard', '/usuarios', '/reportes', '/estadisticas', '/perfil']) {
      const res = await req(port, allowedForCand, { headers: { Cookie: candA.cookie } });
      assert.equal(res.status, 200, `Expected candidate 200 on ${allowedForCand}`);
    }

    // Nested private SPA route injects <base href="/"> so relative assets resolve properly
    const nestedAdmin = await req(port, '/admin/usuarios', { headers: { Cookie: admin.cookie } });
    assert.equal(nestedAdmin.status, 200);
    assert.match(nestedAdmin.body, /<base href="\/" \/>/);

    // 6. URL tampering protection (path IDs & query params)
    assert.equal((await req(port, `/perfil/${candA.user.id}`, { headers: { Cookie: leaderA.cookie } })).status, 403);
    assert.equal((await req(port, `/dashboard?campaignId=${campBId}`, { headers: { Cookie: leaderA.cookie } })).status, 403);
    assert.equal((await req(port, `/dashboard?userId=${candA.user.id}`, { headers: { Cookie: leaderA.cookie } })).status, 403);
    assert.equal((await req(port, `/usuarios/${candBId}`, { headers: { Cookie: candA.cookie } })).status, 403);
    assert.equal((await req(port, `/dashboard?campaignId=${campBId}`, { headers: { Cookie: candA.cookie } })).status, 403);

    // Non-admin blocked from /api/admin/* default-deny middleware
    assert.equal((await req(port, '/api/admin/security-events', { headers: { Cookie: candA.cookie } })).status, 403);
    assert.equal((await req(port, '/api/admin/future-endpoint', { headers: { Cookie: leaderA.cookie } })).status, 403);

    // 7. Expired session and logged-out session cannot access private routes or APIs
    const rawToken = decodeURIComponent(leaderA.cookie.split('=')[1]);
    const digest = createHash('sha256').update(rawToken).digest('hex');
    app.db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(Date.now() - 60_000, digest);
    const expiredPage = await req(port, '/dashboard', { headers: { Cookie: leaderA.cookie } });
    assert.equal(expiredPage.status, 302);
    assert.equal(expiredPage.headers.location, '/?acceso=1');
    const expiredApi = await req(port, '/api/supporters', { headers: { Cookie: leaderA.cookie } });
    assert.equal(expiredApi.status, 401);

    await req(port, '/api/logout', { method: 'POST', headers: { Cookie: candA.cookie, 'X-CSRF-Token': candA.csrf }, body: '{}' });
    const loggedOutPage = await req(port, '/dashboard', { headers: { Cookie: candA.cookie } });
    assert.equal(loggedOutPage.status, 302);
    assert.equal(loggedOutPage.headers.location, '/?acceso=1');
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
