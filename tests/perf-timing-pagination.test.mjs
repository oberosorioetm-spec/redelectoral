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

async function loginAs(port, username, password) {
  const res = await req(port, '/api/login', { method: 'POST', body: { username, password } });
  assert.equal(res.status, 200);
  const data = JSON.parse(res.body);
  const cookie = String(res.headers['set-cookie'] || '').split(';')[0];
  return {
    cookie,
    csrf: data.csrf,
    headers: { Cookie: cookie, 'X-CSRF-Token': data.csrf },
  };
}

test('API exposes Server-Timing header and GET /api/supporters supports cursor/offset pagination', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'red-perf-page-'));
  const app = createApp({
    dbPath: join(dir, 'campaign.sqlite'),
    adminUser: 'admin',
    adminPassword: 'AdminPassword123!',
    quiet: true,
  });
  await app.ready;
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();

  try {
    const health = await req(port, '/api/health');
    assert.equal(health.status, 200);
    assert.match(String(health.headers['server-timing'] || ''), /^app;dur=\d+(\.\d+)?$/);

    const admin = await loginAs(port, 'admin', 'AdminPassword123!');
    const campRes = await req(port, '/api/admin/campaigns', {
      method: 'POST',
      headers: admin.headers,
      body: {
        name: 'Campaña Paginación',
        scopeType: 'municipality',
        department: 'Córdoba',
        municipality: 'Cotorra',
        candidateName: 'Ana Pérez',
        candidateUsername: 'ana.perez',
        candidateDocument: '1234567890',
        candidatePhone: '3001234567',
        temporaryPassword: 'TempPassword123!',
      },
    });
    assert.equal(campRes.status, 201);
    const campData = JSON.parse(campRes.body);
    const candAccount = campData.candidateAccount;

    // Log in as candidate and change temp password
    const candTemp = await loginAs(port, candAccount.username, candAccount.temporaryPassword);
    const chg = await req(port, '/api/change-password', {
      method: 'POST',
      headers: candTemp.headers,
      body: {
        currentPassword: candAccount.temporaryPassword,
        password: 'CandPassword123!',
        confirmPassword: 'CandPassword123!',
        csrf: candTemp.csrf,
      },
    });
    assert.equal(chg.status, 200);
    const candCookie = String(chg.headers['set-cookie'] || '').split(';')[0];
    const candCsrf = JSON.parse(chg.body).csrf;
    const candHeaders = { Cookie: candCookie, 'X-CSRF-Token': candCsrf };

    // Create 5 supporters
    for (let i = 1; i <= 5; i += 1) {
      const s = await req(port, '/api/supporters', {
        method: 'POST',
        headers: candHeaders,
        body: {
          documentNumber: `9000000${i}`,
          fullName: `Persona Prueba ${i}`,
          acceptedSupport: true,
        },
      });
      assert.equal(s.status, 201);
    }

    // Legacy unpaginated call returns all 5
    const allRes = await req(port, '/api/supporters', { headers: candHeaders });
    assert.equal(allRes.status, 200);
    assert.match(String(allRes.headers['server-timing'] || ''), /^app;dur=\d+(\.\d+)?$/);
    const allData = JSON.parse(allRes.body);
    assert.equal(allData.supporters.length, 5);
    assert.equal(allData.summary.total, 5);

    // Cursor pagination walks all 5 with zero duplicates
    const seen = new Set();
    let cursor = null;
    let pages = 0;
    while (true) {
      const qs = cursor ? `?limit=2&cursor=${cursor}` : '?limit=2';
      const pageRes = await req(port, `/api/supporters${qs}`, { headers: candHeaders });
      assert.equal(pageRes.status, 200);
      const pageData = JSON.parse(pageRes.body);
      assert.equal(pageData.pagination.total, 5);
      assert.equal(pageData.pagination.limit, 2);
      assert.ok(pageData.supporters.length <= 2);
      for (const s of pageData.supporters) {
        assert.ok(!seen.has(s.id), `Duplicate supporter id ${s.id}`);
        seen.add(s.id);
      }
      pages += 1;
      if (!pageData.pagination.hasMore) {
        assert.equal(pageData.pagination.nextCursor, null);
        break;
      }
      cursor = pageData.pagination.nextCursor;
      assert.ok(Number.isInteger(cursor) && cursor > 0);
    }
    assert.equal(seen.size, 5);
    assert.equal(pages, 3);

    // Offset pagination
    const offRes = await req(port, '/api/supporters?limit=2&offset=2', { headers: candHeaders });
    assert.equal(offRes.status, 200);
    const offData = JSON.parse(offRes.body);
    assert.equal(offData.supporters.length, 2);
    assert.equal(offData.pagination.offset, 2);
    assert.equal(offData.pagination.hasMore, true);

    // Search + status filter
    const searchRes = await req(port, '/api/supporters?limit=10&status=pending&search=90000003', { headers: candHeaders });
    assert.equal(searchRes.status, 200);
    const searchData = JSON.parse(searchRes.body);
    assert.equal(searchData.supporters.length, 1);
    assert.equal(searchData.supporters[0].documentNumber, '90000003');

    // Invalid params rejected with 400
    for (const badQs of ['?limit=999', '?limit=0', '?offset=-1', '?cursor=abc', '?status=invalid_x']) {
      const badRes = await req(port, `/api/supporters${badQs}`, { headers: candHeaders });
      assert.equal(badRes.status, 400, `Expected 400 for ${badQs}, got ${badRes.status}`);
    }
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
