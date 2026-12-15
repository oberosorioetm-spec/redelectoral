import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../lib/app.mjs';

class Client {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookie = '';
    this.csrf = '';
  }

  async req(method, path, body) {
    const headers = {};
    if (this.cookie) headers.Cookie = this.cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET' && this.csrf) headers['X-CSRF-Token'] = this.csrf;
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) this.cookie = setCookie.split(';')[0];
    const data = await res.json().catch(() => ({}));
    if (data.csrf) this.csrf = data.csrf;
    return { status: res.status, data };
  }
}

async function startEnv(fakeExternalFetch) {
  const dir = mkdtempSync(join(tmpdir(), 'red-electoral-api-'));
  const dbPath = join(dir, 'campaign.sqlite');
  const app = createApp({
    dbPath,
    adminUser: 'admin',
    adminPassword: 'AdminPassword123!',
    fetchImpl: fakeExternalFetch,
    quiet: true,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    cleanup: async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('#14 Global admin saves electoral API config, masks secret token, tests connection, and sees response', async () => {
  const externalRequests = [];
  const fakeExternalFetch = async (url, init = {}) => {
    externalRequests.push({ url, method: init.method || 'GET', headers: init.headers });
    return new Response(JSON.stringify({
      puesto: 'IE Concejo de Medellín',
      mesa: '14',
      municipio: 'Medellín',
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const env = await startEnv(fakeExternalFetch);
  try {
    const admin = new Client(env.baseUrl);
    assert.equal((await admin.req('POST', '/api/login', { username: 'admin', password: 'AdminPassword123!' })).status, 200);

    // Save API configuration with Bearer secret
    const saveRes = await admin.req('PUT', '/api/admin/api-config', {
      baseUrl: 'https://electoral.ejemplo.gov.co/api/puesto',
      httpMethod: 'GET',
      docParam: 'cedula',
      authType: 'bearer',
      authToken: 'secret-token-999',
      timeoutMs: 5000,
    });
    assert.equal(saveRes.status, 200);
    assert.equal(saveRes.data.apiConfig.baseUrl, 'https://electoral.ejemplo.gov.co/api/puesto');
    assert.equal(saveRes.data.apiConfig.hasToken, true);
    assert.equal(saveRes.data.apiConfig.authToken, undefined);

    // Updating without sending authToken preserves existing secret token
    const updateRes = await admin.req('PUT', '/api/admin/api-config', {
      baseUrl: 'https://electoral.ejemplo.gov.co/api/v2/puesto',
      httpMethod: 'GET',
      docParam: 'cedula',
      authType: 'bearer',
      authToken: '',
      timeoutMs: 6000,
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.data.apiConfig.hasToken, true);

    // Test the connection with a sample document
    const testRes = await admin.req('POST', '/api/admin/api-config/test', {
      testDocument: '1017222333',
    });
    assert.equal(testRes.status, 200);
    assert.equal(testRes.data.result.status, 'ok');
    assert.equal(testRes.data.result.httpCode, 200);
    assert.deepEqual(testRes.data.result.detectedFields, ['puesto', 'mesa', 'municipio']);
    assert.match(testRes.data.result.responsePreview, /IE Concejo de Medellín/);

    // Verify outbound request used preserved Bearer token and query param
    assert.equal(externalRequests.length, 1);
    assert.equal(externalRequests[0].url, 'https://electoral.ejemplo.gov.co/api/v2/puesto?cedula=1017222333');
    assert.equal(externalRequests[0].headers.Authorization, 'Bearer secret-token-999');

    // Persisted in GET /api/state for global_admin without exposing token
    const stateRes = await admin.req('GET', '/api/state');
    assert.equal(stateRes.data.apiConfig.lastTestStatus, 'ok');
    assert.equal(stateRes.data.apiConfig.hasToken, true);
    assert.equal(stateRes.data.apiConfig.authToken, undefined);
    assert.ok(stateRes.data.apiUsage);
  } finally {
    await env.cleanup();
  }
});

test('#14 Rejects SSRF private/loopback URLs and blocks non-admin roles from API config & usage', async () => {
  const env = await startEnv(async () => new Response('{}', { status: 200 }));
  try {
    const admin = new Client(env.baseUrl);
    await admin.req('POST', '/api/login', { username: 'admin', password: 'AdminPassword123!' });

    // SSRF loopback / metadata blocked
    const ssrf1 = await admin.req('PUT', '/api/admin/api-config', {
      baseUrl: 'http://127.0.0.1:4174/api/state',
      httpMethod: 'GET',
      docParam: 'doc',
      authType: 'none',
    });
    assert.equal(ssrf1.status, 400);

    const ssrf2 = await admin.req('PUT', '/api/admin/api-config', {
      baseUrl: 'http://169.254.169.254/latest/meta-data',
      httpMethod: 'GET',
      docParam: 'doc',
      authType: 'none',
    });
    assert.equal(ssrf2.status, 400);

    // Create candidate and verify candidate cannot access API config endpoints or see apiConfig/apiUsage in state
    await admin.req('POST', '/api/admin/candidate', {
      displayName: 'Laura Gómez',
      username: 'laura.cand',
      temporaryPassword: 'TempPassword123!',
    });
    const candidate = new Client(env.baseUrl);
    await candidate.req('POST', '/api/login', { username: 'laura.cand', password: 'TempPassword123!' });
    await candidate.req('POST', '/api/change-password', { password: 'CandidatePass123!', confirmPassword: 'CandidatePass123!' });

    const candState = await candidate.req('GET', '/api/state');
    assert.equal(candState.data.apiConfig, undefined);
    assert.equal(candState.data.apiUsage, undefined);

    const candPut = await candidate.req('PUT', '/api/admin/api-config', {
      baseUrl: 'https://electoral.ejemplo.gov.co/api',
      httpMethod: 'GET',
      docParam: 'doc',
      authType: 'none',
    });
    assert.equal(candPut.status, 403);

    const candTest = await candidate.req('POST', '/api/admin/api-config/test', { testDocument: '123456' });
    assert.equal(candTest.status, 403);
  } finally {
    await env.cleanup();
  }
});

test('#38 API usage for global_admin exposes only campaign total and per-user username + count', async () => {
  const env = await startEnv(async () => new Response(JSON.stringify({ puesto: 'P1', mesa: '1' }), { status: 200 }));
  try {
    const admin = new Client(env.baseUrl);
    await admin.req('POST', '/api/login', { username: 'admin', password: 'AdminPassword123!' });

    const stateRes = await admin.req('GET', '/api/state');
    assert.deepEqual(stateRes.data.apiUsage, {
      totalQueries: 0,
      byUser: [],
    });
  } finally {
    await env.cleanup();
  }
});
