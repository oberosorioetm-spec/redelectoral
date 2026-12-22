import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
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

async function startApp(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-owasp-'));
  const dbPath = join(dir, 'campaign.sqlite');
  const app = createApp({
    dbPath,
    adminUser: 'admin',
    adminPassword: 'AdminPassword123!',
    quiet: true,
    ...options,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  return {
    app,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    cleanup: async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

class Client {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookie = '';
    this.csrf = '';
  }

  async req(method, path, body, extraHeaders = {}) {
    const headers = { ...extraHeaders };
    if (this.cookie) headers.Cookie = this.cookie;
    if (method !== 'GET' && this.csrf) headers['X-CSRF-Token'] = this.csrf;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const rawCookie = res.headers.get('set-cookie');
    if (rawCookie) this.cookie = rawCookie.split(';')[0];
    const data = await res.json().catch(() => ({}));
    if (data?.csrf) this.csrf = data.csrf;
    return { status: res.status, headers: res.headers, data, rawCookie };
  }

  async login(username, password) {
    const res = await this.req('POST', '/api/login', { username, password });
    if (res.status === 200) await this.req('GET', '/api/state');
    return res;
  }
}

test('API3, API1, API5, API8: unauth state hides PII, cross-leader duplicate hides details, BFLA locality guard, malformed inputs & CSP', async () => {
  const env = await startApp();
  try {
    const admin = new Client(env.baseUrl);
    await admin.login('admin', 'AdminPassword123!');

    // Create municipality-scoped campaign with PII
    const camp = await admin.req('POST', '/api/admin/campaigns', {
      name: 'Campaña Privada',
      candidateName: 'Ober Privado',
      candidateDocument: '1234567890',
      candidatePhone: '3009990000',
      scopeType: 'municipality',
      department: 'Córdoba',
      municipality: 'Cotorra',
    });
    assert.equal(camp.status, 201);

    // Unauthenticated GET /api/state MUST return campaign: null (zero PII leak)
    const anonState = await rawReq(env.port, { path: '/api/state' });
    assert.equal(anonState.status, 200);
    const anonData = JSON.parse(anonState.body);
    assert.equal(anonData.user, null);
    assert.equal(anonData.campaign, null);
    assert.doesNotMatch(anonState.body, /1234567890|3009990000|Ober Privado/);

    // Tighter CSP directives present
    const csp = String(anonState.headers['content-security-policy'] || '');
    assert.match(csp, /script-src-attr 'none'/);
    assert.match(csp, /frame-src 'none'/);
    assert.match(csp, /worker-src 'self'/);

    // Malformed Origin -> 403, malformed percent-encoding -> 400, non-JSON POST -> 415
    const badOrigin = await rawReq(env.port, {
      method: 'POST',
      path: '/api/login',
      headers: { Origin: 'not-a-valid-url', 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'x' }),
    });
    assert.equal(badOrigin.status, 403);

    const badUri = await rawReq(env.port, { path: '/%E0%A4%A' });
    assert.equal(badUri.status, 400);

    const nonJson = await rawReq(env.port, {
      method: 'POST',
      path: '/api/login',
      headers: { 'Content-Type': 'text/plain' },
      body: 'username=admin',
    });
    assert.equal(nonJson.status, 415);

    // Setup candidate + 2 leaders + a foreign municipality directly in DB for API5 test
    const candidate = new Client(env.baseUrl);
    await candidate.login(camp.data.candidateAccount.username, camp.data.candidateAccount.temporaryPassword);
    await candidate.req('POST', '/api/change-password', { password: 'CandidatePass123!', confirmPassword: 'CandidatePass123!' });

    const foreignMuni = await env.app.db.prepare("INSERT INTO municipalities (name) VALUES ('Lorica')").run();
    const badLoc = await candidate.req('POST', '/api/territories/localities', {
      municipalityId: Number(foreignMuni.lastInsertRowid),
      name: 'Barrio Ajeno',
      kind: 'barrio',
    });
    assert.equal(badLoc.status, 400);

    // Two leaders in same campaign + duplicate supporter BOLA check
    const l1 = await candidate.req('POST', '/api/team', {
      displayName: 'Líder Uno', username: 'lider.uno', role: 'leader',
      documentNumber: '10101011', phone: '3001111111', goalTarget: 20, temporaryPassword: 'Leader1Pass123!',
    });
    await candidate.req('POST', '/api/team', {
      displayName: 'Líder Dos', username: 'lider.dos', role: 'leader',
      documentNumber: '10101012', phone: '3002222222', goalTarget: 20, temporaryPassword: 'Leader2Pass123!',
    });
    assert.equal(l1.status, 201);

    const leader1 = new Client(env.baseUrl);
    await leader1.login('lider.uno', 'Leader1Pass123!');
    await leader1.req('POST', '/api/change-password', { password: 'Leader1Real123!', confirmPassword: 'Leader1Real123!' });

    const leader2 = new Client(env.baseUrl);
    await leader2.login('lider.dos', 'Leader2Pass123!');
    await leader2.req('POST', '/api/change-password', { password: 'Leader2Real123!', confirmPassword: 'Leader2Real123!' });

    const created = await leader1.req('POST', '/api/supporters', {
      documentNumber: '77778888',
      fullName: 'Persona Privada',
      acceptedSupport: true,
    });
    assert.equal(created.status, 201);

    // Leader 2 hitting duplicate MUST NOT receive Leader 1's supporter name or existingSupporter object
    const dupRes = await leader2.req('POST', '/api/supporters', {
      documentNumber: '77778888',
      fullName: 'Intento Sondeo',
      acceptedSupport: true,
    });
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.data.existingSupporter, undefined);
    assert.doesNotMatch(String(dupRes.data.error || ''), /Persona Privada/);
  } finally {
    await env.cleanup();
  }
});

test('A10 SSRF (HTTPS-only, IPv6-mapped, CGNAT, DNS rebinding), API10 64KB cap, and A02 encrypted auth_token at rest', async () => {
  const externalCalls = [];
  const env = await startApp({
    encryptionKey: 'super-secret-master-key-for-aes-256-gcm',
    dnsLookup: async (host) => {
      if (host === 'rebind.evil.example') return [{ address: '169.254.169.254', family: 4 }];
      if (host === 'public.gov.example') return [{ address: '93.184.216.34', family: 4 }];
      return [{ address: '127.0.0.1', family: 4 }];
    },
    fetchImpl: async (url, init) => {
      externalCalls.push({ url, headers: init?.headers || {} });
      if (String(url).includes('oversize')) {
        return new Response('x'.repeat(80_000), { status: 200, headers: { 'Content-Type': 'text/plain' } });
      }
      return new Response(JSON.stringify({ puesto: 'Colegio Central', mesa: '5' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  try {
    const admin = new Client(env.baseUrl);
    await admin.login('admin', 'AdminPassword123!');

    // Reject plain HTTP, IPv4-mapped IPv6, and CGNAT
    for (const badUrl of [
      'http://public.gov.example/api',
      'https://[::ffff:127.0.0.1]/api',
      'https://100.64.0.1/api',
    ]) {
      const res = await admin.req('PUT', '/api/admin/api-config', {
        baseUrl: badUrl, httpMethod: 'GET', docParam: 'documento', authType: 'none',
      });
      assert.equal(res.status, 400, `Expected 400 for SSRF URL ${badUrl}`);
    }

    // DNS rebinding domain blocked before fetch
    const saveRebind = await admin.req('PUT', '/api/admin/api-config', {
      baseUrl: 'https://rebind.evil.example/api', httpMethod: 'GET', docParam: 'documento', authType: 'none',
    });
    assert.equal(saveRebind.status, 200);
    const testRebind = await admin.req('POST', '/api/admin/api-config/test', { testDocument: '12345' });
    assert.equal(testRebind.data.ok, false);
    assert.equal(externalCalls.length, 0, 'fetch must not run when DNS resolves to private IP');

    // Save valid HTTPS API with secret token -> stored encrypted (enc:v1:...), sent decrypted!
    const saveValid = await admin.req('PUT', '/api/admin/api-config', {
      baseUrl: 'https://public.gov.example/api',
      httpMethod: 'GET',
      docParam: 'documento',
      authType: 'bearer',
      authToken: 'ultra-secret-bearer-token',
    });
    assert.equal(saveValid.status, 200);

    const dbRow = env.app.db.prepare('SELECT auth_token FROM api_config WHERE id = 1').get();
    assert.match(String(dbRow.auth_token), /^enc:v1:/);
    assert.doesNotMatch(String(dbRow.auth_token), /ultra-secret-bearer-token/);

    const testValid = await admin.req('POST', '/api/admin/api-config/test', { testDocument: '12345' });
    assert.equal(testValid.data.ok, true);
    assert.equal(externalCalls[0].headers.Authorization, 'Bearer ultra-secret-bearer-token');

    // Oversized >64KB external response rejected cleanly
    await admin.req('PUT', '/api/admin/api-config', {
      baseUrl: 'https://public.gov.example/oversize',
      httpMethod: 'GET',
      docParam: 'documento',
      authType: 'none',
    });
    const testBig = await admin.req('POST', '/api/admin/api-config/test', { testDocument: '12345' });
    assert.equal(testBig.data.ok, false);
    assert.match(String(testBig.data.result.message), /tamaño máximo/i);
  } finally {
    await env.cleanup();
  }
});

test('A07 password change requires currentPassword & rotates session; API4 SSE cap; API6 lookup cap; TRUST_PROXY & Dockerfile', async () => {
  const env = await startApp({
    trustProxy: '0',
    maxSsePerUser: 1,
    rateLimits: { loginFailMax: 2, loginUsernameMax: 3, lookupMax: 2, lookupWindowMs: 60_000 },
  });
  const controllers = [];
  try {
    const admin = new Client(env.baseUrl);
    await admin.login('admin', 'AdminPassword123!');
    const oldCookie = admin.cookie;

    // Voluntary password change without currentPassword -> 401
    const noCurrent = await admin.req('POST', '/api/change-password', {
      password: 'NewAdminPassword456!',
      confirmPassword: 'NewAdminPassword456!',
    });
    assert.equal(noCurrent.status, 401);

    // Valid currentPassword -> 200 and session cookie rotated (old cookie invalidated!)
    const changed = await admin.req('POST', '/api/change-password', {
      currentPassword: 'AdminPassword123!',
      password: 'NewAdminPassword456!',
      confirmPassword: 'NewAdminPassword456!',
    });
    assert.equal(changed.status, 200);
    assert.notEqual(admin.cookie, oldCookie);

    const oldSessionState = await rawReq(env.port, {
      path: '/api/state',
      headers: { Cookie: oldCookie },
    });
    assert.equal(JSON.parse(oldSessionState.body).user, null, 'old session cookie must be invalidated after password change');

    // API4: SSE per-user connection cap
    const ac1 = new AbortController();
    controllers.push(ac1);
    const sse1 = await fetch(`${env.baseUrl}/api/events`, {
      headers: { Cookie: admin.cookie },
      signal: ac1.signal,
    });
    assert.equal(sse1.status, 200);

    const sse2 = await fetch(`${env.baseUrl}/api/events`, {
      headers: { Cookie: admin.cookie },
    });
    assert.equal(sse2.status, 429);
    ac1.abort();

    // API6: dedicated per-user lookup rate limit
    const camp = await admin.req('POST', '/api/admin/campaigns', {
      name: 'Camp Lookup', candidateName: 'Cand L', candidateDocument: '33334444', candidatePhone: '3003334444',
      scopeType: 'department', department: 'Córdoba',
    });
    const cand = new Client(env.baseUrl);
    await cand.login(camp.data.candidateAccount.username, camp.data.candidateAccount.temporaryPassword);
    await cand.req('POST', '/api/change-password', { password: 'CandLookupPass123!', confirmPassword: 'CandLookupPass123!' });
    assert.equal((await cand.req('POST', '/api/supporters/lookup', { documentNumber: '11111' })).status, 200);
    assert.equal((await cand.req('POST', '/api/supporters/lookup', { documentNumber: '22222' })).status, 200);
    assert.equal((await cand.req('POST', '/api/supporters/lookup', { documentNumber: '33333' })).status, 429);

    // TRUST_PROXY='0' ignores spoofed X-Forwarded-For headers on failed logins
    await rawReq(env.port, {
      method: 'POST', path: '/api/login',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.1' },
      body: JSON.stringify({ username: 'ghost.user', password: 'wrong' }),
    });
    await rawReq(env.port, {
      method: 'POST', path: '/api/login',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.2' },
      body: JSON.stringify({ username: 'ghost.user', password: 'wrong' }),
    });
    const spoofBlocked = await rawReq(env.port, {
      method: 'POST', path: '/api/login',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.3' },
      body: JSON.stringify({ username: 'ghost.user', password: 'wrong' }),
    });
    assert.equal(spoofBlocked.status, 429);

    // Dockerfile runs as non-root USER node without build-essential
    const dockerfile = readFileSync(join(import.meta.dirname, '..', 'Dockerfile'), 'utf8');
    assert.match(dockerfile, /^USER node$/m);
    assert.doesNotMatch(dockerfile, /build-essential|python-is-python3|node-gyp/);
  } finally {
    for (const ac of controllers) ac.abort();
    await env.cleanup();
  }
});
